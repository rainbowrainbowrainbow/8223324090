'use strict';

const { isDeepStrictEqual } = require('node:util');
const { BOOKING_DAY_OPERATION, decideBookingTask } = require('./bookingTaskRuleDecision');
const { readBookingTaskRules } = require('./bookingTaskRuleStore');
const { loadRuleBooking } = require('./bookingTaskRulePreview');
const { createTask } = require('./taskEngine');
const { getAssignableTaskOwners } = require('./taskExecution');
const { applyMembershipAccess, loadMembershipAccess } = require('./businessMembership');
const { resolveCapability } = require('./accountAccessPolicy');
const { createLogger } = require('../utils/logger');
const bookingDayQa = require('./bookingDayTaskQa');
const { SERIES_EVENT } = require('./bookingFirstConfirmation');

const log = createLogger('BookingDayTasks');
const SOURCE_MODULE = 'booking_day_task_rules';
const NO_MATCH = new Set(['different_business', 'not_primary_booking', 'product_mismatch', 'category_mismatch']);
const MAX_ATTEMPTS = 3;
const DAY_TASK_EVENTS = Object.freeze(['booking.created', SERIES_EVENT]);

async function insertRun(client, { booking, rule, occurredAt, decision }) {
    const planned = ['waiting', 'ready'].includes(decision.outcome);
    return client.query(
        `INSERT INTO booking_day_task_runs
            (business_context, rule_id, booking_id, rule_snapshot, booking_date, booking_time,
             event_received_at, planned_at, event_starts_at, deadline_at, status, reason, executed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (business_context, rule_id, booking_id, action_key) DO NOTHING`,
        [rule.businessContext, rule.id, booking.id, JSON.stringify(rule), booking.date, booking.time, occurredAt,
            decision.availableAt || null, decision.eventStartsAt || null, decision.dueAt || null,
            planned ? 'scheduled' : 'skipped', planned ? null : decision.reason, planned ? null : occurredAt]
    );
}

async function enqueueBookingDayTaskRuns(client, event) {
    if (!DAY_TASK_EVENTS.includes(event.event_type)) return 0;
    const payload = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload;
    // Full booking creation emits a separate, explicitly related event for banquet activities.
    if (payload?.banquet_parent_id) return 0;
    const businessContext = payload?.business_context;
    const bookingId = payload?.booking_id;
    if (typeof businessContext !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(businessContext)
        || typeof bookingId !== 'string' || !bookingId) return 0;

    const { rules } = await readBookingTaskRules(client, businessContext);
    const eligible = rule => rule.operation === BOOKING_DAY_OPERATION && rule.state === 'enabled';
    if (!rules.some(eligible)) return 0;
    const booking = await loadRuleBooking(client, { bookingId, businessContext, excludeQa: true });
    if (!booking) return 0;
    // The original outbox instant survives relay delay and retries.
    const occurredAt = event.occurred_at || booking.created_at;
    const eventTime = new Date(occurredAt).getTime();
    if (!Number.isFinite(eventTime)) return 0;

    let count = 0;
    for (const rule of rules.filter(eligible)) {
        const enabledSince = Date.parse(rule.coverageSince || rule.enabledAt);
        if (!Number.isFinite(enabledSince) || eventTime < enabledSince) continue;
        const decision = decideBookingTask(rule, booking, eventTime);
        if (NO_MATCH.has(decision.reason)) continue;
        const result = await insertRun(client, { booking, rule, occurredAt, decision });
        count += result.rowCount;
    }
    return count;
}

async function enqueueTrustedQaBookingDayTask(client, qaContext, bookingId, businessContext) {
    if (!qaContext?.trusted || !qaContext.suppressSideEffects || !bookingDayQa.isBookingDayTaskQa(qaContext.run)) return;
    const ruleId = bookingDayQa.qaRuleId(qaContext.run.run_id);
    const qa = await bookingDayQa.loadBookingDayTaskQaRule(client, { ruleId, bookingId, businessContext, now: Date.now() });
    bookingDayQa.requireQa(qa, 'The booking does not match the registered booking-day QA rule');
    const booking = await loadRuleBooking(client, { bookingId, businessContext });
    const occurredAt = booking?.created_at;
    const decision = decideBookingTask(qa.rule, booking, Date.parse(occurredAt));
    bookingDayQa.requireQa(decision.reason === 'before_start_window' && Date.parse(decision.availableAt) < Date.parse(qa.run.expires_at),
        'Booking-day QA requires a confirmed primary booking created before its registered task time and covered by the active run');
    const result = await insertRun(client, { booking, rule: qa.rule, occurredAt, decision });
    bookingDayQa.requireQa(result.rowCount === 1, 'A booking-day QA journal row already exists');
}

