'use strict';

/**
 * Event chat sync (scheduler job `checkEventChats`).
 *
 * Pass 1 looks at bookings that were created or edited in the last RECENT_CHANGE_MINUTES. Pass 2
 * (backfill, config.BACKFILL_ENABLED) walks the upcoming non-cancelled bookings inside
 * LOOKAHEAD_DAYS that still need a chat or a member change, with whatever MAX_PER_TICK budget
 * pass 1 left. The backfill is silent: it creates chats and adds members without any system
 * notice, message or push, so people are not pinged about events that were booked long ago. It
 * is idempotent through linked_entity_key (a booking that already has a chat with the right
 * members no longer matches the query). For each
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

const STAFF_AND_CHANNEL_SQL = `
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
                      JOIN chat_channel_members m ON m.channel_id = c.id AND m.managed_by = $3
                     WHERE c.linked_entity_type = 'booking' AND c.linked_entity_key = r.id AND COALESCE(c.is_archived, false) = false
                ), '{}') AS managed_ids,
                EXISTS (
                    SELECT 1 FROM chat_channels c
                     WHERE c.linked_entity_type = 'booking' AND c.linked_entity_key = r.id AND COALESCE(c.is_archived, false) = false
                ) AS has_channel
           FROM roots r`;

/** Backfill: upcoming roots with no chat yet or a different managed member set. Read-only. */
async function findBackfillEvents(db, now, limit = config.MAX_PER_TICK * 3) {
    const from = kyivDate(now);
    const to = kyivDate(new Date(now.getTime() + config.LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000));
    const result = await db.query(
        `/* event-chat-backfill */
         WITH roots AS (
             SELECT b.id, b.date
               FROM bookings b
              WHERE b.linked_to IS NULL
                AND b.date >= $1 AND b.date <= $2
                AND LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) NOT IN ('cancelled', 'canceled', 'deleted')
         ), found AS (${STAFF_AND_CHANNEL_SQL})
         SELECT f.* FROM found f
          WHERE f.staff_ids IS DISTINCT FROM f.managed_ids
             OR (NOT f.has_channel AND cardinality(f.staff_ids) > 0)
          ORDER BY f.date, f.id
          LIMIT $4`,
        [from, to, config.MEMBER_MANAGED_BY, limit]
    );
    return result.rows;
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
                       AND GREATEST(COALESCE(x.updated_at, x.created_at), COALESCE(x.created_at, x.updated_at)) >= $5
                )
         )
         ${STAFF_AND_CHANNEL_SQL}
          ORDER BY r.date, r.id
          LIMIT $4`,
        [from, to, config.MEMBER_MANAGED_BY, config.MAX_PER_TICK * 3, since]
    );
    return result.rows;
}

async function runEventChatSync(db, deps = {}) {
    const stats = { checked: 0, synced: 0, failed: 0, backfilled: 0 };
    const enabled = deps.enabled === undefined ? config.EVENT_CHAT_ENABLED : deps.enabled;
    if (!enabled) return stats;
    const backfillEnabled = deps.backfill === undefined ? config.BACKFILL_ENABLED : deps.backfill;
    const now = deps.now ? new Date(deps.now) : new Date();
    const sync = deps.sync || ((args) => syncBookingChatMembers(db, args));

    // One pass over a list of events; returns once the shared per-tick budget is used up.
    const processEvents = async (events, { silent, max = Infinity }) => {
        let done = 0;
        for (const event of events) {
            if (stats.synced >= config.MAX_PER_TICK || done >= max) break;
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
                    broadcast: silent ? null : (deps.broadcast || null),
                    silent
                });
                stats.synced += 1;
                done += 1;
            } catch (err) {
                stats.failed += 1;
                if (deps.log) deps.log.warn('event chat sync failed', { bookingId: event.id, error: err.message });
            }
        }
        return done;
    };

    await processEvents(await findRecentEvents(db, now), { silent: false });
    if (backfillEnabled && stats.synced < config.MAX_PER_TICK) {
        stats.backfilled = await processEvents(await findBackfillEvents(db, now), { silent: true, max: config.BACKFILL_MAX_PER_TICK });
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

module.exports = { checkEventChats, runEventChatSync, findRecentEvents, findBackfillEvents, kyivDate };
