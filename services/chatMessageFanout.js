'use strict';

/**
 * The one path from a stored chat message to the people who must learn about it: the live event,
 * the phone push, mentions and the rest of the follow-up (`chatMessageEffects`).
 * Every way of sending calls it after its own transaction, and never for a repeated request.
 */
const { createLogger } = require('../utils/logger');
const { isAutomaticMessage, loudCopy } = require('./chatAutomatic');

const log = createLogger('ChatMessageFanout');

// What each way of sending does. A new way of sending gets a row here, not its own broadcast.
const SENDING_PATHS = Object.freeze({
    message: { push: true, followUp: true },
    scheduled: { push: true, followUp: true, storesMentions: true },
    upload: { push: true },
    forward: { push: true },
    thread: { push: true, liveEvent: 'chat:thread-reply', storesMentions: true },
    ephemeral: { push: true, storesMentions: true },
    poll: { push: true, skipsAuthor: true },
    card: { push: true }
});

// The message is already in the chat, so nothing here may make it look unsent.
async function storeMentions({ channelId, message, senderId }) {
    try {
        return await require('./chatService').storeMentions(require('../db').pool, {
            messageId: message.id, channelId, userId: senderId, content: message.content, threadRootId: message.threadRootId
        });
    } catch (err) {
        log.warn(`Chat message ${message.id}: mentions were not stored: ${err.message}`);
        return [];
    }
}

/** One event for the chat; the people it calls get their own copy of it instead. */
function broadcastInTwo(broadcastToChannel, channelId, liveEvent, payload, loud, called, excludeUserId) {
    if (!called.size) return broadcastToChannel(channelId, liveEvent, payload, ...(excludeUserId ? [excludeUserId] : []));
    broadcastToChannel(channelId, liveEvent, payload, excludeUserId, { has: id => !called.has(id) });
    return broadcastToChannel(channelId, liveEvent, loud, excludeUserId, called);
}

/**
 * The live event leaves before the first await. The push waits for the mentions, because a mentioned
 * person gets another push, also in a muted chat. The promise ends when mentions are known; push
 * services, a slow bot or a link preview are not waited for.
 *
 * @param {object} event
 * @param {keyof typeof SENDING_PATHS} event.via
 * @param {object} event.message   the stored message as the client sees it
 * @param {number} event.senderId
 * @param {object} event.actor     the author's account with its access
 * @param {number[]} [event.mentionedUserIds] when the path has already stored them
 * @param {object} [event.live]    extra fields of the live event
 * @param {boolean} [event.pushOnlyMentioned] one of several messages sent by one press: only the mentioned get a push
 * @param {number[]} [event.onlyUserIds] the whole audience of a limited message; nobody else is told
 * @param {number[]} [event.callUserIds] an automatic message is for these people: it rings and counts for them, and only for them
 */
async function fanOutChatMessage({ via, channelId, message, senderId, actor, mentionedUserIds = [], live = {}, onlyUserIds = null, pushOnlyMentioned = false, callUserIds = [] }) {
    const path = SENDING_PATHS[via];
    if (!path) throw new Error(`Unknown chat sending path: ${via}`);

    const { broadcastToChannel, sendToUser } = require('./websocket');
    const liveEvent = path.liveEvent || 'chat:message';
    const payload = { channelId, ...live, message };
    const automatic = isAutomaticMessage(message);
    const called = new Set(automatic ? callUserIds.map(Number) : []);
    const loud = called.size ? { ...payload, message: loudCopy(message) } : payload;
    if (onlyUserIds) for (const userId of onlyUserIds) sendToUser(String(userId), liveEvent, called.has(Number(userId)) ? loud : payload);
    else broadcastInTwo(broadcastToChannel, channelId, liveEvent, payload, loud, called, path.skipsAuthor ? String(senderId) : undefined);

    const mentioned = path.storesMentions ? await storeMentions({ channelId, message, senderId }) : mentionedUserIds;
    // An automatic message rings no phone, except for the people it mentions or calls.
    const chosen = pushOnlyMentioned || automatic ? [...new Set([...mentioned, ...called])] : null;
    const pushTo = chosen || onlyUserIds;
    if (path.push && !(chosen && !chosen.length)) {
        require('./chatPush').sendPushToChannel(channelId, senderId, message.displayName || message.username, message,
            { mentionedUserIds: mentioned, urgent: message.metadata?.urgentMention === true, ...(pushTo ? { onlyUserIds: pushTo } : {}) });
    }
    const { runChatMessageEffects, notifyMentioned } = require('./chatMessageEffects');
    if (path.followUp) runChatMessageEffects({ channelId, message, actor, mentionedUserIds: mentioned });
    else if (mentioned.length) notifyMentioned({ channelId, message, mentionedUserIds: mentioned });
}

module.exports = { SENDING_PATHS, broadcastInTwo, fanOutChatMessage };
