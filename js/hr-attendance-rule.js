// One definition of «не вийшов» / «очікується» / «не закрито» for every screen
// (HR «Сьогодні», «Звіти», staff schedule grid, Center) and the server read APIs.
// Pure functions, no DOM: loaded in the browser as window.HrAttendanceRule and
// required on the server as a CommonJS module.
(function exposeHrAttendanceRule(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.HrAttendanceRule = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
    const TIME_ZONE = 'Europe/Kyiv';
    const MINUTES_PER_DAY = 24 * 60;
    // A shift counts as «не вийшов» once more than this many minutes passed since its planned start.
    const NO_SHOW_GRACE_MINUTES = 5;
    // Statuses that explain an absence («поважна причина»). `dayoff` is a legacy spelling.
    const EXCUSED_STATUSES = Object.freeze(['sick', 'vacation', 'day_off', 'dayoff', 'excused', 'unpaid']);
    // Explicitly recorded absences (manual mark or the legacy 13:00 scheduler).
    const MARKED_ABSENT_STATUSES = Object.freeze(['absent', 'no_show']);
    const CANCELLED_STATUSES = Object.freeze(['arrival_cancelled', 'cancelled_arrival']);
    // A clock-in at or after the planned end that no manager has confirmed yet (Г26). Not lateness.
    const AFTER_SHIFT_PENDING_STATUSES = Object.freeze(['after_shift']);

    const STATES = Object.freeze({
        PLANNED: 'planned', // the shift day has not come yet
        EXPECTED: 'expected', // today, planned start + grace has not passed yet
        ABSENT: 'absent', // planned start + grace passed, no arrival, no excuse («Не вийшов»)
        EXCUSED: 'excused', // sick / vacation / day off / unpaid leave
        ON_SHIFT: 'on_shift', // arrived, not left, plan end not passed yet
        UNCLOSED: 'unclosed', // arrived, no departure, plan end already passed (or a past day)
        LEFT: 'left', // arrived and left
        AFTER_SHIFT: 'after_shift' // marked after the planned end, waits for a manager
    });

    const LABELS = Object.freeze({
        planned: 'Заплановано',
        expected: 'Очікується',
        absent: 'Не вийшов',
        excused: 'Поважна причина',
        on_shift: 'На зміні',
        unclosed: 'Не закрито',
        left: 'Пішов',
        after_shift: 'Відмічено після зміни'
    });

    let formatter = null;
    function kyivFormatter() {
        if (!formatter) {
            formatter = new Intl.DateTimeFormat('en-CA', {
                timeZone: TIME_ZONE,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23'
            });
        }
        return formatter;
    }

    // Kyiv calendar date and minutes since Kyiv midnight for an instant (default: now).
    function kyivNow(now) {
        if (now && typeof now === 'object' && !(now instanceof Date) && 'date' in now && 'minutes' in now) {
            return { date: String(now.date), minutes: Number(now.minutes) };
        }
        const instant = now === undefined || now === null ? new Date() : new Date(now);
        if (Number.isNaN(instant.getTime())) return null;
        const parts = {};
        for (const part of kyivFormatter().formatToParts(instant)) {
            if (part.type !== 'literal') parts[part.type] = part.value;
        }
        const hour = Number(parts.hour) % 24;
        const minute = Number(parts.minute);
        return {
            date: `${parts.year}-${parts.month}-${parts.day}`,
            minutes: (hour * 60) + minute
        };
    }

    function timeToMinutes(value) {
        if (value === null || value === undefined || value === '') return null;
        const match = String(value).match(/^(\d{1,2}):(\d{2})/);
        if (!match) return null;
        const hours = Number(match[1]);
        const minutes = Number(match[2]);
        if (hours > 24 || minutes > 59 || (hours === 24 && minutes !== 0)) return null;
        return (hours * 60) + minutes;
    }

    function dateText(value) {
        if (!value) return null;
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
        }
        const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
        return match ? match[1] : null;
    }

    function civilDay(value) {
        const text = dateText(value);
        if (!text) return null;
        const [year, month, day] = text.split('-').map(Number);
        return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
    }

    function normalizeStatus(value) {
        return String(value || '').trim().toLowerCase();
    }

    function isExcusedStatus(value) {
        return EXCUSED_STATUSES.includes(normalizeStatus(value));
    }

    function isMarkedAbsentStatus(value) {
        return MARKED_ABSENT_STATUSES.includes(normalizeStatus(value));
    }

    // Minutes passed since Kyiv midnight of `date` (negative for a future date).
    function minutesSinceShiftDay(date, now) {
        const shiftDay = civilDay(date);
        const current = now && typeof now === 'object' && 'date' in now && 'minutes' in now ? now : kyivNow(now);
        const currentDay = current ? civilDay(current.date) : null;
        if (shiftDay === null || currentDay === null) return null;
        return ((currentDay - shiftDay) * MINUTES_PER_DAY) + current.minutes;
    }

    // Planned end in minutes from the shift-day midnight; an end at/before the start is the next day.
    function plannedEndOffset(plannedStart, plannedEnd) {
        const start = timeToMinutes(plannedStart);
        const end = timeToMinutes(plannedEnd);
        if (end === null) return null;
        if (start !== null && end <= start) return end + MINUTES_PER_DAY;
        return end;
    }

    function noShowDueAt(plannedStart) {
        const start = timeToMinutes(plannedStart);
        return start === null ? null : start + NO_SHOW_GRACE_MINUTES;
    }

    /**
     * Classify one staff/day.
     * input: {
     *   date: 'YYYY-MM-DD'          shift/record date (Kyiv calendar day the shift belongs to)
     *   plannedStart, plannedEnd    'HH:MM' (shift plan, else the attendance record's snapshot)
     *   scheduled: boolean           there is a working shift for that day (default: plannedStart present)
     *   scheduleStatus               schedule entry status (vacation, sick, day_off …) if any
     *   record: { status, clock_in, clock_out, checkin_at, checkout_at } | null
     *   now: Date | ISO | { date, minutes }  (default: current Kyiv time)
     * }
     * Returns { state, label, absent_marked, due_at_minutes, minutes_since_start } or null when
     * there is nothing to classify (no shift and no record).
     */
    function classifyAttendance(input = {}) {
        const record = input.record || null;
        const recordStatus = normalizeStatus(record?.status ?? record?.time_status);
        if (record && CANCELLED_STATUSES.includes(recordStatus)) return classifyAttendance({ ...input, record: null });
        const plannedStart = input.plannedStart ?? input.planned_start ?? record?.planned_start ?? null;
        const plannedEnd = input.plannedEnd ?? input.planned_end ?? record?.planned_end ?? null;
        const scheduled = input.scheduled === undefined ? Boolean(plannedStart) : Boolean(input.scheduled);
        const clockIn = record ? (record.clock_in || record.checkin_at || null) : null;
        const clockOut = record ? (record.clock_out || record.checkout_at || null) : null;
        const elapsed = minutesSinceShiftDay(input.date, input.now);
        const start = timeToMinutes(plannedStart);
        const result = (state, extra = {}) => ({
            state,
            label: LABELS[state],
            absent_marked: false,
            due_at_minutes: noShowDueAt(plannedStart),
            minutes_since_start: elapsed !== null && start !== null ? elapsed - start : null,
            ...extra
        });

        if (clockIn) {
            if (AFTER_SHIFT_PENDING_STATUSES.includes(recordStatus)) return result(STATES.AFTER_SHIFT);
            if (clockOut) return result(STATES.LEFT);
            const endOffset = plannedEndOffset(plannedStart, plannedEnd);
            if (elapsed === null) return result(STATES.ON_SHIFT);
            if (endOffset === null) {
                return result(elapsed >= MINUTES_PER_DAY ? STATES.UNCLOSED : STATES.ON_SHIFT);
            }
            return result(elapsed > endOffset ? STATES.UNCLOSED : STATES.ON_SHIFT);
        }
        if (isExcusedStatus(recordStatus) || isExcusedStatus(input.scheduleStatus ?? input.schedule_status)) {
            return result(STATES.EXCUSED);
        }
        if (!scheduled && !record) return null;
        if (isMarkedAbsentStatus(recordStatus)) return result(STATES.ABSENT, { absent_marked: true });
        if (!scheduled) return null;
        if (elapsed === null) return result(STATES.PLANNED);
        if (elapsed < 0) return result(STATES.PLANNED);
        if (start === null) {
            // A working day without a start time: «не вийшов» only once the day is over.
            return result(elapsed >= MINUTES_PER_DAY ? STATES.ABSENT : STATES.EXPECTED);
        }
        return result(elapsed > start + NO_SHOW_GRACE_MINUTES ? STATES.ABSENT : STATES.EXPECTED);
    }

    function emptyCounts() {
        return { planned: 0, expected: 0, absent: 0, absent_marked: 0, excused: 0, on_shift: 0, unclosed: 0, left: 0, after_shift: 0 };
    }

    function countStates(results = []) {
        const counts = emptyCounts();
        for (const item of results) {
            if (!item || !item.state) continue;
            counts[item.state] = (counts[item.state] || 0) + 1;
            if (item.absent_marked) counts.absent_marked += 1;
        }
        return counts;
    }

    // Compact rule description for clients that classify locally (grid cells, mobile list).
    function describeRule(now) {
        const current = kyivNow(now);
        return {
            version: 1,
            time_zone: TIME_ZONE,
            no_show_grace_minutes: NO_SHOW_GRACE_MINUTES,
            excused_statuses: EXCUSED_STATUSES.slice(),
            marked_absent_statuses: MARKED_ABSENT_STATUSES.slice(),
            after_shift_pending_statuses: AFTER_SHIFT_PENDING_STATUSES.slice(),
            kyiv_today: current ? current.date : null,
            kyiv_now_minutes: current ? current.minutes : null
        };
    }

    return Object.freeze({
        TIME_ZONE,
        NO_SHOW_GRACE_MINUTES,
        EXCUSED_STATUSES,
        MARKED_ABSENT_STATUSES,
        AFTER_SHIFT_PENDING_STATUSES,
        STATES,
        LABELS,
        kyivNow,
        timeToMinutes,
        minutesSinceShiftDay,
        plannedEndOffset,
        isExcusedStatus,
        isMarkedAbsentStatus,
        classifyAttendance,
        countStates,
        emptyCounts,
        describeRule
    });
}));
