'use strict';

// The queue of one chat. next_chat_seq() is MAX(seq) + 1, so two writers at the same moment read the same number and
// UNIQUE (channel_id, seq) throws one of them out. Every insert into chat_messages therefore takes its number here:
// the lock is held until the transaction ends, so messages are numbered in the order they become visible, and a reader
// who has seen number N has not missed a smaller one. Another chat never waits.
//
// Rules for a caller: `client` is inside a transaction; whatever must be checked against stored messages (a repeat) is
// checked after lockChatQueue(); nothing below the lock asks the pool for another connection; a transaction that writes
// to several chats takes their queues in ascending id order.
const QUEUE_LOCK = "pg_advisory_xact_lock(hashtextextended('chat-seq:' || $1::int, 0))";

/** Takes the queue early: before a check for a repeat, or before locking rows that a sender also updates. */
async function lockChatQueue(client, channelId) {
    await client.query(`SELECT ${QUEUE_LOCK}`, [channelId]);
}

/** The next number of the chat, in one round trip. The function reads the messages only after the lock is granted. */
async function nextChatSeq(client, channelId) {
    const result = await client.query(
        `SELECT next_chat_seq($1) AS seq FROM (SELECT ${QUEUE_LOCK} OFFSET 0) queue`, [channelId]
    );
    return result.rows[0].seq;
}

/** For a writer that has no transaction of its own. */
async function inChatTransaction(pool, work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { inChatTransaction, lockChatQueue, nextChatSeq };
