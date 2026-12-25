'use strict';

const { DEFAULT_BUSINESS_CONTEXT, pushBusinessScopeCondition } = require('./businessContext');
const { SEGMENTS_SQL, addCalendarDays, classifyShiftRow, kyivClock } = require('./dashboardPeople');

/**
 * Who of the given chat participants is on shift right now, by the staff schedule.
 * Returns { [userId]: boolean }. Hours and absence reasons stay out on purpose: every chat
 * participant sees the result. People without exactly one active staff card are left out.
 */
async function loadChatShiftStatus(db, participants, now = new Date()) {
    const staffByUser = new Map();
    for (const [userId, user] of participants) {
        if (user.staffIds?.length === 1) staffByUser.set(Number(userId), Number(user.staffIds[0]));
    }
    if (!staffByUser.size) return {};
    const { today, nowMinutes } = kyivClock(now);
    const yesterday = addCalendarDays(today, -1);
    const params = [today, yesterday, [...new Set(staffByUser.values())]];
    const scope = pushBusinessScopeCondition(params, DEFAULT_BUSINESS_CONTEXT, 'ss');
    const { rows } = await db.query(`
        SELECT ss.staff_id, ss.date::text AS shift_date, ss.shift_start, ss.shift_end,
               ${SEGMENTS_SQL('ss')} AS segments
        FROM staff_schedule ss
        JOIN staff s ON s.id = ss.staff_id
        WHERE ss.date::date IN ($1::date, $2::date)
          AND ss.staff_id = ANY($3::int[])
          AND s.is_active = true
          AND ss.status IN ('working', 'remote')
          AND ${scope}
    `, params);
    const working = new Set(rows
        .filter(row => classifyShiftRow(row, { today, yesterday, nowMinutes }).state === 'now')
        .map(row => Number(row.staff_id)));
    return Object.fromEntries([...staffByUser].map(([userId, staffId]) => [userId, working.has(staffId)]));
}

module.exports = { loadChatShiftStatus };
