'use strict';

const { companyDay, loadCompanyWorkingHours } = require('./companyWorkingHours');
const { CLOSED_STATUSES, kyivNow } = require('./locationRounds');
const { listAdministratorsOnShift } = require('./locationRoundShift');
const { businessRecipientSql } = require('./businessUserAccess');
const { CHANNEL_MODES, defaultDeliverers, readChannelMode, reminderUrl, sendReminder } = require('./taskKpiReminder');

const MINUTE = 60000;
const CHAT_RECIPIENT_ID = 0;

const after = (date, minutes) => new Date(date.getTime() + minutes * MINUTE);

// Steps count from the opening, but never run before the round itself is late.
function currentStage(round, day, now) {
    const start = new Date(Math.max(day.opensAt, new Date(round.deadline)));
    const stages = [
        // One minute later than the deadline: the hour-before reminder already owns the deadline itself as its key.
        { key: 'deadline', at: after(new Date(round.deadline), 1) },
        round.senior_user_id && { key: 'senior', at: after(start, round.senior_after_minutes), userId: round.senior_user_id },
        round.director_user_id && { key: 'director', at: after(start, round.director_after_minutes), userId: round.director_user_id }
    ].filter(Boolean);
    // After a power cut only the latest step is sent, not every missed one.
    return stages.filter(stage => stage.at <= now).sort((a, b) => a.at - b.at).pop() || null;
}

async function loadPeople(db, businessContext, ids) {
    const params = [ids];
    const { condition } = businessRecipientSql(businessContext, params, 'users');
    const { rows } = await db.query(
        `SELECT users.id, users.telegram_chat_id FROM users
         WHERE users.id = ANY($1::int[]) AND users.is_active IS DISTINCT FROM FALSE ${condition}`, params);
    return rows;
}

async function openRound(db, taskId) {
    const { rows } = await db.query(
        `SELECT count(*) FILTER (WHERE subtask.inspection_status <> 'pending')::int AS closed, count(*)::int AS total
         FROM tasks task JOIN task_subtasks subtask ON subtask.task_id = task.id
         WHERE task.id = $1 AND task.status <> ALL($2::text[])`, [taskId, CLOSED_STATUSES]);
    return rows[0].closed < rows[0].total ? rows[0] : null;
}

function stageText(stage, { closed, total }) {
    return stage.key === 'deadline'
        ? `Час обходу минув, а закрито ${closed} з ${total}. Завершіть обхід.`
        : `Парк уже відкрито, а обхід не закрито: ${closed} з ${total}.`;
}

/** One tick for today's rounds: a round that is late, and round tasks left open at the opening. */
async function runLocationRoundReminders(db, { now = new Date(), deliverers = {}, channelMode = null, log = null } = {}) {
    const { date } = kyivNow(now);
    const { rows: rounds } = await db.query(
        `SELECT round.task_id, round.fallback_user_id, rule.business_context, task.title, task.status,
                task.deadline AT TIME ZONE 'UTC' AS deadline, settings.senior_user_id, settings.senior_after_minutes,
                settings.director_user_id, settings.director_after_minutes, settings.copy_user_id, channel.slug AS chat_slug
         FROM location_round_tasks round
         JOIN location_round_rules rule ON rule.id = round.rule_id
         JOIN tasks task ON task.id = round.task_id
         JOIN location_round_settings settings ON settings.business_context = rule.business_context
         LEFT JOIN chat_channels channel ON channel.id = settings.chat_channel_id AND channel.is_archived IS NOT TRUE
         WHERE round.round_date = $1 AND task.deadline IS NOT NULL`, [date]);
    const stats = { sent: 0, skipped: 0, failed: 0 };
    if (!rounds.length) return stats;
    const day = companyDay(await loadCompanyWorkingHours(db), date);
    if (now >= day.closesAt) return stats;
    const channels = CHANNEL_MODES[channelMode || await readChannelMode(db)];
    const deliver = { ...defaultDeliverers(), ...deliverers };

    async function send({ round, taskId, title, dueAt, stage, userIds, chatSlug = null, stillDue, text }) {
        const task = { id: taskId, deadline: dueAt, business_context: round.business_context };
        const metadata = { taskReminder: {
            taskId, title, stage, dueAt: dueAt.toISOString(), kind: 'owner', url: reminderUrl(taskId, round.business_context)
        } };
        const people = await loadPeople(db, round.business_context, [...new Set(userIds.filter(Boolean))]);
        const recipients = people.map(person => ({ kind: 'owner', userId: person.id, telegramChatId: person.telegram_chat_id, text }));
        if (chatSlug) recipients.push({ kind: 'owner', userId: CHAT_RECIPIENT_ID, slug: chatSlug, text });
        for (const recipient of recipients) {
            for (const channel of channels) {
                await sendReminder(db, { task, recipient, channel, metadata, stillDue, deliverers: deliver, stats, log });
            }
        }
    }

    for (const round of rounds) {
        const stage = CLOSED_STATUSES.includes(round.status) ? null : currentStage(round, day, now);
        const progress = stage && await openRound(db, round.task_id);
        if (progress) {
            const shift = await listAdministratorsOnShift(db, round.business_context, date);
            const onShift = shift.users.length ? shift.users.map(person => person.id) : [round.fallback_user_id];
            await send({
                round, taskId: round.task_id, title: round.title, dueAt: stage.at, stage: stage.key,
                userIds: [...onShift, stage.userId, round.copy_user_id],
                chatSlug: stage.key === 'deadline' ? round.chat_slug : null,
                text: stageText(stage, progress), stillDue: async () => Boolean(await openRound(db, round.task_id))
            });
        }
        if (now < day.opensAt) continue;
        // A postponed repair already has its reason, so nobody is pushed about it.
        const openSql = `repair.status <> ALL($2::text[]) AND NULLIF(TRIM(repair.hold_reason), '') IS NULL`;
        const { rows: repairs } = await db.query(
            `SELECT DISTINCT repair.id, repair.title, repair.owner_user_id
             FROM task_checklist_repairs link JOIN task_subtasks subtask ON subtask.id = link.subtask_id
             JOIN tasks repair ON repair.id = link.repair_task_id
             WHERE subtask.task_id = $1 AND ${openSql} AND repair.owner_user_id IS NOT NULL
               AND repair.created_at AT TIME ZONE 'UTC' < $3 ORDER BY repair.id`, [round.task_id, CLOSED_STATUSES, day.opensAt]);
        for (const repair of repairs) {
            await send({
                round, taskId: repair.id, title: repair.title, dueAt: day.opensAt, stage: 'not_ready',
                userIds: [repair.owner_user_id, round.copy_user_id],
                text: `Парк уже відкрито, а задачу з обходу не виконано: ${repair.title}.`,
                stillDue: async () => (await db.query(`SELECT 1 FROM tasks repair WHERE repair.id = $1 AND ${openSql}`,
                    [repair.id, CLOSED_STATUSES])).rowCount === 1
            });
        }
    }
    return stats;
}

module.exports = { runLocationRoundReminders };
