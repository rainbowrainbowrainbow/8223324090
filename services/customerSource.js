'use strict';

/**
 * Customer-facing helpers over the shared source catalog (services/sourceCatalog.js).
 * Kept for existing callers (customers, bookings, leads, banquet groups,
 * Maysternya webhook): unrecognized text still maps to 'other'.
 */

const {
    SOURCE_CATALOG,
    UNKNOWN_SOURCE,
    UNKNOWN_ALIASES,
    resolveSourceKey,
    sourceEntry
} = require('./sourceCatalog');

const CUSTOMER_SOURCE_LABELS = Object.freeze(Object.fromEntries([
    ...SOURCE_CATALOG.map(entry => [entry.key, entry.label]),
    [UNKNOWN_SOURCE.key, UNKNOWN_SOURCE.label]
]));

const CUSTOMER_SOURCE_ALIASES = Object.freeze(Object.fromEntries([
    [UNKNOWN_SOURCE.key, [...UNKNOWN_ALIASES]],
    ...SOURCE_CATALOG.map(entry => [entry.key, [entry.key, ...entry.aliases]])
]));

function normalizeCustomerSource(value, options = {}) {
    const { unknownAsNull = true } = options;
    const source = resolveSourceKey(value) || 'other';
    if (source === UNKNOWN_SOURCE.key) return unknownAsNull ? null : UNKNOWN_SOURCE.key;
    return source;
}

function getCustomerSourceLabel(value) {
    const source = normalizeCustomerSource(value, { unknownAsNull: false });
    return sourceEntry(source)?.label || CUSTOMER_SOURCE_LABELS.other;
}

function quoteSql(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

function customerSourceSqlExpression(column = 'source') {
    const trimmed = `LOWER(TRIM(COALESCE(${column}, '')))`;
    const clauses = Object.entries(CUSTOMER_SOURCE_ALIASES)
        .map(([source, aliases]) => `WHEN ${trimmed} IN (${aliases.map(quoteSql).join(', ')}) THEN ${quoteSql(source)}`);
    return `(CASE ${clauses.join(' ')} WHEN ${trimmed} = '' THEN 'unknown' ELSE 'other' END)`;
}

module.exports = {
    CUSTOMER_SOURCE_LABELS,
    normalizeCustomerSource,
    getCustomerSourceLabel,
    customerSourceSqlExpression
};
