'use strict';

const config = require('../config/businessGeneralChat');

/**
 * One general chat per business, with all active staff of that business as members.
 *
 * Staff is "a user whose account, business membership, organization membership, business and
 * organization are all active". `syncBusinessGeneralChat` takes one business and, in one
 * transaction, creates its channel when missing, adds missing staff and removes only the members
 * this sync added itself (marker `managed_by`) who are no longer staff. Nothing is written to the
 * channel as a message and nothing is pushed or broadcast, so creating or syncing it is silent.
 * An advisory lock per business serializes parallel runs; a repeated run changes nothing.
 * A channel an administrator archived is left archived.
 */

function uniquePositiveIds(values) {
    const seen = new Set();
    for (const value of values || []) {
        const id = Number(value);
        if (Number.isSafeInteger(id) && id > 0) seen.add(id);
    }
    return [...seen].sort((a, b) => a - b);
}

function channelSlug(contextKey) {
    return `general-${String(contextKey).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 50);
}

function channelName(label) {
    return `#Загальний чат${label ? ` · ${label}` : ''}`.slice(0, 100);
}

function isEnabled() {
    return config.BUSINESS_GENERAL_CHAT_ENABLED === true;
}

async function listChatBusinesses(db) {
    const result = await db.query(
        `SELECT b.id, b.context_key, COALESCE(NULLIF(b.short_label, ''), b.label) AS label
           FROM businesses b
           JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
          WHERE b.status = 'active' AND b.modules ? $1
          ORDER BY b.id`,
        [config.REQUIRED_MODULE]
    );
    return result.rows;
}

async function loadBusinessStaffUserIds(db, businessId) {
    const result = await db.query(
        `SELECT DISTINCT u.id
           FROM business_memberships bm
           JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id AND b.status = 'active'
           JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
           JOIN organization_memberships om ON om.organization_id = o.id AND om.user_id = bm.user_id AND om.is_active IS TRUE
           JOIN users u ON u.id = bm.user_id AND u.is_active IS TRUE
          WHERE bm.business_id = $1 AND bm.is_active IS TRUE`,
        [businessId]
    );
    return uniquePositiveIds(result.rows.map((row) => row.id));
}

/** Id of the live general chat of a business, or null. */
async function findBusinessGeneralChannelId(db, contextKey) {
    const result = await db.query(
        `SELECT id FROM chat_channels
          WHERE linked_entity_type = $1 AND linked_entity_key = $2 AND COALESCE(is_archived, false) = false
          ORDER BY id LIMIT 1`,
        [config.LINKED_ENTITY_TYPE, String(contextKey)]
    );
    return result.rows[0] ? Number(result.rows[0].id) : null;
}

async function syncBusinessGeneralChat(pool, { businessId, contextKey, label = '', staffUserIds }) {
    const key = String(contextKey || '').trim();
    if (!key) throw Object.assign(new Error('contextKey is required'), { statusCode: 400 });
    const desired = uniquePositiveIds(staffUserIds);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`business_general_chat:${key}`]);

        const found = await client.query(
            `SELECT id, COALESCE(is_archived, false) AS is_archived FROM chat_channels
              WHERE linked_entity_type = $1 AND linked_entity_key = $2
              ORDER BY COALESCE(is_archived, false), id LIMIT 1`,
            [config.LINKED_ENTITY_TYPE, key]
        );
        let channelId;
        let created = false;
        if (found.rows[0]) {
            if (found.rows[0].is_archived === true) {
                await client.query('COMMIT');
                return { channelId: null, created: false, archived: true, added: [], removed: [], unchanged: [] };
            }
            channelId = found.rows[0].id;
        } else {
            if (!desired.length) {
                await client.query('COMMIT');
                return { channelId: null, created: false, archived: false, added: [], removed: [], unchanged: [] };
            }
            // created_by stays empty: nobody becomes the "owner" of the company-wide chat by accident.
            const insert = await client.query(
                `INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_key, created_by)
                 VALUES ($1, $2, '', false, 'general', $3, $4, NULL)
                 ON CONFLICT (slug) DO NOTHING
                 RETURNING id`,
                [channelSlug(key), channelName(label), config.LINKED_ENTITY_TYPE, key]
            );
            // A foreign channel already owns the slug: never take it over, report instead.
            if (!insert.rows[0]) throw Object.assign(new Error('general chat slug is taken by another channel'), { statusCode: 409 });
            channelId = insert.rows[0].id;
            created = true;
        }

        const current = await client.query(
            'SELECT user_id, managed_by FROM chat_channel_members WHERE channel_id = $1',
            [channelId]
        );
        const currentIds = uniquePositiveIds(current.rows.map((row) => row.user_id));
        const managedIds = uniquePositiveIds(current.rows.filter((row) => row.managed_by === config.MEMBER_MANAGED_BY).map((row) => row.user_id));
        const added = desired.filter((userId) => !currentIds.includes(userId));
        const removed = managedIds.filter((userId) => !desired.includes(userId));

        if (removed.length) {
            await client.query(
                'DELETE FROM chat_channel_members WHERE channel_id = $1 AND managed_by = $3 AND user_id = ANY($2::int[])',
                [channelId, removed, config.MEMBER_MANAGED_BY]
            );
        }
        if (added.length) {
            await client.query(
                `INSERT INTO chat_channel_members (channel_id, user_id, managed_by)
                 SELECT $1, unnest($2::int[]), $3
                 ON CONFLICT DO NOTHING`,
                [channelId, added, config.MEMBER_MANAGED_BY]
            );
        }
        await client.query('COMMIT');
        return {
            channelId, created, archived: false, added, removed,
            unchanged: desired.filter((userId) => currentIds.includes(userId))
        };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* connection already gone */ }
        throw err;
    } finally {
        client.release();
    }
}

async function runBusinessGeneralChatSync(db, deps = {}) {
    const stats = { checked: 0, synced: 0, failed: 0 };
    const enabled = deps.enabled === undefined ? isEnabled() : deps.enabled;
    if (!enabled) return stats;
    const sync = deps.sync || ((args) => syncBusinessGeneralChat(db, args));
    const businesses = await listChatBusinesses(db);
    for (const business of businesses.slice(0, config.MAX_BUSINESSES_PER_TICK)) {
        stats.checked += 1;
        try {
            const staffUserIds = await loadBusinessStaffUserIds(db, business.id);
            await sync({ businessId: business.id, contextKey: business.context_key, label: business.label, staffUserIds });
            stats.synced += 1;
        } catch (err) {
            stats.failed += 1;
            if (deps.log) deps.log.warn('business general chat sync failed', { business: business.context_key, error: err.message });
        }
    }
    return stats;
}

async function checkBusinessGeneralChat() {
    const { pool } = require('../db');
    return runBusinessGeneralChatSync(pool, { log: require('../utils/logger').createLogger('business-general-chat') });
}

module.exports = {
    checkBusinessGeneralChat, runBusinessGeneralChatSync, syncBusinessGeneralChat,
    findBusinessGeneralChannelId, loadBusinessStaffUserIds, listChatBusinesses, channelSlug, isEnabled
};
