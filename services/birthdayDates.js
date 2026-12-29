'use strict';

/**
 * C-20: next birthday without building an impossible date.
 * A child born on 29 February celebrates on 28 February in a non-leap year
 * (the day is clamped to the last day of the month).
 */

/**
 * SQL date: the birthday of `column` in year `yearSql`, day clamped to month length.
 * `column` and `yearSql` must be trusted SQL expressions, never user input.
 */
function birthdayInYearSql(column, yearSql) {
    const monthStart = `make_date((${yearSql})::int, EXTRACT(MONTH FROM ${column})::int, 1)`;
    const monthDays = `EXTRACT(DAY FROM (${monthStart} + INTERVAL '1 month - 1 day'))::int`;
    return `(${monthStart} + (LEAST(EXTRACT(DAY FROM ${column})::int, ${monthDays}) - 1))`;
}

/**
 * SQL integer: days from `todaySql` until the next birthday (0 = today).
 */
function daysUntilBirthdaySql(column, todaySql = 'CURRENT_DATE') {
    const thisYear = birthdayInYearSql(column, `EXTRACT(YEAR FROM ${todaySql})`);
    const nextYear = birthdayInYearSql(column, `EXTRACT(YEAR FROM ${todaySql}) + 1`);
    return `(CASE WHEN ${thisYear} >= ${todaySql} THEN ${thisYear} - ${todaySql} ELSE ${nextYear} - ${todaySql} END)`;
}

function birthdayInYear(birthday, year) {
    const [, month, day] = String(birthday).slice(0, 10).split('-').map(Number);
    const monthDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1, Math.min(day, monthDays)));
}

/** JS mirror of daysUntilBirthdaySql for 'YYYY-MM-DD' strings. */
function daysUntilBirthday(birthday, today) {
    const now = new Date(`${String(today).slice(0, 10)}T00:00:00Z`);
    const year = now.getUTCFullYear();
    let next = birthdayInYear(birthday, year);
    if (next < now) next = birthdayInYear(birthday, year + 1);
    return Math.round((next - now) / 86400000);
}

function kyivDate(at = new Date()) {
    return at.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
}

function ageOnDate(birthday, today = kyivDate()) {
    const value = String(birthday).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return null;
    const year = Number(today.slice(0, 4));
    return year - Number(value.slice(0, 4)) - Number(birthdayInYear(value, year).toISOString().slice(0, 10) > today);
}

function greetingTiming(birthdays, today = kyivDate()) {
    const year = Number(today.slice(0, 4));
    const times = new Set(birthdays.map(date => {
        const nearest = [year, year - 1, year + 1]
            .map(y => birthdayInYear(date, y) - Date.parse(today))
            .sort((a, b) => Math.abs(a) - Math.abs(b))[0];
        return nearest === 0 ? 'today' : nearest < 0 ? 'past' : 'future';
    }));
    return times.size === 1 ? [...times][0] : 'mixed';
}

function validateGreetingTemplate(text) {
    return /[{}]/.test(text.replace(/\{(?:name|childName|childBirthday|phone)\}/g, ''))
        ? 'Перевірте дужки й назви підстановок у тексті.' : '';
}

module.exports = {
    kyivDate, ageOnDate, greetingTiming, validateGreetingTemplate,
    birthdayInYear,
    birthdayInYearSql,
    daysUntilBirthday,
    daysUntilBirthdaySql
};
