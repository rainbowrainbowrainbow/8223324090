'use strict';

const { getVisibleBookingScope } = require('./bookingVisibility');
const { DEFAULT_BUSINESS_CONTEXT, pushBusinessScopeCondition } = require('./businessContext');
const { toPostgresDateOnly } = require('./postgresDateOnly');
const { resolveCapability } = require('./accountAccessPolicy');

// Above this cardinality, prefer a semi-join to an index lookup per match.
const INDEXED_MATCH_LIMIT = 4096;

function customerMetricsDate(now = new Date()) {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(now);
}

function buildScopedBookingAggregateSql(user, params, alias = 'b', businessScope = DEFAULT_BUSINESS_CONTEXT, options = {}) {
    const compactVisits = options.repeatSalesOnly || options.lastVisitOnly;
    const businessSql = pushBusinessScopeCondition(params, businessScope, alias, { exposeColumn: compactVisits });
    const visibility = getVisibleBookingScope(user, params, alias);
    const today = `$${params.push(options.asOf || customerMetricsDate())}::date`;
    let customerSql = '';
    if (options.customerAlias) {
        customerSql = `AND ${alias}.customer_id = ${options.customerAlias}.id`;
    } else if (options.customerIds) {
        customerSql = `AND ${alias}.customer_id = ANY($${params.push(options.customerIds)}::int[])`;
    }
    const status = `LOWER(BTRIM(${alias}.status))`;
    // The canonical bookings schema stores calendar dates as VARCHAR(20).
    const bookingDate = `NULLIF(BTRIM(${alias}.date::text), '')::date`;
    const past = `${bookingDate} < ${today}`;
    const lastVisit = `MAX(${bookingDate}) FILTER (WHERE ${past})`;
    const whereSql = `WHERE ${status} IN ('confirmed', 'preliminary')
          AND NULLIF(BTRIM(${alias}.linked_to), '') IS NULL
          AND ${businessSql} ${visibility.sql} ${customerSql}`;
    const fromSql = `FROM bookings ${alias} ${whereSql} GROUP BY ${alias}.customer_id`;
    if (compactVisits) {
        // The lateral projection lets PostgreSQL memoize the cast by raw date.
        // Retain the native parser for legacy dates, including blank values.
        const confirmed = `(${alias}.status = 'confirmed' OR ${status} = 'confirmed')`;
        const scoped = `(${alias}.status = 'confirmed' OR ${status} IN ('confirmed', 'preliminary'))
            AND (${alias}.linked_to IS NULL OR BTRIM(${alias}.linked_to) = '')
            AND ${businessSql} ${visibility.sql} ${customerSql}`;
        const fields = options.lastVisitOnly
            ? `MAX(d.visit_date) FILTER (WHERE d.visit_date < ${today}) AS real_last_visit`
            : `COUNT(*) FILTER (WHERE ${confirmed} AND d.visit_date < ${today}) AS rfm_frequency,
               MAX(d.visit_date) FILTER (WHERE ${confirmed} AND d.visit_date < ${today}) AS rfm_last_visit,
               MIN(d.visit_date) FILTER (WHERE d.visit_date >= ${today}) AS next_booking_date,
               ${today} AS metrics_as_of`;
        const batch = `SELECT ${alias}.customer_id, ${fields}
            FROM bookings ${alias}
            CROSS JOIN LATERAL (SELECT ${bookingDate} AS visit_date OFFSET 0) d
            WHERE ${scoped}`;
        if (!options.matchedCustomers) {
            return { visibility, sql: `${batch} GROUP BY ${alias}.customer_id` };
        }
        // Search supplies the materialized matched CTE. A one-time filter skips
        // one arm entirely. Small sets retain the indexed customer_id lookup.
        const small = `(SELECT COUNT(*) FROM (SELECT 1 FROM matched LIMIT ${INDEXED_MATCH_LIMIT + 1}) sample) <= ${INDEXED_MATCH_LIMIT}`;
        return {
            visibility,
            sql: `${batch} AND NOT (${small}) AND ${alias}.customer_id IN (SELECT id FROM matched)
                GROUP BY ${alias}.customer_id
                UNION ALL
                SELECT customer_id, MAX(visit_date) FILTER (WHERE visit_date < ${today}) AS real_last_visit
                FROM (
                    SELECT ${alias}.customer_id, ${bookingDate} AS visit_date
                    FROM bookings ${alias}
                    WHERE ${small} AND ${scoped}
                      AND ${alias}.customer_id = ANY(ARRAY(SELECT id FROM matched))
                    OFFSET 0
                ) indexed_visits
                GROUP BY customer_id`
        };
    }
    if (options.rfmOnly) {
        const money = resolveCapability(user, 'view_revenue', { type: 'action' }).allowed;
        return {
            visibility,
            sql: `SELECT customer_id, COUNT(*) AS rfm_frequency, MAX(visit_date) AS rfm_last_visit,
                ${today} - MAX(visit_date) AS recency_days,
                ${money ? 'COALESCE(SUM(price) FILTER (WHERE price >= 0), 0)' : '0'} AS rfm_monetary
                FROM (
                    SELECT ${alias}.customer_id, ${bookingDate} AS visit_date
                        ${money ? `, ${alias}.price` : ''}
                    FROM bookings ${alias} ${whereSql} AND ${status} = 'confirmed'
                    OFFSET 0
                ) visits
                WHERE visit_date < ${today}
                GROUP BY customer_id`
        };
    }
    const confirmedPast = `${status} = 'confirmed' AND ${past}`;
    const canViewRevenue = resolveCapability(user, 'view_revenue', { type: 'action' }).allowed;
    const bookingValue = canViewRevenue ? `COALESCE(SUM(${alias}.price) FILTER (WHERE ${alias}.price >= 0), 0)` : '0';
    const unpricedCount = canViewRevenue ? `COUNT(*) FILTER (WHERE ${alias}.price IS NULL OR ${alias}.price < 0)` : '0';
    const rfmValue = canViewRevenue ? `COALESCE(SUM(${alias}.price) FILTER (WHERE ${confirmedPast} AND ${alias}.price >= 0), 0)` : '0';
    return {
        visibility,
        sql: `SELECT ${alias}.customer_id,
            COUNT(*) AS booking_count,
            ${bookingValue} AS booking_spent,
            COUNT(*) FILTER (WHERE ${past}) AS past_bookings,
            COUNT(*) FILTER (WHERE ${bookingDate} >= ${today}) AS planned_bookings,
            COUNT(*) FILTER (WHERE ${bookingDate} IS NULL) AS undated_bookings,
            COUNT(*) FILTER (WHERE ${status} = 'preliminary') AS preliminary_bookings,
            ${unpricedCount} AS unpriced_bookings,
            MIN(${bookingDate}) FILTER (WHERE ${past}) AS real_first_visit,
            ${lastVisit} AS real_last_visit,
            MIN(${bookingDate}) FILTER (WHERE ${bookingDate} >= ${today}) AS next_booking_date,
            COUNT(*) FILTER (WHERE ${confirmedPast}) AS rfm_frequency,
            ${rfmValue} AS rfm_monetary,
            MAX(${bookingDate}) FILTER (WHERE ${confirmedPast}) AS rfm_last_visit,
            ${today} - MAX(${bookingDate}) FILTER (WHERE ${confirmedPast}) AS recency_days,
            ${today} AS metrics_as_of
        ${fromSql}`
    };
}

