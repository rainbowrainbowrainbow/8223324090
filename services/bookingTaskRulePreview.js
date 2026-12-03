'use strict';

const { decideBookingTask } = require('./bookingTaskRuleDecision');
const { getVisibleBookingScope } = require('./bookingVisibility');
const { getAssignableTaskOwners } = require('./taskExecution');
const { bookingBanquetWaiterName } = require('./banquetSummary');
const { trustedQaRegisteredBookingExclusionSql } = require('./trustedQaSchedulerGuard');

const localWorkTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

async function loadRuleBooking(query, { bookingId, businessContext, actor, excludeQa = false, lockForTaskRun = false }) {
    const params = [bookingId, businessContext];
    const visibility = actor ? getVisibleBookingScope(actor, params, 'b').sql : '';
    const { rows } = await query.query(
        `SELECT b.id, COALESCE(b.business_context, 'event_genix') AS business_context, b.kids_count,
                b.date, b.time, b.duration, b.status, b.confirmed_at, b.program_id, b.program_name, b.label, b.linked_to,
                b.created_at AT TIME ZONE current_setting('TimeZone') AS created_at,
                b.category, b.room, b.room_resource_id,
                b.pinata_mode, b.pinata_filler, b.pinata_number, b.pinata_filler_number,
                b.banquet_tables, b.banquet_guests, b.notes, b.extra_data,
                bg.id AS banquet_group_id, bg.status AS banquet_group_status,
                bg.primary_booking_id AS banquet_primary_booking_id,
                LEFT(bg.guest_arrival_time::text, 5) AS guest_arrival_time,
                COALESCE(kitchen.banquet_tables, b.banquet_tables) AS group_tables,
                COALESCE(kitchen.banquet_guests, b.banquet_guests) AS group_guests,
                kitchen.extra_data AS kitchen_extra_data
         FROM bookings b
         LEFT JOIN banquet_group_bookings member ON member.booking_id = b.id AND member.business_context = $2
         LEFT JOIN banquet_groups bg ON bg.id = member.group_id AND bg.business_context = $2
         LEFT JOIN LATERAL (
             SELECT k.banquet_tables, k.banquet_guests, k.extra_data
             FROM banquet_group_bookings kitchen_member
             JOIN bookings k ON k.id = kitchen_member.booking_id
             WHERE kitchen_member.group_id = bg.id AND kitchen_member.role = 'kitchen'
               AND kitchen_member.business_context = $2
               AND COALESCE(k.business_context, 'event_genix') = $2
               AND k.status <> 'cancelled'
             ORDER BY kitchen_member.sort_order, kitchen_member.id LIMIT 1
         ) kitchen ON true
         WHERE b.id = $1 AND COALESCE(b.business_context, 'event_genix') = $2 ${visibility}
           ${excludeQa ? `AND ${trustedQaRegisteredBookingExclusionSql('b')}` : ''}
           ${lockForTaskRun ? 'FOR SHARE OF b' : ''}`,
        params
    );
    return rows[0] || null;
}

async function loadCanonicalRuleBooking(query, operation, options) {
    const booking = await loadRuleBooking(query, options);
    if (operation === 'cleaning' && ['active', 'closed'].includes(booking?.banquet_group_status) && booking.room_resource_id) {
        const { loadCleaningRoomScope } = require('./bookingCleaningTask');
        return { ...booking, cleaningRoom: await loadCleaningRoomScope(query, booking, options) };
    }
    const primaryId = booking?.banquet_primary_booking_id;
    if (operation !== 'banquet_tables' || !primaryId || primaryId === booking.id) return booking;
    return loadRuleBooking(query, { ...options, bookingId: primaryId });
}

async function searchRuleBookings(query, { businessContext, actor, search }) {
    const params = [businessContext, search, search.replace(/[\\%_]/g, '\\$&')];
    const visibility = getVisibleBookingScope(actor, params, 'b').sql;
    const { rows } = await query.query(
        `SELECT b.id, b.label, b.program_name, b.date, b.time
         FROM bookings b
         WHERE COALESCE(b.business_context, 'event_genix') = $1 ${visibility}
           AND (b.id = $2 OR ((b.date BETWEEN (CURRENT_DATE - 7)::text AND (CURRENT_DATE + 60)::text)
             AND (b.label ILIKE '%' || $3 || '%' OR b.program_name ILIKE '%' || $3 || '%'
                 OR b.date = $2)))
         ORDER BY (b.id = $2) DESC, b.date, b.time, b.id LIMIT 20`, params
    );
    return rows;
}

