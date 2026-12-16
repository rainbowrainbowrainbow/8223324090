'use strict';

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
        ? `COALESCE(${agg}.rfm_frequency, 0) DESC, ${agg}.rfm_last_visit DESC NULLS LAST, c.id ASC`
        // The most recently lapsed families are the easiest to bring back.
        : `${agg}.rfm_last_visit DESC NULLS LAST, c.id ASC`;
}

/**
 * Builds the page query and the per-group counts query.
 * `params` already holds the parameters used by `bookingAggSql` and `contextSql`.
 */
function buildRepeatSalesQueries({ segment, page, bookingAggSql, contextSql, params, pageSize = REPEAT_SALES_PAGE_SIZE }) {
    const safeSegment = normalizeRepeatSalesSegment(segment);
    const safePage = normalizeRepeatSalesPage(page);
    const from = `FROM customers c
        JOIN (${bookingAggSql}) b_agg ON b_agg.customer_id = c.id
        WHERE ${contextSql}
          AND c.archived_at IS NULL`;
    const countsSql = `SELECT
            COUNT(*) FILTER (WHERE ${repeatSalesSegmentConditionSql('lapsed')}) AS lapsed,
            COUNT(*) FILTER (WHERE ${repeatSalesSegmentConditionSql('regular')}) AS regular
        ${from}`;
    const listParams = [...params, pageSize, (safePage - 1) * pageSize];
    const listSql = `SELECT c.id, c.name, c.phone, c.instagram, c.business_context,
            COALESCE(b_agg.rfm_frequency, 0) AS past_parties,
            b_agg.rfm_last_visit::text AS last_party,
            b_agg.next_booking_date::text AS next_booking_date
        ${from}
          AND ${repeatSalesSegmentConditionSql(safeSegment)}
        ORDER BY ${repeatSalesOrderSql(safeSegment)}
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    return {
        segment: safeSegment,
        page: safePage,
        pageSize,
        counts: { sql: countsSql, params: [...params] },
        list: { sql: listSql, params: listParams }
    };
}

function mapRepeatSalesRow(row = {}) {
    return {
        id: Number(row.id),
        name: row.name || '',
        phone: row.phone || null,
        instagram: row.instagram || null,
        businessContext: row.business_context || null,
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
