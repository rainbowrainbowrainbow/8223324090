'use strict';

/**
 * «Прибрати кімнату»: after an event the people who clean get one card, and «Прибрано» closes the cleaning task that
 * already exists (services/bookingCleaningTask.js). No task is created here. Off until the owner switches the rule on.
 */
const { createLogger } = require('../../utils/logger');
const { CLEANING_PROFESSIONS } = require('../../config/shiftTaskOwners');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { canOpenEventCard, loadEventPeople } = require('./access');
const { loadEventBooking } = require('./eventData');
const { TASK_ACTION_TYPES } = require('../taskActionHistory');
const { CLOSED, TEXTS, announceMessages, loadOwnCard, storeCard } = require('./records');

const log = createLogger('ChatCleaningCards');
const CLEANING_RULE = 'chat_card_cleaning';
// A task older than this is not news any more. It also bounds how long we wait for somebody to start a shift.
const FRESH_HOURS = 2;
const MINUTE_MS = 60_000;

/**
 * One word for the task: what the card shows and what open pages were last told. The archive is only a tidy list:
 * a task that was done before it went there stays done (reopening clears completed_at).
 */
const TASK_STATE = `CASE WHEN task.id IS NULL THEN 'gone'
    WHEN LOWER(COALESCE(task.status, 'todo')) IN ('done', 'completed', 'complete') THEN 'done'
    WHEN LOWER(task.status) = 'archived' AND task.completed_at IS NOT NULL THEN 'done'
    WHEN task.archived_at IS NOT NULL OR LOWER(COALESCE(task.status, 'todo')) IN ('cancelled', 'canceled', 'archived') THEN 'gone' ELSE 'open' END`;

async function loadTask(db, taskId) {
    const { rows } = await db.query(
        `SELECT task.id, task.source_id, task.deadline AT TIME ZONE 'UTC' AS deadline, task.completed_at AT TIME ZONE 'UTC' AS completed_at,
                ${TASK_STATE} AS state FROM tasks task WHERE task.id = $1::int`, [taskId]);
    return rows[0] || null;
}

/**
 * Everybody of the first profession that has somebody on shift: cleaners, else admins, else managers. The person
 * responsible for the task always gets the card. A shift that ends together with the event still counts.
 */
async function findCleaners(db, task, booking, now) {
    const { scheduledOwnerIds } = require('../shiftTaskOwner');
    const participants = await require('../parkWorkModuleAccess').loadParkWorkParticipants(db, 'chat');
    const people = await loadEventPeople(db, booking);
    const { rows } = await db.query(
        `SELECT member.user_id FROM chat_channel_members member WHERE member.channel_id = $1`, [task.channel_id]);
    const members = new Set(rows.map(row => Number(row.user_id)));
    const reachable = async id => participants.has(id) && members.has(id) && canOpenEventCard(db, participants.get(id), booking, people);
    const moments = [now, ...(now - Date.parse(task.created_at) < 15 * MINUTE_MS ? [Date.parse(task.created_at) - 2 * MINUTE_MS] : [])];
    const found = new Set();
    for (const profession of CLEANING_PROFESSIONS) {
        for (const moment of moments) {
            for (const id of await scheduledOwnerIds(db, profession, moment)) if (await reachable(id)) found.add(id);
        }
        if (found.size) break;
    }
    const owner = Number(task.owner_user_id) || 0;
    if (owner && await reachable(owner)) found.add(owner);
    return [...found];
}

/** One card per cleaning task that appeared after the rule was switched on. Nobody on shift yet: asked again next minute. */
async function sendCleaningCards(db, deps = {}) {
    const { rule, channelId } = deps;
    const now = deps.now || Date.now();
    const { rows: tasks } = await db.query(
        `SELECT task.id, task.source_id, task.owner_user_id, task.created_at::timestamptz AS created_at, $3::int AS channel_id FROM tasks task
          WHERE task.source_type = 'booking' AND task.business_context = $1 AND task.control_meta->'bookingAction'->>'operation' = 'cleaning'
            AND ${TASK_STATE} = 'open' AND task.created_at > NOW() - make_interval(hours => $2) AND task.created_at >= $4::timestamp
            AND NOT EXISTS (SELECT 1 FROM chat_record_cards card WHERE card.kind = 'cleaning' AND card.record_id = task.id::text)
          ORDER BY task.id LIMIT 50`, [DEFAULT_BUSINESS_CONTEXT, FRESH_HOURS, channelId, rule.updated_at]);
    const sendBotMessage = deps.sendBotMessage || require('../chatService').sendBotMessage;
    const fanOut = deps.fanOut || require('../chatMessageFanout').fanOutChatMessage;
    for (const task of tasks) {
        try {
            const booking = await loadEventBooking(db, task.source_id);
            if (!booking || require('./cards').isQaBooking(booking)) continue;
            const userIds = await findCleaners(db, task, booking, now);
            if (!userIds.length) continue;
            const message = await sendBotMessage(channelId, TEXTS.cleaning, {
                contentType: 'system', metadata: { recordCard: { kind: 'cleaning' } }, clientMessageId: `cleaning-card:${task.id}`,
                withStored: (client, row) => storeCard(client, row.id, { kind: 'cleaning', recordId: String(task.id), userIds })
            });
            if (!message.duplicate) await fanOut({ via: 'card', channelId, message, senderId: 0, onlyUserIds: userIds });
        } catch (error) {
            log.warn(`Cleaning card of task ${task.id} was not sent: ${error.message}`);
        }
    }
}

