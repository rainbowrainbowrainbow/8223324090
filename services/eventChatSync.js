'use strict';

/**
 * Event chat sync (scheduler job `checkEventChats`).
 *
 * It looks only at bookings that were created or edited in the last RECENT_CHANGE_MINUTES, so
 * there is no backfill of old bookings: a booking gets its chat at its first change. For each
 * such event it works out the staff users from the booking lines (line_id / second_animator
 * mapped through employee_profiles.staff_id, the same mapping as services/bookingVisibility.js)
 * and, when that set differs from the members the sync manages, calls
 * syncBookingChatMembers (one transaction per event). It never writes to bookings, so the
 * protected booking contract stays untouched. A repeat tick with no change does no writes.
 */

const config = require('../config/eventChat');
const { syncBookingChatMembers, uniquePositiveIds } = require('./bookingChatMembership');

const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
});

function kyivDate(value) {
    return DAY_FORMAT.format(value);
}

function sameSet(a, b) {
    const left = uniquePositiveIds(a);
    const right = uniquePositiveIds(b);
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

async function findRecentEvents(db, now) {
    const from = kyivDate(now);
    const to = kyivDate(new Date(now.getTime() + config.LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000));
    const since = new Date(now.getTime() - config.RECENT_CHANGE_MINUTES * 60 * 1000);
    const result = await db.query(
        `WITH roots AS (
             SELECT b.id, b.date
               FROM bookings b
              WHERE b.linked_to IS NULL
                AND b.date >= $1 AND b.date <= $2
                AND LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) NOT IN ('cancelled', 'canceled', 'deleted')
                AND EXISTS (
                    SELECT 1 FROM bookings x
                     WHERE (x.id = b.id OR x.linked_to = b.id)
                       AND GREATEST(COALESCE(x.updated_at, x.created_at), COALESCE(x.created_at, x.updated_at)) >= $3
                )
         )
         SELECT r.id, r.date,
                COALESCE((
                    SELECT array_agg(DISTINCT ep.user_id ORDER BY ep.user_id)
                      FROM bookings x
                      JOIN employee_profiles ep
                        ON COALESCE(ep.is_active, true) IS TRUE
                       AND ep.staff_id IS NOT NULL AND ep.user_id IS NOT NULL
                       AND (x.line_id = ep.staff_id::text OR x.second_animator = ep.staff_id::text)
                      JOIN users u ON u.id = ep.user_id AND COALESCE(u.is_active, true) IS TRUE
                     WHERE x.id = r.id OR x.linked_to = r.id
                ), '{}') AS staff_ids,
                COALESCE((
                    SELECT array_agg(m.user_id ORDER BY m.user_id)
                      FROM chat_channels c
                      JOIN chat_channel_members m ON m.channel_id = c.id AND m.managed_by = $4
                     WHERE c.linked_entity_type = 'booking' AND c.linked_entity_key = r.id AND COALESCE(c.is_archived, false) = false
                ), '{}') AS managed_ids,
                EXISTS (
                    SELECT 1 FROM chat_channels c
                     WHERE c.linked_entity_type = 'booking' AND c.linked_entity_key = r.id AND COALESCE(c.is_archived, false) = false
                ) AS has_channel
           FROM roots r
          ORDER BY r.date, r.id
          LIMIT $5`,
        [from, to, since, config.MEMBER_MANAGED_BY, config.MAX_PER_TICK * 3]
    );
    return result.rows;
}

async function runEventChatSync(db, deps = {}) {
    const stats = { checked: 0, synced: 0, failed: 0 };
    const enabled = deps.enabled === undefined ? config.EVENT_CHAT_ENABLED : deps.enabled;
    if (!enabled) return stats;
    const now = deps.now ? new Date(deps.now) : new Date();
    const sync = deps.sync || ((args) => syncBookingChatMembers(db, args));

    const events = await findRecentEvents(db, now);
    for (const event of events) {
        if (stats.synced >= config.MAX_PER_TICK) break;
        stats.checked += 1;
        const staff = uniquePositiveIds(event.staff_ids);
        const managed = uniquePositiveIds(event.managed_ids);
        // Nothing to do: staff already match, or there is no staff and no chat to clean up.
        if (sameSet(staff, managed) && (event.has_channel || !staff.length)) continue;
        try {
            await sync({
                bookingId: String(event.id),
                bookingDate: String(event.date),
                staffUserIds: staff,
                broadcast: deps.broadcast || null
            });
            stats.synced += 1;
        } catch (err) {
            stats.failed += 1;
            if (deps.log) deps.log.warn('event chat sync failed', { bookingId: event.id, error: err.message });
        }
    }
    return stats;
}

async function broadcastNotice(notice) {
    const { pool } = require('../db');
    const { mapMessageRow } = require('./chatService');
    const { broadcastToChannel } = require('./websocket');
    const full = await pool.query(
        `SELECT cm.*, u.username, u.name AS display_name,
                (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url
           FROM chat_messages cm JOIN users u ON u.id = cm.user_id
          WHERE cm.id = $1`,
        [notice.id]
    );
    if (full.rows[0]) await broadcastToChannel(notice.channelId, 'chat:message', mapMessageRow(full.rows[0]));
}

async function checkEventChats() {
    const { pool } = require('../db');
    return runEventChatSync(pool, { broadcast: broadcastNotice, log: require('../utils/logger').createLogger('event-chat-sync') });
}

module.exports = { checkEventChats, runEventChatSync, findRecentEvents, kyivDate };
