'use strict';

const {
    bookingWorkingHoursForDate,
    getScheduledAnimatorLines,
    isLineConflictBlockingLine,
    isRoomConflictBlockingRoom,
    timeToMinutes,
    validateTime
} = require('./booking');
const { businessBookingSql } = require('./financeQaReadScope');

const DAY = 24 * 60;
const PARK_CONTEXT = 'event_genix';

const normalize = value => String(value ?? '').trim().toLowerCase();

function weekDates(monday) {
    const [year, month, day] = monday.split('-').map(Number);
    return Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(year, month - 1, day + index)).toISOString().slice(0, 10));
}

// Overlapping bookings occupy a room or a person once, so intervals are merged.
function mergeRanges(ranges) {
    const merged = [];
    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
        const last = merged.at(-1);
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else merged.push({ ...range });
    }
    return merged;
}

function totalMinutes(ranges) {
    return ranges.reduce((sum, range) => sum + range.end - range.start, 0);
}

function overlapMinutes(ranges, windows) {
    let minutes = 0;
    for (const range of mergeRanges(ranges)) {
        for (const window of windows) {
            minutes += Math.max(0, Math.min(range.end, window.end) - Math.max(range.start, window.start));
        }
    }
    return minutes;
}

function bookingRange(booking) {
    const time = String(booking.time || '').slice(0, 5);
    const duration = Number(booking.duration) || 0;
    if (!validateTime(time) || duration <= 0) return null;
    const start = timeToMinutes(time);
    return { start, end: start + duration };
}

function shiftRanges(line) {
    return mergeRanges((line.availabilityWindows || []).map(window => {
        const start = timeToMinutes(window.start);
        const end = timeToMinutes(window.end);
        return { start, end: end <= start ? end + DAY : end };
    }));
}

function loadRow(name, busy, available) {
    return { name, busyMinutes: busy, availableMinutes: available, percent: available ? Math.round(busy / available * 100) : 0 };
}

function byLoad(left, right) {
    return right.busyMinutes / right.availableMinutes - left.busyMinutes / left.availableMinutes
        || left.name.localeCompare(right.name, 'uk');
}

function pushRange(map, key, range) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(range);
}

function summarizeRooms(dates, rooms, bookings) {
    const ids = new Set(rooms.map(room => room.resource_id));
    const idByName = new Map();
    for (const room of rooms) {
        const aliases = Array.isArray(room.metadata?.aliases) ? room.metadata.aliases : [];
        for (const name of [room.name, room.short_name, ...aliases]) {
            if (normalize(name)) idByName.set(normalize(name), room.resource_id);
        }
    }
    const occupied = new Map();
    let unlisted = 0;
    for (const booking of bookings) {
        const range = bookingRange(booking);
        const hasRoomId = Boolean(booking.room_resource_id);
        if (!range || (booking.room ? !isRoomConflictBlockingRoom(booking.room) : !hasRoomId)) continue;
        const roomId = hasRoomId && ids.has(booking.room_resource_id)
            ? booking.room_resource_id
            : idByName.get(normalize(booking.room));
        if (roomId) pushRange(occupied, `${booking.date}|${roomId}`, range);
        else if (!booking.linked_to) unlisted += 1;
    }
    const hours = dates.map(date => {
        const { startMinutes, endMinutes } = bookingWorkingHoursForDate(date);
        return { date, window: { start: startMinutes, end: endMinutes } };
    });
    const available = totalMinutes(hours.map(day => day.window));
    const rows = rooms.map(room => loadRow(
        room.name,
        hours.reduce((sum, { date, window }) => sum + overlapMinutes(occupied.get(`${date}|${room.resource_id}`) || [], [window]), 0),
        available
    ));
    return { rows: rows.sort(byLoad), unlisted };
}

function summarizeAnimators(shifts, bookings) {
    const programs = new Map();
    const programCounts = new Map();
    for (const booking of bookings) {
        const range = bookingRange(booking);
        const lineId = String(booking.line_id || '').trim();
        if (!range || !isLineConflictBlockingLine(lineId) || normalize(lineId).startsWith('room')) continue;
        const key = `${booking.date}|${lineId}`;
        pushRange(programs, key, range);
        programCounts.set(key, (programCounts.get(key) || 0) + 1);
    }
    const people = new Map();
    for (const { date, lines } of shifts) {
        for (const line of lines) {
            const windows = shiftRanges(line);
            if (!windows.length) continue;
            const key = `${date}|${line.id}`;
            const person = people.get(line.id) || { name: line.name, busy: 0, available: 0 };
            person.busy += overlapMinutes(programs.get(key) || [], windows);
            person.available += totalMinutes(windows);
            people.set(line.id, person);
            programCounts.delete(key);
        }
    }
    return {
        rows: [...people.values()].map(person => loadRow(person.name, person.busy, person.available)).sort(byLoad),
        withoutShift: [...programCounts.values()].reduce((sum, count) => sum + count, 0)
    };
}

async function getParkWeekLoad(db, monday) {
    const dates = weekDates(monday);
    const { rows: rooms } = await db.query(
        `SELECT resource_id, name, short_name, metadata
           FROM timeline_resources
          WHERE business_context = $1 AND type = 'room' AND is_active = true
          ORDER BY sort_order, name`,
        [PARK_CONTEXT]
    );
    const { rows: bookings } = await db.query(
        `SELECT b.date, b.time, b.duration, b.room, b.room_resource_id, b.line_id, b.linked_to
           FROM bookings b
          WHERE b.business_context = $1 AND b.date >= $2 AND b.date <= $3
            AND LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) <> 'cancelled'
            AND ${businessBookingSql('b')}`,
        [PARK_CONTEXT, dates[0], dates[6]]
    );
    // One day at a time: the timeline's own roster query, without taking seven pool connections.
    const shifts = [];
    for (const date of dates) shifts.push({ date, lines: await getScheduledAnimatorLines(date, db) });
    return {
        from: dates[0],
        to: dates[6],
        rooms: summarizeRooms(dates, rooms.filter(room => isRoomConflictBlockingRoom(room.name)), bookings),
        animators: summarizeAnimators(shifts, bookings)
    };
}

module.exports = { PARK_CONTEXT, getParkWeekLoad };
