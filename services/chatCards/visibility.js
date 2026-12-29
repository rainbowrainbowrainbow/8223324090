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
                  AND card_person.user_id = ${userParam}))`;
}

/** Only a card or a reply in a thread can be limited; other messages need no question to the database. */
const mayBeLimited = message => Boolean(message?.metadata?.card || message?.threadRootId || message?.thread_root_id);

async function canSeeCardMessage(db, userId, messageId) {
    const result = await db.query(
        `SELECT ${visibleCardSql('message', '$2::int')} AS visible FROM chat_messages message WHERE message.id = $1::int`,
        [messageId, userId]
    );
    return result.rows[0]?.visible === true;
}

module.exports = { visibleCardSql, canSeeCardMessage, mayBeLimited };