async function scheduledOwnerIds(query, professionKey, dueAt) {
    const [day, time] = localWorkTime.format(new Date(dueAt)).split(' ');
    const { rows } = await query.query(
        `SELECT DISTINCT ep.user_id AS id
         FROM staff_schedule ss
         JOIN staff s ON s.id = ss.staff_id AND s.is_active IS DISTINCT FROM FALSE
         JOIN employee_profiles ep ON ep.staff_id = ss.staff_id AND ep.is_active IS TRUE
         LEFT JOIN hr_shifts hs ON hs.staff_id = ss.staff_id AND hs.shift_date = ss.date::date
         WHERE ss.date BETWEEN (($1::date - 1)::text) AND $1::text
           AND ss.status = 'working' AND ep.user_id IS NOT NULL
           AND (
               EXISTS (
                   SELECT 1 FROM hr_shift_segments segment
                   WHERE segment.hr_shift_id = hs.id
                     AND segment.cancelled_at IS NULL
                     AND hs.shift_date + segment.planned_start + COALESCE(segment.start_day_offset, 0) * INTERVAL '1 day' <= $1::date + $2::time
                     AND $1::date + $2::time < hs.shift_date + segment.planned_end
                         + COALESCE(segment.end_day_offset, (segment.planned_end < segment.planned_start)::int) * INTERVAL '1 day'
                     AND (segment.profession_key = $3 OR EXISTS (
                         SELECT 1 FROM hr_shift_segment_roles role
                         WHERE role.segment_id = segment.id AND role.profession_key = $3
                     ))
               )
               OR (
                   NOT EXISTS (SELECT 1 FROM hr_shift_segments segment WHERE segment.hr_shift_id = hs.id)
                   AND ss.profession_key = $3
                   AND ss.date::date + NULLIF(ss.shift_start, '')::time <= $1::date + $2::time
                   AND $1::date + $2::time < ss.date::date + NULLIF(ss.shift_end, '')::time
                       + (NULLIF(ss.shift_end, '')::time < NULLIF(ss.shift_start, '')::time)::int * INTERVAL '1 day'
               )
           )`,
        [day, time, professionKey]
    );
    return rows.map(row => Number(row.id));
}

async function resolveRuleOwner(query, rule, booking, decision, actor) {
    if (!(decision.dueAt || decision.eventStartsAt) || decision.outcome === 'expired') return { owner: null, reason: null };
    const assignment = rule.assignment;
    const ids = assignment.mode === 'person'
        ? [assignment.userId]
        : await scheduledOwnerIds(query, assignment.professionKey, decision.dueAt);
    const owners = await getAssignableTaskOwners(ids, { pool: query, businessContext: rule.businessContext, actor });
    if (rule.operation === 'banquet_tables' && assignment.mode === 'shift' && owners.length > 1) {
        const named = bookingBanquetWaiterName({ extra_data: booking.kitchen_extra_data }) || bookingBanquetWaiterName(booking);
        if (named) {
            const canonicalName = name => String(name || '').trim().toLocaleLowerCase('uk');
            const matching = owners.filter(owner => [owner.name, owner.username].some(value => canonicalName(value) === canonicalName(named)));
            if (matching.length === 1) return { owner: matching[0], reason: null };
        }
    }
    if (owners.length === 1) return { owner: owners[0], reason: null };
    const reason = owners.length > 1 ? 'multiple_shift_candidates' : 'no_assignable_owner';
    if (assignment.fallbackUserId) {
        const [fallback] = await getAssignableTaskOwners([assignment.fallbackUserId], {
            pool: query, businessContext: rule.businessContext, actor
        });
        if (fallback) return { owner: fallback, reason };
    }
    return { owner: null, reason };
}

async function evaluateRuleBooking(query, rule, booking, { actor, now, includeWaitingOwner = true } = {}) {
    const operationalBooking = booking && rule.operation === 'banquet_tables'
        ? { ...booking, banquet_tables: booking.group_tables ?? booking.banquet_tables }
        : booking;
    const decision = decideBookingTask(rule, operationalBooking, now);
    if (decision.outcome === 'waiting' && !includeWaitingOwner) {
        return { ...decision, assignment: { owner: null, reason: null } };
    }
    return { ...decision, assignment: await resolveRuleOwner(query, rule, operationalBooking, decision, actor) };
}

module.exports = { loadRuleBooking, loadCanonicalRuleBooking, evaluateRuleBooking, searchRuleBookings };
