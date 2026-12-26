'use strict';

const { bookingInstant } = require('./bookingTaskRuleDecision');
const { createBookingActionOnce } = require('./bookingTaskOccurrence');
const { buildMachineTaskControlMetaPatch, MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING } = require('./taskAutomationPolicy');
const { getVisibleBookingScope } = require('./bookingVisibility');
const { trustedQaRegisteredBookingExclusionSql } = require('./trustedQaSchedulerGuard');
const { SHIFT_TASK_OWNERS_ENABLED } = require('../config/shiftTaskOwners');
const { assignBookingCleaning } = require('./bookingShiftAssignment');
const { namesActiveUser, shiftOwnerFields } = require('./shiftTaskOwner');

const SLA_MINUTES = 15;
const SLA_MS = SLA_MINUTES * 60_000;
const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short' });

function bookingEnd(booking) {
    const starts = bookingInstant(booking.date, booking.time);
    const duration = Number(booking.duration ?? 120);
    if (starts === null || duration < 0 || !Number.isFinite(duration)) return null;
    return starts + duration * 60_000;
}

async function loadCleaningRoomScope(query, booking, { businessContext, actor, excludeQa = false }) {
    const params = [businessContext, booking.banquet_group_id, booking.room_resource_id];
    const visibility = actor ? getVisibleBookingScope(actor, params, 'b').sql : '';
    const { rows } = await query.query(
        `SELECT b.id, b.date, b.time, b.duration, b.status
         FROM banquet_group_bookings member
         JOIN bookings b ON b.id = member.booking_id
         WHERE member.business_context = $1 AND member.group_id = $2
           AND COALESCE(b.business_context, 'event_genix') = $1 AND b.room_resource_id = $3
           ${visibility} ${excludeQa ? `AND ${trustedQaRegisteredBookingExclusionSql('b')}` : ''}`,
        params
    );
    const ends = rows.filter(member => member.status === 'confirmed').map(bookingEnd);
    return {
        bookingIds: rows.map(member => member.id),
        endsAt: ends.length && ends.every(Number.isFinite) ? Math.max(...ends) : null
    };
}

function cleaningDeadline(booking) {
    const endsAt = booking.cleaningRoom ? booking.cleaningRoom.endsAt : bookingEnd(booking);
    return endsAt === null ? null : new Date(endsAt + SLA_MS).toISOString();
}

function cleaningTaskMatchesBookingSql(task, booking) {
    const action = `${task}.control_meta->'bookingAction'`;
    return `${task}.source_type = 'booking'
        AND ${task}.business_context = COALESCE(${booking}.business_context, 'event_genix')
        AND ${action}->>'operation' = 'cleaning'
        AND ((COALESCE(${action}->>'objectType', '') <> 'banquet_group_room' AND ${task}.source_id = ${booking}.id)
             OR (${action}->>'objectType' = 'banquet_group_room'
                 AND ${action}->>'roomResourceId' = ${booking}.room_resource_id
                 AND EXISTS (SELECT 1 FROM banquet_group_bookings room_member
                             WHERE room_member.business_context = ${task}.business_context
                               AND room_member.booking_id = ${booking}.id
                               AND room_member.group_id = ${action}->>'objectId')))`;
}

function ensureBookingCleaningTask(pool, { bookingId, businessContext, fields, now = Date.now() }, createTask) {
    return createBookingActionOnce(pool, {
        operation: 'cleaning', businessContext, bookingId,
        defer: (_client, current) => {
            const deadline = cleaningDeadline(current);
            return current.status !== 'confirmed' || current.banquet_group_status === 'cancelled'
                || !current.room || !deadline || now < Date.parse(deadline) - SLA_MS;
        },
        fields: async (current, client) => {
            const deadline = cleaningDeadline(current);
            const metadata = fields.control_meta || buildMachineTaskControlMetaPatch('event_rule_engine', {
                ruleCode: 'booking_cleaning_auto', lifecycleAutoArchivePolicy: MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING
            });
            // Cancelling one booking cannot cancel cleanup for other members in this room.
            const controlMeta = current.cleaningRoom
                ? { ...metadata, machineLifecycle: { ...metadata.machineLifecycle, autoArchivePolicy: null } } : metadata;
            const task = { ...fields, date: kyivDay.format(new Date(deadline)), deadline, sla_minutes: SLA_MINUTES, control_meta: controlMeta };
            if (!SHIFT_TASK_OWNERS_ENABLED || await namesActiveUser(client, fields.assigned_to)) return task;
            const endsAt = Date.parse(deadline) - SLA_MS;
            const { owner, marker } = await assignBookingCleaning(client, {
                // The last minute of the event covers a shift that ends together with it.
                businessContext, moments: [endsAt, endsAt - 60_000], now
            });
            return { ...task, ...shiftOwnerFields(owner), control_meta: { ...controlMeta, shiftAssignment: marker } };
        }
    }, createTask);
}

module.exports = { cleaningTaskMatchesBookingSql, ensureBookingCleaningTask, loadCleaningRoomScope };