function customerMetricsProjectionSql(alias = 'b_agg') {
    return `COALESCE(${alias}.booking_count, 0) AS real_total_bookings,
        COALESCE(${alias}.booking_spent, 0) AS real_total_spent,
        COALESCE(${alias}.past_bookings, 0) AS past_bookings,
        COALESCE(${alias}.planned_bookings, 0) AS planned_bookings,
        COALESCE(${alias}.undated_bookings, 0) AS undated_bookings,
        COALESCE(${alias}.preliminary_bookings, 0) AS preliminary_bookings,
        COALESCE(${alias}.unpriced_bookings, 0) AS unpriced_bookings,
        ${alias}.real_first_visit::text AS real_first_visit,
        ${alias}.real_last_visit::text AS real_last_visit,
        ${alias}.next_booking_date::text AS next_booking_date,
        COALESCE(${alias}.rfm_frequency, 0) AS rfm_frequency,
        COALESCE(${alias}.rfm_monetary, 0) AS rfm_monetary,
        ${alias}.rfm_last_visit::text AS rfm_last_visit,
        ${alias}.recency_days, ${alias}.metrics_as_of::text AS metrics_as_of`;
}

function mapCustomerBookingMetrics(row = {}) {
    return {
        totalBookings: Number(row.real_total_bookings || 0),
        totalSpent: Number(row.real_total_spent || 0),
        pastBookings: Number(row.past_bookings || 0),
        plannedBookings: Number(row.planned_bookings || 0),
        undatedBookings: Number(row.undated_bookings || 0),
        preliminaryBookings: Number(row.preliminary_bookings || 0),
        unpricedBookings: Number(row.unpriced_bookings || 0),
        firstVisit: toPostgresDateOnly(row.real_first_visit),
        lastVisit: toPostgresDateOnly(row.real_last_visit),
        nextBookingDate: toPostgresDateOnly(row.next_booking_date),
        metricsAsOf: toPostgresDateOnly(row.metrics_as_of) || customerMetricsDate()
    };
}

