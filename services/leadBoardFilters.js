'use strict';

/**
 * Lead board filters (clients/leads audit S5: L-02, L-03, L-05, L-06, L-11, X-10).
 *
 * Read-only helpers shared by the lead list, stats and bulk routes:
 * - QA/test lead detection by source (X-10: tag and hide, never delete);
 * - service account detection for the assignee list (X-10);
 * - open vs finished pipeline stages (L-03, L-05);
 * - whitelisted list sorting (L-06);
 * - the "return later" reminder interaction type (L-11).
 */

const LEAD_OPEN_STAGES = Object.freeze(['new', 'contacted', 'info_sent', 'deal', 'deposit_received', 'waiting']);
const LEAD_FINISHED_STAGES = Object.freeze(['completed', 'closed', 'lost']);
const LEAD_RETURN_LATER_TYPE = 'return_later';
const LEAD_BULK_MAX_IDS = 200;

// Sources written by QA runs and test integrations, e.g. codex_live_qa,
// maysternya_site_test, smoke-e2e. Matched as a separate token, so a real
// source such as "contest" or "latest_promo" is not treated as test data.
const QA_LEAD_SOURCE_TOKENS = Object.freeze(['qa', 'test', 'tests', 'testing', 'e2e', 'smoke', 'sandbox']);
const QA_LEAD_SOURCE_PG_PATTERN = `(^|[_.:-])(${QA_LEAD_SOURCE_TOKENS.join('|')})([_.:-]|$)`;
const QA_LEAD_SOURCE_JS_PATTERN = new RegExp(`(^|[_.:-])(${QA_LEAD_SOURCE_TOKENS.join('|')})([_.:-]|$)`, 'i');

// Service and QA accounts that must not be offered as lead owners:
// codex_verifier, "Hermes Integration Bot", "Test Manager", "Codex QA", "Test Admin".
const SERVICE_ACCOUNT_TOKENS = Object.freeze([
    'qa', 'test', 'tester', 'bot', 'verifier', 'integration', 'codex', 'hermes', 'service', 'system', 'robot'
]);
const SERVICE_ACCOUNT_PG_PATTERN = `(^|[[:space:]_.@-])(${SERVICE_ACCOUNT_TOKENS.join('|')})([[:space:]_.@-]|$)`;
const SERVICE_ACCOUNT_JS_PATTERN = new RegExp(`(^|[\\s_.@-])(${SERVICE_ACCOUNT_TOKENS.join('|')})([\\s_.@-]|$)`, 'i');

// EG-L24: today and future celebrations first (Kyiv day), then past ones from the latest, then leads without a date.
const EVENT_UPCOMING_SQL = "l.event_date >= (NOW() AT TIME ZONE 'Europe/Kyiv')::date";
const EVENT_NEAREST_FIRST_SQL = `CASE WHEN ${EVENT_UPCOMING_SQL} THEN 0 WHEN l.event_date IS NOT NULL THEN 1 ELSE 2 END,`
    + ` CASE WHEN ${EVENT_UPCOMING_SQL} THEN l.event_date END ASC NULLS LAST, l.event_date DESC NULLS LAST`;

const LEAD_LIST_SORTS = Object.freeze({
    created_desc: 'l.created_at DESC, l.id DESC',
    created_asc: 'l.created_at ASC, l.id ASC',
    event_asc: `${EVENT_NEAREST_FIRST_SQL}, l.created_at DESC, l.id DESC`,
    event_desc: 'l.event_date DESC NULLS LAST, l.created_at DESC, l.id DESC',
    return_asc: 'lead_activity.return_at ASC NULLS LAST, l.created_at DESC, l.id DESC'
});

function columnRef(alias, column) {
    return alias ? `${alias}.${column}` : column;
}

function qaLeadSql(alias = 'l') {
    return `(COALESCE(${columnRef(alias, 'source')}, '') ~* '${QA_LEAD_SOURCE_PG_PATTERN}'`
        + ` OR COALESCE(${columnRef(alias, 'source_channel')}, '') ~* '${QA_LEAD_SOURCE_PG_PATTERN}')`;
}

function isQaLeadSource(...values) {
    return values.some(value => QA_LEAD_SOURCE_JS_PATTERN.test(String(value || '').trim()));
}

function serviceAccountSql(alias = 'users') {
    return `(COALESCE(${columnRef(alias, 'username')}, '') ~* '${SERVICE_ACCOUNT_PG_PATTERN}'`
        + ` OR COALESCE(${columnRef(alias, 'name')}, '') ~* '${SERVICE_ACCOUNT_PG_PATTERN}')`;
}

function isServiceAccount(user = {}) {
    return [user.username, user.name].some(value => SERVICE_ACCOUNT_JS_PATTERN.test(String(value || '').trim()));
}

function isTruthyFlag(value) {
    return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

function normalizeLeadListSort(value) {
    const key = String(value || '').trim();
    return Object.prototype.hasOwnProperty.call(LEAD_LIST_SORTS, key) ? key : '';
}

function leadListSortSql(value) {
    return LEAD_LIST_SORTS[normalizeLeadListSort(value) || 'created_desc'];
}

function leadOpenStageTotal(stageStats = {}) {
    return LEAD_OPEN_STAGES.reduce((sum, stage) => sum + (Number(stageStats?.[stage]) || 0), 0);
}

function leadConversionRate(created, booked) {
    const total = Math.max(0, Number(created) || 0);
    const done = Math.max(0, Math.min(total, Number(booked) || 0));
    return total > 0 ? Math.round((done / total) * 100) : null;
}

function normalizeLeadBulkIds(value) {
    const raw = Array.isArray(value) ? value : [];
    const ids = [];
    const seen = new Set();
    for (const item of raw) {
        const id = Number(item);
        if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
    }
    return ids;
}

function normalizeIsoDate(value) {
    const text = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const parsed = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) return null;
    return text;
}

module.exports = {
    LEAD_OPEN_STAGES,
    LEAD_FINISHED_STAGES,
    LEAD_RETURN_LATER_TYPE,
    LEAD_BULK_MAX_IDS,
    LEAD_LIST_SORTS,
    QA_LEAD_SOURCE_PG_PATTERN,
    SERVICE_ACCOUNT_PG_PATTERN,
    qaLeadSql,
    isQaLeadSource,
    serviceAccountSql,
    isServiceAccount,
    isTruthyFlag,
    normalizeLeadListSort,
    leadListSortSql,
    leadOpenStageTotal,
    leadConversionRate,
    normalizeLeadBulkIds,
    normalizeIsoDate
};
