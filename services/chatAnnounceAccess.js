'use strict';

const { resolveCapability } = require('./accountAccessPolicy');

// Announce-channel posting (AC-20/AC-37): chat.announcements.post, or moderation rights.
// Shared by the chat routes and by the delivery of scheduled messages.
function canPostChatAnnouncements(user) {
    return resolveCapability(user, 'chat.messages.moderate').allowed === true
        || resolveCapability(user, 'chat.announcements.post').allowed === true;
}

module.exports = { canPostChatAnnouncements };
