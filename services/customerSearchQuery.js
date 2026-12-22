'use strict';

const {
    buildScopedBookingAggregateSql,
    customerMetricsDate,
    customerMetricsProjectionSql
} = require('./customerBookingMetrics');
const {
    DEFAULT_BUSINESS_CONTEXT,
    pushBusinessScopeCondition
} = require('./businessContext');
const { normalizedPhoneSql, phoneSearchDigits } = require('./phone');

/**
 * Builds the phone part of a customer search: `0…`, `380…` and `+380 (..)`
 * stored rows all match `0…`/`+380…`/spaced queries (X-01) without a backfill.
 * A cheap LIKE on the raw column (digits in order, national part only) keeps
 * the regexp normalization off rows that cannot match.
 */
function customerPhoneSearchSql(query, params, alias = 'c') {
    const digits = phoneSearchDigits(query);
    if (digits.length < 2) return '';
    const nationalPart = digits.startsWith('380') ? digits.slice(2) : digits;
    const normalizedPattern = params.push(`%${digits}%`);
    const digitSubsequence = params.push(`%${nationalPart.split('').join('%')}%`);
    return ` OR CASE WHEN ${alias}.phone LIKE $${digitSubsequence}
            THEN ${normalizedPhoneSql(`${alias}.phone`)} LIKE $${normalizedPattern}
            ELSE FALSE END`;
}

function customerChildrenSearchSql(patternRef, alias = 'c') {
    return `EXISTS (
        SELECT 1
        FROM customer_children cc_search
        WHERE cc_search.customer_id = ${alias}.id
          AND cc_search.business_context = COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
          AND regexp_replace(cc_search.name, '[[:space:]]+', ' ', 'g') ILIKE ${patternRef}
    )`;
}

function buildCustomerSearchQuery({
    query,
    businessContext = DEFAULT_BUSINESS_CONTEXT,
    user = null,
    includeSocialIdentities = true,
    allowShortSearch = false,
    includeLoyaltyTier = false,
    limit = 20
} = {}) {
    const q = String(query || '').trim().replace(/\s+/g, ' ');
    if (!allowShortSearch && q.length < 2) {
        return null;
    }

    const pattern = `%${q}%`;
    const instagramHandle = q.replace(/^@+/, '').trim();
    const params = [pattern];
    const phoneSearchSql = customerPhoneSearchSql(q, params, 'c');
    const instagramHandleSql = instagramHandle && instagramHandle !== q
        ? ` OR c.instagram ILIKE $${params.push(`%${instagramHandle}%`)}`
        : '';
    const socialIdentitySearch = includeSocialIdentities
        ? ' OR c.social_identities::text ILIKE $1'
        : '';
    const childrenSearch = ` OR ${customerChildrenSearchSql('$1', 'c')}`;
    const contextSql = pushBusinessScopeCondition(params, businessContext, 'c', { exposeColumn: true });
    const boundedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const asOf = customerMetricsDate();
    // Choose the visit plan from the actual number of matches in the same snapshot.
    const visits = buildScopedBookingAggregateSql(user, params, 'b', businessContext, {
        asOf, lastVisitOnly: true, matchedCustomers: true
    });
    const bookingAgg = buildScopedBookingAggregateSql(user, params, 'b', businessContext, {
        asOf, customerAlias: 'c'
    });

    return {
        q,
        params,
        sql: `WITH matched AS MATERIALIZED (
                 SELECT c.id FROM customers c
                 WHERE ${contextSql}
                   AND c.archived_at IS NULL
                   AND (regexp_replace(c.name, '[[:space:]]+', ' ', 'g') ILIKE $1 OR c.phone ILIKE $1 OR c.instagram ILIKE $1 OR regexp_replace(c.child_name, '[[:space:]]+', ' ', 'g') ILIKE $1${childrenSearch}${phoneSearchSql}${instagramHandleSql}${socialIdentitySearch})
             ), visits AS MATERIALIZED (${visits.sql}), ranked AS MATERIALIZED (
                 SELECT v.id, v.real_last_visit
                 FROM (
                     SELECT m.id, history.real_last_visit
                     FROM matched m
                     LEFT JOIN visits history ON history.customer_id = m.id
                     ORDER BY m.id
                 ) v
                 ORDER BY v.real_last_visit DESC NULLS LAST
                 LIMIT ${boundedLimit}
             )
             SELECT c.id, c.name, c.phone, c.instagram, c.child_name, c.child_birthday, c.business_context,
                    c.source, c.notes, ${includeLoyaltyTier ? 'c.loyalty_tier_id,' : ''} ${customerMetricsProjectionSql()}
             FROM ranked r
             JOIN customers c ON c.id = r.id
             LEFT JOIN LATERAL (${bookingAgg.sql}) b_agg ON TRUE
             ORDER BY r.real_last_visit DESC NULLS LAST`
    };
}

module.exports = {
    buildCustomerSearchQuery,
    customerPhoneSearchSql
};
