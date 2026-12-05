'use strict';

const { timeToMinutes, loadHrShiftDayPlansForStaffDates, hrShiftPlanUpdatedAt } = require('./hrShiftSegments');
const { addScheduleCalendarDays } = require('./staffScheduleMutations');

function legacyTransferVersion(row) {
    if (!row) return null;
    const values = [row.id, row.staff_id, row.status, row.shift_start, row.shift_end, row.profession_key, row.note];
    return 'legacy:' + require('node:crypto').createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function bounds(segment, dayOffset = 0) {
    const start = timeToMinutes(segment.shiftStart);
    const end = timeToMinutes(segment.shiftEnd);
    if (start === null || end === null) return null;
    const first = dayOffset + (segment.startDayOffset ?? 0);
    const last = dayOffset + (segment.endDayOffset ?? Number(end < start));
    return { start: first * 1440 + start, end: last * 1440 + end };
}

function intervalConflict(requested, days) {
    const intervals = requested.map(segment => bounds(segment));
    for (const day of days) {
        const absent = day.status === 'sick' || day.status === 'vacation';
        const occupied = absent ? [{start: day.offset * 1440, end: (day.offset + 1) * 1440}]
            : day.segments.map(segment => bounds(segment, day.offset));
        for (const [index, busy] of occupied.entries()) {
            if (!busy || !intervals.some(slot => slot && slot.start < busy.end && busy.start < slot.end)) continue;
            const segment = day.segments[index];
            return { date: day.date, status: day.status,
                message: absent ? (day.status === 'sick' ? 'Лікарняний' : 'Відпустка') + ' · ' + day.date
                    : 'Зайнятий час · ' + day.date + ' · ' + segment.shiftStart + '–' + segment.shiftEnd };
        }
    }
    return null;
}

// Include adjacent civil dates even when the displayed schedule has a one-day range.
async function loadReplacementDays(db, staffIds, date) {
    const days = [-1, 0, 1].map(offset => ({offset, date: addScheduleCalendarDays(date, offset)}));
    const pairs = staffIds.flatMap(staffId => days.map(day => ({staffId, date: day.date})));
    const plans = await loadHrShiftDayPlansForStaffDates(db, pairs);
    const mirrors = await db.query(`SELECT id, staff_id, LEFT(date::text, 10) AS work_date, status, shift_start, shift_end, profession_key, note
        FROM staff_schedule WHERE staff_id = ANY($1::int[]) AND date = ANY($2::text[])`,
        [staffIds, days.map(day => day.date)]);
    const entries = new Map(mirrors.rows.map(row => [row.staff_id + ':' + row.work_date, row]));
    return new Map(staffIds.map(id => [Number(id), days.map(day => {
        const key = id + ':' + day.date;
        const row = entries.get(key);
        const plan = plans.get(key)?.plan;
        const legacy = row?.shift_start && row?.shift_end && ['working','remote'].includes(row.status)
            ? [{shiftStart: String(row.shift_start).slice(0,5), shiftEnd: String(row.shift_end).slice(0,5)}] : [];
        return {...day, version:hrShiftPlanUpdatedAt(plans.get(key)?.shift) || legacyTransferVersion(row),
            status: row?.status || plan?.status, segments: plan?.segments || legacy};
    })]));
}

module.exports = { intervalConflict, loadReplacementDays, legacyTransferVersion };
