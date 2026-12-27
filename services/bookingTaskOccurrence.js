'use strict';

const { isTerminalOrArchived } = require('./taskAutomationPolicy');
const { taskControlMeta } = require('./taskDetailContract');
const { findBookingPinataArtwork } = require('./bookingPinataCatalog');
const { canViewTask } = require('./taskPolicy');

const BOOKING_ACTIONS = new Set(['pinata_print', 'banquet_tables', 'tshirt_sizes', 'tshirt_order', 'room_preparation', 'equipment_check', 'day_of_preparation', 'cleaning']);
const REVIEWABLE_REASONS = new Set(['booking_rule_no_longer_applies', 'booking_rule_cancelled',
    'booking_rule_expired', 'booking_rule_missed', 'booking_rule_confirmation_unknown',
    'booking_rule_late_confirmation', 'booking_rule_merged']);
const TITLE_HINTS = {
    pinata_print: /(?=.*пін[ь’']?ят)(?=.*друк)/iu,
    banquet_tables: /(?=.*ст[іо]л)(?=.*(?:сервірув|накри|підготув|підготов))/iu,
    tshirt_order: /замов(?:ити|лення).{0,50}футболок/iu,
    tshirt_sizes: /(?=.*футболок)(?=.*розмір)/iu,
    cleaning: /прибира/iu
};

function bookingActionIdentity(operation, booking = {}) {
    if (!BOOKING_ACTIONS.has(operation) || !booking?.id) return null;
    if (operation === 'cleaning' && booking.cleaningRoom) {
        return { operation, objectType: 'banquet_group_room', objectId: String(booking.banquet_group_id),
            roomResourceId: booking.room_resource_id };
    }
    const group = operation === 'banquet_tables' && booking.banquet_group_id;
    return { operation, objectType: group ? 'banquet_group' : 'booking', objectId: String(group || booking.id) };
}

function bookingActionKey(identity) {
    const parts = [identity.operation, identity.objectType, identity.objectId];
    if (identity.roomResourceId) parts.push(identity.roomResourceId);
    return JSON.stringify(parts);
}

function isBookingAction(operation) {
    return BOOKING_ACTIONS.has(operation);
}

function bookingActionHint(title) {
    return Object.keys(TITLE_HINTS).find(operation => TITLE_HINTS[operation].test(title || '')) || null;
}

function taskBookingOperation(task) {
    const meta = taskControlMeta(task);
    return meta.bookingAction?.operation || (task.source_module === 'booking_task_rules' ? meta.bookingRule?.operation : null);
}

function taskBookingIdentity(task) {
    const meta = taskControlMeta(task);
    if (meta.bookingAction) return meta.bookingAction;
    const rule = task.source_module === 'booking_task_rules' && meta.bookingRule;
    if (!rule?.occurrenceId || !isBookingAction(rule.operation)) return null;
    return {
        operation: rule.operation,
        objectType: rule.operation === 'banquet_tables' && rule.occurrenceId !== task.source_id ? 'banquet_group' : 'booking',
        objectId: rule.occurrenceId
    };
}

function classifyBookingActionCandidates(tasks, operation) {
    const sameAction = tasks.filter(task => taskBookingOperation(task) === operation);
    const open = sameAction.filter(task => !isTerminalOrArchived(task));
    const final = sameAction.find(task => isTerminalOrArchived(task) && !REVIEWABLE_REASONS.has(task.archive_reason));
    const unresolved = tasks.filter(task => !taskBookingOperation(task) && !isTerminalOrArchived(task)
        && TITLE_HINTS[operation]?.test(task.title || ''));
    return { open, final: final || null, unresolved };
}

async function listBookingActionTasks(query, { businessContext, booking, operation, actor }) {
    const identity = bookingActionIdentity(operation, booking);
    if (!identity) return [];
    const groupId = identity.objectType === 'banquet_group' ? identity.objectId : null;
    const cleaningRoomGroupId = identity.objectType === 'banquet_group_room' ? identity.objectId : null;
    const { rows } = await query.query(
        `SELECT t.*, t.deadline AT TIME ZONE 'UTC' AS deadline, t.completed_at AT TIME ZONE 'UTC' AS completed_at
         FROM tasks t
         WHERE t.business_context = $1 AND t.source_type = 'booking'
           AND COALESCE(t.visibility, 'team') = 'team' AND COALESCE(t.task_mode, 'work') = 'work'
           AND ((t.source_id = ANY($2::text[])
                 AND COALESCE(t.control_meta #>> '{bookingAction,objectType}', '') <> 'banquet_group_room')
             OR ($4::text IS NOT NULL AND t.control_meta #>> '{bookingAction,objectType}' = 'banquet_group_room'
                 AND t.control_meta #>> '{bookingAction,objectId}' = $4
                 AND t.control_meta #>> '{bookingAction,roomResourceId}' = $5)
             OR ($3::text IS NOT NULL AND (
               t.control_meta #>> '{bookingAction,objectId}' = $3
               OR t.control_meta #>> '{bookingRule,occurrenceId}' = $3
               OR EXISTS (
                   SELECT 1 FROM banquet_group_bookings member
                   WHERE member.business_context = $1 AND member.group_id = $3 AND member.booking_id = t.source_id
               )
           )))
         ORDER BY t.id DESC`,
        [businessContext, cleaningRoomGroupId ? booking.cleaningRoom.bookingIds : [String(booking.id)],
            groupId, cleaningRoomGroupId, identity.roomResourceId || null]
    );
    return actor ? rows.filter(task => canViewTask(actor, task)) : rows;
}

function describeBookingActionTask(task) {
    const meta = taskControlMeta(task);
    return {
        id: task.id,
        status: task.status,
        title: task.title,
        version: task.version,
        ownerUserId: task.owner_user_id || null,
        ownerLabel: task.owner || task.assigned_to || null,
        deadline: task.deadline || null,
        source: task.source_module || meta.automationProvenance?.source || (task.created_by_user_id ? 'manual' : 'unclassified')
    };
}

async function describeBookingRulePlan(query, rule, booking, decision, actor) {
    const identity = bookingActionIdentity(rule.operation, booking);
    const tasks = await listBookingActionTasks(query, { businessContext: rule.businessContext, booking, operation: rule.operation, actor });
    const { open, final, unresolved } = classifyBookingActionCandidates(tasks, rule.operation);
    const candidates = [...open, ...unresolved, ...(final ? [final] : [])].map(describeBookingActionTask);
    const existing = open.length === 1 && !unresolved.length ? open[0] : final;
    let disposition = decision.outcome === 'ready' ? 'create' : decision.outcome;
    if (open.length > 1 || unresolved.length) disposition = 'review';
    else if (existing) disposition = final && existing === final ? 'already_recorded' : 'keep_existing';

    const artworkUrl = rule.operation === 'pinata_print' ? await findBookingPinataArtwork(query, booking) : null;
    const delivery = existing && (await query.query(
        `SELECT status, reason FROM telegram_crm_delivery_outbox
         WHERE task_id = $1 AND owner_user_id = $2 AND event_kind = 'assignment' AND assignment_role = 'primary'
         ORDER BY id DESC LIMIT 1`, [existing.id, existing.owner_user_id]
    )).rows[0];
    return {
        identity, disposition, candidates, artworkUrl,
        bookingId: booking.id,
        existing: existing ? describeBookingActionTask(existing) : null,
        delivery: delivery || null
    };
}

async function lockBookingTaskBusiness(query, context) {
    await query.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking_task_rules:${context}`]);
}

async function createBookingActionOnce(pool, { operation, businessContext, bookingId, fields, defer }, createTask) {
    const client = await pool.connect();
    const afterCommit = [];
    let result;
    try {
        await client.query('BEGIN');
        await lockBookingTaskBusiness(client, businessContext);
        // This loader also depends on task execution. Keep the dependency
        // local so task contracts can use the occurrence helpers.
        const { loadCanonicalRuleBooking } = require('./bookingTaskRulePreview');
        const booking = await loadCanonicalRuleBooking(client, operation, { businessContext, bookingId, excludeQa: true });
        if (!booking) {
            result = { disposition: 'booking_not_found' };
        } else if (defer && await defer(client, booking)) {
            result = { disposition: 'managed' };
        } else {
            const candidates = await listBookingActionTasks(client, { businessContext, booking, operation });
            const { open, final, unresolved } = classifyBookingActionCandidates(candidates, operation);
            if (open.length > 1 || unresolved.length) result = { disposition: 'review' };
            else if (open.length || final) result = { disposition: 'existing', task: open[0] || final };
            else {
                const payload = typeof fields === 'function' ? await fields(booking, client) : fields;
                const task = await createTask({
                    ...payload, businessContext, source_type: 'booking', source_id: booking.id,
                    control_meta: { ...payload.control_meta, bookingAction: bookingActionIdentity(operation, booking) }
                }, { pool: client, afterCommit });
                result = { disposition: task.duplicateSkipped ? 'existing' : 'created', task };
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
    return result;
}

module.exports = {
    bookingActionHint,
    bookingActionIdentity,
    bookingActionKey,
    classifyBookingActionCandidates,
    createBookingActionOnce,
    describeBookingRulePlan,
    isBookingAction,
    listBookingActionTasks,
    lockBookingTaskBusiness,
    taskBookingIdentity,
    taskBookingOperation
};
