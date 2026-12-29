'use strict';

const { checklistError, checklistId, checklistText } = require('./taskChecklists');
const { fastScanners } = require('./locationRoundPresence');
const { CLOSED_STATUSES, inTransaction, kyivNow, loadSettings } = require('./locationRounds');
const { audit } = require('./locationRoundRules');
const { taskPersonLabel } = require('./taskExecution');
const { normalizeUserId } = require('./taskPolicy');

const DAYS = 60;

// The result is worked out from facts each time, so a corrected task never leaves a wrong record behind.
function roundOutcome({ taskId, status, total, pending, finishedAt, deadline, isPast }, now) {
    if (!taskId) return 'removed';
    if (total && !pending) return deadline && new Date(finishedAt) > new Date(deadline) ? 'late' : 'on_time';
    if (status === 'cancelled') return 'cancelled';
    if (isPast) return 'missed';
    return deadline && now > new Date(deadline) ? 'overdue' : 'open';
}

/** Facts about past rounds. People see the rounds of their own shifts; whoever runs the settings sees all. */
async function roundJournal(db, { user, businessContext, canSeeAll, now = new Date() }) {
    const today = kyivNow(now).date;
    const userId = normalizeUserId(user);
    const { rows: rounds } = await db.query(
        `SELECT round.task_id, round.rule_id, round.round_date::text AS date, round.shift_user_ids, round.shift_without_account,
                round.fallback_user_id, round.explanation, round.explained_at, round.explained_by_user_id,
                rule.title, task.status, task.deadline AT TIME ZONE 'UTC' AS deadline
         FROM location_round_tasks round
         JOIN location_round_rules rule ON rule.id = round.rule_id AND rule.business_context = $1
         LEFT JOIN tasks task ON task.id = round.task_id
         WHERE round.round_date > $2::date - $3::int
           AND ($4 OR $5 = ANY(round.shift_user_ids) OR (round.shift_user_ids = '{}' AND round.fallback_user_id = $5))
         ORDER BY round.round_date DESC, round.rule_id`, [businessContext, today, DAYS, canSeeAll, userId]);
    const taskIds = rounds.map(round => round.task_id).filter(Boolean);
    const items = (await db.query(
        `SELECT subtask.task_id, item.section, subtask.inspection_status, subtask.completion_method, subtask.completed_by_user_id AS user_id,
                subtask.completed_at AT TIME ZONE 'UTC' AS completed_at
         FROM task_subtasks subtask JOIN location_round_task_items item ON item.subtask_id = subtask.id
         WHERE subtask.task_id = ANY($1::int[])`, [taskIds])).rows;
    const scans = (await db.query(
        `SELECT task_id, user_id, location_id, method, closed_items, created_at FROM location_round_scans
         WHERE task_id = ANY($1::int[])`, [taskIds])).rows;
    const settings = await loadSettings(db, businessContext);
    const ids = [...rounds.flatMap(round => [...round.shift_user_ids, round.fallback_user_id, round.explained_by_user_id]),
        ...items.map(item => item.user_id)].filter(Boolean);
    const names = new Map((await db.query('SELECT id, name, username FROM users WHERE id = ANY($1::int[])', [[...new Set(ids)]])).rows
        .map(person => [person.id, taskPersonLabel(person)]));

    return {
        canExplain: canSeeAll,
        days: DAYS,
        rounds: rounds.map(round => {
            const own = items.filter(item => item.task_id === round.task_id);
            const closed = own.filter(item => item.inspection_status !== 'pending');
            const places = closed.filter(item => item.section === 'scan');
            const ownScans = scans.filter(scan => scan.task_id === round.task_id);
            const times = [...closed.map(item => item.completed_at), ...ownScans.map(scan => scan.created_at)]
                .filter(Boolean).map(value => new Date(value).getTime());
            const closings = closed.map(item => item.completed_at).filter(Boolean).map(value => new Date(value).getTime());
            const pending = own.length - closed.length;
            const finishedAt = own.length && !pending && closings.length ? new Date(Math.max(...closings)) : null;
            const onShift = round.shift_user_ids.length ? round.shift_user_ids : [round.fallback_user_id].filter(Boolean);
            const people = [...new Set([...onShift, ...closed.map(item => item.user_id).filter(Boolean)])];
            return {
                taskId: round.task_id,
                title: round.title,
                date: round.date,
                deadline: round.deadline,
                outcome: roundOutcome({
                    taskId: round.task_id, status: round.status, total: own.length, pending, finishedAt,
                    deadline: round.deadline, isPast: round.date < today
                }, now),
                startedAt: times.length ? new Date(Math.min(...times)) : null,
                finishedAt,
                closed: closed.length,
                total: own.length,
                scanned: places.filter(item => item.completion_method === 'scan').length,
                withoutScan: places.filter(item => item.completion_method !== 'scan').length,
                people: people.map(id => ({
                    id, name: names.get(id) || 'Видалений акаунт', onShift: onShift.includes(id),
                    places: places.filter(item => item.user_id === id).length,
                    items: closed.filter(item => item.user_id === id).length
                })),
                withoutAccount: round.shift_without_account,
                // The speed mark is for the director only, like the place marks.
                ...(canSeeAll ? { fast: fastScanners(ownScans, settings).map(entry => names.get(entry.userId) || 'Видалений акаунт') } : {}),
                explanation: round.explanation,
                explainedBy: round.explanation ? names.get(round.explained_by_user_id) || null : null,
                explainedAt: round.explained_at
            };
        })
    };
}

async function explainRound(db, { taskId, body = {}, user, businessContext }) {
    const id = checklistId(taskId);
    const text = checklistText(body.explanation, 500) || null;
    await inTransaction(db, async client => {
        const saved = await client.query(
            `UPDATE location_round_tasks round
             SET explanation = $3, explained_by_user_id = $4, explained_at = NOW()
             FROM location_round_rules rule
             WHERE rule.id = round.rule_id AND rule.business_context = $1 AND round.task_id = $2`,
            [businessContext, id, text, normalizeUserId(user)]);
        if (!saved.rowCount) throw checklistError('Обхід не знайдено.', 404, 'ROUND_NOT_FOUND');
        await audit(client, businessContext, user, 'round_explained', { taskId: id, explanation: text });
    });
}

module.exports = { explainRound, roundJournal, roundOutcome };
