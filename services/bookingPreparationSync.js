'use strict';

const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const shiftConfig = require('../config/shiftTaskOwners');
const { bookingInstant } = require('./bookingTaskRuleDecision');
const { loadRuleBooking } = require('./bookingTaskRulePreview');
const { listBookingActionTasks, lockBookingTaskBusiness, taskBookingOperation } = require('./bookingTaskOccurrence');
const { isTerminalOrArchived, taskOutcomeOwnerChangeSql } = require('./taskAutomationPolicy');
const { PREPARATION_OPERATIONS, assignBookingCleaning, assignBookingPreparation } = require('./bookingShiftAssignment');
const { shiftOwnerFields } = require('./shiftTaskOwner');

const log = createLogger('BookingPreparationSync');
const ACTOR = 'rule_engine';
const SOURCE_SURFACE = 'booking_preparation_sync';
const CANCELLED = 'booking_preparation_cancelled';
const MOVED = 'booking_preparation_moved';
const RESTORABLE_REASONS = [CANCELLED, MOVED];
const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short' });

async function logStatus(client, task, oldStatus, newStatus, archiveReason) {
    const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');
    await logTaskActionEvent({
        taskId: task.id, actionType: TASK_ACTION_TYPES.STATUS_CHANGED, actor: { name: ACTOR }, sourceSurface: SOURCE_SURFACE,
        oldValue: { status: oldStatus }, newValue: { status: newStatus, archiveReason }
    }, { pool: client });
}

async function archivePreparation(client, task, reason) {
    await client.query(
        `UPDATE tasks SET status = 'archived', workflow_state = 'archived', archived_at = NOW(), archive_reason = $2,
                updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1`, [task.id, reason]
    );
    await logStatus(client, task, task.status, 'archived', reason);
}

async function restorePreparation(client, task) {
    await client.query(
        `UPDATE tasks SET status = 'todo', workflow_state = 'todo', archived_at = NULL, archive_reason = NULL,
                outcome = NULL, excuse_requested_at = NULL, excuse_decision = NULL, excuse_decided_at = NULL,
                updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1`, [task.id]
    );
    await logStatus(client, task, 'archived', 'todo', null);
}

/** Rule text is not stored, so only the old room and time inside the task text are replaced. */
function refreshText(text, previous, booking) {
    return [['room', booking.room], ['time', booking.time]].reduce((value, [key, next]) => {
        const old = previous[key];
        return value && old && next && old !== next && old.length > 2 ? value.split(old).join(next) : value;
    }, text);
}

async function updateTask(client, task, { owner, ownerId, title, description, dueAt, marker }, afterCommit) {
    const ownerChanged = (task.owner_user_id || null) !== ownerId;
    const label = shiftOwnerFields(owner).owner || null;
    const { rows: [updated] } = await client.query(
        `UPDATE tasks SET title = $2, description = $3,
                deadline = COALESCE($4::timestamptz AT TIME ZONE 'UTC', deadline),
                owner_user_id = $5,
                owner = CASE WHEN $6::boolean THEN $7 ELSE owner END,
                assigned_to = CASE WHEN $6::boolean THEN $7 ELSE assigned_to END,
                ${taskOutcomeOwnerChangeSql('$5')},
                control_meta = COALESCE(control_meta, '{}'::jsonb) || $8::jsonb,
                updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1 RETURNING *`,
        [task.id, title, description, dueAt, ownerId, ownerChanged, label, JSON.stringify({ shiftAssignment: marker })]
    );
    if (!ownerChanged) return;
    const { logTaskAction } = require('./taskEngine');
    await logTaskAction(task.id, 'owner_changed', String(task.owner_user_id || ''), String(ownerId || ''), ACTOR, { pool: client });
    if (!ownerId) return;
    afterCommit.push(() => {
        const { emitTaskAssignedToOwner } = require('./taskNotifications');
        emitTaskAssignedToOwner(updated, { username: ACTOR }, { assignmentEvent: 'reassigned', source: SOURCE_SURFACE });
    });
}

async function syncCleaning(client, task, context, now, afterCommit) {
    if (task.archived_at || task.owner_user_id) return;
    const { owner, marker } = await assignBookingCleaning(client, { businessContext: context, moments: [now], now });
    if (!owner) return;
    await updateTask(client, task, {
        owner, ownerId: owner.id, title: task.title, description: task.description, dueAt: null, marker
    }, afterCommit);
}

