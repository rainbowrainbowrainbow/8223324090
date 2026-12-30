'use strict';

const MAX_FINANCE_AMOUNT = 2147483647; // finance_transactions.amount is PostgreSQL INTEGER.

function normalizeFinanceTransactionAmount(value) {
    const input = typeof value === 'string' ? value.trim() : value;
    const validType = typeof input === 'number'
        || (typeof input === 'string' && /^\d+$/.test(input));
    const amount = validType ? Number(input) : NaN;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_FINANCE_AMOUNT) {
        const error = new Error('amount must be a positive integer within the supported range');
        error.status = 400;
        error.code = 'finance_amount_invalid';
        throw error;
    }
    return amount;
}

// Adds stored amounts in whole kopecks: 0.1 + 0.2 stays 0.3, and "0" from a numeric column is not text.
const addUah = (left, right) => (Math.round(Number(left || 0) * 100) + Math.round(Number(right || 0) * 100)) / 100;

// A sum always keeps its kopecks. An average stays whole, as it was, until the averaged amounts have kopecks.
const averageUahSql = amount =>
    `COALESCE(ROUND(AVG(${amount}), CASE WHEN SUM(${amount}) % 1 = 0 THEN 0 ELSE 2 END), 0)::float8`;
function averageUah(total, count) {
    if (!(count > 0)) return 0;
    return Number.isInteger(total) ? Math.round(total / count) : Math.round(Math.round(total * 100) / count) / 100;
}

// Amounts in messages, CSV and printed forms: 4320 stays "4320" (grouped: "4 320"), 90.9 becomes "90,90".
function uahText(value, { grouped = false } = {}) {
    const amount = Number(value) || 0;
    const digits = Number.isInteger(amount) ? 0 : 2;
    return grouped
        ? amount.toLocaleString('uk-UA', { minimumFractionDigits: digits, maximumFractionDigits: digits })
        : amount.toFixed(digits).replace('.', ',');
}

module.exports = { MAX_FINANCE_AMOUNT, normalizeFinanceTransactionAmount, addUah, averageUahSql, averageUah, uahText };
