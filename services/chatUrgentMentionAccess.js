'use strict';

const { resolveCapability } = require('./accountAccessPolicy');

/** The «Терміново» flag stays only with chat.mentions.urgent; without it the message is sent as an ordinary one. */
function keepUrgentMention(user, metadata) {
    if (!metadata?.urgentMention || resolveCapability(user, 'chat.mentions.urgent').allowed === true) return metadata;
    const { urgentMention, ...rest } = metadata;
    return Object.keys(rest).length ? rest : null;
}

module.exports = { keepUrgentMention };
