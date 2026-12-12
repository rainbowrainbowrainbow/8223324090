'use strict';

/**
 * CRM presence (dashboard decision D-02 = B).
 *
 * "Online" means a real user interaction in the CRM (pointer, key press or a page
 * becoming visible) within the last five minutes. Only `POST /api/presence/ping`
 * records an interaction; background polling and other authenticated requests do
 * not. The map lives in memory: after a restart people reappear within a minute of
 * their next interaction, which is accepted for a five-minute window.
 *
 * Every presence consumer (team_online, staff_today) uses `listOnline` so there is
 * one definition of online and one business filter (D-03).
 */

const { DEFAULT_BUSINESS_CONTEXT, normalizeBusinessContext } = require('./businessContext');
const { businessUserAccessSql } = require('./businessUserAccess');

const ONLINE_WINDOW_MS = 5 * 60 * 1000;
const CLIENT_PING_INTERVAL_MS = 60 * 1000;
const LAST_SEEN_WRITE_INTERVAL_MS = 60 * 1000;
const ENTRY_TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 10000;

const entries = new Map();

function normalizePresenceUserId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function nowMs(now) {
    if (now instanceof Date) return now.getTime();
    const value = Number(now);
    return Number.isFinite(value) ? value : Date.now();
}

function pruneEntries(now) {
    const current = nowMs(now);
    for (const [userId, entry] of entries) {
        if (current - entry.lastInteractionAt > ENTRY_TTL_MS) entries.delete(userId);
    }
    if (entries.size <= MAX_ENTRIES) return;
    const oldestFirst = [...entries.entries()].sort((a, b) => a[1].lastInteractionAt - b[1].lastInteractionAt);
    oldestFirst.slice(0, entries.size - MAX_ENTRIES).forEach(([userId]) => entries.delete(userId));
}

/**
 * Records one real interaction. Returns whether the caller should also persist
 * `users.last_seen_at` (at most once per minute per user).
 */
function recordInteraction(userId, { businessContext = null, now = Date.now() } = {}) {
    const id = normalizePresenceUserId(userId);
    if (!id) return { accepted: false, persist: false };
    const current = nowMs(now);
    const previous = entries.get(id);
    const lastPersistAt = previous?.lastPersistAt || 0;
    const persist = current - lastPersistAt >= LAST_SEEN_WRITE_INTERVAL_MS;
    entries.set(id, {
        lastInteractionAt: Math.max(current, previous?.lastInteractionAt || 0),
        businessContext: businessContext ? normalizeBusinessContext(businessContext) : (previous?.businessContext || null),
        lastPersistAt: persist ? current : lastPersistAt
    });
    if (entries.size > MAX_ENTRIES || !previous) pruneEntries(current);
    return { accepted: true, persist, lastInteractionAt: new Date(current).toISOString() };
}

function getLastInteractionAt(userId) {
    const entry = entries.get(normalizePresenceUserId(userId));
    return entry ? new Date(entry.lastInteractionAt).toISOString() : null;
}

function isOnline(userId, { windowMs = ONLINE_WINDOW_MS, now = Date.now() } = {}) {
    const entry = entries.get(normalizePresenceUserId(userId));
    if (!entry) return false;
    const age = nowMs(now) - entry.lastInteractionAt;
    return age >= 0 && age <= windowMs;
}

/** User ids with an interaction inside the window, newest first. Not business-scoped. */
function onlineUserIds({ windowMs = ONLINE_WINDOW_MS, now = Date.now() } = {}) {
    const current = nowMs(now);
    return [...entries.entries()]
        .filter(([, entry]) => {
            const age = current - entry.lastInteractionAt;
            return age >= 0 && age <= windowMs;
        })
        .sort((a, b) => b[1].lastInteractionAt - a[1].lastInteractionAt)
        .map(([userId]) => userId);
}

/**
 * SQL condition: the user row `alias` belongs to the actor's active business.
 * Membership businesses use business_memberships (shared helper); legacy
 * businesses use `users.business_contexts`.
 */
function businessMemberFilterSql(actor, params, alias = 'u', businessScope = null) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid user SQL alias');
    const access = businessUserAccessSql(actor, params, alias, businessScope);
    if (access.membershipMode) return access.condition;
    const context = normalizeBusinessContext(
        (typeof businessScope === 'string' ? businessScope : businessScope?.activeContext)
        || actor?.activeBusinessMembership?.businessContext
        || DEFAULT_BUSINESS_CONTEXT
    );
    params.push(context);
    return `${access.condition} AND $${params.length}::text = ANY(COALESCE(${alias}.business_contexts, ARRAY['${DEFAULT_BUSINESS_CONTEXT}']::text[]))`;
}

/**
 * Online members of the actor's active business.
 * Returns [{ userId, lastInteractionAt }] newest first.
 */
async function listOnline({ db, actor, businessContext = null, businessScope = null, windowMs = ONLINE_WINDOW_MS, now = Date.now() } = {}) {
    const ids = onlineUserIds({ windowMs, now });
    if (!ids.length || !db) return [];
    const params = [ids];
    const scope = businessScope || businessContext;
    const filter = businessMemberFilterSql(actor, params, 'u', scope);
    const result = await db.query(
        `SELECT u.id FROM users u
         WHERE u.id = ANY($1::int[]) AND COALESCE(u.is_active, true) = true ${filter}`,
        params
    );
    const allowed = new Set(result.rows.map(row => Number(row.id)));
    return ids.filter(id => allowed.has(id)).map(userId => ({ userId, lastInteractionAt: getLastInteractionAt(userId) }));
}

async function persistLastSeen(db, userId) {
    const id = normalizePresenceUserId(userId);
    if (!id || !db) return false;
    await db.query('UPDATE users SET last_seen_at = NOW() WHERE id = $1', [id]);
    return true;
}

function resetPresenceForTest() {
    entries.clear();
}

module.exports = {
    CLIENT_PING_INTERVAL_MS,
    LAST_SEEN_WRITE_INTERVAL_MS,
    ONLINE_WINDOW_MS,
    businessMemberFilterSql,
    getLastInteractionAt,
    isOnline,
    listOnline,
    onlineUserIds,
    persistLastSeen,
    recordInteraction,
    resetPresenceForTest
};
