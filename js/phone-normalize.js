/**
 * Phone normalization for browser pages.
 *
 * Browser port of the server service `services/phone.js` (clients/leads audit
 * stream S1): the same `normalizePhone(raw) -> { digits, e164, valid }` and
 * `phoneSearchDigits(raw)` rules. `services/phone.js` is CommonJS and is not
 * served to the browser, so this file mirrors it; the parity test in
 * tests/customer-card.test.js runs both on the same inputs.
 */
(function attachPhoneNormalize(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.PhoneNormalize = api;
})(typeof window !== 'undefined' ? window : null, function phoneNormalizeFactory() {
    'use strict';

    const UA_COUNTRY = '380';
    const UA_NATIONAL_LENGTH = 9;
    const MIN_INTERNATIONAL_DIGITS = 8;
    const MAX_INTERNATIONAL_DIGITS = 15;
    const ALLOWED_PUNCTUATION = /^[\d\s+()\-./]*$/;
    const LETTER = /\p{L}/u;

    function onlyDigits(value) {
        return String(value ?? '').replace(/\D/g, '');
    }

    function ukrainianDigits(digits) {
        if (/^380\d{9}$/.test(digits)) return digits;
        if (/^80\d{9}$/.test(digits)) return `3${digits}`;
        if (/^0\d{9}$/.test(digits)) return `38${digits}`;
        if (/^00380\d{9}$/.test(digits)) return digits.slice(2);
        return '';
    }

    function normalizePhone(raw) {
        const text = String(raw ?? '').trim();
        const rawDigits = onlyDigits(text);
        const invalid = { digits: rawDigits, e164: null, valid: false };
        if (!text || !rawDigits) return invalid;
        if (LETTER.test(text) || !ALLOWED_PUNCTUATION.test(text)) return invalid;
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
            if (intl.startsWith(UA_COUNTRY)) return invalid;
            if (intl.length >= MIN_INTERNATIONAL_DIGITS && intl.length <= MAX_INTERNATIONAL_DIGITS && !intl.startsWith('0')) {
                return { digits: intl, e164: `+${intl}`, valid: true };
            }
        }

        return invalid;
    }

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

    return { normalizePhone, phoneSearchDigits };
});
