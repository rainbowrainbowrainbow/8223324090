'use strict';

// Read side of «Кінець дня: незакриті зміни» (S-1): shifts with an arrival and no departure
// whose planned end has passed. The write («Закрити за планом») is services/hrAttendanceBulkClose.js.
const { classifyAttendance, kyivNow, timeToMinutes, STATES } = require('../js/hr-attendance-rule');
const { CANCELLED_ARRIVAL_STATUS } = require('./hrAttendance');

const DEFAULT_UNCLOSED_DAYS = 14;
const MAX_UNCLOSED_DAYS = 62;

function normalizeUnclosedDays(value) {
    if (value === undefined || value === null || value === '') return DEFAULT_UNCLOSED_DAYS;
    const days = Number(value);
    if (!Number.isInteger(days) || days < 1 || days > MAX_UNCLOSED_DAYS) return null;
    return days;
}

function dateText(value) {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value || '').slice(0, 10);
}

function shiftDate(date, deltaDays) {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + deltaDays);
    return day.toISOString().slice(0, 10);
}

// Proposed exit for «Закрити за планом»: the planned end on the shift day, or the next day for a
// night shift (end at/before start). null when the plan has no end time.
function proposedClockOut(date, plannedStart, plannedEnd) {
    const end = timeToMinutes(plannedEnd);
    if (end === null) return null;
    const start = timeToMinutes(plannedStart);
    const nextDay = start !== null && end <= start;
    return { date: nextDay ? shiftDate(date, 1) : date, time: String(plannedEnd).slice(0, 5) };
}

function summarizeUnclosedRows(rows = [], now) {
    const current = kyivNow(now);
    const today = current.date;
    const yesterday = shiftDate(today, -1);
    const result = [];
    for (const row of rows) {
        const date = dateText(row.record_date ?? row.date);
        const plannedStart = row.shift_start ?? row.planned_start ?? null;
        const plannedEnd = row.shift_end ?? row.planned_end ?? null;
        const classified = classifyAttendance({
            date, plannedStart, plannedEnd, scheduled: true,
            record: { status: row.status, clock_in: row.clock_in, clock_out: row.clock_out },
            now: current
        });
        if (classified?.state !== STATES.UNCLOSED) continue;
        result.push({
            record_id: row.id ?? row.record_id ?? null,
            staff_id: Number(row.staff_id),
            staff_name: row.staff_name || '',
            date,
            planned_start: plannedStart,
            planned_end: plannedEnd,
            clock_in: row.clock_in,
            auto_closed: Boolean(row.auto_closed),
            record_version: row.record_version ?? null,
            proposed_clock_out: proposedClockOut(date, plannedStart, plannedEnd),
            state: STATES.UNCLOSED
        });
    }
    result.sort((left, right) => left.date.localeCompare(right.date)
        || String(left.staff_name).localeCompare(String(right.staff_name), 'uk'));
    const todayCount = result.filter(row => row.date === today).length;
    const previousCount = result.filter(row => row.date === yesterday).length;
    return {
        today,
        count: result.length,
        past_count: result.length - todayCount,
        today_count: todayCount,
        today: { count: todayCount },
        previous: { date: yesterday, count: previousCount },
        rows: result
    };
}

async function loadUnclosedShifts(db, { days = DEFAULT_UNCLOSED_DAYS, businessContext = 'event_genix', now } = {}) {
    const current = kyivNow(now);
    const from = shiftDate(current.date, -days);
    const { rows } = await db.query(
        `SELECT tr.id, tr.staff_id, s.name AS staff_name, tr.record_date::text AS record_date,
                tr.clock_in, tr.clock_out, tr.status, COALESCE(tr.auto_closed, FALSE) AS auto_closed,
                tr.planned_start, tr.planned_end, tr.updated_at::text AS record_version,
                LEFT(hs.planned_start::text, 5) AS shift_start, LEFT(hs.planned_end::text, 5) AS shift_end
         FROM hr_time_records tr
         JOIN staff s ON s.id = tr.staff_id
         LEFT JOIN hr_shifts hs ON hs.staff_id = tr.staff_id AND hs.shift_date = tr.record_date
         WHERE tr.record_date BETWEEN $1::date AND $2::date
           AND tr.clock_in IS NOT NULL AND tr.clock_out IS NULL
           AND tr.status IS DISTINCT FROM $3
           AND COALESCE(tr.business_context, 'event_genix') = $4`,
        [from, current.date, CANCELLED_ARRIVAL_STATUS, businessContext]
    );
    return { days, ...summarizeUnclosedRows(rows, current) };
}

module.exports = {
    proposedClockOut,
    shiftDate,
    DEFAULT_UNCLOSED_DAYS,
    MAX_UNCLOSED_DAYS,
    normalizeUnclosedDays,
    summarizeUnclosedRows,
    loadUnclosedShifts
};
