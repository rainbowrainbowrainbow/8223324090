'use strict';

/**
 * Phone normalization shared by customers, leads, webhooks and search.
 *
 * Canonical Ukrainian form: digits `380XXXXXXXXX`, E.164 `+380XXXXXXXXX`.
 * Accepted inputs: `+380…`, `380…`, `80…`, `0…`, `00380…` and a bare 9-digit
 * national number, with spaces, dots, dashes and brackets. Foreign numbers are
 * accepted only with an explicit `+` (or `00`) prefix. Anything with letters or
 * an implausible length (names, «Нема», 5–7 digits) is `valid: false`.
 *
 * Stored rows are never rewritten here; search and duplicate checks compare
 * the same canonical digits in SQL through `normalizedPhoneSql()`.
 */

const UA_COUNTRY = '380';
const UA_NATIONAL_LENGTH = 9;
const MIN_INTERNATIONAL_DIGITS = 8;
const MAX_INTERNATIONAL_DIGITS = 15;
const ALLOWED_PUNCTUATION = /^[\d\s+()\-./]*$/;
const LETTER = /\p{L}/u;

function onlyDigits(value) {
    return String(value ?? '').replace(/\D/g, '');
}

/**
 * Maps a raw digit string to canonical Ukrainian digits, or '' when the digits
 * do not form a Ukrainian number.
 */
function ukrainianDigits(digits) {
    if (/^380\d{9}$/.test(digits)) return digits;
    if (/^80\d{9}$/.test(digits)) return `3${digits}`;
    if (/^0\d{9}$/.test(digits)) return `38${digits}`;
    if (/^00380\d{9}$/.test(digits)) return digits.slice(2);
    return '';
}

/**
 * @param {unknown} raw
 * @returns {{ digits: string, e164: string|null, valid: boolean }}
 *   `digits` is canonical when valid, otherwise the raw digits (may be '').
 */
function normalizePhone(raw) {
    const text = String(raw ?? '').trim();
    const rawDigits = onlyDigits(text);
    const invalid = { digits: rawDigits, e164: null, valid: false };
    if (!text || !rawDigits) return invalid;
    if (LETTER.test(text) || !ALLOWED_PUNCTUATION.test(text)) return invalid;
    // A plus sign is only meaningful as the first character.
    if (text.indexOf('+') > 0 || (text.match(/\+/g) || []).length > 1) return invalid;

    const explicitInternational = text.startsWith('+') || rawDigits.startsWith('00');

    const ua = ukrainianDigits(rawDigits);
    if (ua) return { digits: ua, e164: `+${ua}`, valid: true };

    if (!explicitInternational && rawDigits.length === UA_NATIONAL_LENGTH && !rawDigits.startsWith('0')) {
        const digits = `${UA_COUNTRY}${rawDigits}`;
        return { digits, e164: `+${digits}`, valid: true };
    }

    if (explicitInternational) {
        const intl = rawDigits.startsWith('00') ? rawDigits.slice(2) : rawDigits;
        // +380 with a wrong length is a broken Ukrainian number, not a foreign one.
        if (intl.startsWith(UA_COUNTRY)) return invalid;
        if (intl.length >= MIN_INTERNATIONAL_DIGITS && intl.length <= MAX_INTERNATIONAL_DIGITS && !intl.startsWith('0')) {
            return { digits: intl, e164: `+${intl}`, valid: true };
        }
    }

    return invalid;
}

/**
 * Canonical E.164 string for storing new input, or null when invalid.
 */
function canonicalPhone(raw) {
    return normalizePhone(raw).e164;
}

/**
 * Digits to look for inside `normalizedPhoneSql(column)` with a substring match.
 * Full numbers become canonical; a partial national prefix (`067…`, `80…`,
 * `+38 0…`) is lifted to the `380…` form so `0…` finds `+380…` and back.
 * Returns '' when the query has no digits.
 */
function phoneSearchDigits(raw) {
    const full = normalizePhone(raw);
    if (full.valid) return full.digits;
    const digits = onlyDigits(raw);
    if (!digits) return '';
    if (digits.startsWith('00380')) return digits.slice(2);
    if (digits.startsWith('380') || digits === '38') return digits;
    if (digits.startsWith('80') && digits.length >= 3) return `3${digits}`;
    if (digits.startsWith('0') && digits.length >= 2) return `38${digits}`;
    return digits;
}

/**
 * SQL expression that yields canonical digits for a stored phone column, so
 * legacy `0…`, `380…` and `+380 (..)` rows compare equal without a backfill.
 * `column` must be a trusted SQL identifier/expression, never user input.
 */
function normalizedPhoneSql(column) {
    const d = `regexp_replace(COALESCE(${column}, ''), '\\D', '', 'g')`;
    return `(CASE
        WHEN ${d} ~ '^380[0-9]{9}$' THEN ${d}
        WHEN ${d} ~ '^80[0-9]{9}$' THEN '3' || ${d}
        WHEN ${d} ~ '^0[0-9]{9}$' THEN '38' || ${d}
        WHEN ${d} ~ '^00380[0-9]{9}$' THEN substr(${d}, 3)
        WHEN ${d} ~ '^00[1-9][0-9]{7,14}$' THEN substr(${d}, 3)
        WHEN ${d} ~ '^[1-9][0-9]{8}$' AND TRIM(COALESCE(${column}, '')) NOT LIKE '+%' THEN '380' || ${d}
        ELSE ${d}
    END)`;
}

/**
 * SQL boolean: the stored phone is a usable number by the same rules as
 * `normalizePhone().valid` (no letters; Ukrainian canonical, or explicit `+`
 * with 8–15 digits). Junk such as «Нема» or 5–7 digits is never a duplicate key.
 * `column` must be a trusted SQL identifier/expression, never user input.
 */
function validPhoneSql(column) {
    const trimmed = `TRIM(COALESCE(${column}, ''))`;
    const key = normalizedPhoneSql(column);
    return `(${trimmed} ~ '^\\+?[0-9 ().\\/-]+$' AND (
        ${key} ~ '^380[0-9]{9}$'
        OR ((${trimmed} LIKE '+%' OR ${trimmed} LIKE '00%') AND ${key} !~ '^380' AND ${key} ~ '^[1-9][0-9]{7,14}$')
    ))`;
}

module.exports = {
    canonicalPhone,
    normalizePhone,
    normalizedPhoneSql,
    phoneSearchDigits,
    validPhoneSql
};
