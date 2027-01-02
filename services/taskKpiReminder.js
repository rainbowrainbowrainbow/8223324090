'use strict';

/**
 * KPI / checklist reminder one hour before the task deadline.
 *
 * Stateless pull job, run once a minute by the scheduler: every tick looks at open checklist
 * tasks whose CURRENT deadline is less than an hour away. The trigger is therefore always
 * derived from the deadline stored now, so a moved deadline never fires the old trigger and
 * schedules the new one by itself. A row in task_kpi_reminders keyed by
 * (task, deadline, recipient, kind, channel) is claimed with INSERT ... ON CONFLICT DO NOTHING
 * before anything is sent: a retry, a restart or two server instances send at most once.
 * Before sending, the claim re-reads the task and drops the reminder if it was closed or its
 * deadline moved in the meantime.
 *
 * Delivery channel is a business setting (settings key `kpi_reminder_channel`: crm | telegram |
 * both, default crm). Everyone the task concerns gets the reminder; Telegram keeps working
 * as before for the channels the setting selects.
 *
 * General chat (config/taskKpiReminder.js, off by default): when it is on and CRM delivery is
 * selected, the shared chat also gets one short line with only the checklist name, claimed as
 * (task, deadline, recipient 0, kind 'owner', channel 'crm'). Recipient 0 is no user, so the key
 * cannot collide with a personal reminder and a task + deadline is posted there at most once.
 * The kind CHECK of task_kpi_reminders only allows owner|manager; widening it needs a migration
 * that governance flags as destructive (DROP CONSTRAINT), so the existing values are reused.
 */

const { notRoundTestSql } = require('./locationRoundTestMode');
const reminderConfig = require('../config/taskKpiReminder');
const { isTelegramWorkOn } = require('./telegramWork');

const GENERAL_RECIPIENT_ID = 0;
const CHANNEL_SETTING_KEY = 'kpi_reminder_channel';
const DEFAULT_CHANNEL_MODE = 'crm';
const LEAD_MINUTES = 60;
const MAX_TASKS_PER_TICK = 200;
const TIME_ZONE = 'Europe/Kyiv';

const CHANNEL_MODES = Object.freeze({
    crm: ['crm'],
    telegram: ['telegram'],
    both: ['crm', 'telegram']
});

/** Where a reminder really goes. With Telegram off everything arrives in CRM, so nobody loses a reminder. */
function channelsFor(mode) {
    return isTelegramWorkOn() ? CHANNEL_MODES[mode] : CHANNEL_MODES.crm;
}

function normalizeChannelMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    return CHANNEL_MODES[mode] ? mode : DEFAULT_CHANNEL_MODE;
}

function formatKyivTime(value) {
    return new Intl.DateTimeFormat('uk-UA', {
        timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false
    }).format(new Date(value));
}

function departmentLabel(task) {
    const raw = String(task.subcategory || task.category || '').trim();
    return raw && raw.toLowerCase() !== 'admin' ? raw : '';
}

/** Public text: department + action + deadline, e.g. «Бар · Ранковий чек-лист · до 11:00». */
function buildReminderText(task, { ownerName = '' } = {}) {
    const parts = [departmentLabel(task), String(task.title || 'Чек-лист').trim(), `до ${formatKyivTime(task.deadline)}`]
        .filter(Boolean);
    const line = parts.join(' · ');
    return ownerName ? `${ownerName}: ${line}` : line;
}

/** General chat text: the checklist name only, no department, time or KPI details. */
function buildGeneralChatText(task) {
    return `Нагадування: чек-лист «${String(task.title || 'Чек-лист').trim()}»`;
}

function reminderUrl(taskId, businessContext) {
    const query = new URLSearchParams({ tab: 'myday', pushTask: String(taskId) });
    if (businessContext) query.set('businessContext', businessContext);
    return `/profile?${query.toString()}`;
}

async function readChannelMode(db) {
    try {
        const result = await db.query('SELECT value FROM settings WHERE key = $1', [CHANNEL_SETTING_KEY]);
        return normalizeChannelMode(result.rows[0]?.value);
    } catch (_) {
        return DEFAULT_CHANNEL_MODE;
    }
}

const OPEN_SQL = "COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')";

