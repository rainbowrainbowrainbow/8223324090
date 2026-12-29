'use strict';

/**
 * Personal card «Твоя зміна»: until when, own events and own tasks. Sent once per shift, when the person has marked
 * the arrival or, without a mark, at the planned start. The schedule and the time records are only read.
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { addCalendarDays, kyivClock, SEGMENTS_SQL, scheduleHref, shiftWindows, timeToMinutes } = require('../dashboardPeople');
const { buildTaskCoAssigneeMatch, buildTaskOwnerMatch } = require('../taskPolicy');
const { taskKpiActiveWorkSql, taskKpiCanonicalOverdueSql, taskKpiWorkloadDateSql } = require('../taskPerformancePolicy');
const { taskUrl } = require('../../js/task-links');
const { canReadParkChatBooking } = require('../parkChatAccess');
const { canOpenEventCard } = require('./access');
const { loadEventBooking } = require('./eventData');
const { bookingUrl, eventFields } = require('./eventBrief');

const RULE = 'chat_personal_shift_start';
const DAY = 1440;
// After a pause of the server a late «твоя зміна почалась» helps nobody.
const SEND_WINDOW_MINUTES = 60;
const MAX_TASKS = 5;
const MAX_EVENTS = 10;

const loadShifts = async (db, staffIds, dates) => (await db.query(
    `SELECT ss.staff_id, LEFT(ss.date, 10) AS shift_date, ss.shift_start, ss.shift_end, ${SEGMENTS_SQL('ss')} AS segments,
            record.clock_in, record.clock_out
       FROM staff_schedule ss JOIN staff s ON s.id = ss.staff_id AND s.is_active IS TRUE
       LEFT JOIN hr_time_records record ON record.staff_id = ss.staff_id AND record.record_date::text = LEFT(ss.date, 10)
        AND record.business_context = $3
      WHERE ss.staff_id = ANY($1::int[]) AND LEFT(ss.date, 10) = ANY($2::text[]) AND ss.status IN ('working', 'remote')
        AND COALESCE(ss.business_context, $3) = $3 ORDER BY ss.id`, [staffIds, dates, DEFAULT_BUSINESS_CONTEXT])).rows;

/** Minutes of `day` counted from midnight of `shiftDate`, so a night shift goes on after 24:00. */
const minutesFrom = (shiftDate, day, minutes) => minutes + Math.round((Date.parse(day) - Date.parse(shiftDate)) / 86_400_000) * DAY;

/** { start, end } of a shift in minutes from midnight of its date, or null when the schedule has no hours. */
function shiftSpan(row) {
    const windows = shiftWindows(row).map(window => {
        const start = timeToMinutes(window.start);
        const end = timeToMinutes(window.end);
        return { start, end: end !== null && start !== null && end <= start ? end + DAY : end, endText: window.end, startText: window.start };
    }).filter(window => window.start !== null && window.end !== null);
    if (!windows.length) return null;
    const first = windows.reduce((a, b) => (b.start < a.start ? b : a));
    const last = windows.reduce((a, b) => (b.end > a.end ? b : a));
    return { start: first.start, end: last.end, startText: first.startText, endText: last.endText };
}

/** Is this the hour to send the card? The arrival counts when it is earlier than the plan. */
function isStarting(row, now) {
    const span = shiftSpan(row);
    if (!span || row.clock_out) return false;
    const { today, nowMinutes } = kyivClock(now);
    const current = minutesFrom(row.shift_date, today, nowMinutes);
    let start = span.start;
    if (row.clock_in) {
        const arrival = kyivClock(new Date(row.clock_in));
        start = Math.min(start, minutesFrom(row.shift_date, arrival.today, arrival.nowMinutes));
    }
    return current >= start && current - start < SEND_WINDOW_MINUTES && current < span.end;
}

async function collect(client, { participants, add, now = new Date() }) {
    const userByStaff = new Map();
    for (const [id, user] of participants) if (user.staffIds.length === 1) userByStaff.set(user.staffIds[0], id);
    if (!userByStaff.size) return;
    const { today } = kyivClock(now);
    for (const row of await loadShifts(client, [...userByStaff.keys()], [today, addCalendarDays(today, -1)])) {
        if (isStarting(row, now)) await add(row.shift_date, [userByStaff.get(row.staff_id)]);
    }
}

