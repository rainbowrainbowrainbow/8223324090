'use strict';

/**
 * C-15: possible customer duplicates inside one business.
 *
 * - Phones are compared by canonical digits (`0…` = `380…` = `+380 (..)`),
 *   only when both stored values are usable numbers; «Нема» never matches.
 * - Instagram is compared case-insensitively without leading `@`.
 * Read-only: nothing is merged or rewritten here (merge is Red CUSTOMER-MERGE).
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { normalizedPhoneSql, validPhoneSql } = require('./phone');

const DEFAULT_DUPLICATES_LIMIT = 100;
const MAX_DUPLICATES_LIMIT = 200;

function boundedInt(value, fallback, min, max) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isInteger(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function parseDuplicatesPage(query = {}) {
    return {
        limit: boundedInt(query.limit, DEFAULT_DUPLICATES_LIMIT, 1, MAX_DUPLICATES_LIMIT),
        offset: boundedInt(query.offset, 0, 0, 100000)
    };
}

function instagramKeySql(column) {
    return `NULLIF(LOWER(regexp_replace(TRIM(COALESCE(${column}, '')), '^@+', '')), '')`;
}

/**
 * The only bind parameter is the business context ($1); limit/offset are
 * bounded integers inlined after validation. One extra row tells `hasMore`.
 */
function buildCustomerDuplicatesQuery({ businessContext = DEFAULT_BUSINESS_CONTEXT, limit, offset } = {}) {
    const page = parseDuplicatesPage({ limit, offset });
    return {
        page,
        params: [businessContext || DEFAULT_BUSINESS_CONTEXT],
        sql: `WITH scoped AS MATERIALIZED (
                SELECT c1.id,
                       ${normalizedPhoneSql('c1.phone')} AS phone_key,
                       ${validPhoneSql('c1.phone')} AS phone_valid,
                       ${instagramKeySql('c1.instagram')} AS ig_key
                FROM customers c1
                WHERE COALESCE(c1.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            ), pairs AS (
                SELECT a.id AS id1, b.id AS id2, 'phone' AS match_type, 1 AS priority
                FROM scoped a
                JOIN scoped b ON b.phone_key = a.phone_key AND a.id < b.id
                WHERE a.phone_valid AND b.phone_valid
                UNION ALL
                SELECT a.id, b.id, 'instagram', 2
                FROM scoped a
                JOIN scoped b ON b.ig_key = a.ig_key AND a.id < b.id
                WHERE a.ig_key IS NOT NULL
            ), best AS (
                SELECT DISTINCT ON (id1, id2) id1, id2, match_type
                FROM pairs
                ORDER BY id1, id2, priority
            )
            SELECT c1.id AS id1, c1.name AS name1, c1.phone AS phone1, c1.instagram AS ig1,
                   c1.total_bookings AS bookings1, c1.total_spent AS spent1,
                   c2.id AS id2, c2.name AS name2, c2.phone AS phone2, c2.instagram AS ig2,
                   c2.total_bookings AS bookings2, c2.total_spent AS spent2,
                   best.match_type
            FROM best
            JOIN customers c1 ON c1.id = best.id1
            JOIN customers c2 ON c2.id = best.id2
            WHERE COALESCE(c1.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
              AND COALESCE(c2.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            ORDER BY c1.id, c2.id
            LIMIT ${page.limit + 1} OFFSET ${page.offset}`
    };
}

async function findCustomerDuplicates(queryable, options = {}) {
    const query = buildCustomerDuplicatesQuery(options);
    const result = await queryable.query(query.sql, query.params);
    const rows = result.rows.slice(0, query.page.limit);
    return {
        duplicates: rows,
        count: rows.length,
        limit: query.page.limit,
        offset: query.page.offset,
        hasMore: result.rows.length > query.page.limit
    };
}

module.exports = {
    DEFAULT_DUPLICATES_LIMIT,
    MAX_DUPLICATES_LIMIT,
    buildCustomerDuplicatesQuery,
    findCustomerDuplicates,
    parseDuplicatesPage
};
