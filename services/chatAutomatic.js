'use strict';

/**
 * Automatic messages of the CRM in shared chats (a new booking, a payment, a change, who came to work) arrive quietly:
 * no sound, no push, no unread count. Owner decision 2026-12-29, docs/specs/chat-quiet-automatic.md.
 * Everything else counts as before: people, personal chats, the cards of the conversation «CRM», answers of the assistant,
 * and an automatic message that mentions this very person.
 *
 * «Кухня готова» is for the people of its card: nothing else reminds them of the dish, so for them it counts and rings.
 * Whoever pressed «Готово» and the rest of the chat get it quietly.
 *
 * Both forms below say the same; `message` is a chat_messages alias in SQL, a row or a mapped message in JavaScript.
 */
const SYSTEM_LOGIN = 'system';
const KITCHEN_READY = 'kitchen_ready';

function isAutomaticMessage(message) {
    if (!message) return false;
    const written = message.is_bot === true || message.isBot === true || message.username === SYSTEM_LOGIN;
    return written && !message.metadata?.personalCard && message.metadata?.source !== 'assistant';
}

/** Automatic, in a shared chat, whoever reads it. */
function automaticMessageSql(message) {
    return `((${message}.is_bot IS TRUE OR ${message}.user_id = (SELECT id FROM users WHERE username = '${SYSTEM_LOGIN}' LIMIT 1))
        AND ${message}.metadata->'personalCard' IS NULL AND ${message}.metadata->>'source' IS DISTINCT FROM 'assistant'
        AND EXISTS (SELECT 1 FROM chat_channels shared_chat WHERE shared_chat.id = ${message}.channel_id
            AND shared_chat.is_dm IS NOT TRUE AND shared_chat.type IS DISTINCT FROM 'assistant'))`;
}

/** «Кухня готова» whose card is for this reader, and not their own press. */
function kitchenCallSql(message, userParam) {
    return `EXISTS (SELECT 1 FROM chat_event_card_messages call_message
        JOIN chat_event_cards call ON call.id = call_message.card_id AND call.kind = '${KITCHEN_READY}'
        JOIN chat_event_card_people called ON called.card_id = call.id AND called.user_id = ${userParam}
       WHERE call_message.message_id = ${message}.id AND call.changed_by_user_id IS DISTINCT FROM called.user_id)`;
}

/** Automatic and says nothing to this very reader: does not count as unread for them. */
function quietMessageSql(message, userParam) {
    return `(${automaticMessageSql(message)}
        AND NOT ${kitchenCallSql(message, userParam)}
        AND NOT EXISTS (SELECT 1 FROM chat_mentions own_mention WHERE own_mention.message_id = ${message}.id AND own_mention.user_id = ${userParam}))`;
}

const isKitchenCall = message => message?.metadata?.card?.kind === KITCHEN_READY;

/** Whom «Кухня готова» calls: account ids. Empty for every other message. */
async function kitchenCallReaders(db, message) {
    if (!isKitchenCall(message)) return [];
    const { rows } = await db.query(
        `SELECT person.user_id FROM chat_event_card_messages card_message
           JOIN chat_event_cards card ON card.id = card_message.card_id
           JOIN chat_event_card_people person ON person.card_id = card.id
          WHERE card_message.message_id = $1 AND card.kind = '${KITCHEN_READY}' AND card.changed_by_user_id IS DISTINCT FROM person.user_id`, [message.id]);
    return rows.map(row => Number(row.user_id));
}

/** The message as somebody it calls gets it. */
function loudCopy(message) {
    const { automatic, ...loud } = message;
    return loud;
}

/** Mapped messages for one reader: those that call this reader are not automatic for them. */
async function forReader(db, messages, userId) {
    const ids = messages.filter(message => message.automatic && isKitchenCall(message)).map(message => message.id);
    if (!ids.length || !userId) return messages;
    const { rows } = await db.query(
        `SELECT message.id FROM chat_messages message WHERE message.id = ANY($1::int[]) AND ${kitchenCallSql('message', '$2::int')}`, [ids, userId]);
    const calls = new Set(rows.map(row => Number(row.id)));
    return messages.map(message => calls.has(Number(message.id)) ? loudCopy(message) : message);
}

module.exports = { automaticMessageSql, forReader, isAutomaticMessage, kitchenCallReaders, loudCopy, quietMessageSql };
