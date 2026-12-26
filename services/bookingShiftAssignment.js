'use strict';

const shiftConfig = require('../config/shiftTaskOwners');
const { bookingInstant } = require('./bookingTaskRuleDecision');
const { bookingBanquetWaiterName } = require('./banquetSummary');
const { pickShiftTaskOwner, workdayMoments } = require('./shiftTaskOwner');

const LEAD_MS = shiftConfig.ROOM_READY_LEAD_MINUTES * 60_000;
const PREPARATION_OPERATIONS = Object.freeze(['day_of_preparation', 'room_preparation', 'equipment_check']);

/** The room is due before the event; a booking added late is due by its start. */
function preparationDueAt(booking, now) {
    const startsAt = bookingInstant(booking.date, booking.time);
    if (startsAt === null || startsAt <= now) return null;
    return new Date(startsAt - LEAD_MS > now ? startsAt - LEAD_MS : startsAt).toISOString();
}

/**
 * Person, deadline and the marker that lets the sync job tell its own choice from a manual one.
 * Must run inside the transaction that creates or updates the task.
 */
async function assignBookingPreparation(client, { businessContext, booking, operation, preferredOwnerId = null, now = Date.now() }) {
    const startsAt = bookingInstant(booking.date, booking.time);
    const moments = startsAt === null
        ? workdayMoments(booking.date, now)
        : [startsAt - LEAD_MS, startsAt].map(moment => Math.max(moment, now));
    const { owner, reason, professionKey } = await pickShiftTaskOwner(client, {
        transaction: true, businessContext, at: moments, preferredOwnerId, now,
        professions: operation === 'equipment_check'
            ? shiftConfig.DUTY_PROFESSIONS : shiftConfig.ROOM_PREPARATION_PROFESSIONS,
        namedPerson: bookingBanquetWaiterName({ extra_data: booking.kitchen_extra_data }) || bookingBanquetWaiterName(booking)
    });
    return {
        owner,
        dueAt: preparationDueAt(booking, now),
        marker: {
            operation, automaticOwnerId: owner?.id || null, reason, professionKey,
            date: booking.date, time: booking.time || null, room: booking.room || null
        }
    };
}

async function assignBookingCleaning(client, { businessContext, moments, now = Date.now() }) {
    const { owner, reason, professionKey } = await pickShiftTaskOwner(client, {
        transaction: true, businessContext, at: moments, now, professions: shiftConfig.CLEANING_PROFESSIONS
    });
    return { owner, marker: { operation: 'cleaning', automaticOwnerId: owner?.id || null, reason, professionKey } };
}

module.exports = { PREPARATION_OPERATIONS, assignBookingCleaning, assignBookingPreparation };
