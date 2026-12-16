'use strict';

/**
 * C-15: possible customer duplicates inside one business.
 *
 * - Phones are compared by canonical digits (`0…` = `380…` = `+380 (..)`),
 *   only when both stored values are usable numbers; «Нема» never matches.
 * - Instagram is compared case-insensitively without leading `@`.
 * - Pairs marked «Це не дубль» are hidden (customer_duplicate_dismissals).
 * Read-only: nothing is merged or rewritten here (merge is Red CUSTOMER-MERGE).
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { normalizedPhoneSql, validPhoneSql } = require('./phone');

const DEFAULT_DUPLICATES_LIMIT = 100;
const MAX_DUPLICATES_LIMIT = 200;

class CustomerDuplicateError extends Error {
    constructor(message, { status = 400, code = 'invalid_duplicate_pair' } = {}) {
        super(message);
        this.name = 'CustomerDuplicateError';
        this.status = status;
        this.code = code;
    }
}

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
                  AND c1.archived_at IS NULL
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
              AND NOT EXISTS (
                  SELECT 1 FROM customer_duplicate_dismissals d
                  WHERE d.business_context = $1
                    AND d.customer_id_low = best.id1
                    AND d.customer_id_high = best.id2
              )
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

function normalizeDuplicatePair(body = {}) {
    const a = Number.parseInt(body.id1 ?? body.customerId, 10);
    const b = Number.parseInt(body.id2 ?? body.otherCustomerId, 10);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0 || a === b) {
        throw new CustomerDuplicateError('Потрібні два різні клієнти');
    }
    return { low: Math.min(a, b), high: Math.max(a, b) };
}

async function assertPairInBusiness(queryable, pair, businessContext) {
    const result = await queryable.query(
        `SELECT COUNT(*)::int AS found FROM customers
         WHERE id = ANY($1::int[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [[pair.low, pair.high], businessContext]
    );
    if ((result.rows[0]?.found || 0) !== 2) {
        throw new CustomerDuplicateError('Клієнтів не знайдено', { status: 404, code: 'customer_not_found' });
    }
}

/** «Це не дубль»: hide the pair from the duplicates list. Idempotent. */
async function dismissCustomerDuplicate(queryable, { businessContext, body, userId = null }) {
    const pair = normalizeDuplicatePair(body);
    await assertPairInBusiness(queryable, pair, businessContext);
    await queryable.query(
        `INSERT INTO customer_duplicate_dismissals (business_context, customer_id_low, customer_id_high, dismissed_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (business_context, customer_id_low, customer_id_high) DO NOTHING`,
        [businessContext, pair.low, pair.high, userId]
    );
    return { id1: pair.low, id2: pair.high, dismissed: true };
}

/** Undo «Це не дубль». Idempotent. */
async function restoreCustomerDuplicate(queryable, { businessContext, body }) {
    const pair = normalizeDuplicatePair(body);
    await queryable.query(
        `DELETE FROM customer_duplicate_dismissals
         WHERE business_context = $1 AND customer_id_low = $2 AND customer_id_high = $3`,
        [businessContext, pair.low, pair.high]
    );
    return { id1: pair.low, id2: pair.high, dismissed: false };
}

module.exports = {
    CustomerDuplicateError,
    DEFAULT_DUPLICATES_LIMIT,
    MAX_DUPLICATES_LIMIT,
    buildCustomerDuplicatesQuery,
    dismissCustomerDuplicate,
    findCustomerDuplicates,
    normalizeDuplicatePair,
    parseDuplicatesPage,
    restoreCustomerDuplicate
};