/** The task may be closed, cancelled or reopened anywhere in the CRM: open pages learn about it here. */
async function announceChangedTasks(db, messageId = null) {
    const { rows } = await db.query(
        `WITH now_is AS (
            SELECT card.message_id, ${TASK_STATE} AS state FROM chat_record_cards card LEFT JOIN tasks task ON task.id = CASE WHEN card.kind = 'cleaning' THEN card.record_id::int END
             WHERE card.kind = 'cleaning' AND card.created_at > NOW() - interval '3 days' AND ($1::int IS NULL OR card.message_id = $1))
         UPDATE chat_record_cards card SET state = now_is.state FROM now_is
          WHERE now_is.message_id = card.message_id AND COALESCE(card.state, 'open') <> now_is.state RETURNING card.message_id`, [messageId]);
    if (rows.length) await announceMessages(db, 'card.message_id = ANY($1::int[])', [rows.map(row => row.message_id)]);
}

async function checkCleaningCards(db, deps = {}) {
    await announceChangedTasks(db);
    const rule = (await db.query('SELECT updated_at::text AS updated_at FROM rule_definitions WHERE code = $1 AND is_active', [CLEANING_RULE])).rows[0];
    const channelId = rule && await require('./cards').findGeneralChannelId(db);
    if (channelId) await sendCleaningCards(db, { ...deps, rule, channelId });
}

async function viewCleaning(db, user, card, events = new Map()) {
    const task = await loadTask(db, card.record_id);
    const booking = task && await loadEventBooking(db, task.source_id);
    if (!booking) return CLOSED;
    if (!events.has(booking.id)) events.set(booking.id, await loadEventPeople(db, booking));
    if (!await canOpenEventCard(db, user, booking, events.get(booking.id))) return CLOSED;
    if (task.state === 'gone') return { state: 'gone' };
    const view = { state: task.state, room: booking.room || '' };
    if (task.state === 'open') return { ...view, until: task.deadline, canPress: true };
    // Closed here or on the tasks page: the history of the task knows who did it.
    const { rows: [author] } = await db.query(
        `SELECT COALESCE(NULLIF(u.name, ''), u.username) AS name FROM task_action_history history JOIN users u ON u.id = history.actor_user_id
          WHERE history.task_id = $1 AND history.action_type = $2 ORDER BY history.id DESC LIMIT 1`, [task.id, TASK_ACTION_TYPES.COMPLETED]);
    return { ...view, doneAt: task.completed_at, doneBy: author?.name || '' };
}

/**
 * «Прибрано». Whoever has the card may press, also when the task is written on a colleague of the same shift: the
 * card was sent to all of them. Two phones and a second press end in the same closed task.
 */
async function markCleaned(db, user, messageId) {
    const card = await loadOwnCard(db, user, messageId);
    if (card?.kind !== 'cleaning') return { status: 404 };
    const before = await viewCleaning(db, user, card);
    if (before.state === 'closed') return { status: 404 };
    let failed = null;
    if (before.state === 'open') {
        try {
            await require('../taskEngine').updateTaskStatus(Number(card.record_id), 'done', user.username, { actor: user, sourceSurface: 'chat_cleaning_card' });
        } catch (error) {
            // A colleague may have closed it in the same moment; what the task says now decides.
            failed = error;
        }
        await announceChangedTasks(db, card.message_id);
    }
    const [view] = await require('./records').viewRecords(db, user, [card.message_id]);
    if (view?.state === 'done') return { status: 200, card: view };
    if (failed) log.warn(`Cleaning task ${card.record_id} was not closed: ${failed.message}`);
    return { status: 409, card: view };
}

module.exports = { CLEANING_RULE, TASK_STATE, checkCleaningCards, markCleaned, viewCleaning };
