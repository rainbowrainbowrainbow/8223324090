'use strict';

/**
 * Sums of the two money cards of «Пазл», display only (owner's permission RED-EG-PUZZLE-MONEY-01, 2026-12-30).
 *
 * Nothing is calculated here: the readers are those of «Фінанси» and «Центр» (services/financeReceivedMoney.js).
 * The right to a card is checked before (services/dashboardWidgetAccess.js). These sums cannot be narrowed to a line or
 * a host, so a person who sees only a part of the bookings gets none of them, as in GET /api/center/reconciliation.
 * Every source tells its own state: ready | error | not_applicable. A missing sum is null, never zero.
 */
const { createLogger } = require('../utils/logger');
const { resolveCapability } = require('./accountAccessPolicy');
const { getVisibleBookingScope } = require('./bookingVisibility');
const { readHeldBookings, readHeldToday, readReceivedMoney } = require('./financeReceivedMoney');

const log = createLogger('DashboardMoney');
const seesEveryBooking = user => getVisibleBookingScope(user, [], 'b').condition === 'TRUE';
const mayOpenCenter = user => resolveCapability(user, '/center', { type: 'page' }).allowed;

async function readSource(sourceStates, name, allowed, read) {
    sourceStates[name] = allowed ? 'ready' : 'not_applicable';
    if (!allowed) return null;
    try {
        return await read();
    } catch (err) {
        log.warn(`Dashboard source unavailable: ${name}`, { code: err.code || 'source_error' });
        sourceStates[name] = 'error';
        return null;
    }
}

/** «Вже проведено», «Ще попереду» and «Отримано грошей» of today; the first two make the day total of confirmed bookings. */
async function loadMoneyOfToday(db, { user, scope, today }) {
    const sourceStates = {};
    const whole = seesEveryBooking(user);
    const [held, received] = await Promise.all([
        readSource(sourceStates, 'held', whole, () => readHeldToday(db, { scope })),
        readSource(sourceStates, 'received', whole && mayOpenCenter(user), () => readReceivedMoney(db, { from: today, to: today, scope }))
    ]);
    return {
        held: held && { total: held.finishedTotal, count: held.finishedCount },
        ahead: held && { total: held.aheadTotal, count: held.aheadCount },
        received: received && { total: received.total, count: received.count },
        sourceStates
    };
}

/** Value of the bookings of each of these days (YYYY-MM-DD, in order, none of them after today). */
async function loadMoneyOfDays(db, { user, scope, dates }) {
    const sourceStates = {};
    const held = await readSource(sourceStates, 'days', seesEveryBooking(user),
        () => readHeldBookings(db, { from: dates[0], to: dates[dates.length - 1], scope }));
    const totals = new Map((held?.daily || []).map(day => [day.date, day.total]));
    return { days: held && dates.map(date => ({ date, total: totals.get(date) || 0 })), sourceStates };
}

module.exports = { loadMoneyOfDays, loadMoneyOfToday };
