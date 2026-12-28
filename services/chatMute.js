'use strict';

const { DEFAULT_BUSINESS_CONTEXT, pushBusinessScopeCondition } = require('./businessContext');
const { SEGMENTS_SQL, addCalendarDays, kyivClock, shiftWindows, timeToMinutes } = require('./dashboardPeople');
const { kyivWallTimeToUtc } = require('./kyivWallTime');

const MORNING = 8 * 60; // «До завтра» ends at 08:00 in Kyiv
const NIGHT_ENDS = 4 * 60; // before it «завтра» is the morning that is coming
const SHIFT_SEARCH_DAYS = 45;
const MUTE_PERIODS = Object.freeze(['hour', 'tomorrow', 'shift']);

/** Silent now: `muted` has no end, `muted_until` ends by itself. */
const mutedSql = (member) => `(COALESCE(${member}.muted, false) OR COALESCE(${member}.muted_until > NOW(), false))`;

/** The planned start of the person's next shift, or null: no shift in the schedule or no single staff card. */
async function nextShiftStart(db, userId, now = new Date()) {
    const cards = await db.query(`SELECT profile.staff_id FROM employee_profiles profile
        JOIN staff card ON card.id = profile.staff_id AND card.is_active IS TRUE
        WHERE profile.user_id = $1 AND profile.is_active IS TRUE`, [userId]);
    if (cards.rows.length !== 1) return null;
    const { today } = kyivClock(now);
    const params = [cards.rows[0].staff_id, today, addCalendarDays(today, SHIFT_SEARCH_DAYS)];
    const scope = pushBusinessScopeCondition(params, DEFAULT_BUSINESS_CONTEXT, 'ss');
    const { rows } = await db.query(`
        SELECT ss.date::text AS shift_date, ss.shift_start, ss.shift_end, ${SEGMENTS_SQL('ss')} AS segments
        FROM staff_schedule ss
        WHERE ss.staff_id = $1 AND ss.date::date BETWEEN $2::date AND $3::date
          AND ss.status IN ('working', 'remote') AND ${scope}
        ORDER BY ss.date::date`, params);
    const starts = rows.map((row) => {
        const minutes = shiftWindows(row).map((part) => timeToMinutes(part.start)).filter((value) => value !== null);
        return minutes.length ? kyivWallTimeToUtc(row.shift_date.slice(0, 10), Math.min(...minutes)) : null;
    }).filter((start) => start && start > now);
    return starts.length ? new Date(Math.min(...starts)) : null;
}

/** When each offered silence would end for this person: ISO times, `shift` may be null. */
async function loadMuteTimes(db, userId, now = new Date()) {
    const { today, nowMinutes } = kyivClock(now);
    const morning = nowMinutes < NIGHT_ENDS ? today : addCalendarDays(today, 1);
    const shift = await nextShiftStart(db, userId, now);
    return {
        hour: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
        tomorrow: kyivWallTimeToUtc(morning, MORNING).toISOString(),
        shift: shift ? shift.toISOString() : null
    };
}

module.exports = { MUTE_PERIODS, mutedSql, loadMuteTimes, nextShiftStart };
