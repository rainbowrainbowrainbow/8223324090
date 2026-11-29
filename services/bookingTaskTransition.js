'use strict';

const { loadCanonicalRuleBooking } = require('./bookingTaskRulePreview');
const {
    bookingActionIdentity, classifyBookingActionCandidates, listBookingActionTasks, lockBookingTaskBusiness
} = require('./bookingTaskOccurrence');
const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');
const { OPERATIONS } = require('./bookingTaskRuleDecision');

function transitionError(status, code) {
    return Object.assign(new Error(code), { status, code });
}

function validateSelection(input) {
    return input && Number.isSafeInteger(input.id) && input.id > 0
        && Number.isSafeInteger(input.version) && input.version > 0
        && (input.ownerUserId === null || (Number.isSafeInteger(input.ownerUserId) && input.ownerUserId > 0))
        && typeof input.status === 'string';
}

async function reviewBookingActionLink(pool, { businessContext, operation, bookingId, keep, merge = [], actor }) {
    if (!OPERATIONS.includes(operation) || typeof bookingId !== 'string' || !bookingId || bookingId.length > 50
        || !validateSelection(keep) || !Array.isArray(merge) || merge.length > 10
        || !merge.every(validateSelection) || new Set([keep.id, ...merge.map(task => task.id)]).size !== merge.length + 1) {
        throw transitionError(400, 'BOOKING_TASK_LINK_INVALID');
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockBookingTaskBusiness(client, businessContext);
        const booking = await loadCanonicalRuleBooking(client, operation, { businessContext, bookingId, actor });
        if (!booking) throw transitionError(404, 'BOOKING_TASK_RULE_BOOKING_NOT_FOUND');
        const rows = await listBookingActionTasks(client, { businessContext, booking, operation, actor });
        const { open, unresolved } = classifyBookingActionCandidates(rows, operation);
        const candidates = new Map([...open, ...unresolved].map(task => [task.id, task]));
        const checked = [keep, ...merge].map(selection => {
            const row = candidates.get(selection.id);
            if (!row || row.version !== selection.version || row.status !== selection.status
                || (row.owner_user_id || null) !== selection.ownerUserId) throw transitionError(409, 'BOOKING_TASK_LINK_CHANGED');
            return row;
        });
        if (merge.length && candidates.size !== checked.length) throw transitionError(409, 'BOOKING_TASK_LINK_CHANGED');
        const identity = bookingActionIdentity(operation, booking);
        const retained = checked[0];
        const newValue = { bookingAction: identity };
        const link = await client.query(
            `UPDATE tasks SET control_meta = COALESCE(control_meta, '{}'::jsonb) || $3::jsonb,
                version = version + 1, updated_at = NOW()
             WHERE id = $1 AND version = $2 AND archived_at IS NULL AND status = $4
               AND owner_user_id IS NOT DISTINCT FROM $5
             RETURNING id`, [retained.id, retained.version, JSON.stringify(newValue), retained.status, retained.owner_user_id]
        );
        if (!link.rows.length) throw transitionError(409, 'BOOKING_TASK_LINK_CHANGED');
        await logTaskActionEvent({
            taskId: retained.id, actor, actionType: TASK_ACTION_TYPES.BOOKING_ACTION_LINKED, sourceSurface: 'booking_task_rules',
            newValue
        }, { pool: client });
        for (const task of checked.slice(1)) {
            const result = await client.query(
                `UPDATE tasks SET status = 'archived', workflow_state = 'archived', archive_reason = 'booking_rule_merged',
                    duplicate_of_task_id = $3, archived_at = NOW(), version = version + 1, updated_at = NOW()
                 WHERE id = $1 AND version = $2 AND archived_at IS NULL AND status = $4
                   AND owner_user_id IS NOT DISTINCT FROM $5
                 RETURNING id`, [task.id, task.version, retained.id, task.status, task.owner_user_id]
            );
            if (!result.rows.length) throw transitionError(409, 'BOOKING_TASK_LINK_CHANGED');
            await logTaskActionEvent({
                taskId: task.id, actor, actionType: TASK_ACTION_TYPES.STATUS_CHANGED, sourceSurface: 'booking_task_rules',
                oldValue: { status: task.status },
                newValue: { status: 'archived', archiveReason: 'booking_rule_merged', duplicateOfTaskId: retained.id }
            }, { pool: client });
        }
        await client.query('COMMIT');
        return { taskId: retained.id, mergedIds: checked.slice(1).map(task => task.id) };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { reviewBookingActionLink };
