'use strict';

const { bookingTshirtSizes } = require('./bookingTshirtSizes');
const { classifyBookingActionCandidates, listBookingActionTasks, lockBookingTaskBusiness } = require('./bookingTaskOccurrence');
const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');

function hasConfirmedTshirtSizes(booking) {
    const sizes = bookingTshirtSizes(booking.extra_data ?? booking.extraData);
    if (!sizes.size) return false;
    const kidsCount = Number(booking.kids_count ?? booking.kidsCount ?? 0);
    return !kidsCount || [...sizes.values()].reduce((total, count) => total + count, 0) === kidsCount;
}

async function syncBookingTshirtSizesTask(client, booking, { businessContext, actor }) {
    if (booking.program_id !== 'mk_tshirt' || !hasConfirmedTshirtSizes(booking) || booking.status === 'cancelled') return null;
    await lockBookingTaskBusiness(client, businessContext);
    const tasks = await listBookingActionTasks(client, { businessContext, booking, operation: 'tshirt_sizes' });
    const { open, unresolved } = classifyBookingActionCandidates(tasks, 'tshirt_sizes');
    if (open.length !== 1 || unresolved.length) return null;
    const [task] = open;
    const updated = await client.query(
        `UPDATE tasks SET status = 'done', workflow_state = 'done', completed_at = NOW() AT TIME ZONE 'UTC',
            updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1 AND version IS NOT DISTINCT FROM $2 AND status = $3 AND archived_at IS NULL
         RETURNING id`, [task.id, task.version, task.status]
    );
    if (!updated.rows.length) return null;
    await logTaskActionEvent({
        taskId: task.id, actor, sourceSurface: 'booking_tshirt_sizes', actionType: TASK_ACTION_TYPES.STATUS_CHANGED,
        oldValue: { status: task.status }, newValue: { status: 'done', reason: 'tshirt_sizes_confirmed' }
    }, { pool: client });
    return task.id;
}

module.exports = { hasConfirmedTshirtSizes, syncBookingTshirtSizesTask };
