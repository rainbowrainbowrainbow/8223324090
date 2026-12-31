'use strict';

const { neverCallCustomerIdsSql } = require('./customerFamily');

/**
 * Repeat sales lists for /customers ("Повторні продажі").
 *
 * Two disjoint groups built from confirmed past bookings (the same aggregate as the customer list):
 *  - lapsed: had at least one confirmed past party, the last one was more than 6 months ago,
 *            and nothing is booked ahead;
 *  - regular: two or more confirmed past parties and the last one within 6 months.
 * Read-only, paginated, no money in the payload.
 */

const REPEAT_SALES_SEGMENTS = Object.freeze(['lapsed', 'regular']);
const REPEAT_SALES_PAGE_SIZE = 50;
const REPEAT_SALES_LAPSE_MONTHS = 6;

function normalizeRepeatSalesSegment(value) {
    const segment = String(value || '').trim().toLowerCase();
    return REPEAT_SALES_SEGMENTS.includes(segment) ? segment : 'lapsed';
}

function normalizeRepeatSalesPage(value) {
    const page = Number.parseInt(value, 10);
    return Number.isInteger(page) && page > 0 && page <= 10000 ? page : 1;
}

// `agg` is the alias of the booking aggregate produced by buildScopedBookingAggregateSql.
function repeatSalesSegmentConditionSql(segment, agg = 'b_agg') {
    const cutoff = `(${agg}.metrics_as_of - INTERVAL '${REPEAT_SALES_LAPSE_MONTHS} months')::date`;
    if (segment === 'regular') {
        return `(COALESCE(${agg}.rfm_frequency, 0) >= 2 AND ${agg}.rfm_last_visit >= ${cutoff})`;
    }
    return `(COALESCE(${agg}.rfm_frequency, 0) >= 1 AND ${agg}.rfm_last_visit < ${cutoff} AND ${agg}.next_booking_date IS NULL)`;
}

function repeatSalesOrderSql(segment, agg = 'b_agg') {
    return segment === 'regular'
        ? `COALESCE(${agg}.rfm_frequency, 0) DESC, ${agg}.rfm_last_visit DESC NULLS LAST, ${agg}.id ASC`
        // The most recently lapsed families are the easiest to bring back.
        : `${agg}.rfm_last_visit DESC NULLS LAST, ${agg}.id ASC`;
}

/**
 * Builds one statement for the requested page and per-group counts.
 * `params` already holds the parameters used by `bookingAggSql` and `contextSql`.
 */
function buildRepeatSalesQueries({ businessContext, segment, page, sort, bookingAggSql, contextSql, params, pageSize = REPEAT_SALES_PAGE_SIZE }) {
    if (!businessContext) throw new TypeError('Repeat sales require a business context');
    const safeSegment = normalizeRepeatSalesSegment(segment);
    const order = repeatSalesOrderSql(sort === 'count' ? 'regular' : sort === 'last' ? 'lapsed' : safeSegment);
    const safePage = normalizeRepeatSalesPage(page);
    // Both segment counts and the page must refer to the same snapshot.
    // A left join preserves counts on empty or out-of-range pages.
    const sql = `WITH cohort AS MATERIALIZED (
        SELECT c.id, b_agg.rfm_frequency, b_agg.rfm_last_visit,
               b_agg.next_booking_date, b_agg.metrics_as_of
        FROM customers c
        JOIN (${bookingAggSql}) b_agg ON b_agg.customer_id = c.id
        WHERE ${contextSql} AND c.archived_at IS NULL
    ), totals AS (
        SELECT COUNT(*) FILTER (WHERE ${repeatSalesSegmentConditionSql('lapsed')}) AS lapsed,
               COUNT(*) FILTER (WHERE ${repeatSalesSegmentConditionSql('regular')}) AS regular
        FROM cohort b_agg
    ), page AS (
        SELECT * FROM cohort b_agg
        WHERE ${repeatSalesSegmentConditionSql(safeSegment)}
        ORDER BY ${order}
        LIMIT $${params.length + 2} OFFSET $${params.length + 3}
    )
    SELECT totals.*, c.id, c.name, c.phone, c.instagram, c.business_context,
           blocked.id IS NOT NULL AS never_call,
           COALESCE(b_agg.rfm_frequency, 0) AS past_parties,
           b_agg.rfm_last_visit::text AS last_party,
           b_agg.next_booking_date::text AS next_booking_date
    FROM totals
    LEFT JOIN page b_agg ON TRUE
    LEFT JOIN customers c ON c.id = b_agg.id
    LEFT JOIN (${neverCallCustomerIdsSql('$' + (params.length + 1))}) blocked ON blocked.id = c.id
    ORDER BY ${order}`;
    return {
        segment: safeSegment, page: safePage, pageSize, sql,
        params: [...params, businessContext, pageSize, (safePage - 1) * pageSize]
    };
}

function mapRepeatSalesRow(row = {}) {
    return {
        id: Number(row.id),
        name: row.name || '',
        phone: row.phone || null,
        instagram: row.instagram || null,
        businessContext: row.business_context || null,
        neverCall: typeof row.never_call === 'boolean' ? row.never_call : null,
        pastBookings: Number(row.past_parties || 0),
        lastVisit: row.last_party ? String(row.last_party).slice(0, 10) : null,
        nextBookingDate: row.next_booking_date ? String(row.next_booking_date).slice(0, 10) : null
    };
}

function mapRepeatSalesCounts(row = {}) {
    return {
        lapsed: Number(row.lapsed || 0),
        regular: Number(row.regular || 0)
    };
}

module.exports = {
    REPEAT_SALES_SEGMENTS,
    REPEAT_SALES_PAGE_SIZE,
    REPEAT_SALES_LAPSE_MONTHS,
    normalizeRepeatSalesSegment,
    normalizeRepeatSalesPage,
    repeatSalesSegmentConditionSql,
    buildRepeatSalesQueries,
    mapRepeatSalesRow,
    mapRepeatSalesCounts
};
