'use strict';

const { BOOKING_DAY_OPERATION } = require('./bookingTaskRuleDecision');
const { DISPOSABLE_QA_TRUSTED_SOURCE, disposableQaMarkerFrom } = require('./disposableQa');
const { isQaLeaseCandidate } = require('./qaCreatorLease');

const RULE_ENTITY = 'booking_day_task_rule';
const TASK_ENTITY = 'booking_day_task';
const RULE_PREFIX = 'qa:';
const RUN_ID = /^booking-task-qa-[a-f0-9]{16}$/;
const CONTEXT = 'event_genix';
const DEFAULT_CREATE_TIME = '09:00';
const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ENTITY_LIMIT = 3;

function qaMarker(runId) {
    return `${runId}:booking-day-task`;
}

function isBookingDayTaskQa(run) {
    return run?.source === DISPOSABLE_QA_TRUSTED_SOURCE && run.business_context === CONTEXT
        && RUN_ID.test(run.run_id) && run.test_customer_marker === qaMarker(run.run_id)
        && run.max_entity_count === ENTITY_LIMIT;
}

function qaRuleId(runId) {
    return RULE_PREFIX + runId;
}

function requireQa(condition, message) {
    if (condition) return;
    const { TrustedQaRunError } = require('./trustedQaRuns');
    throw new TrustedQaRunError(message, 'BOOKING_DAY_TASK_QA_SCOPE_MISMATCH', {}, 409);
}

function resolveCreateTime(binding) {
    return Object.hasOwn(binding, 'createTime') ? binding.createTime : DEFAULT_CREATE_TIME;
}

function validateBinding(binding) {
    if (!binding || typeof binding !== 'object') return false;
    const createTime = resolveCreateTime(binding);
    return Number.isSafeInteger(binding.assigneeUserId) && binding.assigneeUserId > 0
        && typeof createTime === 'string' && CLOCK_TIME.test(createTime)
        && typeof binding.bookingTime === 'string' && CLOCK_TIME.test(binding.bookingTime)
        && binding.bookingTime > createTime
        && Number.isSafeInteger(binding.duration) && binding.duration > 0 && binding.duration <= 120;
}

async function checkQaAccounts(client, creatorId, assigneeId) {
    if (!Number.isSafeInteger(creatorId) || creatorId <= 0 || creatorId === assigneeId) return false;
    const { rows } = await client.query(
        'SELECT id, username, name FROM users WHERE id = ANY($1::int[]) AND is_active IS TRUE',
        [[creatorId, assigneeId]]
    );
    const assignee = rows.find(user => user.id === assigneeId);
    return rows.length === 2 && Boolean(assignee && isQaLeaseCandidate(assignee));
}

async function registerBookingDayTaskQaRule(client, run, binding) {
    requireQa(isBookingDayTaskQa(run) && validateBinding(binding)
        && run.required_user_id === run.operator_user_id && run.required_customer_id
        && run.required_room_resource_id && run.required_line_id && run.required_product_id
        && Array.isArray(run.allowed_endpoints) && run.allowed_endpoints.length === 1
        && run.allowed_endpoints[0] === 'POST /api/bookings'
        && await checkQaAccounts(client, run.required_user_id, binding.assigneeUserId),
    'A booking-day QA rule requires the exact run, booking endpoint and two authorized test accounts');
    const { registerQaEntity } = require('./trustedQaRuns');
    return registerQaEntity(client, { trusted: true, run }, RULE_ENTITY, qaRuleId(run.run_id), binding);
}

async function loadBookingDayTaskQaRule(client, { ruleId, bookingId, businessContext, now }) {
    const runId = ruleId.slice(RULE_PREFIX.length);
    if (businessContext !== CONTEXT || !RUN_ID.test(runId)) return null;
    // Cleanup holds the run lock before touching the journal. Fail the worker's
    // current attempt promptly if cleanup acquired it after the journal claim.
    const { rows: [run] } = await client.query(
        `SELECT r.*, r.allowed_date::text AS fixture_date, binding.payload AS rule_binding,
                b.date AS booking_date, b.time AS booking_time, b.duration AS booking_duration,
                b.extra_data AS booking_extra_data, b.skip_notification, b.price, b.customer_id,
                b.linked_to, b.line_id, b.room_resource_id, b.program_id
         FROM trusted_qa_runs r
         JOIN trusted_qa_run_entities binding ON binding.run_id = r.id AND binding.entity_type = $4
            AND binding.entity_id = $5 AND binding.cleanup_state = 'active'
         JOIN trusted_qa_run_entities owned ON owned.run_id = r.id AND owned.entity_type = 'booking'
            AND owned.entity_id = $2 AND owned.cleanup_state = 'active'
         JOIN bookings b ON b.id = owned.entity_id AND COALESCE(b.business_context, 'event_genix') = $3
         WHERE r.run_id = $1 AND r.business_context = $3 AND r.state = 'active' AND r.expires_at > $6
            AND r.token_use_count = 1
            AND (SELECT COUNT(*) FROM trusted_qa_run_entities e WHERE e.run_id = r.id) = 2
         FOR UPDATE OF r NOWAIT FOR SHARE OF b NOWAIT`,
        [runId, bookingId, businessContext, RULE_ENTITY, ruleId, new Date(now).toISOString()]
    );
    if (!isBookingDayTaskQa(run) || !validateBinding(run.rule_binding)) return null;
    const binding = run.rule_binding;
    const marker = disposableQaMarkerFrom(run.booking_extra_data);
    if (marker.source !== run.source || marker.runId !== run.run_id
        || marker.testCustomerMarker !== run.test_customer_marker || marker.cleanupExpected !== true
        || run.skip_notification !== true || Number(run.price) !== 0 || run.linked_to
        || run.booking_date !== run.fixture_date || run.booking_time !== binding.bookingTime
        || run.booking_duration !== binding.duration || String(run.customer_id) !== String(run.required_customer_id)
        || run.line_id !== run.required_line_id || run.room_resource_id !== run.required_room_resource_id
        || run.program_id !== run.required_product_id || run.required_user_id !== run.operator_user_id
        || !await checkQaAccounts(client, run.required_user_id, binding.assigneeUserId)) return null;

    const createTime = resolveCreateTime(binding);
    const rule = {
        id: ruleId, operation: BOOKING_DAY_OPERATION, state: 'enabled', businessContext,
        name: `Тестове правило о ${createTime}`, taskTitle: 'Підготувати реквізит · QA',
        createTime, deadlineMode: 'event_start', assignment: { mode: 'person', userId: binding.assigneeUserId },
        updatedByUserId: run.required_user_id
    };
    return { run, rule };
}

