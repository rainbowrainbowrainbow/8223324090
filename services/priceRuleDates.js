'use strict';

// Price rules change by Kyiv calendar day: price_rules.effective_from is a DATE.
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/;

function isRealDay(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// 'YYYY-MM-DD' of an event, or null when there is no usable date.
function priceDay(value) {
    if (value instanceof Date) {
        // pg returns DATE columns as local midnight.
        if (Number.isNaN(value.getTime())) return null;
        return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
    }
    const match = String(value ?? '').trim().match(DAY_RE);
    return match && isRealDay(+match[1], +match[2], +match[3]) ? match[0].slice(0, 10) : null;
}

function kyivNow(now = new Date()) {
    const text = now.toLocaleString('sv-SE', { timeZone: 'Europe/Kyiv' });
    return { day: text.slice(0, 10), time: text.slice(11, 16) };
}

/**
 * Check the requested start of a price change.
 * Returns { day, scheduled } or { error } with a message for the owner of the change.
 * An hour later today is refused: the whole day has one price, so it would apply at once.
 */
function parsePriceStart(value, now = new Date()) {
    if (value === undefined || value === null || value === '') return { day: null, scheduled: false };
    const day = typeof value === 'string' ? priceDay(value) : null;
    if (!day) return { error: 'Вкажіть правильну дату введення в дію' };
    const today = kyivNow(now);
    if (day < today.day) return { error: 'Дата введення в дію не може бути в минулому' };
    const time = value.trim().match(DAY_RE)[4];
    if (day === today.day && time && time > today.time) {
        return { error: 'Ціна змінюється з початку дня, не з години. Оберіть «Прямо зараз» або дату від завтра.' };
    }
    return { day, scheduled: day > today.day };
}

// SQL for the rule price on a day; the parameter holds priceDay(...), NULL means today in Kyiv.
function priceRuleValueSql(dateParam) {
    return `CASE WHEN effective_from > COALESCE(${dateParam}::date, (NOW() AT TIME ZONE 'Europe/Kyiv')::date)
                 THEN COALESCE(previous_value, value) ELSE value END AS value`;
}

module.exports = { priceDay, parsePriceStart, priceRuleValueSql };
