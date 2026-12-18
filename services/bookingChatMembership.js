'use strict';

const { MEMBER_MANAGED_BY } = require('../config/eventChat');

/**
 * Event (booking) chat membership follows the staff on the event.
 *
 * `syncBookingChatMembers` takes the DESIRED set of staff user ids for one booking and, in one
 * transaction, creates the event channel when it does not exist yet, ends the membership of
 * people who are no longer on the event, adds the new ones and writes one system notice about
 * the change. A transaction-scoped advisory lock per booking serializes parallel changes, so a
 * replace-animator edit and a retry can never leave a half-changed member list. The function
 * does not read or change any booking field: callers compute the staff set from the canonical
 * booking modules (the protected booking contract stays untouched).
 */

function uniquePositiveIds(values) {
    const seen = new Set();
    for (const value of values || []) {
        const id = Number(value);
        if (Number.isSafeInteger(id) && id > 0) seen.add(id);
    }
    return [...seen].sort((a, b) => a - b);
}

function channelSlug(bookingDate, bookingId) {
    return `event-${bookingDate}-${bookingId}`;
}

function buildNotice({ added, removed, names }) {
    const label = (ids) => ids.map((id) => names.get(id) || `#${id}`).join(', ');
    const parts = [];
    if (added.length) parts.push(`додано: ${label(added)}`);
    if (removed.length) parts.push(`прибрано: ${label(removed)}`);
    return `Склад події змінено — ${parts.join('; ')}`;
}

async function syncBookingChatMembers(pool, { bookingId, bookingDate, staffUserIds, actorUserId = null, broadcast = null, silent = false }) {
    const id = String(bookingId || '').trim();
    const date = String(bookingDate || '').trim();
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw Object.assign(new Error('bookingId and bookingDate (YYYY-MM-DD) are required'), { statusCode: 400 });
    }
    const desired = uniquePositiveIds(staffUserIds);
    const client = await pool.connect();
    let notice = null;
    let channelId = null;
    let result;
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`booking_chat_members:${id}`]);

        const found = await client.query(
            `SELECT id FROM chat_channels
              WHERE linked_entity_type = 'booking' AND linked_entity_key = $1 AND COALESCE(is_archived, false) = false
              ORDER BY id LIMIT 1`,
            [id]
        );
        let created = false;
        if (found.rows[0]) {
            channelId = found.rows[0].id;
        } else {
            if (!desired.length) {
                await client.query('COMMIT');
                return { channelId: null, created: false, added: [], removed: [], unchanged: [] };
            }
            const insert = await client.query(
                `INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_key, created_by)
                 VALUES ($1, $2, '', false, 'booking', 'booking', $3, $4)
                 ON CONFLICT (slug) DO UPDATE SET updated_at = NOW(),
                     linked_entity_key = COALESCE(chat_channels.linked_entity_key, EXCLUDED.linked_entity_key)
                 RETURNING id`,
                [channelSlug(date, id), `#event-${date}-${id}`, id, actorUserId || desired[0]]
            );
            channelId = insert.rows[0].id;
            created = true;
        }

        const current = await client.query(
            'SELECT user_id, managed_by FROM chat_channel_members WHERE channel_id = $1',
            [channelId]
        );
        const currentIds = uniquePositiveIds(current.rows.map((row) => row.user_id));
        // Only members this sync added are ever removed; people who joined by hand stay.
        const managedIds = uniquePositiveIds(current.rows.filter((row) => row.managed_by === MEMBER_MANAGED_BY).map((row) => row.user_id));
        const added = desired.filter((userId) => !currentIds.includes(userId));
        const removed = managedIds.filter((userId) => !desired.includes(userId));

        if (removed.length) {
            await client.query(
                'DELETE FROM chat_channel_members WHERE channel_id = $1 AND managed_by = $3 AND user_id = ANY($2::int[])',
                [channelId, removed, MEMBER_MANAGED_BY]
            );
        }
        if (added.length) {
            await client.query(
                `INSERT INTO chat_channel_members (channel_id, user_id, managed_by)
                 SELECT $1, unnest($2::int[]), $3
                 ON CONFLICT DO NOTHING`,
                [channelId, added, MEMBER_MANAGED_BY]
            );
        }

        // A brand-new channel needs no notice: everyone in it is "added" by definition.
        // silent (backfill) never writes a notice, so nobody is pinged by it.
        if ((added.length || removed.length) && !created && !silent) {
            const users = await client.query(
                "SELECT id, COALESCE(NULLIF(name, ''), username) AS display_name FROM users WHERE id = ANY($1::int[])",
                [[...added, ...removed]]
            );
            const names = new Map(users.rows.map((row) => [Number(row.id), row.display_name]));
            const seq = (await client.query('SELECT next_chat_seq($1) AS seq', [channelId])).rows[0].seq;
            const bot = await client.query(
                "SELECT id FROM users WHERE username = 'openclaw' OR role = 'admin' ORDER BY (username = 'openclaw') DESC, id LIMIT 1"
            );
            const saved = await client.query(
                `INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, content_type, metadata)
                 VALUES ($1, $2, $3, $4, true, 'system', $5)
                 RETURNING id`,
                [channelId, bot.rows[0]?.id || 1, seq, buildNotice({ added, removed, names }),
                    JSON.stringify({ bookingChatMembers: { added, removed } })]
            );
            notice = { id: saved.rows[0].id, channelId };
        }
        await client.query('COMMIT');
        result = {
            channelId,
            created,
            added,
            removed,
            unchanged: desired.filter((userId) => currentIds.includes(userId))
        };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* connection already gone */ }
        throw err;
    } finally {
        client.release();
    }
    if (notice && typeof broadcast === 'function') {
        try { await broadcast(notice); } catch (_) { /* stored message is visible on the next load */ }
    }
    return result;
}

module.exports = { syncBookingChatMembers, buildNotice, uniquePositiveIds, channelSlug };
