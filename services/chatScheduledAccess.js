'use strict';

const { loadParkWorkParticipants } = require('./parkWorkModuleAccess');
const { loadReadableParkChatChannelIds } = require('./parkChatAccess');
const { canPostChatAnnouncements } = require('./chatAnnounceAccess');
const { activeChatBlockSql } = require('./chatBlock');
const { lockChatQueue } = require('./chatSeq');

// A message that could not go out in time (its chat was archived, the author was blocked in it, or
// lost access or the right to post announcements) is not posted long after the fact: it stays in the author's
// «Заплановані», to be moved or cancelled.
const SCHEDULED_LATE_HOURS = 24;

async function claimDueScheduledChatMessages(db, now, limit = 20) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError('Invalid scheduled claim limit');
    for (let attempt = 0; attempt < 3; attempt++) {
        try { return await claimOnce(db, now, limit); }
        catch (error) {
            if (attempt === 2 || error.code !== '23505' || error.constraint !== 'chat_messages_channel_id_seq_key') throw error;
        }
    }
}

// Returns the rows to deliver, each with its author's account. A quote whose original is gone by
// now is dropped: the text still goes out on time.
async function claimOnce(db, now, limit) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const participants = await loadParkWorkParticipants(client, 'chat');
        const senders = await client.query(`SELECT DISTINCT user_id FROM chat_messages
            WHERE is_scheduled IS TRUE AND scheduled_at <= $1 AND deleted_at IS NULL
              AND scheduled_at > $1::timestamptz - INTERVAL '${SCHEDULED_LATE_HOURS} hours'
              AND user_id = ANY($2::integer[])`, [now, [...participants.keys()]]);
        const announceRows = senders.rows.length
            ? (await client.query('SELECT id FROM chat_channels WHERE is_announce IS TRUE')).rows : [];
        const announceIds = new Set(announceRows.map(row => Number(row.id)));
        const permitted = [];
        for (const row of senders.rows) {
            const actor = participants.get(Number(row.user_id));
            if (!actor) continue;
            const channels = await loadReadableParkChatChannelIds(client, actor);
            // Checked again here: the right may be gone since the message was planned.
            const channelIds = canPostChatAnnouncements(actor) ? [...channels]
                : [...channels].filter(id => !announceIds.has(Number(id)));
            if (channelIds.length) permitted.push({ user_id: Number(row.user_id), channel_ids: channelIds });
        }
        // Several chats are written in one transaction, so their queues are taken first and always in the same order.
        const chats = await client.query(`SELECT DISTINCT channel_id FROM chat_messages
            WHERE is_scheduled IS TRUE AND scheduled_at <= $1 AND deleted_at IS NULL AND user_id = ANY($2::integer[])
              AND scheduled_at > $1::timestamptz - INTERVAL '${SCHEDULED_LATE_HOURS} hours'
            ORDER BY channel_id`, [now, permitted.map(row => row.user_id)]);
        for (const { channel_id: channelId } of chats.rows) await lockChatQueue(client, channelId);
        const result = await client.query(`WITH due AS (
            SELECT cm.id FROM chat_messages cm
            JOIN jsonb_to_recordset($3::jsonb) permitted(user_id integer, channel_ids integer[])
              ON permitted.user_id = cm.user_id AND cm.channel_id = ANY(permitted.channel_ids)
            WHERE cm.is_scheduled IS TRUE AND cm.scheduled_at <= $1 AND cm.deleted_at IS NULL
              AND cm.scheduled_at > $1::timestamptz - INTERVAL '${SCHEDULED_LATE_HOURS} hours'
              AND (cm.expires_at IS NULL OR cm.expires_at > $1)
              AND NOT EXISTS (SELECT 1 ${activeChatBlockSql({ channel: 'cm.channel_id', user: 'cm.user_id', at: '$1::timestamptz' })})
            ORDER BY cm.scheduled_at ASC, cm.id ASC LIMIT $2
            FOR UPDATE OF cm SKIP LOCKED
        ) UPDATE chat_messages cm SET is_scheduled = false, seq = next_chat_seq(cm.channel_id), created_at = NOW(),
            reply_to = (SELECT quoted.id FROM chat_messages quoted
                WHERE quoted.id = cm.reply_to AND quoted.channel_id = cm.channel_id AND quoted.deleted_at IS NULL
                  AND (quoted.expires_at IS NULL OR quoted.expires_at > $1))
          FROM due WHERE cm.id = due.id RETURNING cm.*`, [now, limit, JSON.stringify(permitted)]);
        await client.query('COMMIT');
        return result.rows.map(row => ({ ...row, actor: participants.get(Number(row.user_id)) }));
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { client.release(); }
}