async function pauseBookingDayTaskRuns(client, businessContext, ruleId) {
    await client.query(
        `UPDATE booking_day_task_runs SET status = 'skipped', reason = 'rule_paused', executed_at = NOW(), next_attempt_at = NULL
         WHERE business_context = $1 AND rule_id = $2 AND status IN ('scheduled', 'retrying')`,
        [businessContext, ruleId]
    );
}

async function finishRun(client, run, nowIso, status, reason, taskId = null) {
    await client.query(
        `UPDATE booking_day_task_runs
         SET status = $2, reason = $3, executed_at = $4, task_id = $5, next_attempt_at = NULL
         WHERE id = $1`,
        [run.id, status, reason, nowIso, taskId]
    );
}

async function loadRuleActor(client, run) {
    const { rows: [user] } = await client.query(
        `SELECT id, username, role, extra_roles, action_allowlist, action_denylist, business_contexts, default_business_context
         FROM users WHERE id = $1 AND is_active IS DISTINCT FROM FALSE`, [run.rule_snapshot.updatedByUserId]
    );
    if (!user) return null;
    const access = await loadMembershipAccess(client, user, run.business_context);
    const actor = applyMembershipAccess(user, access);
    return resolveCapability(actor, 'manage_settings', { type: 'action' }).allowed ? actor : null;
}

async function executeRun(client, run, rule, now, afterCommit) {
    const nowIso = new Date(now).toISOString();
    const trustedQa = run.rule_id.startsWith(bookingDayQa.RULE_PREFIX);
    const qa = trustedQa ? await bookingDayQa.loadBookingDayTaskQaRule(client, {
        ruleId: run.rule_id, bookingId: run.booking_id, businessContext: run.business_context, now
    }) : null;
    if (trustedQa && (!qa || !isDeepStrictEqual(qa.rule, run.rule_snapshot))) {
        await finishRun(client, run, nowIso, 'skipped', 'missing_booking');
        return 'skipped';
    }
    if (qa) rule = qa.rule;
    if (rule?.state !== 'enabled') {
        await finishRun(client, run, nowIso, 'skipped', 'rule_paused');
        return 'skipped';
    }
    const booking = await loadRuleBooking(client, {
        bookingId: run.booking_id, businessContext: run.business_context, excludeQa: !qa, lockForTaskRun: true
    });
    const decision = decideBookingTask(run.rule_snapshot, booking, now);
    if (booking && decision.availableAt) {
        await client.query(
            `UPDATE booking_day_task_runs
             SET booking_date = $2, booking_time = $3, planned_at = $4, event_starts_at = $5, deadline_at = $6
             WHERE id = $1`,
            [run.id, booking.date, booking.time, decision.availableAt, decision.eventStartsAt, decision.dueAt]
        );
    }
    if (decision.outcome === 'waiting') {
        await client.query(
            "UPDATE booking_day_task_runs SET status = 'scheduled', reason = NULL, executed_at = NULL, next_attempt_at = NULL WHERE id = $1",
            [run.id]
        );
        return 'rescheduled';
    }
    if (decision.outcome !== 'ready') {
        await finishRun(client, run, nowIso, 'skipped', decision.reason);
        return 'skipped';
    }
    const snapshot = run.rule_snapshot;
    const actor = await loadRuleActor(client, run);
    if (!actor) {
        await finishRun(client, run, nowIso, 'skipped', 'rule_actor_unavailable');
        return 'skipped';
    }
    const [owner] = await getAssignableTaskOwners([snapshot.assignment.userId], {
        pool: client, businessContext: run.business_context, actor
    });
    if (!owner) {
        await finishRun(client, run, nowIso, 'skipped', 'no_assignable_owner');
        return 'skipped';
    }
    // Save the task and its journal result in one transaction. The row lock
    // and occurrence uniqueness still hold after that task is completed.
    const task = await createTask({
        title: snapshot.taskTitle,
        date: booking.date,
        deadline: decision.dueAt,
        task_mode: 'work',
        category: 'booking',
        type: 'auto',
        businessContext: run.business_context,
        owner_user_id: owner.id,
        source_type: 'booking',
        source_id: booking.id,
        source_module: SOURCE_MODULE,
        created_by: 'rule_engine',
        control_meta: {
            bookingRule: {
                ruleId: run.rule_id, ruleName: snapshot.name, runId: run.id, operation: BOOKING_DAY_OPERATION,
                plannedAt: decision.availableAt, outcome: decision.reason
            },
            ...(qa ? { trustedQaBookingTask: { runId: qa.run.run_id, ruleId: snapshot.id } } : {})
        }
    }, { pool: client, afterCommit, skipNotifications: true, skipHermesOutbox: true });
    if (qa) await bookingDayQa.registerBookingDayTaskQaResult(client, qa, booking.id, task);
    await finishRun(client, run, nowIso, 'created', task.duplicateSkipped ? 'existing_task' : decision.reason, task.id);
    return 'created';
}