async function findDueTasks(db, now) {
    const result = await db.query(
        `SELECT t.id, t.title, t.deadline AT TIME ZONE 'UTC' AS deadline, t.category, t.subcategory, t.business_context,
                t.owner_user_id, mu.id AS manager_user_id,
                ou.username AS owner_username, COALESCE(NULLIF(ou.name, ''), ou.username) AS owner_name,
                ou.telegram_chat_id AS owner_telegram_chat_id,
                mu.username AS manager_username, COALESCE(NULLIF(mu.name, ''), mu.username) AS manager_name,
                mu.telegram_chat_id AS manager_telegram_chat_id,
                -- Only a location round is one task for the whole shift; other co-assignees are not reminded here.
                ARRAY(SELECT json_build_object('id', cu.id, 'telegramChatId', cu.telegram_chat_id)
                        FROM task_co_assignees ca JOIN users cu ON cu.id = ca.user_id
                       WHERE t.source_module = 'location_rounds' AND ca.task_id = t.id
                         AND cu.id <> t.owner_user_id AND cu.is_active IS DISTINCT FROM FALSE
                       ORDER BY cu.id) AS co_assignees
           FROM tasks t
           JOIN users ou ON ou.id = t.owner_user_id
           -- A round has no author, so its copy goes to the person chosen in the round settings.
           LEFT JOIN location_round_settings rs ON rs.business_context = t.business_context AND t.source_module = 'location_rounds'
           LEFT JOIN users mu ON mu.id = COALESCE(t.created_by_user_id, rs.copy_user_id) AND mu.id <> t.owner_user_id
          WHERE ${OPEN_SQL}
            AND ${notRoundTestSql('t')}
            AND t.deadline IS NOT NULL
            AND (t.task_kind = 'checklist' OR t.checklist_template_key IS NOT NULL
                 OR t.control_policy->>'kpi_reminder' = 'true')
            AND t.deadline > ($1::timestamptz AT TIME ZONE 'UTC')
            AND t.deadline <= ($1::timestamptz AT TIME ZONE 'UTC') + ($2 || ' minutes')::interval
            AND t.created_at <= t.deadline - ($2 || ' minutes')::interval
          ORDER BY t.deadline ASC
          LIMIT ${MAX_TASKS_PER_TICK}`,
        [now, String(LEAD_MINUTES)]
    );
    return result.rows;
}

/** One claim = one right to send. Returns true for the single caller that inserted the row. */
async function claimReminder(db, task, recipientUserId, kind, channel) {
    const result = await db.query(
        `INSERT INTO task_kpi_reminders (task_id, due_at, recipient_user_id, kind, channel, business_context)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT DO NOTHING
         RETURNING task_id`,
        [task.id, task.deadline, recipientUserId, kind, channel, task.business_context || null]
    );
    return result.rows.length === 1;
}

async function finishClaim(db, task, recipientUserId, kind, channel, status, messageId = null) {
    await db.query(
        `UPDATE task_kpi_reminders
            SET status = $6, message_id = $7, sent_at = CASE WHEN $6 = 'sent' THEN now() ELSE sent_at END
          WHERE task_id = $1 AND due_at = $2 AND recipient_user_id = $3 AND kind = $4 AND channel = $5`,
        [task.id, task.deadline, recipientUserId, kind, channel, status, messageId]
    );
}

/** Still open and the deadline is the one the claim was made for. */
async function taskStillDue(db, task) {
    const result = await db.query(
        `SELECT 1 FROM tasks t WHERE t.id = $1 AND ${OPEN_SQL} AND t.deadline = ($2::timestamptz AT TIME ZONE 'UTC')`,
        [task.id, task.deadline]
    );
    return result.rows.length === 1;
}

function defaultDeliverers() {
    return {
        async crm({ userId, text, metadata }) {
            const chatService = require('./chatService');
            const channel = await chatService.getOrCreateAssistantChannel(userId);
            const message = await chatService.sendBotMessage(channel.id, text, { contentType: 'system', metadata });
            try {
                const { broadcastToChannel } = require('./websocket');
                await broadcastToChannel(channel.id, 'chat:message', message);
            } catch (_) { /* the message is stored; the client sees it on its next load */ }
            return message?.id ?? null;
        },
        async general({ slug, text, metadata }) {
            const { pool } = require('../db');
            const found = await pool.query(
                'SELECT id FROM chat_channels WHERE slug = $1 AND COALESCE(is_archived, false) = false LIMIT 1',
                [slug]
            );
            if (!found.rows[0]) throw new Error(`general chat channel "${slug}" not found`);
            const channelId = found.rows[0].id;
            const chatService = require('./chatService');
            const message = await chatService.sendBotMessage(channelId, text, { contentType: 'system', metadata });
            try {
                const { broadcastToChannel } = require('./websocket');
                await broadcastToChannel(channelId, 'chat:message', message);
            } catch (_) { /* stored; visible on next load */ }
            return message?.id ?? null;
        },
        async telegram({ chatId, text, plainText = false, company }) {
            const { sendTelegramMessage } = require('./telegram');
            const result = await sendTelegramMessage(chatId, text, { company, ...(plainText ? { plainText } : {}) });
            if (result && result.ok === false) throw new Error(result.description || 'telegram send failed');
            return null;
        }
    };
}

function recipientsFor(task) {
    const list = [{
        kind: 'owner', userId: task.owner_user_id, username: task.owner_username,
        telegramChatId: task.owner_telegram_chat_id, text: buildReminderText(task)
    }];
    for (const person of task.co_assignees || []) {
        list.push({ kind: 'owner', userId: person.id, telegramChatId: person.telegramChatId, text: buildReminderText(task) });
    }
    // Manager copy: the person who set the task, never someone who already gets the reminder.
    const managerId = task.manager_user_id;
    if (task.manager_username && managerId && !list.some(person => person.userId === managerId)) {
        list.push({
            kind: 'manager', userId: managerId, username: task.manager_username,
            telegramChatId: task.manager_telegram_chat_id, text: buildReminderText(task, { ownerName: task.owner_name })
        });
    }
    return list;
}

