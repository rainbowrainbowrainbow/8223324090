'use strict';

const { leadConversionRate, qaLeadSql } = require('./leadBoardFilters');

const LEAD_PATH_DAYS = 30;
const RESPONSE_BUCKETS = Object.freeze(['upTo15m', 'upTo1h', 'upTo4h', 'upTo24h', 'over24h']);
// Stages a lead can only be in after the team has talked to the client.
const ANSWERED_STAGES_SQL = "('contacted', 'info_sent', 'deal', 'deposit_received', 'waiting', 'completed')";
const OFFERED_STAGES_SQL = "('info_sent', 'deal', 'deposit_received', 'waiting', 'completed')";

/**
 * Leads created in the last 30 days next to the 30 days before.
 *
 * - "booked" is the same rule as conversion30d on the leads board.
 * - The previous period is counted as it stood 30 days ago. Without that, its
 *   leads would have had twice as long to get an answer or a booking.
 * - A response time exists only when the CRM recorded the answer itself: a call,
 *   a message a person sent from the inbox, or a move to "contacted"/"info_sent".
 *   A lead that was answered in some other way still counts as answered.
 * - An answer that is not later than the lead itself (a lead typed in after the
 *   call, or created in the middle of a chat) has no response time.
 */
function buildLeadPathQuery(scopeSql) {
    return `
        WITH cohort AS (
            SELECT l.id, l.created_at, l.business_context,
                   COALESCE(NULLIF(l.pipeline_stage, ''), 'new') AS stage,
                   l.booked_at,
                   (NULLIF(l.booking_id::text, '') IS NOT NULL OR l.booked_at IS NOT NULL) AS has_booking,
                   l.created_at >= NOW() - INTERVAL '${LEAD_PATH_DAYS} days' AS is_current,
                   CASE WHEN l.created_at >= NOW() - INTERVAL '${LEAD_PATH_DAYS} days'
                        THEN NOW() ELSE NOW() - INTERVAL '${LEAD_PATH_DAYS} days' END::timestamp AS as_of
            FROM leads l
            WHERE ${scopeSql}
              AND COALESCE(NULLIF(l.lead_type, ''), 'quality') = 'quality'
              AND l.created_at >= NOW() - INTERVAL '${LEAD_PATH_DAYS * 2} days'
              AND NOT ${qaLeadSql('l')}
        ),
        facts AS (
            SELECT c.id, c.is_current, c.created_at,
                   (c.has_booking AND (c.booked_at IS NULL OR c.booked_at <= c.as_of)) AS booked,
                   CASE WHEN c.has_booking THEN c.booked_at END AS booked_at,
                   (COALESCE(log.offered, false) OR (c.is_current AND c.stage IN ${OFFERED_STAGES_SQL})) AS offered,
                   (COALESCE(log.answered, false) OR message.at IS NOT NULL
                       OR (c.is_current AND c.stage IN ${ANSWERED_STAGES_SQL})) AS answered,
                   LEAST(log.first_at, message.at) AS answered_at
            FROM cohort c
            LEFT JOIN LATERAL (
                SELECT BOOL_OR(li.type = 'call' OR li.details->>'newStage' IN ${ANSWERED_STAGES_SQL}) AS answered,
                       BOOL_OR(li.details->>'newStage' IN ${OFFERED_STAGES_SQL}) AS offered,
                       MIN(li.created_at) FILTER (
                           WHERE li.type = 'call' OR li.details->>'newStage' IN ('contacted', 'info_sent')
                       ) AS first_at
                FROM lead_interactions li
                WHERE li.lead_id = c.id
                  AND li.type IN ('call', 'status_change')
                  AND li.created_at <= c.as_of
            ) log ON true
            LEFT JOIN LATERAL (
                SELECT MIN(cm.created_at) AS at
                FROM lead_conversation_links link
                JOIN conversation_messages cm ON cm.conversation_id = link.conversation_id
                WHERE link.lead_id = c.id
                  AND link.business_context = COALESCE(c.business_context, 'event_genix')
                  AND cm.direction = 'outbound'
                  AND cm.delivery_status IN ('accepted', 'delivered', 'read')
                  AND COALESCE(cm.meta->>'botEvent', 'false') <> 'true'
                  AND cm.created_at >= c.created_at - INTERVAL '1 day'
                  AND cm.created_at <= c.as_of
            ) message ON true
        ),
        steps AS (
            SELECT is_current, booked,
                   (booked OR offered) AS offered,
                   (booked OR offered OR answered) AS answered,
                   CASE WHEN answered_at > created_at AND (booked_at IS NULL OR answered_at <= booked_at)
                        THEN EXTRACT(EPOCH FROM (answered_at - created_at)) / 60 END AS minutes
            FROM facts
        )
        SELECT is_current,
               COUNT(*)::int AS created,
               COUNT(*) FILTER (WHERE answered)::int AS answered,
               COUNT(*) FILTER (WHERE offered)::int AS offered,
               COUNT(*) FILTER (WHERE booked)::int AS booked,
               COUNT(minutes)::int AS timed,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY minutes) AS median_minutes,
               COUNT(*) FILTER (WHERE minutes <= 15)::int AS "upTo15m",
               COUNT(*) FILTER (WHERE minutes > 15 AND minutes <= 60)::int AS "upTo1h",
               COUNT(*) FILTER (WHERE minutes > 60 AND minutes <= 240)::int AS "upTo4h",
               COUNT(*) FILTER (WHERE minutes > 240 AND minutes <= 1440)::int AS "upTo24h",
               COUNT(*) FILTER (WHERE minutes > 1440)::int AS "over24h"
        FROM steps
        GROUP BY is_current`;
}

// Same rule as GET /api/leads/hot, without its 24-hour limit and page size.
function buildWaitingLeadsQuery(scopeSql) {
    return `
        SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE l.created_at < NOW() - INTERVAL '24 hours')::int AS over_day
        FROM leads l
        WHERE ${scopeSql}
          AND COALESCE(NULLIF(l.pipeline_stage, ''), 'new') = 'new'
          AND COALESCE(NULLIF(l.lead_type, ''), 'quality') = 'quality'
          AND NOT ${qaLeadSql('l')}`;
}

function shapePeriod(row = {}) {
    const count = key => Number(row[key]) || 0;
    const median = row.median_minutes;
    return {
        created: count('created'),
        answered: count('answered'),
        offered: count('offered'),
        booked: count('booked'),
        rate: leadConversionRate(count('created'), count('booked')),
        timed: count('timed'),
        medianMinutes: median === null || median === undefined ? null : Math.round(Number(median)),
        buckets: Object.fromEntries(RESPONSE_BUCKETS.map(key => [key, count(key)]))
    };
}

async function loadLeadPathStats(queryable, { scopeSql, params }) {
    const [path, waiting] = await Promise.all([
        queryable.query(buildLeadPathQuery(scopeSql), params),
        queryable.query(buildWaitingLeadsQuery(scopeSql), params)
    ]);
    return {
        days: LEAD_PATH_DAYS,
        current: shapePeriod(path.rows.find(row => row.is_current === true)),
        previous: shapePeriod(path.rows.find(row => row.is_current === false)),
        waiting: {
            total: Number(waiting.rows[0]?.total) || 0,
            overDay: Number(waiting.rows[0]?.over_day) || 0
        }
    };
}

module.exports = { LEAD_PATH_DAYS, RESPONSE_BUCKETS, loadLeadPathStats };
