'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { normalizeBookingTaskRule, BOOKING_DAY_OPERATION } = require('./bookingTaskRuleDecision');
const { legacyTaskOperation, matchesCondition } = require('./bookingLegacyActions');
const { readBookingTaskPilot } = require('./bookingTaskPilot');
const { legacyConfigBusinessSql } = require('./legacyBookingRuleScope');

function storeKey(businessContext) {
    if (typeof businessContext !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(businessContext)) {
        throw new TypeError('Invalid booking task rule business context');
    }
    return `booking_task_rules:${businessContext}`;
}

async function readBookingTaskRules(query, businessContext) {
    const { rows } = await query.query('SELECT value FROM settings WHERE key = $1', [storeKey(businessContext)]);
    if (!rows.length) return { revision: 0, rules: [] };
    const document = JSON.parse(rows[0].value);
    if (!Number.isSafeInteger(document?.revision) || !Array.isArray(document.rules)) {
        throw new Error('Invalid stored booking task rule document');
    }
    return document;
}

function sharedSelection(left, right) {
    if (!left.length) return right;
    if (!right.length) return left;
    const shared = left.filter(value => right.includes(value));
    return shared.length ? shared : null;
}

function normalizedTaskTitle(value) {
    return typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

async function conflictingBookingTaskRule(query, rules, candidate) {
    for (const rule of rules) {
        if (rule.id === candidate.id || rule.state !== 'enabled' || rule.operation !== candidate.operation) continue;
        if (rule.operation === BOOKING_DAY_OPERATION && normalizedTaskTitle(rule.taskTitle) !== normalizedTaskTitle(candidate.taskTitle)) continue;
        const products = sharedSelection(rule.productIds, candidate.productIds);
        const categories = sharedSelection(rule.categories, candidate.categories);
        if (products && categories && await crossFilterMayOverlap(query, candidate.businessContext, products, categories)) return rule;
    }
    return null;
}

async function conflictingLegacyTableRule(query, rule, booking = null) {
    if (!['banquet_tables', BOOKING_DAY_OPERATION].includes(rule.operation)) return null;
    const { rows } = await query.query(
        `SELECT candidate.* FROM (
             SELECT id, name, actions, trigger_condition AS filters, 'booking_settings' AS source FROM automation_rules
             WHERE is_active IS TRUE AND ${legacyConfigBusinessSql('trigger_condition')} = $1
             UNION ALL
             SELECT id, name, actions, conditions AS filters, 'booking_events' AS source FROM rule_definitions
             WHERE is_active IS TRUE AND trigger_event LIKE 'booking.%' AND ${legacyConfigBusinessSql('conditions')} = $1
         ) candidate
         ORDER BY candidate.name, candidate.id`, [rule.businessContext]
    );
    let conflict = null;
    for (const candidate of rows) {
        if (await legacyRuleMayOverlap(query, rule, candidate)) {
            const source = { id: candidate.id, name: candidate.name, source: candidate.source };
            if (!booking) return source;
            // System rules match queued event payloads. A booking by itself
            // only proves a match against the booking-settings filter.
            if (candidate.source === 'booking_settings' && matchesCondition(candidate.filters, booking)) {
                return { ...source, bookingId: booking.id };
            }
            conflict ||= source;
        }
    }
    return conflict;
}

function strings(value) {
    return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item) : [];
}

async function crossFilterMayOverlap(query, businessContext, productIds, categories) {
    if (!productIds.length || !categories.length) return true;
    const { rows } = await query.query(
        `SELECT id, category FROM products WHERE COALESCE(business_context, 'event_genix') = $1 AND id = ANY($2::text[])
         UNION
         SELECT program_id, category FROM bookings
         WHERE COALESCE(business_context, 'event_genix') = $1 AND program_id = ANY($2::text[])`,
        [businessContext, productIds]
    );
    const known = new Set(rows.map(row => row.id));
    return productIds.some(id => !known.has(id)) || rows.some(row => categories.includes(row.category));
}

async function legacyRuleMayOverlap(query, rule, legacy) {
    const actions = Array.isArray(legacy.actions) ? legacy.actions : [];
    if (!actions.some(action => {
        if (!action || typeof action !== 'object') return false;
        const context = action.businessContext || action.business_context;
        if (context && context !== rule.businessContext) return false;
        if (rule.operation === BOOKING_DAY_OPERATION) {
            return action.type === 'create_task' && normalizedTaskTitle(action.title) === normalizedTaskTitle(rule.taskTitle);
        }
        return legacyTaskOperation(action) === rule.operation;
    })) return false;
    const filters = legacy.filters || {};
    if (legacy.source === 'booking_settings') {
        // The legacy matcher uses an OR across product IDs and categories.
        const products = strings(filters.product_ids).filter(id => !rule.productIds.length || rule.productIds.includes(id));
        const categories = strings(filters.categories).filter(category => !rule.categories.length || rule.categories.includes(category));
        return (products.length > 0 && await crossFilterMayOverlap(query, rule.businessContext, products, rule.categories))
            || (categories.length > 0 && await crossFilterMayOverlap(query, rule.businessContext, rule.productIds, categories));
    }
    // Event rules use equality across payload fields. Check known business,
    // product and category dimensions; remaining payload keys are conservative.
    const context = filters.businessContext || filters.business_context;
    const product = filters.programId || filters.program_id || filters.productId || filters.product_id;
    const category = filters.category;
    if (context && context !== rule.businessContext) return false;
    if (product && rule.productIds.length && !rule.productIds.includes(product)) return false;
    if (category && rule.categories.length && !rule.categories.includes(category)) return false;
    return crossFilterMayOverlap(query, rule.businessContext, product ? [product] : rule.productIds,
        category ? [category] : rule.categories);
}

