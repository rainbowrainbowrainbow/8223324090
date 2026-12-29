'use strict';

/**
 * What follows a stored chat message, whether a person sent it now or the scheduler sent it
 * at its time: the booking card, mention notifications, the bot's answer and the link preview.
 * The message is already delivered, so a failed step is logged and never affects the others.
 */
const { isSilentMessage } = require('../js/chat-ui-helpers');
const { createLogger } = require('../utils/logger');

const log = createLogger('ChatMessageEffects');
const BOOKING_NUMBER_PATTERN = /\bBK-\d{4}-\d{4,}\b/i;

async function runStep(name, messageId, step) {
    try {
        await step();
    } catch (err) {
        log.warn(`Chat message ${messageId}: ${name} failed: ${err.message}`);
    }
}

// The card shows only a booking the author may open; every reader gets the fields the server cuts for them.
async function showBookingCard({ channelId, message, actor }) {
    const match = message.content.match(BOOKING_NUMBER_PATTERN);
    // A shared card has a neutral text of its own and already is a card.
    if (!match || !actor || message.metadata?.recordCard) return;
    await require('./chatCards/records').attachBooking(require('../db').pool, {
        messageId: message.id, channelId, bookingId: match[0].toUpperCase(), actor
    });
}

function notifyMentioned({ channelId, message, mentionedUserIds }) {
    const { sendToUser } = require('./websocket');
    for (const userId of mentionedUserIds) {
        sendToUser(String(userId), 'chat:mention', {
            channelId,
            messageId: message.id,
            seq: message.seq,
            threadRootId: message.threadRootId || null,
            mentionedBy: message.username,
            content: message.content,
            ...(isSilentMessage(message) ? { silent: true } : {})
        });
    }
}

async function showLinkPreview({ channelId, message }) {
    const linkPreview = await require('./linkPreview').processMessageLinks(message.id, message.content);
    if (!linkPreview) return;
    require('./websocket').broadcastToChannel(channelId, 'chat:link-preview', {
        channelId, messageId: message.id, linkPreview
    });
}

/**
 * Callers do not wait for the result. `actor` is the author's account with its access,
 * used to decide which booking the card may show.
 */
function runChatMessageEffects({ channelId, message, actor, mentionedUserIds = [] }) {
    const event = { channelId, message, actor, mentionedUserIds };
    return Promise.all([
        runStep('mentions', message.id, () => notifyMentioned(event)),
        runStep('booking card', message.id, () => showBookingCard(event)),
        runStep('bot answer', message.id, () => require('./chat-bot').processMessage(message)),
        runStep('link preview', message.id, () => showLinkPreview(event))
    ]);
}

module.exports = { runChatMessageEffects, notifyMentioned };