async function processBookingDayTaskRuns(client, { context, rules, now, afterCommit }) {
    const byId = new Map(rules.map(rule => [rule.id, rule]));
    const nowIso = new Date(now).toISOString();
    const { rows } = await client.query(
        `SELECT run.* FROM booking_day_task_runs run
         LEFT JOIN bookings b ON b.id = run.booking_id AND COALESCE(b.business_context, 'event_genix') = run.business_context
         WHERE run.business_context = $1 AND ((run.status IN ('scheduled', 'retrying')
           AND ((run.planned_at <= $2 AND (run.next_attempt_at IS NULL OR run.next_attempt_at <= $2)
                    -- Without a confirmation the run waits for it until the event starts.
                    AND (b.status = 'confirmed' OR run.event_starts_at <= $2))
                OR b.id IS NULL OR b.status = 'cancelled' OR b.date IS DISTINCT FROM run.booking_date
                OR b.time IS DISTINCT FROM run.booking_time))
           -- Postponed without a confirmation, then confirmed again for another day.
           OR (run.status = 'skipped' AND run.reason = 'booking_not_confirmed' AND b.status = 'confirmed'
                AND (b.date IS DISTINCT FROM run.booking_date OR b.time IS DISTINCT FROM run.booking_time)))
         ORDER BY run.planned_at, run.id LIMIT 40 FOR UPDATE OF run SKIP LOCKED`,
        [context, nowIso]
    );
    const outcomes = {};
    for (const run of rows) {
        await client.query('SAVEPOINT booking_day_task_attempt');
        const callbacks = [];
        let outcome;
        try {
            outcome = await executeRun(client, run, byId.get(run.rule_id), now, callbacks);
            await client.query('RELEASE SAVEPOINT booking_day_task_attempt');
            afterCommit.push(...callbacks);
        } catch (error) {
            await client.query('ROLLBACK TO SAVEPOINT booking_day_task_attempt');
            await client.query('RELEASE SAVEPOINT booking_day_task_attempt');
            const attempts = run.attempts + 1;
            outcome = attempts >= MAX_ATTEMPTS ? 'failed' : 'retrying';
            await client.query(
                `UPDATE booking_day_task_runs
                 SET status = $2, reason = 'task_write_failed', attempts = $3, executed_at = $4, next_attempt_at = $5
                 WHERE id = $1`,
                [run.id, outcome, attempts, nowIso, outcome === 'retrying' ? new Date(now + attempts * 60_000) : null]
            );
            log.warn('Booking day task write needs recovery', { businessContext: context, runId: run.id, attempts, errorCode: error.code || 'unknown' });
        }
        outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    }
    if (rows.length) {
        const delayMs = rows.map(run => run.planned_at == null ? 0 : Math.max(0, now - new Date(run.planned_at).getTime()));
        const metrics = {
            businessContext: context, count: rows.length, outcomes,
            overdue: delayMs.filter(delay => delay >= 60_000).length,
            maxDelayMs: Math.max(...delayMs), retries: rows.filter(run => run.attempts > 0).length
        };
        afterCommit.push(() => log.info('Booking day task runs processed', metrics));
    }
}

async function listBookingDayTaskRuns(db, context, before) {
    const { rows } = await db.query(
        `SELECT id, rule_id, booking_id, rule_snapshot->>'name' AS rule_name, event_received_at, planned_at,
                event_starts_at, deadline_at, status, reason, attempts, executed_at, task_id
         FROM booking_day_task_runs
         WHERE business_context = $1 AND ($2::bigint IS NULL OR id < $2)
         ORDER BY id DESC LIMIT 51`,
        [context, before]
    );
    const runs = rows.slice(0, 50);
    return { runs, nextBefore: rows.length > runs.length ? runs[runs.length - 1].id : null };
}

module.exports = {
    DAY_TASK_EVENTS, enqueueBookingDayTaskRuns, enqueueTrustedQaBookingDayTask, pauseBookingDayTaskRuns,
    processBookingDayTaskRuns, listBookingDayTaskRuns
};