/** One message to one person or chat by one channel: claim, check that it is still needed, send, record. */
async function sendReminder(db, { task, recipient, channel, metadata, stillDue, deliverers, stats, log }) {
    if (channel === 'telegram' && !recipient.telegramChatId) return;
    if (!(await claimReminder(db, task, recipient.userId, recipient.kind, channel))) return;
    try {
        if (!(await stillDue())) {
            await finishClaim(db, task, recipient.userId, recipient.kind, channel, 'skipped');
            stats.skipped += 1;
            return;
        }
        const { text } = recipient;
        let messageId;
        if (channel === 'telegram') messageId = await deliverers.telegram({ chatId: recipient.telegramChatId, text, company: task.business_context });
        else if (recipient.slug) messageId = await deliverers.general({ slug: recipient.slug, text, metadata });
        else messageId = await deliverers.crm({ userId: recipient.userId, text, metadata });
        await finishClaim(db, task, recipient.userId, recipient.kind, channel, 'sent', messageId);
        stats.sent += 1;
    } catch (err) {
        // The claim stays: a failed reminder is not retried, so nobody gets it twice.
        stats.failed += 1;
        if (log) log.warn('KPI reminder delivery failed', { taskId: task.id, channel, error: err.message });
        try { await finishClaim(db, task, recipient.userId, recipient.kind, channel, 'failed'); } catch (_) { /* ignore */ }
    }
}

/**
 * One scheduler tick. `deps` is for tests: { now, channelMode, deliverers, log }.
 * Returns { checked, sent, skipped, failed }.
 */
async function runTaskKpiReminders(db, deps = {}) {
    const now = deps.now ? new Date(deps.now) : new Date();
    const stats = { checked: 0, sent: 0, skipped: 0, failed: 0 };
    const mode = deps.channelMode ? normalizeChannelMode(deps.channelMode) : await readChannelMode(db);
    const channels = channelsFor(mode);
    const deliverers = { ...defaultDeliverers(), ...(deps.deliverers || {}) };
    const log = deps.log || null;
    const generalChat = deps.generalChat || {
        enabled: reminderConfig.GENERAL_CHAT_ENABLED,
        slug: reminderConfig.GENERAL_CHAT_SLUG
    };
    const postGeneral = Boolean(generalChat.enabled) && channels.includes('crm');

    const tasks = await findDueTasks(db, now);
    for (const task of tasks) {
        stats.checked += 1;
        for (const recipient of recipientsFor(task)) {
            const metadata = {
                taskReminder: {
                    taskId: task.id,
                    department: departmentLabel(task) || null,
                    title: task.title,
                    dueAt: new Date(task.deadline).toISOString(),
                    kind: recipient.kind,
                    url: reminderUrl(task.id, task.business_context)
                }
            };
            for (const channel of channels) {
                await sendReminder(db, {
                    task, recipient, channel, metadata, stillDue: () => taskStillDue(db, task), deliverers, stats, log
                });
            }
        }
        if (postGeneral) await sendGeneralChatReminder(db, task, generalChat.slug, deliverers, stats, log);
    }
    return stats;
}

async function sendGeneralChatReminder(db, task, slug, deliverers, stats, log) {
    const kind = 'owner';
    const channel = 'crm';
    if (!(await claimReminder(db, task, GENERAL_RECIPIENT_ID, kind, channel))) return;
    try {
        if (!(await taskStillDue(db, task))) {
            await finishClaim(db, task, GENERAL_RECIPIENT_ID, kind, channel, 'skipped');
            stats.skipped += 1;
            return;
        }
        const messageId = await deliverers.general({
            slug,
            text: buildGeneralChatText(task),
            metadata: { taskReminderGeneral: { taskId: task.id, dueAt: new Date(task.deadline).toISOString() } }
        });
        await finishClaim(db, task, GENERAL_RECIPIENT_ID, kind, channel, 'sent', messageId);
        stats.sent += 1;
    } catch (err) {
        stats.failed += 1;
        if (log) log.warn('KPI general chat reminder failed', { taskId: task.id, error: err.message });
        try { await finishClaim(db, task, GENERAL_RECIPIENT_ID, kind, channel, 'failed'); } catch (_) { /* ignore */ }
    }
}

/** Scheduler entry point (server.js, every 60 s). */
async function checkTaskKpiReminders() {
    const { pool } = require('../db');
    const log = require('../utils/logger').createLogger('task-kpi-reminder');
    return runTaskKpiReminders(pool, { log });
}

module.exports = {
    checkTaskKpiReminders,
    CHANNEL_MODES,
    CHANNEL_SETTING_KEY,
    channelsFor,
    defaultDeliverers,
    LEAD_MINUTES,
    normalizeChannelMode,
    buildReminderText,
    buildGeneralChatText,
    readChannelMode,
    reminderUrl,
    sendReminder,
    runTaskKpiReminders
};
