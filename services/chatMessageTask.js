'use strict';

/**
 * One task per chat message and creator.
 *
 * A task made from a chat message is identified by (source_type 'chat_message',
 * source_id = message id, creator). The create route calls `lockChatMessageTask` inside its
 * transaction: a transaction-scoped advisory lock serializes parallel requests for the same
 * message and creator, then the lookup finds the record the first request committed. Two tabs,
 * a double click or a retry therefore end in one row, whatever title or assignee the form had.
 */

const SOURCE_TYPE = 'chat_message';
const SOURCE_UNAVAILABLE_LABEL = 'Джерело недоступне';

function positiveInt(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function isChatMessageSource(sourceType, sourceId) {
    return String(sourceType || '').trim().toLowerCase() === SOURCE_TYPE && Boolean(positiveInt(sourceId));
}

const ACTIVE_SQL = "COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')";

/** Lookup only (no lock): the actor's own active task made from this message. */
async function findChatMessageTask(db, { actorUserId, sourceId, businessContext }) {
    const actor = positiveInt(actorUserId);
    const message = positiveInt(sourceId);
    if (!actor || !message) return null;
    const result = await db.query(
        `SELECT t.*,
                COALESCE(NULLIF(ou.name, ''), ou.username) AS owner_display_name
           FROM tasks t
           LEFT JOIN users ou ON ou.id = t.owner_user_id
          WHERE t.source_type = $1
            AND t.source_id::text = $2
            AND t.created_by_user_id = $3
            AND COALESCE(t.business_context, 'event_genix') = $4
            AND ${ACTIVE_SQL}
          ORDER BY t.id ASC
          LIMIT 1`,
        [SOURCE_TYPE, String(message), actor, businessContext || 'event_genix']
    );
    return result.rows[0] || null;
}

/** Take the per-message lock (until COMMIT/ROLLBACK) and return the existing task, if any. */
async function lockChatMessageTask(client, { actorUserId, sourceId, businessContext }) {
    const actor = positiveInt(actorUserId);
    const message = positiveInt(sourceId);
    if (!actor || !message) return null;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [
        `chat_message_task:${actor}:${businessContext || 'event_genix'}:${message}`
    ]);
    return findChatMessageTask(client, { actorUserId: actor, sourceId: message, businessContext });
}

/**
 * What the task preview in chat shows: who gets it, by when, and whether the source message
 * can still be opened. A message that is gone (or not readable by this person) never blocks
 * the task; it only reads «Джерело недоступне».
 */
async function describeChatMessageTask(db, { actorUserId, messageId, businessContext, canReadChannel }) {
    const id = positiveInt(messageId);
    let sourceAvailable = false;
    if (id) {
        const msg = await db.query(
            `SELECT id, channel_id, deleted_at, expires_at, is_scheduled FROM chat_messages WHERE id = $1`,
            [id]
        );
        const row = msg.rows[0];
        const alive = row && !row.deleted_at && row.is_scheduled !== true
            && !(row.expires_at && new Date(row.expires_at).getTime() <= Date.now());
        sourceAvailable = Boolean(alive && (typeof canReadChannel !== 'function' || await canReadChannel(row.channel_id)));
    }
    const task = await findChatMessageTask(db, { actorUserId, sourceId: id, businessContext });
    return {
        source: sourceAvailable
            ? { available: true, messageId: id }
            : { available: false, messageId: id, label: SOURCE_UNAVAILABLE_LABEL },
        task: task ? {
            id: Number(task.id),
            title: task.title,
            status: task.status,
            deadline: task.deadline || task.date || null,
            ownerUserId: task.owner_user_id ? Number(task.owner_user_id) : null,
            ownerName: task.owner_display_name || null
        } : null
    };
}

module.exports = {
    SOURCE_TYPE,
    SOURCE_UNAVAILABLE_LABEL,
    isChatMessageSource,
    findChatMessageTask,
    lockChatMessageTask,
    describeChatMessageTask
};