async function lockBookingRuleConfiguration(query) {
    await query.query("SELECT pg_advisory_xact_lock(hashtext('booking-task-rule-configuration'))");
}

async function withLegacyBookingRuleWrite(pool, candidate, write) {
    if (!candidate.isActive || !Array.isArray(candidate.actions) || !candidate.actions.some(action => action?.type === 'create_task')) {
        return write(pool);
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockBookingRuleConfiguration(client);
        const { rules } = await readBookingTaskRules(client, candidate.context);
        for (const rule of rules) {
            if (rule.state !== 'enabled' || !['banquet_tables', BOOKING_DAY_OPERATION].includes(rule.operation)) continue;
            if (await legacyRuleMayOverlap(client, rule, candidate)) {
                throw Object.assign(new Error('An enabled booking rule already owns this task'), {
                    status: 409, code: 'BOOKING_TASK_RULE_OVERLAP', ruleName: rule.name
                });
            }
        }
        const result = await write(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function saveBookingTaskRule(pool, { businessContext, expectedRevision, id, input, actorUserId }) {
    const key = storeKey(businessContext);
    const normalized = normalizeBookingTaskRule(input, businessContext);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockBookingRuleConfiguration(client);
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
        const document = await readBookingTaskRules(client, businessContext);
        if (document.revision !== expectedRevision) {
            throw Object.assign(new Error('Rules have changed'), { status: 409, code: 'BOOKING_TASK_RULES_CHANGED' });
        }
        const previous = id ? document.rules.find(rule => rule.id === id) : null;
        if (id && !previous) {
            throw Object.assign(new Error('Rule not found'), { status: 404, code: 'BOOKING_TASK_RULE_NOT_FOUND' });
        }
        const state = previous ? normalized.state : 'draft';
        const updatedAt = new Date().toISOString();
        const matchKeys = ['productIds', 'categories', 'availableMinutesBefore', 'dueMinutesBefore',
            'createTime', 'deadlineMode', 'taskTitle'];
        const coverageChanged = state === 'enabled' && (previous?.state !== 'enabled'
            || matchKeys.some(field => !isDeepStrictEqual(previous[field], normalized[field])));
        const rule = {
            ...normalized,
            id: previous?.id || randomUUID(),
            state,
            enabledAt: state === 'enabled' && previous?.state !== 'enabled'
                ? updatedAt
                : previous?.enabledAt || null,
            coverageSince: coverageChanged ? updatedAt : previous?.coverageSince || null,
            ...(previous?.requiresScopedPilot && { requiresScopedPilot: true }),
            updatedByUserId: actorUserId,
            updatedAt
        };
        if (previous && previous.operation !== rule.operation) {
            throw Object.assign(new Error('Operation cannot change'), {
                status: 400, code: 'INVALID_BOOKING_TASK_RULE', field: 'operation'
            });
        }
        if (rule.state === 'enabled') {
            const current = await conflictingBookingTaskRule(client, document.rules, rule);
            if (current) {
                throw Object.assign(new Error('Conflicting enabled rule'), { status: 409, code: 'BOOKING_TASK_RULE_OVERLAP',
                    conflict: { id: current.id, name: current.name, source: 'booking_task_rules' } });
            }
            const legacy = await conflictingLegacyTableRule(client, rule);
            const pilot = await readBookingTaskPilot(client, businessContext);
            const scoped = pilot?.ruleIds.includes(rule.id) && (pilot.bookingIds.length || pilot.groupIds.length);
            if (scoped) rule.requiresScopedPilot = true;
            if (legacy && (!scoped || rule.operation === BOOKING_DAY_OPERATION)) {
                throw Object.assign(new Error('An overlapping legacy rule is active'),
                    { status: 409, code: rule.operation === BOOKING_DAY_OPERATION ? 'BOOKING_DAY_LEGACY_RULE_ACTIVE' : 'BOOKING_TASK_RULE_LEGACY_TABLES_ACTIVE',
                        conflict: legacy });
            }
        }
        const rules = previous
            ? document.rules.map(item => item.id === rule.id ? rule : item)
            : [...document.rules, rule];
        const updated = { revision: document.revision + 1, rules };
        await client.query(
            'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
            [key, JSON.stringify(updated)]
        );
        if (rule.operation === BOOKING_DAY_OPERATION && previous?.state === 'enabled' && state !== 'enabled') {
            const { pauseBookingDayTaskRuns } = require('./bookingDayTaskRuns');
            await pauseBookingDayTaskRuns(client, businessContext, rule.id);
        }
        await client.query('COMMIT');
        return { revision: updated.revision, rule };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    readBookingTaskRules, saveBookingTaskRule, conflictingBookingTaskRule, conflictingLegacyTableRule,
    legacyRuleMayOverlap, storeKey, withLegacyBookingRuleWrite
};
