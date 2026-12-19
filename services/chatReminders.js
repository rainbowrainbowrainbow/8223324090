'use strict';

const { CLOSED_STATUSES } = require('./taskReminderSound');

// A chat reminder is a private task; the message it belongs to is kept in its creation log.
const OPEN_REMINDERS_SQL = `
    SELECT t.id, t.remind_at AT TIME ZONE 'UTC' AS remind_at, source.message_id, message.seq,
           message.deleted_at IS NULL AND (message.expires_at IS NULL OR message.expires_at > NOW()) AS available,
           message.content, message.metadata->'file'->>'name' AS file_name
    FROM tasks t
    JOIN LATERAL (
        SELECT (entry.new_value::jsonb->>'message_id')::int AS message_id
        FROM task_logs entry
        WHERE entry.task_id = t.id AND entry.action = 'created_from_chat_reminder'
        ORDER BY entry.id
        LIMIT 1
    ) source ON TRUE
    JOIN chat_messages message ON message.id = source.message_id
    WHERE t.owner_user_id = $1
      AND t.source_type = 'chat_reminder'
      AND t.remind_at IS NOT NULL
      AND COALESCE(t.status, 'todo') <> ALL($3::text[])
      AND message.channel_id = $2
    ORDER BY t.remind_at, t.id
    LIMIT 50`;

/** Open reminders one person set on messages of one channel; nobody else sees them. */
async function listOpenChatReminders(db, { userId, channelId }) {
    const { rows } = await db.query(OPEN_REMINDERS_SQL, [userId, channelId, CLOSED_STATUSES]);
    return rows.map((row) => ({
        taskId: row.id,
        messageId: row.message_id,
        seq: row.seq,
        remindAt: new Date(row.remind_at).toISOString(),
        available: row.available,
        // A deleted or expired message must not be readable here either.
        text: row.available ? String(row.content || row.file_name || '').slice(0, 200) : ''
    }));
}

module.exports = { listOpenChatReminders };
