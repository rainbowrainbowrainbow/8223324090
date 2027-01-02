'use strict';

const { badField } = require('./errors');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Trimmed text or null. `undefined` stays undefined: the field was not sent and must not change. */
function text(value, field, max, { required = false, label = 'Поле' } = {}) {
    if (value === undefined && !required) return undefined;
    const result = value === null || value === undefined ? '' : String(value).trim();
    if (required && !result) throw badField(field, `${label}: заповніть це поле.`);
    if (result.length > max) throw badField(field, `${label}: не більше ${max} символів.`);
    return result || null;
}

/** A real calendar day `YYYY-MM-DD` or null. */
function day(value, field, label = 'Дата') {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const raw = String(value);
    const parsed = DAY.test(raw) ? new Date(raw + 'T00:00:00Z') : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
        throw badField(field, `${label}: вкажіть правильну дату.`);
    }
    return raw;
}

/** A whole number in the limits or null. */
function whole(value, field, { min = 0, max = 2147483647, label = 'Число' } = {}) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const raw = String(value).trim();
    const number = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(number) || number < min || number > max) {
        throw badField(field, `${label}: вкажіть ціле число${min > 0 ? ` від ${min}` : ''}.`);
    }
    return number;
}

/** A money value as an exact decimal text («24.5», «24,50») or null. Never a float. */
function decimal(value, field, { scale = 2, digits = 12, label = 'Сума' } = {}) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const raw = String(value).trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
    if (!new RegExp(`^\\d{1,${digits}}(?:\\.\\d{1,${scale}})?$`).test(raw)) {
        throw badField(field, `${label}: вкажіть число, не більше ${scale} знаків після коми.`);
    }
    return raw;
}

function id(value) {
    const raw = String(value ?? '').trim();
    const number = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(number) && number > 0 && number <= 2147483647 ? number : null;
}

/** Only a link that opens in a browser: never `javascript:` or a local path. */
function link(value, field, label = 'Посилання') {
    const raw = text(value, field, 600, { label });
    if (!raw) return raw;
    let url;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw); } catch { url = null; }
    if (!url || !['https:', 'http:'].includes(url.protocol) || !url.hostname.includes('.')) {
        throw badField(field, `${label}: вкажіть адресу, яка починається з https://`);
    }
    return url.toString();
}

module.exports = { day, decimal, id, link, text, whole };
