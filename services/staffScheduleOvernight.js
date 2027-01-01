'use strict';

const { scheduleableStaffWhere } = require('./staffOperationalFilters');

// Both the range boundary and the task projection use the same segment/legacy fallback.
// prev, prior and seg represent staff_schedule, hr_shifts and hr_shift_segments respectively.
const END = 'COALESCE(seg.planned_end::text, prior.planned_end::text, prev.shift_end)';
const START = 'COALESCE(seg.planned_start::text, prior.planned_start::text, prev.shift_start)';
const OVERNIGHT_CONDITION_SQL = `prev.status IN ('working', 'remote')
    AND COALESCE(seg.start_day_offset, 0) = 0
    AND LEFT(${END}, 5) <> '00:00'
    AND COALESCE(seg.end_day_offset = 1, ${END} < ${START})`;

// Return only end times, never extra shifts, substitution labels or payroll fields.
async function loadScheduleOvernightEnds(db, from) {
    const { rows } = await db.query(
        `SELECT prev.staff_id, MAX(LEFT(${END}, 5)) AS carry_end
         FROM staff_schedule prev
         JOIN staff s ON s.id = prev.staff_id
         LEFT JOIN hr_shifts prior ON prior.staff_id = prev.staff_id AND prior.shift_date = $1::date - 1
         LEFT JOIN hr_shift_segments seg ON seg.hr_shift_id = prior.id
         WHERE prev.date = ($1::date - 1)::text
           AND ${scheduleableStaffWhere('s', { dateExpression: 'prev.date', scheduleVisibleOnly: true })}
           AND ${OVERNIGHT_CONDITION_SQL}
         GROUP BY prev.staff_id`, [from]);
    return Object.fromEntries(rows.map(row => [row.staff_id, row.carry_end]));
}

module.exports = { OVERNIGHT_CONDITION_SQL, loadScheduleOvernightEnds };
