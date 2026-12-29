'use strict';

/**
 * A limited card message exists only for its audience. This one condition is used by every query that reads
 * chat_messages for a person: list preview, unread count, feed, catch-up, pins, search, bookmarks, single message.
 * Replies in the thread of a limited card belong to it. `message` is the chat_messages alias, `userParam` the placeholder of the reader's account id.
 */
function visibleCardSql(message, userParam) {
    return `NOT EXISTS (
        SELECT 1 FROM chat_event_card_messages card_message
         WHERE card_message.message_id IN (${message}.id, ${message}.thread_root_id) AND card_message.limited
           AND NOT EXISTS (SELECT 1 FROM chat_event_card_people card_person
                WHERE card_person.card_id = card_message.card_id AND card_person.in_general
                  AND card_person.user_id = ${userParam}))
        AND NOT EXISTS (
        SELECT 1 FROM chat_record_cards record_card
         WHERE record_card.message_id IN (${message}.id, ${message}.thread_root_id) AND record_card.limited
           AND NOT EXISTS (SELECT 1 FROM chat_record_card_people record_person
                WHERE record_person.message_id = record_card.message_id AND record_person.user_id = ${userParam}))`;
}

/** Is this message (an SQL expression with its id) a card only some people have? */
const limitedCardSql = messageId => `(EXISTS (SELECT 1 FROM chat_event_card_messages card WHERE card.message_id = ${messageId} AND card.limited)
    OR EXISTS (SELECT 1 FROM chat_record_cards card WHERE card.message_id = ${messageId} AND card.limited))`;

/** Only a card or a reply in a thread can be limited; other messages need no question to the database. */
const mayBeLimited = message => Boolean(message?.metadata?.card || message?.metadata?.recordCard || message?.threadRootId || message?.thread_root_id);

async function canSeeCardMessage(db, userId, messageId) {
    const result = await db.query(
        `SELECT ${visibleCardSql('message', '$2::int')} AS visible FROM chat_messages message WHERE message.id = $1::int`,
        [messageId, userId]
    );
    return result.rows[0]?.visible === true;
}

module.exports = { limitedCardSql, visibleCardSql, canSeeCardMessage, mayBeLimited };
