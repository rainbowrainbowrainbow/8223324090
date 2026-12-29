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

/** Starts of a day's work, in minutes: every part of a split day, but not a change of role with no gap. */
function workStarts(row) {
    const parts = shiftWindows(row).map((part) => {
        const start = timeToMinutes(part.start);
        const end = timeToMinutes(part.end);
        return { start, end: end <= start ? end + 24 * 60 : end };
    }).filter((part) => part.start !== null).sort((a, b) => a.start - b.start);
    let busyUntil = -1;
    return parts.filter((part) => {
        const fresh = part.start > busyUntil;
        busyUntil = Math.max(busyUntil, part.end);
        return fresh;
    }).map((part) => part.start);
}

/** The planned start of the person's next work, or null: none in the schedule or no single staff card. */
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
    const starts = rows.flatMap((row) => workStarts(row).map((minutes) => kyivWallTimeToUtc(row.shift_date.slice(0, 10), minutes)))
        .filter((start) => start && start > now);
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
