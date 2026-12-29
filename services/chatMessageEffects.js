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

// The card shows only a booking the author may see; recipients are checked again on delivery.
async function showBookingPreview({ channelId, message, actor }) {
    const match = message.content.match(BOOKING_NUMBER_PATTERN);
    if (!match || !actor) return;
    const { pool } = require('../db');
    const { getVisibleBookingScope } = require('./bookingVisibility');
    const { broadcastToChannel } = require('./websocket');
    const params = [match[0].toUpperCase()];
    const scope = getVisibleBookingScope(actor, params, 'b');
    const result = await pool.query(
        `SELECT b.id, b.date, b.time, b.program_name, b.label, b.status
         FROM bookings b
         WHERE b.id = $1 AND b.business_context = 'event_genix'
         ${scope.sql}`,
        params
    );
    const booking = result.rows[0];
    if (!booking) return;
    const bookingPreview = {
        id: booking.id, date: booking.date, time: String(booking.time).slice(0, 5),
        programName: booking.program_name, label: booking.label, status: booking.status
    };
    await pool.query(
        `UPDATE chat_messages SET metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb WHERE id = $2`,
        [JSON.stringify({ bookingPreview }), message.id]
    );
    broadcastToChannel(channelId, 'chat:booking-preview', { channelId, messageId: message.id, bookingPreview });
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
        runStep('booking preview', message.id, () => showBookingPreview(event)),
        runStep('bot answer', message.id, () => require('./chat-bot').processMessage(message)),
        runStep('link preview', message.id, () => showLinkPreview(event))
    ]);
}

module.exports = { runChatMessageEffects, notifyMentioned };
