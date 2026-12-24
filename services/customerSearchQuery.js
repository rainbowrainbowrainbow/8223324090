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

const PHONE_LIKE_QUERY = /^[\d\s+()\-./]+$/;
const MAX_SEARCH_TERMS = 8;
// A number typed next to a name counts as a phone fragment only from this length.
const MIN_PHONE_DIGITS_IN_TEXT = 4;

function normalizeSearchText(value) {
    return String(value ?? '').replace(/[’ʼ‘`´]/g, "'").replace(/\s+/g, ' ').trim();
}

/** Same apostrophe and whitespace folding for a stored column (trusted SQL only). */
function searchTextSql(column) {
    return `regexp_replace(translate(${column}, '’ʼ‘\`´', ''''''''''''), '[[:space:]]+', ' ', 'g')`;
}

/**
 * Splits a query into terms that must all match, in any order. A phone typed
 * with spaces or brackets stays one term.
 */
function customerSearchTerms(query) {
    const text = normalizeSearchText(query);
    if (!text) return [];
    if (PHONE_LIKE_QUERY.test(text)) return [{ text, phone: true }];
    return text.split(' ').slice(0, MAX_SEARCH_TERMS).map(word => ({
        text: word.replace(/^@+/, '') || word,
        phone: PHONE_LIKE_QUERY.test(word) && word.replace(/\D/g, '').length >= MIN_PHONE_DIGITS_IN_TEXT
    }));
}

function pushSearchPattern(params, term) {
    return `$${params.push(`%${term.text.replace(/[\\%_]/g, '\\$&')}%`)}`;
}

function customerChildrenSearchSql(patternRef, alias = 'c') {
    return `EXISTS (
        SELECT 1
        FROM customer_children cc_search
        WHERE cc_search.customer_id = ${alias}.id
          AND cc_search.business_context = COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
          AND ${searchTextSql('cc_search.name')} ILIKE ${patternRef}
    )`;
}

/** Only values a person sees; JSON keys and service fields are not searched. */
function customerSocialSearchSql(patternRef, alias = 'c') {
    const column = `${alias}.social_identities`;
    return `EXISTS (
        SELECT 1
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${column}) = 'array' THEN ${column} ELSE '[]'::jsonb END) AS social(item)
        WHERE social.item->>'handle' ILIKE ${patternRef} OR social.item->>'url' ILIKE ${patternRef}
    )`;
}

/** One term against one customer; `patternRef` comes from pushSearchPattern(). */
function customerTermSearchSql(term, patternRef, params, alias = 'c', { includeSocialIdentities = true } = {}) {
    return `(${searchTextSql(`${alias}.name`)} ILIKE ${patternRef} OR ${alias}.phone ILIKE ${patternRef} OR ${alias}.instagram ILIKE ${patternRef} OR ${searchTextSql(`${alias}.child_name`)} ILIKE ${patternRef}`
        + ` OR ${customerChildrenSearchSql(patternRef, alias)}`
        + (includeSocialIdentities ? ` OR ${customerSocialSearchSql(patternRef, alias)}` : '')
        + (term.phone ? customerPhoneSearchSql(term.text, params, alias) : '')
        + ')';
}

/** Shared text condition of the customer list and the customer quick search. */
function customerTextSearchSql(query, params, alias = 'c', options = {}) {
    return customerSearchTerms(query)
        .map(term => customerTermSearchSql(term, pushSearchPattern(params, term), params, alias, options))
        .join(' AND ') || 'TRUE';
}

/** Lead list search: every term matches the lead itself or a linked customer. */
function leadTextSearchSql(query, params) {
    const context = alias => `COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}')`;
    return customerSearchTerms(query).map(term => {
        const ref = pushSearchPattern(params, term);
        const leadPhone = term.phone ? customerPhoneSearchSql(term.text, params, 'l') : '';
        const customer = customerTermSearchSql(term, ref, params, 'c');
        return `(
            ${searchTextSql('l.client_name')} ILIKE ${ref}
            OR l.phone ILIKE ${ref}
            OR l.instagram ILIKE ${ref}${leadPhone}
            OR EXISTS (
                SELECT 1
                FROM customers c
                WHERE c.lead_id = l.id
                  AND ${context('c')} = ${context('l')}
                  AND ${customer}
            )
            OR EXISTS (
                SELECT 1
                FROM lead_customer_links lcl
                JOIN customers c ON c.id = lcl.customer_id
                WHERE lcl.lead_id = l.id
                  AND ${context('lcl')} = ${context('l')}
                  AND ${context('c')} = ${context('l')}
                  AND ${customer}
            )
        )`;
    }).join(' AND ') || 'TRUE';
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

    const params = [];
    const textSearch = customerTextSearchSql(q, params, 'c', { includeSocialIdentities });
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
                   AND ${textSearch}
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
    customerPhoneSearchSql,
    customerTextSearchSql,
    leadTextSearchSql
};
