'use strict';

/**
 * The chat of an event goes to the archive by itself 7 days after the event. Spec: docs/specs/chat-event-finish.md
 *
 * Nothing is deleted: this sets the same flag as «Архівувати», and services/chatChannelArchive.js returns the chat.
 * The date is the one the booking has now, also for a moved or a cancelled event. A chat is archived here once at
 * most. Off until the owner switches the rule on.
 */
const { createLogger } = require('../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { notifyChannelArchiveChange } = require('./chatChannelArchive');
const { EVENT_TIMES_SQL } = require('./chatCards/eventData');

const log = createLogger('EventChatArchive');
const ARCHIVE_RULE = 'chat_event_archive';
const DAYS_AFTER_EVENT = 7;
// Never from under the hands of people who are writing there right now.
const QUIET_HOURS = 24;
const BATCH = 50;

// $1 business, $2 days, $3 hours.
const DUE_CHANNELS = `FROM chat_channels channel
    JOIN bookings b ON b.id = COALESCE(NULLIF(btrim(channel.linked_booking_id::text), ''),
        CASE WHEN channel.linked_entity_type = 'booking' THEN COALESCE(channel.linked_entity_id::text, channel.linked_entity_key) END)
     AND b.business_context = $1
    ${EVENT_TIMES_SQL}
   WHERE COALESCE(channel.is_archived, false) = false AND COALESCE(channel.is_dm, false) = false
     AND times.ends_at <= NOW() - make_interval(days => $2)
     AND NOT EXISTS (SELECT 1 FROM chat_event_archive_marks mark WHERE mark.channel_id = channel.id
            AND (mark.archived_at IS NOT NULL OR mark.restored_at > times.ends_at))
     AND NOT EXISTS (SELECT 1 FROM chat_messages message WHERE message.channel_id = channel.id AND message.is_bot IS NOT TRUE
            AND message.is_scheduled IS NOT TRUE AND message.content_type IS DISTINCT FROM 'system'
            AND message.created_at > NOW() - make_interval(hours => $3))
     AND NOT EXISTS (SELECT 1 FROM event_guest_messages message WHERE message.channel_id = channel.id
            AND message.created_at > NOW() - make_interval(hours => $3))
     -- Archiving ends the access of guests for good (migration 500). Only a person may do that, so a live link is waited out.
     AND NOT EXISTS (SELECT 1 FROM event_guest_invites invite WHERE invite.channel_id = channel.id
            AND invite.revoked_at IS NULL AND invite.expires_at > NOW())`;
const PARAMS = [DEFAULT_BUSINESS_CONTEXT, DAYS_AFTER_EVENT, QUIET_HOURS];

/** How many chats the rule would archive if it were on now. */
async function countDueChannels(db) {
    const { rows } = await db.query(`SELECT COUNT(DISTINCT channel.id)::int AS count ${DUE_CHANNELS}`, PARAMS);
    return rows[0].count;
}

async function archiveDueChannels(client) {
    const due = await client.query(
        `SELECT channel.id ${DUE_CHANNELS} AND EXISTS (SELECT 1 FROM rule_definitions WHERE code = $4 AND is_active)
          ORDER BY channel.id LIMIT ${BATCH} FOR UPDATE OF channel SKIP LOCKED`, [...PARAMS, ARCHIVE_RULE]);
    if (!due.rows.length) return [];
    // createInvite takes the same lock. A link made before we had it is visible only to a new statement, so ask again.
    // The mark and the flag are written together, so a chat a person returns a second later stays with them.
    const { rows } = await client.query(
        `WITH due AS (SELECT channel.id ${DUE_CHANNELS} AND channel.id = ANY($4::int[])), marked AS (
            INSERT INTO chat_event_archive_marks AS mark (channel_id, archived_at) SELECT DISTINCT id, NOW() FROM due
            ON CONFLICT (channel_id) DO UPDATE SET archived_at = NOW() WHERE mark.archived_at IS NULL RETURNING channel_id
         )
         UPDATE chat_channels channel SET is_archived = true, updated_at = NOW() FROM marked WHERE channel.id = marked.channel_id RETURNING channel.id`,
        [...PARAMS, due.rows.map(row => row.id)]);
    return rows;
}

async function archivePastEventChats(db) {
    const client = await db.connect();
    let rows = [];
    try {
        await client.query('BEGIN');
        rows = await archiveDueChannels(client);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const { id } of rows) await notifyChannelArchiveChange(db, id, true);
    if (rows.length) log.info(`Archived ${rows.length} chats of past events`);
    return rows.map(row => Number(row.id));
}

module.exports = { ARCHIVE_RULE, archivePastEventChats, countDueChannels };
