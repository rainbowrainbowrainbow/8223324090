'use strict';

/**
 * What a client may put into chat_messages.metadata. Only the keys below are read; everything
 * else (actions, linkPreview, taskReminder, ephemeral, ...) is written by the server alone.
 * Unknown keys are dropped, not refused: a queued message of an older page must still be sent.
 * Messages stored earlier are not touched.
 */
const { positiveId, canReadParkChatChannel } = require('./parkChatAccess');
const { canSeeCardMessage, mayBeLimited } = require('./chatCards/visibility');

const GIPHY_URL = /^https:\/\/media\d*\.giphy\.com\/[^\s"'<>]+$/i;
// Labels of the CRM assistant dialog: [key, maximum length].
const ASSISTANT_KEYS = [
    ['source', 80], ['conversationId', 120], ['assistantSessionId', 120], ['sessionId', 120], ['page', 80], ['returnUrl', 240]
];
const FORWARDED_NAME_MAX = 120;
const EMOJI_MAX = 10; // VARCHAR(10) in chat_reactions and users

function pickClientMetadata(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const picked = {};
    for (const [key, max] of ASSISTANT_KEYS) {
        if (Object.hasOwn(raw, key) && typeof raw[key] === 'string' && raw[key]) picked[key] = raw[key].slice(0, max);
    }
    if (typeof raw.gifPreview === 'string' && raw.gifPreview.length <= 1000 && GIPHY_URL.test(raw.gifPreview)) {
        picked.gifPreview = raw.gifPreview;
    }
    // «Не згортати»: the sender wants a long message shown in full.
    if (raw.keepExpanded === true) picked.keepExpanded = true;
    // «Терміново»: the message route keeps it only for a person who may send an urgent mention.
    if (raw.urgentMention === true) picked.urgentMention = true;
    // «Без звуку»: phones and open pages of the others show the message and make no sound.
    if (raw.silent === true) picked.silent = true;
    return Object.keys(picked).length ? picked : null;
}

/** The id of the message a client says it forwards, or null. */
function forwardedSourceId(raw) {
    const forwarded = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.forwarded : null;
    return forwarded && typeof forwarded === 'object' ? positiveId(forwarded.fromMessageId) : null;
}

function isLiveMessage(row) {
    return Boolean(row) && !row.deleted_at && row.is_scheduled !== true
        && !(row.expires_at && new Date(row.expires_at).getTime() <= Date.now());
}

/** The «forwarded from» label: author and channel come from the database. A private dialog stays unnamed. */
async function describeForwardedSource(db, source) {
    const label = { fromChannelId: Number(source.channel_id), fromMessageId: Number(source.id) };
    const result = await db.query(
        `SELECT u.name AS author_name, u.username AS author_username, c.name AS channel_name,
                (c.is_dm IS TRUE OR c.type IN ('assistant', 'crm')) AS is_private
         FROM chat_messages cm
         JOIN chat_channels c ON c.id = cm.channel_id
         LEFT JOIN users u ON u.id = cm.user_id
         WHERE cm.id = $1`,
        [source.id]
    );
    const row = result.rows[0];
    if (!row) return label;
    const author = row.author_name || row.author_username;
    if (row.channel_name && row.is_private !== true) label.fromChannelName = String(row.channel_name).slice(0, FORWARDED_NAME_MAX);
    if (author) label.fromUsername = String(author).slice(0, FORWARDED_NAME_MAX);
    return label;
}

/** The live message being forwarded when the sender may read its channel, or null. */
async function loadForwardedSource(db, user, messageId, getMessageById) {
    const source = messageId && await getMessageById(messageId);
    if (!isLiveMessage(source)) return null;
    if (mayBeLimited(source) && !await canSeeCardMessage(db, user.id, source.id)) return null;
    return await canReadParkChatChannel(db, user, source.channel_id) ? source : null;
}

/** A short symbol without spaces or markup. */
function isShortEmoji(value) {
    return typeof value === 'string' && value.length > 0 && [...value].length <= EMOJI_MAX
        && !/[\s<>"'&`\\\u0000-\u001f]/.test(value);
}

module.exports = { pickClientMetadata, forwardedSourceId, isLiveMessage, describeForwardedSource, loadForwardedSource, isShortEmoji };
