'use strict';

const SHIFT_CLOSE_REMINDER_HOUR = 20;
// A sale started just before midnight may still finish in the shift it was started in:
// the customer can already have paid on the terminal.
const MIDNIGHT_SALE_GRACE_MS = 30 * 60 * 1000;

const KYIV_PARTS = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23'
});

function kyivMoment(value) {
    const date = value instanceof Date ? value : new Date(value ?? NaN);
    if (Number.isNaN(date.getTime())) return null;
    const parts = Object.fromEntries(KYIV_PARTS.formatToParts(date).map(part => [part.type, part.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

function isOpenShift(shift) {
    return String(shift?.status || '').trim().toLowerCase() === 'open';
}

function shiftOpenedDay(shift) {
    return kyivMoment(shift?.provider_opened_at || shift?.opened_at)?.day || null;
}

function isShiftFromPreviousDay(shift, now = new Date()) {
    if (!isOpenShift(shift)) return false;
    const openedDay = shiftOpenedDay(shift);
    return Boolean(openedDay && openedDay < kyivMoment(now).day);
}

function saleMayFinishInPreviousDayShift(shift, orderCreatedAt, now = new Date()) {
    const created = kyivMoment(orderCreatedAt);
    return Boolean(created
        && created.day === shiftOpenedDay(shift)
        && now.getTime() - new Date(orderCreatedAt).getTime() <= MIDNIGHT_SALE_GRACE_MS);
}

/**
 * A shift from a previous day takes no new sales once the midnight grace is over,
 * so it may be closed while payment acceptance stays on. Until then a sale started
 * before midnight can still finish in it. A close already in progress counts too:
 * its retry must not depend on the acceptance switch.
 */
function hasShiftStoppedTakingSales(shift, now = new Date()) {
    if (!['open', 'closing'].includes(String(shift?.status || '').trim().toLowerCase())) return false;
    const openedDay = shiftOpenedDay(shift);
    const graceStart = kyivMoment(new Date(now.getTime() - MIDNIGHT_SALE_GRACE_MS));
    return Boolean(openedDay && graceStart && openedDay < graceStart.day);
}

function isShiftCloseReminderDue(shift, now = new Date()) {
    return isOpenShift(shift)
        && !isShiftFromPreviousDay(shift, now)
        && kyivMoment(now).hour >= SHIFT_CLOSE_REMINDER_HOUR;
}

module.exports = {
    hasShiftStoppedTakingSales,
    isShiftCloseReminderDue,
    isShiftFromPreviousDay,
    saleMayFinishInPreviousDayShift
};
