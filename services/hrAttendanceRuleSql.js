'use strict';

// SQL form of the one «не вийшов» rule (js/hr-attendance-rule.js) for readers that aggregate in
// PostgreSQL (HR KPI, employee profile month). Keep both forms in step: the integration suite
// compares them on the same fixtures.
const { NO_SHOW_GRACE_MINUTES, EXCUSED_STATUSES, MARKED_ABSENT_STATUSES } = require('../js/hr-attendance-rule');

const KYIV_NOW_SQL = "(NOW() AT TIME ZONE 'Europe/Kyiv')";
const CANCELLED_ARRIVAL_STATUS = 'arrival_cancelled';

function sqlList(values) {
    return values.map(value => `'${String(value).replace(/'/g, "''")}'`).join(', ');
}

/**
 * Rows (staff_id, day) that count as «не вийшов» in [fromExpr, toExpr] (inclusive dates):
 * - a shift with no arrival and no excused status whose planned start + 5 min has passed in Kyiv
 *   (a shift without a start time: once its day is over), or
 * - an explicitly recorded `absent` / `no_show` day without an arrival.
 * nowExpr is a Kyiv local timestamp (default: now).
 */
function notArrivedDaysSql({ fromExpr, toExpr, staffFilter = '', nowExpr = KYIV_NOW_SQL } = {}) {
    if (!fromExpr || !toExpr) throw new TypeError('notArrivedDaysSql requires fromExpr and toExpr');
    const nowMinute = `date_trunc('minute', ${nowExpr})`;
    const shiftStaffFilter = staffFilter ? `AND ${staffFilter.replace(/\{staff\}/g, 'hs.staff_id')}` : '';
    const recordStaffFilter = staffFilter ? `AND ${staffFilter.replace(/\{staff\}/g, 'tr.staff_id')}` : '';
    return `
        SELECT hs.staff_id, hs.shift_date AS day
        FROM hr_shifts hs
        LEFT JOIN hr_time_records tr ON tr.staff_id = hs.staff_id AND tr.record_date = hs.shift_date
            AND tr.status IS DISTINCT FROM '${CANCELLED_ARRIVAL_STATUS}'
        WHERE hs.shift_date BETWEEN ${fromExpr} AND ${toExpr}
          ${shiftStaffFilter}
          AND tr.clock_in IS NULL
          AND LOWER(COALESCE(tr.status, '')) NOT IN (${sqlList(EXCUSED_STATUSES)})
          AND (
              LOWER(COALESCE(tr.status, '')) IN (${sqlList(MARKED_ABSENT_STATUSES)})
              OR CASE WHEN hs.planned_start IS NULL
                  THEN ${nowMinute} >= (hs.shift_date + 1)::timestamp
                  ELSE ${nowMinute} > hs.shift_date + hs.planned_start::time + INTERVAL '${NO_SHOW_GRACE_MINUTES} minutes'
              END
          )
        UNION
        SELECT tr.staff_id, tr.record_date AS day
        FROM hr_time_records tr
        WHERE tr.record_date BETWEEN ${fromExpr} AND ${toExpr}
          ${recordStaffFilter}
          AND tr.clock_in IS NULL
          AND LOWER(COALESCE(tr.status, '')) IN (${sqlList(MARKED_ABSENT_STATUSES)})`;
}

module.exports = { notArrivedDaysSql, KYIV_NOW_SQL };
