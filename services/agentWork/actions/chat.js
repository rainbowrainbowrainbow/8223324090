'use strict';

/** The message the work was started from, with a few lines around it. Only what the owner of the agent and the person who started it can both read. */
const { AROUND_MINUTES, openChatSql } = require('../closedChat');
const { refuse } = require('../errors');
const { hashOf } = require('../facts');

const AROUND = 3;

/** The message as this person sees it now, or null: deleted, in a chat they are not in, or a card for others. */
async function loadVisibleMessage(db, user, messageId) {
    const id = Number(messageId);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) return null;
    const { rows: [message] } = await db.query(
        `SELECT message.id, message.channel_id, message.user_id, message.content, message.created_at AT TIME ZONE 'UTC' AS created_at, message.is_bot, message.seq, message.thread_root_id,
                COALESCE(NULLIF(author.name, ''), author.username) AS author_name, channel.name AS channel_name,
                NOT ${openChatSql('channel')} AS closed
           FROM chat_messages message JOIN users author ON author.id = message.user_id JOIN chat_channels channel ON channel.id = message.channel_id
          WHERE message.id = $1 AND message.deleted_at IS NULL AND (message.expires_at IS NULL OR message.expires_at > NOW())`, [id]);
    if (!message) return null;
    const { canReadParkChatChannel } = require('../../parkChatAccess');
    if (!await canReadParkChatChannel(db, user, message.channel_id)) return null;
    return await require('../../chatCards/visibility').canSeeCardMessage(db, user.id, id) ? message : null;
}

const messageHash = message => hashOf({ id: Number(message.id), text: message.content || '' });

const readSource = {
    key: 'chat.read_source', title: 'Читати повідомлення, з якого почалася робота', risk: 'ordinary', writes: false,
    // Team chat lives in the park only.
    requires: { page: '/chat', actions: ['chat.access'] }, businesses: ['event_genix'], audience: 'private',
    normalize: () => ({}),
    resource: (_params, work) => ({ type: 'chat_message', id: String(work.sourceId || '') }),
    authorize: async ({ db, user, work }) => work.sourceKind === 'chat_message' && Boolean(await loadVisibleMessage(db, user, work.sourceId)),
    async execute({ db, people, work }) {
        const message = await loadVisibleMessage(db, people.initiator, work.sourceId);
        if (!message) throw refuse('source_gone', 404, 'Повідомлення вже недоступне.');
        const { visibleCardSql } = require('../../chatCards/visibility');
        const { rows: around } = await db.query(
            `SELECT near.content, COALESCE(NULLIF(author.name, ''), author.username) AS author_name
               FROM chat_messages origin
               JOIN chat_messages near ON near.channel_id = origin.channel_id AND near.id <> origin.id
                AND near.thread_root_id IS NOT DISTINCT FROM origin.thread_root_id
                AND near.created_at BETWEEN origin.created_at - make_interval(mins => $4) AND origin.created_at + make_interval(mins => $4)
               JOIN users author ON author.id = near.user_id
              WHERE origin.id = $1 AND near.deleted_at IS NULL AND near.content <> '' AND near.is_bot IS NOT TRUE
                AND (near.expires_at IS NULL OR near.expires_at > NOW())
                AND ${visibleCardSql('near', '$2::int')} AND ${visibleCardSql('near', '$3::int')}
              ORDER BY ABS(near.id - origin.id) LIMIT ${AROUND}`,
            [message.id, people.initiator.id, people.owner.id, AROUND_MINUTES]);
        return {
            summary: 'Прочитав повідомлення',
            untrusted: { author: message.author_name, text: message.content || '', around: around.map(row => ({ author: row.author_name, text: row.content })) },
            // `closed`: not everybody reads this chat, so its words may help the agent, but they do not go into tasks (../closedChat.js).
            data: { messageId: message.id, at: message.created_at, closed: message.closed, changed: Boolean(work.sourceHash) && messageHash(message) !== work.sourceHash },
            sources: [{ type: 'chat_message', id: String(message.id), at: message.created_at }]
        };
    }
};

module.exports = [readSource];
Object.assign(module.exports, { loadVisibleMessage, messageHash });
