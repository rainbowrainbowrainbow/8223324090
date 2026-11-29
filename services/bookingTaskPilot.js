'use strict';

async function readBookingTaskPilot(query, businessContext) {
    const { rows } = await query.query('SELECT value FROM settings WHERE key = $1', [`booking_task_pilot:${businessContext}`]);
    if (!rows.length) return null;
    const pilot = JSON.parse(rows[0].value);
    if (!Array.isArray(pilot?.ruleIds) || !pilot.ruleIds.length
        || !Array.isArray(pilot.bookingIds) || !Array.isArray(pilot.groupIds)
        || !['enabled', 'paused', 'legacy'].includes(pilot.state)
        || !Number.isFinite(Date.parse(pilot.startsAt)) || !Number.isFinite(Date.parse(pilot.endsAt))
        || Date.parse(pilot.endsAt) <= Date.parse(pilot.startsAt)) {
        throw new Error('Invalid stored booking task pilot');
    }
    const tableGroupIds = [];
    if (pilot.bookingIds.length) {
        const { rows: groups } = await query.query(
            `SELECT DISTINCT member.group_id
             FROM banquet_group_bookings member
             JOIN banquet_groups banquet ON banquet.id = member.group_id AND banquet.business_context = $1
             JOIN bookings b ON b.id = member.booking_id AND COALESCE(b.business_context, 'event_genix') = $1
             WHERE member.business_context = $1 AND member.booking_id = ANY($2::text[])
               AND banquet.status <> 'cancelled'
             ORDER BY member.group_id`,
            [businessContext, pilot.bookingIds]
        );
        tableGroupIds.push(...groups.map(row => row.group_id));
    }
    return { ...pilot, tableGroupIds };
}

function pilotContainsBooking(pilot, rule, booking) {
    const groupId = booking.banquet_group_id;
    return pilot.bookingIds.includes(booking.id) || Boolean(groupId && (
        pilot.groupIds.includes(groupId) || (rule.operation === 'banquet_tables' && pilot.tableGroupIds.includes(groupId))
    ));
}

function pilotAllowsBookingTask(pilot, rule, booking, now = Date.now()) {
    if (!pilot?.ruleIds.includes(rule.id)) return rule.requiresScopedPilot !== true;
    return pilot.state === 'enabled' && now >= Date.parse(pilot.startsAt) && now < Date.parse(pilot.endsAt)
        && pilotContainsBooking(pilot, rule, booking);
}

function pilotHoldsLegacy(pilot, rule, booking, now = Date.now()) {
    return Boolean(pilot?.ruleIds.includes(rule.id) && pilotContainsBooking(pilot, rule, booking)
        && now >= Date.parse(pilot.startsAt) && pilot.state !== 'legacy'
        && (pilot.state === 'paused' || now >= Date.parse(pilot.endsAt)));
}

module.exports = { readBookingTaskPilot, pilotContainsBooking, pilotAllowsBookingTask, pilotHoldsLegacy };