const SCHEDULED_TEXT_MAX_LENGTH = 4000;
const SCHEDULED_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const SCHEDULED_ERRORS = Object.freeze({
    content_invalid: { status: 400, error: 'Текст повідомлення обовʼязковий' },
    content_too_long: { status: 400, error: `Повідомлення задовге: не більше ${SCHEDULED_TEXT_MAX_LENGTH} символів` },
    schedule_time_invalid: { status: 400, error: 'Некоректний час надсилання' },
    schedule_time_past: { status: 400, error: 'Оберіть майбутній час за київським часом' },
    scheduled_not_found: { status: 404, error: 'Заплановане повідомлення не знайдено або вже скасовано' },
    already_sent: { status: 409, error: 'Повідомлення вже надіслано' }
});

function scheduledError(code) {
    const { status, error } = SCHEDULED_ERRORS[code];
    return Object.assign(new Error(error), { scheduledCode: code, statusCode: status });
}

/** Returns trimmed text a person can send later, under the limits of a normal send. */
function parseScheduledContent(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) throw scheduledError('content_invalid');
    if (text.length > SCHEDULED_TEXT_MAX_LENGTH) throw scheduledError('content_too_long');
    return text;
}

/**
 * Returns the ISO instant of a future send time. The zone is required, so server and
 * database zones can never shift it, and impossible dates (30 February) are refused.
 */
function parseScheduledTime(value, now = Date.now()) {
    const match = typeof value === 'string' ? SCHEDULED_TIME_PATTERN.exec(value) : null;
    const time = match ? Date.parse(value) : NaN;
    if (!Number.isFinite(time)) throw scheduledError('schedule_time_invalid');
    const [year, month, day] = match.slice(1, 4).map(Number);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (year < 2000 || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
        throw scheduledError('schedule_time_invalid');
    }
    if (time <= now) throw scheduledError('schedule_time_past');
    return new Date(time).toISOString();
}

function mapScheduledRow(row) {
    return { id: row.id, channelId: row.channel_id, content: row.content, scheduledAt: row.scheduled_at };
}

/** The end of the author's active block in the message's chat; select it as `blocked_until`. */
const blockedUntilSql = alias => `(SELECT MAX(chat_block.muted_until) ${activeChatBlockSql({
    channel: `${alias}.channel_id`, user: `${alias}.user_id` })})`;

/**
 * Why a waiting message does not go out at its time, for its author; null when nothing holds it.
 * `willSend`: the block ends while the message is still fresh enough to be posted.
 */
function scheduledHold(row, now = Date.now()) {
    const due = new Date(row.scheduled_at).getTime();
    const tooLate = due + SCHEDULED_LATE_HOURS * 3600000;
    if (tooLate <= now) return { reason: 'late' };
    const until = row.blocked_until ? new Date(row.blocked_until) : null;
    if (!until || until.getTime() <= Math.max(now, due)) return null;
    return { reason: 'blocked', until: until.toISOString(), willSend: until.getTime() < tooLate };
}

// One conditional UPDATE decides between the author and claimDueScheduledChatMessages().
// Both lock the same row: whoever commits first wins, and the loser sees zero rows.
async function changePending(db, messageId, userId, set, params) {
    const changed = await db.query(`UPDATE chat_messages SET ${set}
        WHERE id = $1 AND user_id = $2 AND is_scheduled IS TRUE AND deleted_at IS NULL
        RETURNING id, channel_id, content, scheduled_at`, [messageId, userId, ...params]);
    if (changed.rows[0]) return mapScheduledRow(changed.rows[0]);
    const current = await db.query(`SELECT is_scheduled, deleted_at FROM chat_messages
        WHERE id = $1 AND user_id = $2 AND scheduled_at IS NOT NULL`, [messageId, userId]);
    const row = current.rows[0];
    throw scheduledError(row && row.is_scheduled !== true && !row.deleted_at ? 'already_sent' : 'scheduled_not_found');
}

function rescheduleScheduledChatMessage(db, { messageId, userId, scheduledAt }) {
    return changePending(db, messageId, userId, 'scheduled_at = $3', [scheduledAt]);
}

function cancelScheduledChatMessage(db, { messageId, userId }) {
    return changePending(db, messageId, userId, 'deleted_at = NOW()', []);
}

module.exports = {
    claimDueScheduledChatMessages,
    parseScheduledContent,
    parseScheduledTime,
    rescheduleScheduledChatMessage,
    cancelScheduledChatMessage,
    mapScheduledRow,
    blockedUntilSql,
    scheduledHold
};
