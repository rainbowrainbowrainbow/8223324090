'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const EVENT = 'booking.created';

/**
 * A preliminary booking is not announced when it is saved, so everything that waits for `booking.created` starts at
 * its first confirmation. Call it inside the transaction that confirms the booking, while its row is locked.
 * One booking is announced once in its life: created confirmed or confirmed later, un-confirmed and confirmed again.
 *
 * The payload carries no money and nothing about the customer. `announced_by` tells the team chat that the
 * confirmation has its own message.
 */
async function announceFirstConfirmation(client, before, after, { banquetParentId = null } = {}) {
    if (before?.status !== 'preliminary' || after?.status !== 'confirmed' || after.linked_to || after.skip_notification) return false;
    // Creation routes and the relay clean-up differ in keys and lifetime, so look for the booking itself.
    const { rows } = await client.query(
        `SELECT EXISTS (SELECT 1 FROM outbox_events WHERE aggregate_type = 'booking' AND aggregate_id = $1 AND event_type = $2)
             OR EXISTS (SELECT 1 FROM event_queue WHERE event_type = $2 AND payload->>'booking_id' = $1)
             OR EXISTS (SELECT 1 FROM event_dead_letter WHERE event_type = $2 AND payload->>'booking_id' = $1) AS announced`,
        [after.id, EVENT]
    );
    if (rows[0].announced) return false;
    await require('./eventBus').publishInTransaction(client, EVENT, {
        booking_id: after.id, business_context: after.business_context || DEFAULT_BUSINESS_CONTEXT,
        date: after.date, time: after.time, room: after.room,
        program_code: after.program_code, program_name: after.program_name,
        status: after.status, kids_count: after.kids_count, created_by: after.created_by,
        announced_by: 'confirmation', ...(banquetParentId && { banquet_parent_id: banquetParentId })
    }, 'booking', after.id, `booking_created_${after.id}`);
    return true;
}

module.exports = { announceFirstConfirmation };
