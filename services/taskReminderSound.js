'use strict';

// In-CRM reminder signal. When a task's remind_at comes due, the owner's open
// CRM windows get a `task:reminder` WebSocket event; the client turns it into the
// «reminder» sound (and a toast). One signal per (task, remind_at): moving
// remind_at re-arms it, closing/cancelling the task or snoozing it suppresses it.
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');

const log = createLogger('task-reminder-sound');
const LOOKBACK_MINUTES = 15; // a reminder that came due long ago (deploy, outage) is not announced late
const CLOSED_STATUSES = ['done', 'completed', 'cancelled', 'canceled', 'archived', 'resolved', 'closed'];

// tasks.remind_at / snoozed_until are TIMESTAMP (no zone). Every writer (chat reminders, My Day,
// graduation automation, task engine) sends a UTC ISO string and the pool runs in a UTC session,
// so the stored clock time is UTC: read it as UTC, never as Kyiv time, and never through the
// session time zone. Existing rows are not rewritten.
const CLAIM_SQL = `
    UPDATE tasks t
       SET sound_reminded_for = t.remind_at
     WHERE t.owner_user_id IS NOT NULL
       AND t.remind_at IS NOT NULL
       AND (t.remind_at AT TIME ZONE 'UTC') <= NOW()
       AND (t.remind_at AT TIME ZONE 'UTC') > NOW() - ($1::int * INTERVAL '1 minute')
       AND t.sound_reminded_for IS DISTINCT FROM t.remind_at
       AND COALESCE(t.status, 'todo') <> ALL($2::text[])
       AND (t.snoozed_until IS NULL OR (t.snoozed_until AT TIME ZONE 'UTC') <= NOW())
 RETURNING t.id, t.title, t.priority, t.owner_user_id,
           (EXTRACT(EPOCH FROM t.remind_at) * 1000)::bigint AS remind_key`;

async function checkTaskReminderSounds(options = {}) {
    const db = options.dbPool || pool;
    const send = options.send || require('./websocket').sendToUser;
    const result = await db.query(CLAIM_SQL, [LOOKBACK_MINUTES, CLOSED_STATUSES]);
    let sent = 0;
    for (const row of result.rows) {
        try {
            await send(String(row.owner_user_id), 'task:reminder', {
                notificationId: `reminder:${row.id}:${row.remind_key}`,
                task: { id: row.id, title: row.title || '', priority: row.priority || null, ownerUserId: row.owner_user_id },
                meta: { sound: 'reminder' }
            });
            sent += 1;
        } catch (err) {
            log.warn(`Reminder signal for task ${row.id} failed: ${err.message}`);
        }
    }
    return { due: result.rowCount, sent };
}

module.exports = { checkTaskReminderSounds, CLAIM_SQL, LOOKBACK_MINUTES, CLOSED_STATUSES };