async function loadCustomerBookingMetricRows(queryable, customerIds, user, businessScope) {
    if (!customerIds.length) return new Map();
    const params = [];
    const aggregate = buildScopedBookingAggregateSql(user, params, 'b', businessScope, { customerIds });
    const result = await queryable.query(`SELECT b_agg.customer_id, ${customerMetricsProjectionSql()}
        FROM (${aggregate.sql}) b_agg`, params);
    return new Map(result.rows.map(row => [Number(row.customer_id), row]));
}

function percentileScores(values, inverted = false) {
    const scores = new Map();
    const denominator = Math.max(values.length - 1, 1);
    values.sort((a, b) => a - b).forEach((value, index) => {
        // Ties use the first sorted position, including when recency is inverted.
        if (scores.has(value)) return;
        const percentile = index / denominator;
        const score = inverted ? 1 - percentile : percentile;
        scores.set(value, score >= 0.8 ? 5 : score >= 0.6 ? 4 : score >= 0.4 ? 3 : score >= 0.2 ? 2 : 1);
    });
    return scores;
}

function getRFMSegment(r, f, m) {
    if (r >= 4 && f >= 4) return 'champion';
    if (f >= 3 && m >= 3) return 'loyal';
    if (r >= 3 && f <= 2) return 'potential';
    if (r <= 2 && f >= 2) return 'at_risk';
    return (r + f + m) / 3 <= 2 ? 'lost' : 'potential';
}

function calculateRFMScores(customers) {
    const history = customers.filter(c => c.frequency > 0 && Number.isFinite(c.recencyDays) && c.recencyDays > 0);
    const recencies = percentileScores(history.map(c => c.recencyDays), true);
    const frequencies = percentileScores(history.map(c => c.frequency));
    const monetaries = percentileScores(history.map(c => c.monetary));
    const withHistory = new Set(history);
    return customers.map(c => {
        if (!withHistory.has(c)) return { ...c, rScore: null, fScore: null, mScore: null, rfmScore: null, rfmSegment: 'no_history' };
        const rScore = recencies.get(c.recencyDays);
        const fScore = frequencies.get(c.frequency);
        const mScore = monetaries.get(c.monetary);
        return { ...c, rScore, fScore, mScore, rfmScore: rScore + fScore + mScore, rfmSegment: getRFMSegment(rScore, fScore, mScore) };
    });
}

module.exports = { customerMetricsDate, buildScopedBookingAggregateSql, customerMetricsProjectionSql,
    mapCustomerBookingMetrics, loadCustomerBookingMetricRows, calculateRFMScores };
