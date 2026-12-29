'use strict';

/** One "call the families" task a day for the manager on duty (docs/specs/repeat-sales-calls.md). */

const { pool: defaultPool } = require('../db');
const { createLogger } = require('../utils/logger');
const { kyivDate } = require('./birthdayDates');
const { BIRTHDAY_CALLS_CONTEXT, loadBirthdayCallSettings, getBirthdayCallQueue, recordQueueEntries } = require('./birthdayCalls');
const { pickShiftTaskOwner, shiftOwnerFields, workdayMoments } = require('./shiftTaskOwner');

const log = createLogger('BirthdayCallTasks');
const SOURCE = 'birthday_calls';
const ACTOR = 'birthday-calls-scheduler';
const START_HOUR = 9;
const kyivHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' });

function familiesWord(count) {
    const [ten, hundred] = [count % 10, count % 100];
    if (ten === 1 && hundred !== 11) return 'родині';
    return 'родинам';
}

async function archiveStaleTasks(client, { businessContext, keepDate }) {
    const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');
    const { rows } = await client.query(
        `SELECT id, status FROM tasks
         WHERE business_context = $1 AND source_type = $2 AND source_id IS DISTINCT FROM $3
           AND archived_at IS NULL AND status NOT IN ('done', 'cancelled', 'archived')
         ORDER BY id FOR UPDATE`, [businessContext, SOURCE, keepDate]
    );
    for (const task of rows) {
        await client.query(
            `UPDATE tasks SET status = 'archived', workflow_state = 'archived', archived_at = NOW(), archive_reason = 'birthday_calls_moved',
                    updated_at = NOW(), version = COALESCE(version, 1) + 1 WHERE id = $1`, [task.id]
        );
        await logTaskActionEvent({
            taskId: task.id, actionType: TASK_ACTION_TYPES.STATUS_CHANGED, actor: { name: ACTOR }, sourceSurface: SOURCE,
            oldValue: { status: task.status }, newValue: { status: 'archived', archiveReason: 'birthday_calls_moved' }
        }, { pool: client });
    }
    return rows.length;
}

/**
 * Unfinished calls move to the next day by themselves, so yesterday's open task is archived
 * and the person on duty today gets a new one. A closed task is never created again that day.
 */
async function runBirthdayCallTasks({ db = defaultPool, now = new Date(), businessContext = BIRTHDAY_CALLS_CONTEXT, createTask } = {}) {
    const today = kyivDate(now);
    const settings = await loadBirthdayCallSettings(db);
    if (settings.enabled && Number(kyivHour.format(now)) < START_HOUR) return { created: 0, reason: 'before_start' };
    if (settings.enabled) await recordQueueEntries(db, { businessContext, today, leadDays: settings.leadDays });

    const afterCommit = [];
    const client = await db.connect();
    let result;
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${SOURCE}:${businessContext}`]);
        const archived = await archiveStaleTasks(client, { businessContext, keepDate: settings.enabled ? today : null });
        result = { created: 0, archived, reason: 'disabled' };
        if (settings.enabled) {
            const existing = await client.query(
                'SELECT 1 FROM tasks WHERE business_context = $1 AND source_type = $2 AND source_id = $3 LIMIT 1',
                [businessContext, SOURCE, today]
            );
            const { calls } = existing.rows.length ? { calls: [] }
                : await getBirthdayCallQueue(client, { businessContext, today, leadDays: settings.leadDays });
            result.reason = existing.rows.length ? 'already_created' : 'nothing_to_call';
            if (calls.length) {
                const { owner, professionKey } = await pickShiftTaskOwner(client, {
                    transaction: true, businessContext, professions: ['manager', 'admin'],
                    at: workdayMoments(today, now.getTime()), now: now.getTime()
                });
                const task = await (createTask || require('./taskEngine').createTask)({
                    businessContext,
                    title: `Подзвонити ${calls.length} ${familiesWord(calls.length)}: скоро день народження`,
                    description: 'Відкрийте «Клієнти → Дзвінки»: там телефони, вік дитини й минуле свято. Кого не встигнете, перейде на завтра.',
                    date: today, priority: 'normal', created_by: ACTOR, task_type: 'human', task_mode: 'work', task_kind: 'routine',
                    category: 'admin', source_type: SOURCE, source_id: today, source_module: SOURCE,
                    control_meta: { birthdayCalls: calls.length, ...(owner ? { shiftAssignment: { professionKey, automaticOwnerId: owner.id, reason: 'on_shift' } } : {}) },
                    ...shiftOwnerFields(owner), forceDuplicate: true
                }, { pool: client, afterCommit });
                result = { created: 1, archived, taskId: task.id, ownerUserId: owner?.id || null };
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const notify of afterCommit) notify();
    if (result.created || result.archived) log.info('Birthday call tasks', result);
    return result;
}

module.exports = { runBirthdayCallTasks };
