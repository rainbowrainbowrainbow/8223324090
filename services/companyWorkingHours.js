'use strict';

/**
 * «Робочий час компанії»: the hours the company sets in the settings. Chat reminders take the start
 * of the working day from here. Bookings still check their own fixed hours (services/booking.js),
 * which are also the defaults.
 */
const { settingsCache } = require('./cache');
const { BOOKING_WORKING_HOURS, bookingDateIsWeekend, timeToMinutes } = require('./booking');
const { agencyHours, isAgency, loadOperatingProfile } = require('./operatingProfile');
const { addDays, kyivWallTimeToUtc, todayKyivDate } = require('./taskScheduling');

const COMPANY_WORKING_HOURS_KEY = 'company_working_hours';
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function normalizeDay(day) {
    const { start, end } = day || {};
    return TIME_RE.test(start) && TIME_RE.test(end) && start < end ? { start, end } : null;
}

/** Hours for weekdays and weekends, or null when a time is wrong or a day ends before it starts. */
function normalizeCompanyWorkingHours(value) {
    const weekday = normalizeDay(value?.weekday);
    const weekend = normalizeDay(value?.weekend);
    return weekday && weekend ? { weekday, weekend } : null;
}

async function loadCompanyWorkingHours(db) {
    let raw = settingsCache.get(COMPANY_WORKING_HOURS_KEY);
    if (raw == null) {
        const result = await db.query('SELECT value FROM settings WHERE key = $1', [COMPANY_WORKING_HOURS_KEY]);
        raw = result.rows[0]?.value || '';
        settingsCache.set(COMPANY_WORKING_HOURS_KEY, raw);
    }
    let stored = null;
    try { stored = JSON.parse(raw); } catch (err) { stored = null; }
    return normalizeCompanyWorkingHours(stored) || normalizeCompanyWorkingHours(agencyHours() || BOOKING_WORKING_HOURS);
}

async function saveCompanyWorkingHours(db, value) {
    const hours = normalizeCompanyWorkingHours(value);
    if (!hours) throw Object.assign(new Error('Invalid working hours'), { statusCode: 400 });
    await db.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        [COMPANY_WORKING_HOURS_KEY, JSON.stringify(hours)]
    );
    settingsCache.invalidate(COMPANY_WORKING_HOURS_KEY);
    if (isAgency()) await loadOperatingProfile(db);
    return hours;
}

/** When the company opens and closes on a date. */
function companyDay(hours, date) {
    const day = bookingDateIsWeekend(date) ? hours.weekend : hours.weekday;
    return {
        opensAt: kyivWallTimeToUtc(date, timeToMinutes(day.start)),
        closesAt: kyivWallTimeToUtc(date, timeToMinutes(day.end))
    };
}

/** The same day next week, when the company opens. */
function weekReminderAt(hours, now = new Date()) {
    return companyDay(hours, addDays(todayKyivDate(now), 7)).opensAt;
}

module.exports = {
    COMPANY_WORKING_HOURS_KEY,
    companyDay,
    loadCompanyWorkingHours,
    normalizeCompanyWorkingHours,
    saveCompanyWorkingHours,
    weekReminderAt
};
