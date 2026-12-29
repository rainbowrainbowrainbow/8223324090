'use strict';

const { MEMBER_MANAGED_BY } = require('../config/eventChat');
const { lockChatQueue, nextChatSeq } = require('./chatSeq');

/**
 * Event (booking) chat membership follows the staff on the event.
 *
 * `syncBookingChatMembers` takes the DESIRED set of staff user ids for one booking and, in one
 * transaction, ends the membership of people who are no longer on the event, adds the new ones
 * and writes one system notice about the change. It never creates a channel. A transaction-scoped advisory lock per booking serializes parallel changes, so a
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

function buildNotice({ added, removed, names }) {
    const label = (ids) => ids.map((id) => names.get(id) || `#${id}`).join(', ');
    const parts = [];
    if (added.length) parts.push(`додано: ${label(added)}`);
    if (removed.length) parts.push(`прибрано: ${label(removed)}`);
    return `Склад події змінено — ${parts.join('; ')}`;
}

async function syncBookingChatMembers(pool, { bookingId, staffUserIds, broadcast = null, silent = false }) {
    const id = String(bookingId || '').trim();
    if (!id) {
        throw Object.assign(new Error('bookingId is required'), { statusCode: 400 });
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
        // No active chat: the manager decides whether an event has one, so nothing is created here.
        // This also covers a chat archived between the job's query and this transaction.
        if (!found.rows[0]) {
            await client.query('COMMIT');
            return { channelId: null, added: [], removed: [], unchanged: [] };
        }
        channelId = found.rows[0].id;
        // Before the member rows: a sender holds the queue and then updates its own member row.
        await lockChatQueue(client, channelId);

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

        // silent (backfill) never writes a notice, so nobody is pinged by it.
        if ((added.length || removed.length) && !silent) {
            const users = await client.query(
                "SELECT id, COALESCE(NULLIF(name, ''), username) AS display_name FROM users WHERE id = ANY($1::int[])",
                [[...added, ...removed]]
            );
            const names = new Map(users.rows.map((row) => [Number(row.id), row.display_name]));
            const seq = await nextChatSeq(client, channelId);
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

module.exports = { syncBookingChatMembers, buildNotice, uniquePositiveIds };
