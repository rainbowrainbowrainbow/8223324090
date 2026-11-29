'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeBookingTaskRule } = require('./bookingTaskRuleDecision');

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

function selectionMayOverlap(left, right) {
    return left.length === 0 || right.length === 0 || left.some(value => right.includes(value));
}

function conflictingBookingTaskRule(rules, candidate) {
    return rules.find(rule => rule.id !== candidate.id && rule.state === 'enabled'
        && rule.operation === candidate.operation
        && selectionMayOverlap(rule.productIds, candidate.productIds)
        && selectionMayOverlap(rule.categories, candidate.categories)) || null;
}

async function conflictingLegacyTableRule(query, rule) {
    if (rule.operation !== 'banquet_tables') return null;
    const { rows } = await query.query(
        `SELECT candidate.name FROM (
             SELECT name, actions FROM automation_rules WHERE is_active IS TRUE
             UNION ALL
             SELECT name, actions FROM rule_definitions WHERE is_active IS TRUE AND trigger_event LIKE 'booking.%'
         ) candidate
         WHERE EXISTS (
             SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(candidate.actions) = 'array'
                 THEN candidate.actions ELSE '[]'::jsonb END) item
             WHERE item->>'type' = 'create_task' AND item->>'title' ~* $1
         )
         ORDER BY candidate.name LIMIT 1`, ['(сервірув|накри|підготув|підготов).*ст[іо]л']
    );
    return rows[0] || null;
}

async function saveBookingTaskRule(pool, { businessContext, expectedRevision, id, input, actorUserId }) {
    const key = storeKey(businessContext);
    const normalized = normalizeBookingTaskRule(input, businessContext);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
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
        const rule = {
            ...normalized,
            id: previous?.id || randomUUID(),
            state,
            enabledAt: state === 'enabled' && previous?.state !== 'enabled'
                ? new Date().toISOString()
                : previous?.enabledAt || null,
            updatedByUserId: actorUserId,
            updatedAt: new Date().toISOString()
        };
        if (previous && previous.operation !== rule.operation) {
            throw Object.assign(new Error('Operation cannot change'), {
                status: 400, code: 'INVALID_BOOKING_TASK_RULE', field: 'operation'
            });
        }
        if (rule.state === 'enabled' && conflictingBookingTaskRule(document.rules, rule)) {
            throw Object.assign(new Error('Conflicting enabled rule'), { status: 409, code: 'BOOKING_TASK_RULE_OVERLAP' });
        }
        if (rule.state === 'enabled' && await conflictingLegacyTableRule(client, rule)) {
            throw Object.assign(new Error('Legacy table preparation rule is active'), { status: 409, code: 'BOOKING_TASK_RULE_LEGACY_TABLES_ACTIVE' });
        }
        const rules = previous
            ? document.rules.map(item => item.id === rule.id ? rule : item)
            : [...document.rules, rule];
        const updated = { revision: document.revision + 1, rules };
        await client.query(
            'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
            [key, JSON.stringify(updated)]
        );
        await client.query('COMMIT');
        return { revision: updated.revision, rule };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { readBookingTaskRules, saveBookingTaskRule, conflictingBookingTaskRule, conflictingLegacyTableRule, storeKey };
