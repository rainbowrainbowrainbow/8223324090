'use strict';

/**
 * Posts task outcomes (services/taskOutcome.js) into the CRM chats that switched them on:
 * chat_channels.task_outcomes_enabled, off by default, changed in the chat settings by whoever
 * manages that chat. No chat is switched on = nothing is sent. Nobody gets a personal message.
 *
 * A chat only receives tasks of its own business: a general business chat belongs to its
 * linked_entity_key, every other chat belongs to the park.
 */
const generalChat = require('../config/businessGeneralChat');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { isPrivateOrPersonal } = require('./taskAutomationPolicy');
const { reminderUrl } = require('./taskKpiReminder');
const log = require('../utils/logger').createLogger('task-outcome-chat');

const HEADLINES = Object.freeze({
    missed: 'Не виконано',
    closed_excused: 'Закрито без виконання, причину прийнято раніше',
    requested: 'Є причина, чекає рішення',
    excused: 'Причину прийнято',
    rejected: 'Причину не прийнято',
    created_by_mistake: 'Створено помилково'
});

async function listOutcomeChannelIds(db, businessContext) {
    const { rows } = await db.query(
        `SELECT id FROM chat_channels
          WHERE task_outcomes_enabled IS TRUE
            AND COALESCE(is_archived, false) = false
            AND COALESCE(is_dm, false) = false
            AND COALESCE(type, 'general') NOT IN ('dm', 'assistant')
            AND CASE WHEN linked_entity_type = $2 THEN linked_entity_key ELSE $3 END = $1
          ORDER BY id`,
        [businessContext, generalChat.LINKED_ENTITY_TYPE, DEFAULT_BUSINESS_CONTEXT]
    );
    return rows.map(row => Number(row.id));
}

async function personNames(db, ids) {
    const { rows } = await db.query(
        "SELECT id, COALESCE(NULLIF(name, ''), username) AS name FROM users WHERE id = ANY($1::int[])", [ids.filter(Boolean)]
    );
    return new Map(rows.map(row => [Number(row.id), row.name]));
}

function outcomeText({ event, task, reason, ownerName, actorName }) {
    return [
        `${HEADLINES[event]}: «${task.title}»`,
        ownerName && `Виконавець: ${ownerName}`,
        task.excuse_reason && `Причина: ${task.excuse_reason}`,
        reason && event !== 'requested' && `Коментар: ${reason}`,
        actorName && actorName !== ownerName && `${['requested', 'missed', 'closed_excused'].includes(event) ? 'Відмітка' : 'Рішення'}: ${actorName}`
    ].filter(Boolean).join('\n');
}

/**
 * Call after the outcome is committed. Never throws: a chat problem must not undo a saved decision.
 * The task version names the change, so a repeated call does not post the same change twice.
 */
async function publishTaskOutcome({ event, task, reason = null, actorId = null }, deps = {}) {
    const posted = [];
    try {
        if (!HEADLINES[event] || isPrivateOrPersonal(task)) return posted;
        const db = deps.db || require('../db').pool;
        const businessContext = task.business_context || DEFAULT_BUSINESS_CONTEXT;
        const channelIds = await listOutcomeChannelIds(db, businessContext);
        if (!channelIds.length) return posted;

        const names = await personNames(db, [task.owner_user_id, actorId]);
        const text = outcomeText({
            event, task, reason,
            ownerName: names.get(Number(task.owner_user_id)), actorName: names.get(Number(actorId))
        });
        const metadata = { taskReminder: {
            taskId: task.id, title: task.title, kind: 'outcome', url: reminderUrl(task.id, businessContext)
        } };
        const sendBotMessage = deps.sendBotMessage || require('./chatService').sendBotMessage;
        const broadcast = deps.broadcast || require('./websocket').broadcastToChannel;
        for (const channelId of channelIds) {
            try {
                const message = await sendBotMessage(channelId, text, {
                    contentType: 'system', metadata, clientMessageId: `task-outcome:${task.id}:${task.version}`
                });
                if (message.duplicate) continue;
                posted.push(channelId);
                await broadcast(channelId, 'chat:message', message);
            } catch (error) {
                log.warn(`Task outcome post failed for task ${task.id} in chat ${channelId}: ${error.message}`);
            }
        }
    } catch (error) {
        log.warn(`Task outcome posts failed for task ${task?.id}: ${error.message}`);
    }
    return posted;
}

module.exports = { listOutcomeChannelIds, outcomeText, publishTaskOutcome };
