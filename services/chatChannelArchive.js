'use strict';

/**
 * Archived chat channels: list and restore.
 *
 * Archiving only sets chat_channels.is_archived; messages, members and files stay in
 * place, so a restore flips the same flag back on the same row. Reading uses the chat's
 * own access rules for the archived state. The right to restore is the right to archive:
 * routes/chat.js passes canManageChatChannel in.
 */

const { positiveId, canReadParkChatChannel, loadReadableParkChatChannelIds } = require('./parkChatAccess');
const { createLogger } = require('../utils/logger');

const log = createLogger('ChatArchive');

const NOT_FOUND = { status: 404, code: 'channel_not_found', error: 'Канал не знайдено в архіві.' };
const FORBIDDEN = { status: 403, code: 'channel_manage_required', error: 'Відновити канал може лише той, хто має право його архівувати.' };
const CONFLICT = { status: 409, code: 'channel_restore_conflict',
    error: 'Замість цього каналу вже працює новий. Спершу архівуйте його, а потім повторіть відновлення.' };

// Direct and assistant chats have no archive action, so they never belong to this list.
async function listArchivedChannels(db, user, canManage) {
    const ids = [...await loadReadableParkChatChannelIds(db, user, { archived: true })];
    if (!ids.length) return [];
    const { rows } = await db.query(
        `SELECT c.id, c.name, c.description, c.type, c.is_dm, c.created_by, c.updated_at,
                EXISTS (SELECT 1 FROM chat_event_archive_marks mark WHERE mark.channel_id = c.id
                    AND mark.archived_at > COALESCE(mark.restored_at, '-infinity')) AS after_event
           FROM chat_channels c
          WHERE c.id = ANY($1::integer[]) AND COALESCE(c.is_archived, false) = true
            AND COALESCE(c.is_dm, false) = false AND COALESCE(c.type, '') NOT IN ('dm', 'assistant', 'crm')
          ORDER BY c.updated_at DESC NULLS LAST, c.id DESC`,
        [ids]
    );
    return rows.map(row => ({
        id: Number(row.id),
        name: row.name,
        description: row.description || '',
        type: row.type || null,
        archivedAt: row.updated_at || null,
        ...(row.after_event ? { afterEvent: true } : {}),
        canRestore: canManage(user, row) === true
    }));
}

async function restoreChannel(db, user, channelId, canManage) {
    const id = positiveId(channelId);
    if (!id) return { status: 400, code: 'invalid_channel_id', error: 'Invalid channel ID' };
    const { rows: [channel] } = await db.query('SELECT * FROM chat_channels WHERE id = $1', [id]);
    if (!channel) return NOT_FOUND;
    const archived = channel.is_archived === true;
    if (!await canReadParkChatChannel(db, user, id, { archived })) return NOT_FOUND;
    if (!canManage(user, channel)) return FORBIDDEN;
    if (!archived) return { status: 200, restored: false };
    try {
        const { rowCount } = await db.query(
            // The mark keeps the rule of services/eventChatArchive.js away from a chat a person has returned.
            `WITH restored AS (UPDATE chat_channels SET is_archived = false, updated_at = NOW() WHERE id = $1 AND is_archived = true RETURNING id),
                  mark AS (INSERT INTO chat_event_archive_marks (channel_id, restored_at) SELECT id, NOW() FROM restored
                    ON CONFLICT (channel_id) DO UPDATE SET restored_at = NOW())
             SELECT id FROM restored`,
            [id]
        );
        return { status: 200, restored: rowCount > 0 };
    } catch (err) {
        // Only active channels hold the unique keys (booking, room line, linked entity),
        // so a newer active channel with the same key refuses this one.
        if (err.code === '23505') return CONFLICT;
        throw err;
    }
}

// Every member's open pages re-read the channel list; the socket layer checks each recipient again.
async function notifyChannelArchiveChange(db, channelId, archived) {
    try {
        if (archived) await require('./eventGuestStream').recheckChannel(channelId);
        const { sendToUser } = require('./websocket');
        const { rows } = await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1', [channelId]);
        const type = archived ? 'chat:channel-archived' : 'chat:channel-restored';
        await Promise.all(rows.map(row => sendToUser(row.user_id, type, { channelId: Number(channelId) })));
    } catch (err) {
        log.error('Channel archive event failed', err);
    }
}

module.exports = { listArchivedChannels, restoreChannel, notifyChannelArchiveChange };
