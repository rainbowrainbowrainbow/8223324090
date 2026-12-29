'use strict';

/**
 * Automatic messages of the CRM in shared chats (a new booking, a payment, a change, who came to work) arrive quietly:
 * no sound, no push, no unread count. Owner decision 2026-12-29, docs/specs/chat-quiet-automatic.md.
 * Everything else counts as before: people, personal chats, the cards of the conversation «CRM», answers of the assistant,
 * and an automatic message that mentions this very person.
 *
 * Both forms below say the same; `message` is a chat_messages alias in SQL, a row or a mapped message in JavaScript.
 */
const SYSTEM_LOGIN = 'system';

function isAutomaticMessage(message) {
    if (!message) return false;
    const written = message.is_bot === true || message.isBot === true || message.username === SYSTEM_LOGIN;
    return written && !message.metadata?.personalCard && message.metadata?.source !== 'assistant';
}

/** Automatic, in a shared chat, and does not mention the reader: does not count as unread for them. */
function quietMessageSql(message, userParam) {
    return `((${message}.is_bot IS TRUE OR ${message}.user_id = (SELECT id FROM users WHERE username = '${SYSTEM_LOGIN}' LIMIT 1))
        AND ${message}.metadata->'personalCard' IS NULL AND ${message}.metadata->>'source' IS DISTINCT FROM 'assistant'
        AND EXISTS (SELECT 1 FROM chat_channels shared_chat WHERE shared_chat.id = ${message}.channel_id
            AND shared_chat.is_dm IS NOT TRUE AND shared_chat.type IS DISTINCT FROM 'assistant')
        AND NOT EXISTS (SELECT 1 FROM chat_mentions own_mention WHERE own_mention.message_id = ${message}.id AND own_mention.user_id = ${userParam}))`;
}

module.exports = { isAutomaticMessage, quietMessageSql };
