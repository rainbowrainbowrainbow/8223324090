'use strict';

const { pool } = require('../db');
const { createTask, logTaskAction } = require('./kleshnya');
const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');
const { readBookingTaskRules, storeKey } = require('./bookingTaskRuleStore');
const { loadRuleBooking, evaluateRuleBooking } = require('./bookingTaskRulePreview');
const { trustedQaRegisteredBookingExclusionSql } = require('./trustedQaSchedulerGuard');
const { findBookingPinataArtwork } = require('./bookingPinataCatalog');

const SOURCE_MODULE = 'booking_task_rules';
const REOPENABLE_RESULTS = new Set(['booking_rule_cancelled', 'booking_rule_expired', 'booking_rule_no_longer_applies']);
const kyivDay = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
});

function workerActor(registry) {
    const businessId = Number(registry.id);
    const organizationId = Number(registry.organization_id);
    return {
        role: 'creator',
        businessMembershipAccess: { membershipEnabled: registry.access_mode === 'membership' },
        activeBusinessMembership: { businessContext: registry.context_key, businessId, organizationId }
    };
}

function taskCopy(rule, booking) {
    const location = booking.room ? ` · ${booking.room}` : '';
    const event = `Подія ${booking.date} о ${booking.guest_arrival_time || booking.time}${location}`;
    if (rule.operation === 'pinata_print') {
        const number = String(booking.pinata_number || '').trim();
        return {
            title: number ? `Підготувати друк піньяти №${number}` : 'Підготувати друк піньяти',
            description: [event, number ? `Макет №${number}` : 'Уточніть номер макета в бронюванні.',
                booking.pinata_filler_number || booking.pinata_filler
                    ? `Наповнювач ${booking.pinata_filler_number || booking.pinata_filler}` : null].filter(Boolean).join('\n')
        };
    }
    return {
        title: `Підготувати столи${location}`,
        description: [event, `Столів — ${booking.group_tables ?? booking.banquet_tables}`,
            booking.group_guests ?? booking.banquet_guests
                ? `Гостей — ${booking.group_guests ?? booking.banquet_guests}` : null,
            booking.notes || null].filter(Boolean).join('\n')
    };
}

async function archiveRuleTask(client, task, reason) {
    const completed = task.status === 'done';
    await client.query(
        `UPDATE tasks SET status = CASE WHEN $3::boolean THEN 'done' ELSE 'archived' END,
                workflow_state = CASE WHEN $3::boolean THEN 'done' ELSE 'archived' END,
                archived_at = NOW(), archive_reason = $2, updated_at = NOW(),
                version = COALESCE(version, 1) + 1
         WHERE id = $1 AND archived_at IS NULL`, [task.id, reason, completed]
    );
    await logTaskActionEvent({
        taskId: task.id,
        actionType: TASK_ACTION_TYPES.STATUS_CHANGED,
        actor: { name: 'rule_engine' },
        sourceSurface: SOURCE_MODULE,
        oldValue: { status: task.status },
        newValue: { status: completed ? 'done' : 'archived', archiveReason: reason }
    }, { pool: client });
}