/** Events of the day this person is written into: as a host, as the manager of the lead or as the author of the booking. */
async function loadOwnEvents(db, user, staffId, date) {
    const { rows } = await db.query(
        `SELECT DISTINCT COALESCE(NULLIF(b.linked_to, ''), b.id) AS id FROM bookings b
          WHERE LEFT(b.date, 10) = $1 AND b.business_context = $2 AND COALESCE(b.status, 'confirmed') NOT IN ('cancelled', 'preliminary')
            AND (b.line_id = $3 OR b.second_animator = $3 OR b.created_by = $4
                OR EXISTS (SELECT 1 FROM leads l WHERE l.booking_id = b.id AND l.assigned_to = $5))`,
        [date, DEFAULT_BUSINESS_CONTEXT, String(staffId), user.username, user.id]);
    const events = [];
    for (const { id } of rows) {
        const booking = await loadEventBooking(db, id);
        if (!booking || ['cancelled', 'preliminary'].includes(booking.status) || !await canOpenEventCard(db, user, booking)) continue;
        const { date: _date, ...fields } = await eventFields(db, user, booking);
        events.push({ ...fields, sort: String(booking.time), ...(await canReadParkChatBooking(db, user, id) ? { url: bookingUrl(booking) } : {}) });
    }
    return events.sort((a, b) => a.sort.localeCompare(b.sort)).map(({ sort, ...event }) => event);
}

/** Own open tasks for this day and the overdue ones. */
async function loadOwnTasks(db, user, date) {
    const params = [date, DEFAULT_BUSINESS_CONTEXT];
    const own = `(${buildTaskOwnerMatch(user, params, 't')} OR ${buildTaskCoAssigneeMatch(user, params, 't')})`;
    const { rows } = await db.query(
        `SELECT t.id, t.title, ${taskKpiCanonicalOverdueSql('t')} AS overdue, COUNT(*) OVER()::int AS total FROM tasks t
          WHERE ${own} AND ${taskKpiActiveWorkSql('t')} AND COALESCE(t.business_context, $2) = $2
            AND NOT (t.snoozed_until IS NOT NULL AND t.snoozed_until > NOW())
            AND (${taskKpiWorkloadDateSql('t')} <= $1::date OR ${taskKpiCanonicalOverdueSql('t')})
          ORDER BY overdue DESC, ${taskKpiWorkloadDateSql('t')}, t.id LIMIT ${MAX_TASKS}`, params);
    return {
        total: rows[0]?.total || 0,
        items: rows.map(row => ({ title: row.title, overdue: row.overdue === true, url: taskUrl(row.id, { businessContext: DEFAULT_BUSINESS_CONTEXT }) }))
    };
}

async function view(db, user, card) {
    const { rows } = await db.query(
        `SELECT ep.staff_id FROM employee_profiles ep JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
          WHERE ep.user_id = $1 AND ep.is_active IS TRUE`, [user.id]);
    const date = card.subject_key;
    const shift = rows.length === 1 ? (await loadShifts(db, [rows[0].staff_id], [date]))[0] : null;
    const span = shift && shiftSpan(shift);
    if (!span) return { state: 'changed' };
    const { today, nowMinutes } = kyivClock();
    if (shift.clock_out || minutesFrom(date, today, nowMinutes) >= span.end) return { state: 'past', from: span.startText, until: span.endText };
    const events = await loadOwnEvents(db, user, rows[0].staff_id, date);
    return {
        state: 'open', from: span.startText, until: span.endText, scheduleUrl: scheduleHref(date, rows[0].staff_id),
        events: events.slice(0, MAX_EVENTS), eventsTotal: events.length, tasks: await loadOwnTasks(db, user, date), tasksUrl: taskUrl(null)
    };
}

module.exports = {
    text: 'Твоя зміна почалась', rule: RULE,
    // Switched off and on again, the rule must not bring back the shift of this morning.
    isCurrent: async (_db, card) => Date.now() - new Date(card.created_at).getTime() < SEND_WINDOW_MINUTES * 60_000,
    collect, isStarting, shiftSpan, view
};
