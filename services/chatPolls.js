// Polls in the chat: a poll is a chat message (content_type 'poll', content = the question)
// plus a chat_polls row. Everything the client draws comes from mapPollView().
const { nextChatSeq } = require('./chatSeq');

const SEQ_CONSTRAINT = 'chat_messages_channel_id_seq_key';
const SEQ_ATTEMPTS = 3;

function parseOptions(options) {
    const list = typeof options === 'string' ? JSON.parse(options) : options;
    return Array.isArray(list) ? list : [];
}

function groupBy(rows, key) {
    const groups = new Map();
    for (const row of rows) {
        const id = Number(row[key]);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(row);
    }
    return groups;
}

// Names travel only for open voting; in an anonymous poll nobody learns who chose what.
function mapPollView(poll, votes, viewerId) {
    const anonymous = poll.is_anonymous === true;
    const voters = new Set(votes.map(vote => Number(vote.user_id)));
    return {
        id: poll.id,
        channelId: poll.channel_id,
        messageId: poll.message_id,
        question: poll.question,
        options: parseOptions(poll.options).map((option, index) => {
            const chosen = votes.filter(vote => Number(vote.option_index) === index);
            return {
                text: option.text,
                votes: chosen.length,
                ...(anonymous ? {} : { voters: chosen.map(vote => ({ id: vote.user_id, name: vote.name })) })
            };
        }),
        totalVoters: voters.size,
        pollType: poll.poll_type === 'multiple' ? 'multiple' : 'single',
        isAnonymous: anonymous,
        isClosed: poll.is_closed === true,
        expiresAt: poll.expires_at || null,
        createdBy: poll.created_by,
        myVotes: viewerId
            ? votes.filter(vote => Number(vote.user_id) === Number(viewerId)).map(vote => Number(vote.option_index))
            : []
    };
}

async function viewsOf(db, polls, viewerId) {
    if (!polls.length) return [];
    const votes = await db.query(
        `SELECT v.poll_id, v.option_index, v.user_id, u.name FROM chat_poll_votes v
         JOIN users u ON u.id = v.user_id WHERE v.poll_id = ANY($1) ORDER BY v.id`,
        [polls.map(poll => poll.id)]
    );
    const byPoll = groupBy(votes.rows, 'poll_id');
    return polls.map(poll => mapPollView(poll, byPoll.get(Number(poll.id)) || [], viewerId));
}

async function loadPollView(db, poll, viewerId) {
    return (await viewsOf(db, [poll], viewerId))[0];
}

// Adds `poll` to the poll messages of a list. No query runs when the list has none.
async function attachPolls(db, messages, viewerId) {
    const ids = messages.filter(message => message.contentType === 'poll' && !message.deletedAt).map(message => message.id);
    if (!ids.length) return messages;
    const polls = await db.query('SELECT * FROM chat_polls WHERE message_id = ANY($1)', [ids]);
    const views = new Map((await viewsOf(db, polls.rows, viewerId)).map(view => [Number(view.messageId), view]));
    return messages.map(message => (views.has(Number(message.id)) ? { ...message, poll: views.get(Number(message.id)) } : message));
}

async function insertPoll(pool, { channelId, userId, question, options, pollType, isAnonymous, expiresAt }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const seq = await nextChatSeq(client, channelId);
        const message = (await client.query(
            `INSERT INTO chat_messages (channel_id, user_id, seq, content, content_type)
             VALUES ($1, $2, $3, $4, 'poll') RETURNING *`,
            [channelId, userId, seq, question]
        )).rows[0];
        const poll = (await client.query(
            `INSERT INTO chat_polls (channel_id, message_id, question, options, poll_type, is_anonymous, expires_at, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [channelId, message.id, question, JSON.stringify(options), pollType, isAnonymous, expiresAt, userId]
        )).rows[0];
        await client.query(
            'UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3',
            [seq, channelId, userId]
        );
        await client.query('COMMIT');
        return { messageId: message.id, poll };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// Two people writing at once can draw the same seq; the loser simply takes the next one.
async function createPoll(pool, fields) {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await insertPoll(pool, fields);
        } catch (err) {
            if (attempt >= SEQ_ATTEMPTS || err.code !== '23505' || err.constraint !== SEQ_CONSTRAINT) throw err;
        }
    }
}

module.exports = { attachPolls, createPoll, loadPollView, mapPollView };