async function syncPreparation(client, task, context, now, afterCommit) {
    const previous = task.control_meta.shiftAssignment;
    const booking = await loadRuleBooking(client, { bookingId: task.source_id, businessContext: context });
    const cancelled = !booking || booking.status === 'cancelled' || booking.banquet_group_status === 'cancelled';
    const ending = cancelled ? CANCELLED : booking.date !== previous.date ? MOVED : null;
    if (ending) {
        if (!task.archived_at) await archivePreparation(client, task, ending);
        return;
    }
    const startsAt = bookingInstant(booking.date, booking.time);
    // After the start the task stays with the person who had to do it.
    if (booking.date !== kyivDay.format(now) || (startsAt !== null && startsAt <= now)) return;
    if (task.archived_at) {
        const related = await listBookingActionTasks(client, { businessContext: context, booking, operation: previous.operation });
        const covered = related.some(other => !isTerminalOrArchived(other) && other.id !== task.id
            && PREPARATION_OPERATIONS.includes(taskBookingOperation(other)));
        if (covered) return;
        await restorePreparation(client, task);
    }

    const rescheduled = (booking.time || null) !== previous.time;
    const automatic = (task.owner_user_id || null) === previous.automaticOwnerId;
    const started = task.status === 'in_progress' && !task.archived_at;
    const { owner, dueAt, marker } = await assignBookingPreparation(client, {
        businessContext: context, booking, operation: previous.operation, preferredOwnerId: task.owner_user_id, now
    });
    // A failed or empty lookup keeps the person who already has the task.
    const replaceOwner = automatic && !started && owner && owner.id !== task.owner_user_id;
    const next = {
        owner: replaceOwner ? owner : null,
        ownerId: replaceOwner ? owner.id : task.owner_user_id || null,
        title: refreshText(task.title, previous, booking),
        description: refreshText(task.description, previous, booking),
        dueAt: rescheduled ? dueAt : null,
        marker: replaceOwner ? marker
            : { ...marker, automaticOwnerId: previous.automaticOwnerId, reason: previous.reason, professionKey: previous.professionKey }
    };
    if (!replaceOwner && !rescheduled && next.title === task.title && next.description === task.description
        && next.marker.room === previous.room) return;
    await updateTask(client, task, next, afterCommit);
}

async function syncTask(db, { id, business_context: context }, now) {
    const client = await db.connect();
    const afterCommit = [];
    try {
        await client.query('BEGIN');
        await lockBookingTaskBusiness(client, context);
        const { rows: [task] } = await client.query(
            `SELECT * FROM tasks
             WHERE id = $1 AND status NOT IN ('done', 'cancelled')
               AND (archived_at IS NULL OR archive_reason = ANY($2::text[])) FOR UPDATE`, [id, RESTORABLE_REASONS]
        );
        if (task) {
            const sync = task.control_meta.shiftAssignment.operation === 'cleaning' ? syncCleaning : syncPreparation;
            await sync(client, task, context, now, afterCommit);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const callback of afterCommit) callback();
}

/** Keeps today's preparation and cleaning tasks in line with the booking and the shift. */
async function checkBookingPreparationTasks({ db = pool, now = Date.now() } = {}) {
    if (!shiftConfig.SHIFT_TASK_OWNERS_ENABLED) return;
    const { rows } = await db.query(
        `SELECT id, business_context FROM tasks
         WHERE source_type = 'booking' AND date = ANY($1::text[])
           AND control_meta #>> '{shiftAssignment,operation}' = ANY($2::text[])
           AND ((archived_at IS NULL AND status NOT IN ('done', 'cancelled', 'archived')) OR archive_reason = ANY($3::text[]))
         ORDER BY id`,
        // Yesterday stays in scope for cleaning after an event that ends past midnight.
        [[kyivDay.format(now - 86_400_000), kyivDay.format(now)], [...PREPARATION_OPERATIONS, 'cleaning'], RESTORABLE_REASONS]
    );
    for (const row of rows) {
        try {
            await syncTask(db, row, now);
        } catch (error) {
            log.error(`Task ${row.id} was not synchronized: ${error.message}`);
        }
    }
}

module.exports = { checkBookingPreparationTasks };