async function findRuleTask(client, rule, identity) {
    const { rows } = await client.query(
        `SELECT id, title, description, date, deadline AT TIME ZONE 'UTC' AS deadline, source_id, owner_user_id,
                status, archived_at, archive_reason, control_meta
         FROM tasks
         WHERE business_context = $1 AND source_module = $2
           AND control_meta #>> '{bookingRule,ruleId}' = $3
           AND control_meta #>> '{bookingRule,occurrenceId}' = $4
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [rule.businessContext, SOURCE_MODULE, rule.id, identity]
    );
    return rows[0] || null;
}

async function hasLegacyPrintTask(client, rule, booking) {
    if (rule.operation !== 'pinata_print') return false;
    const { rowCount } = await client.query(
        `SELECT 1 FROM tasks WHERE business_context = $1 AND source_type = 'booking' AND source_id = $2
           AND source_module IS DISTINCT FROM $3
           AND status NOT IN ('cancelled', 'archived')
           AND (created_by IN ('kleshnya', 'rule_engine') AND title ~* 'друк.*піньят')
         LIMIT 1`, [rule.businessContext, booking.id, SOURCE_MODULE]
    );
    return rowCount > 0;
}

async function syncRuleBooking(client, rule, booking, now, actor, afterCommit, existing = null) {
    const identity = rule.operation === 'banquet_tables' ? booking?.banquet_group_id || booking?.id : booking?.id;
    const decision = await evaluateRuleBooking(client, rule, booking, { now, actor, includeWaitingOwner: Boolean(existing) });
    if (!existing && decision.outcome !== 'ready') return;
    const task = existing || (identity ? await findRuleTask(client, rule, identity) : null);
    if (decision.outcome === 'skip' || decision.outcome === 'expired') {
        if (!task || task.archived_at || task.status === 'cancelled' || task.status === 'archived') return;
        const reason = task.status === 'done' ? 'booking_rule_completed'
            : decision.outcome === 'expired' ? 'booking_rule_expired'
                : decision.reason === 'booking_cancelled' || decision.reason === 'missing_booking'
                    ? 'booking_rule_cancelled' : 'booking_rule_no_longer_applies';
        await archiveRuleTask(client, task, reason);
        return;
    }
    if (task?.status === 'done' || task?.status === 'cancelled') return;
    const replacing = task?.archived_at || task?.status === 'archived';
    if (replacing && !REOPENABLE_RESULTS.has(task.archive_reason)) return;
    if (!task || replacing) {
        if (rule.state !== 'enabled' || decision.outcome !== 'ready') return;
        if (await hasLegacyPrintTask(client, rule, booking)) return;
    }

    const previous = !replacing ? task?.control_meta?.bookingRule : null;
    const automaticOwner = decision.assignment.owner;
    const manualOwner = task && !replacing && previous?.automaticOwnerId !== (task.owner_user_id || null);
    const ownerId = manualOwner ? task.owner_user_id : automaticOwner?.id || null;
    const artworkUrl = rule.operation === 'pinata_print' ? await findBookingPinataArtwork(client, booking) : null;
    const meta = {
        ...previous,
        ruleId: rule.id,
        ruleName: rule.name,
        operation: rule.operation,
        occurrenceId: identity,
        dueAt: decision.dueAt,
        artworkUrl,
        expiresAt: decision.expiresAt,
        automaticOwnerId: manualOwner ? previous.automaticOwnerId : ownerId,
        assignmentReason: manualOwner ? null : decision.assignment.reason,
        professionKey: rule.assignment.professionKey || null
    };
    const fields = taskCopy(rule, booking);
    const date = kyivDay.format(new Date(decision.dueAt));
    if (!task || replacing) {
        await createTask({
            ...fields, date, deadline: decision.dueAt, priority: 'high',
            businessContext: rule.businessContext, owner_user_id: ownerId,
            assigned_to: automaticOwner?.label, owner: automaticOwner?.label,
            source_type: 'booking', source_id: booking.id, source_module: SOURCE_MODULE,
            category: rule.operation === 'pinata_print' ? 'purchase' : 'booking',
            created_by: 'rule_engine', control_meta: { bookingRule: meta }, forceDuplicate: true
        }, { pool: client, afterCommit });
        return;
    }

    const unchanged = task.title === fields.title && task.description === fields.description
        && task.date === date && task.deadline && new Date(task.deadline).toISOString() === decision.dueAt
        && task.source_id === booking.id && (task.owner_user_id || null) === ownerId
        && JSON.stringify(previous) === JSON.stringify(meta);
    if (unchanged) return;
    await client.query(
        `UPDATE tasks SET title = $2, description = $3, date = $4, deadline = $5::timestamptz AT TIME ZONE 'UTC', source_id = $6,
                owner_user_id = $7,
                owner = CASE WHEN $8::boolean THEN owner ELSE $9 END,
                assigned_to = CASE WHEN $8::boolean THEN assigned_to ELSE $9 END,
                control_meta = jsonb_set(COALESCE(control_meta, '{}'::jsonb), '{bookingRule}', $10::jsonb),
                updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1`,
        [task.id, fields.title, fields.description, date, decision.dueAt, booking.id, ownerId,
            Boolean(manualOwner), automaticOwner?.label || null, JSON.stringify(meta)]
    );
    if ((task.owner_user_id || null) !== ownerId) {
        await logTaskAction(task.id, 'owner_changed', String(task.owner_user_id || ''), String(ownerId || ''), 'rule_engine', { pool: client });
    }
}

async function reconcileBusiness(db, registry, now) {
    const context = registry.context_key;
    const client = await db.connect();
    const afterCommit = [];
    const actor = workerActor(registry);
    try {
        await client.query('BEGIN');
        const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired', [storeKey(context)]);
        if (!lock.rows[0].acquired) {
            await client.query('ROLLBACK');
            return;
        }
        const { rules } = await readBookingTaskRules(client, context);
        const byId = new Map(rules.map(rule => [rule.id, rule]));
        const active = await client.query(
            `SELECT id, title, description, date, deadline AT TIME ZONE 'UTC' AS deadline, source_id, owner_user_id,
                    status, archived_at, archive_reason, control_meta
             FROM tasks WHERE business_context = $1 AND source_module = $2
               AND archived_at IS NULL AND status NOT IN ('archived', 'cancelled')
             ORDER BY id FOR UPDATE`, [context, SOURCE_MODULE]
        );
        const seen = new Set();
        for (const task of active.rows) {
            const { ruleId, occurrenceId, operation } = task.control_meta?.bookingRule || {};
            const rule = byId.get(ruleId);
            if (!rule) continue;
            const group = operation === 'banquet_tables' && occurrenceId !== task.source_id
                ? await client.query('SELECT primary_booking_id FROM banquet_groups WHERE id = $1 AND business_context = $2', [occurrenceId, context])
                : null;
            const bookingId = group?.rows[0]?.primary_booking_id || task.source_id;
            const booking = await loadRuleBooking(client, { bookingId, businessContext: context, excludeQa: true });
            seen.add(JSON.stringify([ruleId, occurrenceId]));
            await syncRuleBooking(client, rule, booking, now, actor, afterCommit, task);
        }

        const enabled = rules.filter(rule => rule.state === 'enabled');
        if (enabled.length) {
            const day = kyivDay.format(new Date(now));
            const leadDays = Math.ceil(Math.max(...enabled.map(rule => rule.availableMinutesBefore)) / 1440);
            const horizon = kyivDay.format(new Date(now + (leadDays + 1) * 86_400_000));
            const candidates = await client.query(
                `SELECT b.id FROM bookings b
                 WHERE COALESCE(b.business_context, 'event_genix') = $1 AND b.status = 'confirmed'
                   AND b.date BETWEEN $2 AND $3 AND ${trustedQaRegisteredBookingExclusionSql('b')}
                   AND (b.pinata_mode = 'park' OR b.category = 'pinata' OR b.program_id IN ('pinata', 'pinata_custom')
                     OR b.banquet_tables > 0 OR EXISTS (
                         SELECT 1 FROM banquet_groups bg
                         WHERE bg.primary_booking_id = b.id AND bg.business_context = $1 AND bg.status = 'active'
                     ))
                 ORDER BY b.date, b.time, b.id`, [context, day, horizon]
            );
            for (const candidate of candidates.rows) {
                const booking = await loadRuleBooking(client, { bookingId: candidate.id, businessContext: context, excludeQa: true });
                if (!booking) continue;
                for (const rule of enabled) {
                    if (rule.operation === 'banquet_tables' && booking.banquet_group_id
                        && booking.banquet_primary_booking_id !== booking.id) continue;
                    const identity = rule.operation === 'banquet_tables' ? booking.banquet_group_id || booking.id : booking.id;
                    const index = JSON.stringify([rule.id, identity]);
                    if (seen.has(index)) continue;
                    seen.add(index);
                    await syncRuleBooking(client, rule, booking, now, actor, afterCommit);
                }
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const callback of afterCommit) await callback();
}

async function checkBookingTaskRules({ db = pool, now = Date.now() } = {}) {
    const { rows } = await db.query(
        `SELECT b.id, b.context_key, b.organization_id, b.access_mode
         FROM businesses b
         JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
         JOIN settings s ON s.key = 'booking_task_rules:' || b.context_key
         WHERE b.status = 'active'
         UNION ALL
         SELECT NULL::bigint, 'event_genix', NULL::bigint, 'compatibility'
         WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'booking_task_rules:event_genix')
           AND NOT EXISTS (SELECT 1 FROM businesses WHERE context_key = 'event_genix')
         ORDER BY id`
    );
    for (const registry of rows) await reconcileBusiness(db, registry, now);
}

module.exports = { checkBookingTaskRules, SOURCE_MODULE };
