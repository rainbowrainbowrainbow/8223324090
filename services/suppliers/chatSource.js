'use strict';

/** The chat message that a need came from. Only its number is saved; the text is read here, for a person who may open that chat. */
const { canReadParkChatChannel } = require('../parkChatAccess');
const { SupplierError } = require('./errors');
const input = require('./input');

/** The message, or null when it is gone or this person may not read it: the two look the same on purpose. */
async function readMessage(db, user, messageId) {
    const { rows: [row] } = await db.query(
        `SELECT m.id, m.channel_id, left(m.content, 600) AS content, m.created_at, c.name AS channel_name, COALESCE(NULLIF(u.name, ''), u.username) AS author
           FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.user_id
          WHERE m.id = $1 AND m.deleted_at IS NULL AND m.is_scheduled IS NOT TRUE AND (m.expires_at IS NULL OR m.expires_at > NOW())`, [input.id(messageId) || 0]);
    if (!row || !await canReadParkChatChannel(db, user, row.channel_id)) return null;
    return { messageId: Number(row.id), channelId: row.channel_id, channelName: row.channel_name, author: row.author || null, text: row.content, at: row.created_at };
}

/** What a request says about its source → what `needs.openNeed` writes down. */
async function sourceOf(db, user, source) {
    if (source?.kind !== 'chat') return { kind: source?.kind === 'low_stock' ? 'low_stock' : 'manual' };
    const message = await readMessage(db, user, source.messageId);
    if (!message) throw new SupplierError(404, 'message_not_found', 'Повідомлення в чаті не знайдено. Можливо, його видалили.');
    return { kind: 'chat', messageId: message.messageId, channelId: message.channelId };
}

/** Put the text of the messages next to the sources that this person may read. */
async function withMessages(db, user, sources) {
    return Promise.all(sources.map(async source => (source.messageId ? { ...source, message: await readMessage(db, user, source.messageId) } : source)));
}

module.exports = { readMessage, sourceOf, withMessages };
