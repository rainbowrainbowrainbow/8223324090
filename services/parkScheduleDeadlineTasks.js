'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { PARK_SCHEDULE_DEADLINE_SOURCE } = require('./taskAutomationPolicy');
const { PARK_SCHEDULE_RESPONSIBILITIES } = require('./parkScheduleResponsibilities');
const { MANUAL_SCHEDULE_TASK_SOURCE, scheduleTaskPeriod } = require('./parkScheduleTaskProgress');

function calendarDate(year, monthIndex, day) {
    return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
}

function parkScheduleDeadlineWindows(date) {
    const [year, month, day] = date.split('-').map(Number);
    const monthIndex = month - 1;
    const windows = [];
    if (day >= 20 && day <= 27) {
        windows.push({
            from: calendarDate(year, monthIndex + 1, 1),
            through: calendarDate(year, monthIndex + 1, 15),
            due: calendarDate(year, monthIndex, 27)
        });
    }
    // In February, the two seven-day windows can overlap.
    if (day <= 5 || date >= calendarDate(year, monthIndex + 1, -2)) {
        const targetMonth = monthIndex + (day <= 5 ? 0 : 1);
        windows.push({
            from: calendarDate(year, targetMonth, 16),
            through: calendarDate(year, targetMonth + 1, 0),
            due: calendarDate(year, targetMonth, 5)
        });
    }
    return windows;
}

const eligibleOwnersSql = `
    FROM employee_profiles ep
    JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
    JOIN users u ON u.id = ep.user_id AND u.is_active IS TRUE
    JOIN business_memberships bm ON bm.user_id = u.id AND bm.is_active IS TRUE
    JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id
    JOIN organization_memberships om ON om.user_id = u.id AND om.organization_id = b.organization_id
    JOIN organizations o ON o.id = b.organization_id
    WHERE ep.is_active IS TRUE AND s.role_type = ANY($1::text[])
      AND b.context_key = $2 AND b.status = 'active' AND b.access_mode = 'membership'
      AND om.is_active IS TRUE AND o.status = 'active'
      AND (SELECT COUNT(*) FROM employee_profiles p WHERE p.user_id = u.id AND p.is_active IS TRUE) = 1
      AND (SELECT COUNT(*) FROM employee_profiles p WHERE p.staff_id = s.id AND p.is_active IS TRUE
           AND p.user_id IS NOT NULL) = 1`;
const ownerParams = [Object.keys(PARK_SCHEDULE_RESPONSIBILITIES), DEFAULT_BUSINESS_CONTEXT];

async function listScheduleTaskOwners(db) {
    const { rows } = await db.query(
        `SELECT u.id, s.name, s.role_type ${eligibleOwnersSql} ORDER BY s.name, u.id`,
        ownerParams
    );
    return rows.map(row => ({ id: row.id, name: row.name, label: PARK_SCHEDULE_RESPONSIBILITIES[row.role_type].label }));
}

async function createPeriodTasks(db, createTask, period, manual = null) {
    const client = await db.connect();
    const afterCommit = [];
    const created = [];
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
            PARK_SCHEDULE_DEADLINE_SOURCE, period.from
        ]);
        const { rows } = await client.query(
            `SELECT u.id, u.username, s.id AS staff_id, s.role_type,
                    (($3::date + time '23:59:59') AT TIME ZONE 'Europe/Kyiv') AS deadline
             ${eligibleOwnersSql} AND ($6::int IS NULL OR u.id = $6)
               AND NOT EXISTS (
                   SELECT 1 FROM tasks t WHERE t.business_context = $2
                     AND t.source_type IN ('recurring', 'manual')
                     AND t.source_module = ANY($4::text[]) AND t.source_id = $5 || ':' || s.id::text
                     AND ($6::int IS NULL OR (t.archived_at IS NULL AND t.status IS DISTINCT FROM 'cancelled'))
               )
             ORDER BY u.id`,
            [...ownerParams, period.due, [PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE],
                period.from, manual?.ownerUserId ?? null]
        );
        if (manual && !rows.length) {
            throw Object.assign(new Error('Для цього періоду задача вже є або відповідальний більше недоступний.'),
                { statusCode: 409, code: 'TASK_SCHEDULE_OWNER_OR_OCCURRENCE_UNAVAILABLE' });
        }
        for (const row of rows) {
            const { label } = PARK_SCHEDULE_RESPONSIBILITIES[row.role_type];
            const task = await createTask({
                title: `Виставити графік: ${label} (${period.from} – ${period.through})`,
                description: 'Внесіть графік на вказаний період і позначте задачу виконаною.',
                assigned_to: row.username,
                owner_user_id: row.id,
                date: period.due,
                deadline: row.deadline.toISOString(),
                created_by: manual ? manual.actor.username : 'system',
                created_by_user_id: manual ? manual.actor.id : null,
                source_type: manual ? 'manual' : 'recurring',
                source_module: manual ? MANUAL_SCHEDULE_TASK_SOURCE : PARK_SCHEDULE_DEADLINE_SOURCE,
                control_meta: { parkScheduleProfession: row.role_type },
                source_id: `${period.from}:${row.staff_id}`,
                task_mode: 'work',
                category: 'admin',
                businessContext: DEFAULT_BUSINESS_CONTEXT,
                forceDuplicate: true
            }, { pool: client, afterCommit });
            if (task?.id) created.push(task);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const notify of afterCommit) notify();
    return created;
}

async function createParkScheduleDeadlineTasks(db, createTask, date) {
    let count = 0;
    for (const period of parkScheduleDeadlineWindows(date)) {
        count += (await createPeriodTasks(db, createTask, period)).length;
    }
    return count;
}

async function createManualScheduleTask(db, createTask, { from, ownerUserId, actor }) {
    const period = scheduleTaskPeriod(from);
    const ownerId = Number(ownerUserId);
    if (!period || !Number.isSafeInteger(ownerId) || ownerId <= 0 || ownerId > 2147483647) {
        throw Object.assign(new Error('Оберіть відповідального та початок періоду — 1 або 16 число.'),
            { statusCode: 400, code: 'TASK_SCHEDULE_INVALID_INPUT' });
    }
    const [year, month] = from.split('-').map(Number);
    period.due = from.endsWith('-01') ? calendarDate(year, month - 2, 27) : calendarDate(year, month - 1, 5);
    const [task] = await createPeriodTasks(db, createTask, period, { actor, ownerUserId: ownerId });
    return task;
}

module.exports = { createParkScheduleDeadlineTasks, parkScheduleDeadlineWindows, listScheduleTaskOwners, createManualScheduleTask };
