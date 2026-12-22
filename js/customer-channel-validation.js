'use strict';

// Shared by the customer form and the API. Keep the first row error actionable.
(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('../services/phone'));
    else root.customerChannelIssue = factory(root.PhoneNormalize);
})(typeof window !== 'undefined' ? window : globalThis, function (phones) {
    return function customerChannelIssue(items, primaryPhone) {
        const seen = new Set();
        const main = phones.normalizePhone(primaryPhone);
        if (main.valid) seen.add('phone:' + main.digits);
        for (const [index, item] of items.entries()) {
            const channel = String(item?.channel || item?.type || item?.provider || 'other').trim().toLowerCase();
            const handle = String(item?.handle || item?.username || item?.value || item?.phone || item?.email || '').trim();
            if (!handle) continue;
            const error = message => ({ index, message });
            let value = handle.toLowerCase();
            if (['phone', 'viber', 'whatsapp'].includes(channel) || (channel === 'telegram' && /^\+?[\d\s()-]+$/.test(handle))) {
                const phone = phones.normalizePhone(handle);
                if (!phone.valid) return error('Введіть коректний номер телефону з кодом оператора.');
                value = phone.digits;
            } else if (channel === 'email' && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(handle)) {
                return error('Введіть адресу на зразок name@example.com.');
            } else if (['instagram', 'telegram', 'tiktok'].includes(channel)) {
                value = value.replace(/^@/, '');
                if (!/^[a-z0-9_.]+$/.test(value)) return error('Перевірте ім’я користувача для вибраного каналу.');
            }
            const key = channel + ':' + value;
            if (seen.has(key)) return error('Такий контакт уже вказано. Виправте або видаліть повтор.');
            seen.add(key);
        }
        return null;
    };
});
