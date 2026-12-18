'use strict';

/**
 * Who hears that a channel was read (`chat:read` WebSocket event).
 *
 * In a direct message both people see each other's checkmarks, so the event goes to the channel.
 * In every other channel the reader's identity and position reach only
 *   - management (chat.messages.moderate), with the reader's userId and real position, and
 *   - the authors of the messages that were just read, with no userId and a position cut back
 *     to the author's own latest newly-read message.
 * Everyone else gets nothing. The caller has already stored the new read position.
 */

const { resolveCapability } = require('./accountAccessPolicy');

const MODERATE_ACTION = 'chat.messages.moderate';

async function loadChannelManagementIds(pool, loadParticipants, channelId, excludeUserId) {
    const members = await pool.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1', [channelId]);
    const memberIds = members.rows.map(row => Number(row.user_id)).filter(id => Number.isSafeInteger(id) && id > 0 && id !== Number(excludeUserId));
    if (!memberIds.length) return new Set();
    const participants = await loadParticipants(pool, 'chat', memberIds.length <= 1000 ? memberIds : null);
    const managers = new Set();
    for (const id of memberIds) {
        const user = participants.get(id);
        if (user && resolveCapability(user, MODERATE_ACTION).allowed === true) managers.add(id);
    }
    return managers;
}

async function deliverChatReadEvent({ pool, chat, ws, loadParticipants, channel, channelId, readerId, seq, prevSeq }) {
    const base = { channelId, seq };
    if (channel && (channel.is_dm === true || channel.isDm === true)) {
        ws.broadcastToChannel(channelId, 'chat:read', { ...base, userId: readerId }, String(readerId));
        return { mode: 'dm' };
    }
    const managers = await loadChannelManagementIds(pool, loadParticipants, channelId, readerId);
    for (const id of managers) {
        await ws.sendToUser(id, 'chat:read', { ...base, userId: readerId });
    }
    const authors = await chat.getNewlyReadAuthorSeqs(channelId, readerId, Number(prevSeq) || 0, Number(seq));
    for (const author of authors) {
        if (managers.has(author.userId)) continue;
        await ws.sendToUser(author.userId, 'chat:read', { channelId, seq: author.seq });
    }
    return { mode: 'restricted', managers: [...managers], authors: authors.map(a => a.userId) };
}

module.exports = { deliverChatReadEvent };