async function registerBookingDayTaskQaResult(client, qa, bookingId, task) {
    const { registerQaEntity } = require('./trustedQaRuns');
    requireQa(!task.duplicateSkipped, 'The QA run cannot claim an existing task');
    return registerQaEntity(client, { trusted: true, run: qa.run }, TASK_ENTITY, task.id, {
        bookingId, ruleId: qa.rule.id, assigneeUserId: qa.rule.assignment.userId
    });
}

async function prepareBookingDayTaskQaCleanup(client, { run, entities }) {
    const [binding] = entities.filter(row => row.entity_type === RULE_ENTITY);
    const bookings = entities.filter(row => row.entity_type === 'booking');
    const tasks = entities.filter(row => row.entity_type === TASK_ENTITY);
    const ruleId = qaRuleId(run.run_id);
    requireQa(entities.length === 1 + bookings.length + tasks.length
        && binding?.entity_id === ruleId && validateBinding(binding.payload)
        && bookings.length <= 1 && tasks.length <= 1 && tasks.length <= bookings.length,
    'Booking-day QA cleanup requires the exact rule, booking and task manifest');
    const bookingId = bookings[0]?.entity_id;
    const { rows: journal } = await client.query(
        'SELECT * FROM booking_day_task_runs WHERE rule_id = $1 ORDER BY id FOR UPDATE', [ruleId]
    );
    requireQa(journal.length === bookings.length && journal.every(row =>
        row.business_context === run.business_context && row.booking_id === bookingId
        && row.rule_snapshot.assignment?.userId === binding.payload.assigneeUserId
        && (row.status === 'created' ? String(row.task_id) === tasks[0]?.entity_id : !row.task_id && !tasks.length)),
    'Booking-day QA journal ownership changed');
    if (tasks.length) {
        const [task] = tasks;
        requireQa(task.payload.bookingId === bookingId && task.payload.ruleId === ruleId
            && task.payload.assigneeUserId === binding.payload.assigneeUserId,
        'Booking-day QA task manifest changed');
        const result = await client.query(
            `UPDATE tasks SET status = 'archived', workflow_state = 'archived', archive_reason = 'trusted_qa_run_closed',
                    archived_at = COALESCE(archived_at, NOW()), updated_at = NOW(), version = COALESCE(version, 1) + 1
             WHERE id::text = $1 AND business_context = $2 AND source_module = 'booking_day_task_rules'
               AND source_type = 'booking' AND source_id = $3 AND owner_user_id = $4
               AND control_meta->'trustedQaBookingTask' = $5::jsonb
               AND NOT EXISTS (SELECT 1 FROM telegram_crm_delivery_outbox delivery WHERE delivery.task_id = tasks.id)
             RETURNING id`,
            [task.entity_id, run.business_context, bookingId, binding.payload.assigneeUserId,
                JSON.stringify({ runId: run.run_id, ruleId })]
        );
        requireQa(result.rowCount === 1, 'Booking-day QA task ownership or delivery state changed');
    }
    if (journal.length) {
        await client.query(
            `UPDATE booking_day_task_runs SET status = 'skipped', reason = 'qa_run_closed',
                    executed_at = NOW(), next_attempt_at = NULL
             WHERE id = $1 AND status IN ('scheduled', 'retrying')`, [journal[0].id]
        );
    }
}

module.exports = {
    RULE_ENTITY, TASK_ENTITY, RULE_PREFIX, RUN_ID, CONTEXT, ENTITY_LIMIT, resolveCreateTime,
    qaMarker, qaRuleId, isBookingDayTaskQa, validateBinding, checkQaAccounts, requireQa,
    registerBookingDayTaskQaRule, loadBookingDayTaskQaRule, registerBookingDayTaskQaResult,
    prepareBookingDayTaskQaCleanup
};
