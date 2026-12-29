'use strict';

/**
 * FROM/WHERE of the manual blocks (chat_mutes, written by admins and directors) that stop a
 * person from writing in a chat at a given moment. One rule for sending now and for planned messages.
 */
function activeChatBlockSql({ channel, user, at = 'NOW()' }) {
    return `FROM chat_mutes chat_block WHERE chat_block.channel_id = ${channel}
        AND chat_block.user_id = ${user} AND chat_block.muted_until > ${at}`;
}

module.exports = { activeChatBlockSql };
