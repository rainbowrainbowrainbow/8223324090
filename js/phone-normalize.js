/**
 * Ukrainian phone normalization for browser pages.
 *
 * Thin client shim with the same interface as the server service
 * `services/phone.js` (stream S1 of the clients/leads audit):
 *   normalizePhone(raw) -> { digits, e164, valid }
 *   phoneSearchDigits(raw) -> string
 * When S1 lands, keep the two implementations behaviourally identical
 * (the shared cases live in tests/customer-card.test.js).
 */
(function attachPhoneNormalize(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.PhoneNormalize = api;
})(typeof window !== 'undefined' ? window : null, function phoneNormalizeFactory() {
    'use strict';

    const UA_NATIONAL_LENGTH = 9;

    function normalizePhone(raw) {
        const source = String(raw ?? '').trim();
        let digits = source.replace(/\D/g, '');
        if (/^380\d{9}$/.test(digits)) {
            // Already canonical.
        } else if (/^80\d{9}$/.test(digits)) {
            digits = `3${digits}`;
        } else if (/^0\d{9}$/.test(digits)) {
            digits = `38${digits}`;
        } else if (digits.length === UA_NATIONAL_LENGTH && !source.startsWith('+')) {
            digits = `380${digits}`;
        }
        const valid = /^380\d{9}$/.test(digits);
        return {
            digits,
            e164: valid ? `+${digits}` : null,
            valid
        };
    }

    function phoneSearchDigits(raw) {
        const normalized = normalizePhone(raw);
        if (normalized.valid) return normalized.digits.slice(-UA_NATIONAL_LENGTH);
        return normalized.digits.length >= 5 ? normalized.digits : '';
    }

    return { normalizePhone, phoneSearchDigits };
});
