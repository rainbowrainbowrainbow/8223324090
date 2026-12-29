'use strict';

const { resolveCapability } = require('./accountAccessPolicy');

// Announce-channel posting (AC-20/AC-37): chat.announcements.post, or moderation rights.
// Shared by the chat routes and by the delivery of scheduled messages.
function canPostChatAnnouncements(user) {
    return resolveCapability(user, 'chat.messages.moderate').allowed === true
        || resolveCapability(user, 'chat.announcements.post').allowed === true;
}

/** The rule of the send routes for one channel row or list item; the channel list shows it as canPost. */
function canPostToChannel(user, channel) {
    return (channel?.is_announce ?? channel?.isAnnounce) !== true || canPostChatAnnouncements(user);
}

module.exports = { canPostChatAnnouncements, canPostToChannel };
