'use strict';

/**
 * Messages in the search of the whole CRM (GET /api/search/messages, asked for apart from the rest): the last block, only from chats this person reads now.
 * Automatic messages of shared chats stay out: the booking or the task itself is already among the results.
 * Spec: docs/specs/chat-global-search.md
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const LIMIT = 5;
// Longer than this is not worth waiting for: the database stops, and the page says that the chats did not answer.
const TIMEOUT_MS = 4000;
// This search reads whole chats, and the connections to the database are shared with the rest of the CRM.
const MAX_RUNNING = 3;
const TURN_MS = 2000;
const BEFORE = 30;
const LENGTH = 120;
const DATE = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'short', year: 'numeric' });

/** The words around the match, in one line. */
function excerpt(content, query) {
    const text = String(content || '').replace(/\s+/g, ' ').trim();
    const at = Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()));
    const from = at > BEFORE ? at - BEFORE : 0;
    const part = text.slice(from, from + LENGTH);
    return (from ? '…' : '') + part + (from + LENGTH < text.length ? '…' : '');
}

function messageHref(message) {
    const params = new URLSearchParams({ channelId: message.channelId, messageId: message.id, seq: message.seq });
    if (message.threadRootId) params.set('threadRootId', message.threadRootId);
    return `/chat?${params}`;
}

let running = 0;
const waiting = [];

/** Runs at most MAX_RUNNING searches at once. The others wait a little for their turn. */
async function inTurn(work, waitMs = TURN_MS) {
    if (running < MAX_RUNNING) running += 1;
    else {
        // Whoever finishes hands over the place, so `running` stays as it is.
        await new Promise((resolve, reject) => {
            const turn = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(() => {
                waiting.splice(waiting.indexOf(turn), 1);
                reject(Object.assign(new Error('Too many searches in chats'), { code: 'SEARCH_BUSY' }));
            }, waitMs);
            waiting.push(turn);
        });
    }
    try {
        return await work();
    } finally {
        const next = waiting.shift();
        if (next) next();
        else running -= 1;
    }
}

/** The chats are of the Park only; whoever has no chat gets nothing, whatever was asked. */
async function searchOwnMessages(db, user, query, businessContext) {
    if (businessContext !== DEFAULT_BUSINESS_CONTEXT) return [];
    return inTurn(() => findOwnMessages(db, user, query));
}

async function findOwnMessages(db, user, query) {
    const userId = user.id || user.userId;
    const allowed = await require('./parkChatAccess').loadReadableParkChatChannelIds(db, user);
    if (!allowed.size) return [];
    const found = (await require('./chatService').searchMessages(userId, query, null,
        { allowedChannelIds: [...allowed], skipAutomatic: true, limit: LIMIT, timeoutMs: TIMEOUT_MS }))
        .filter(message => allowed.has(Number(message.channelId)));
    if (!found.length) return [];
    // A personal chat has no name of its own: it is called by the other person.
    const { rows } = await db.query(
        `SELECT chat.id, COALESCE(NULLIF(other.name, ''), other.username) AS name FROM chat_channels chat
           JOIN users other ON other.id = ANY(chat.dm_user_ids) AND other.id <> $2
          WHERE chat.id = ANY($1::int[]) AND chat.is_dm`, [found.map(message => message.channelId), userId]);
    const people = new Map(rows.map(row => [Number(row.id), row.name]));
    return found.map(message => {
        const person = people.get(Number(message.channelId));
        const chat = person ? `Особисті: ${person}` : message.channelName;
        return {
            type: 'message',
            id: message.id,
            title: excerpt(message.content, query),
            subtitle: [message.displayName, chat, DATE.format(new Date(message.createdAt))].filter(Boolean).join(' · '),
            href: messageHref(message)
        };
    });
}

module.exports = { MAX_RUNNING, excerpt, inTurn, messageHref, searchOwnMessages };
