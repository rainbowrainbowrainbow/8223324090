'use strict';

const { saveCreationCoAssignees } = require('./taskCreationCoAssignees');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { PARK_SCHEDULE_DEADLINE_SOURCE } = require('./taskAutomationPolicy');
const { DEFAULT_PARK_SCHEDULE_RULE, loadParkScheduleRule, ownerScopes, firstHalfDueDay, lastDayOfMonth } = require('./parkScheduleRule');
const { MANUAL_SCHEDULE_TASK_SOURCE, scheduleTaskPeriod } = require('./parkScheduleTaskProgress');
const { todayKyivDate } = require('./taskScheduling');
const { createLogger } = require('../utils/logger');

const log = createLogger('ParkScheduleDeadlineTasks');

// The responsibility map decides only who gets the deadline task and notifications (access audit AC-04).
// Editing rights come from the registry, so an owner without them is flagged for HR instead of being trusted.
const SCHEDULE_OWNER_ACCESS_WARNING = 'Немає права редагувати графік своїх професій: HR має додати право «Графік за професіями» або «Керування графіком усього бізнесу».';

async function loadScheduleOwnerAccessWarnings(db, userIds) {
    const warnings = new Map();
    const ids = [...new Set(userIds.map(Number))].filter(id => Number.isSafeInteger(id) && id > 0);
    if (!ids.length) return warnings;
    let loadAuthenticatedUserAccess;
    try {
        ({ loadAuthenticatedUserAccess } = require('../middleware/auth'));
    } catch {
        return warnings;
    }
    const { loadMembershipAccess, applyMembershipAccess } = require('./businessMembership');
    const { resolveScheduleScopeRight } = require('./staffScheduleScope');
    for (const id of ids) {
        try {
            const fresh = await loadAuthenticatedUserAccess({ id }, { db, requireFresh: true });
            const user = applyMembershipAccess(fresh, await loadMembershipAccess(db, fresh, DEFAULT_BUSINESS_CONTEXT));
            if (!['business', 'profession'].includes(resolveScheduleScopeRight(user))) {
                warnings.set(id, SCHEDULE_OWNER_ACCESS_WARNING);
            }
        } catch (error) {
            log.warn('Park schedule owner access check skipped', { userId: id, error: error?.message });
        }
    }
    return warnings;
}

function calendarDate(year, monthIndex, day) {
    return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
}

// Each half-month task is due in its window from the creation day to the deadline day, so a missed
// worker run still creates it later; the period dedup below keeps one task per owner and period.
function parkScheduleDeadlineWindows(date, rule = DEFAULT_PARK_SCHEDULE_RULE) {
    if (!rule || rule.enabled === false) return [];
    const [year, month, day] = date.split('-').map(Number);
    const monthIndex = month - 1;
    const windows = [];
    const firstDue = firstHalfDueDay(rule, year, monthIndex);
    if (day >= rule.firstHalf.createDay && day <= firstDue) {
        windows.push({
            from: calendarDate(year, monthIndex + 1, 1),
            through: calendarDate(year, monthIndex + 1, 15),
            due: calendarDate(year, monthIndex, firstDue)
        });
    }
    const secondDue = Math.min(rule.secondHalf.dueDay, lastDayOfMonth(year, monthIndex));
    if (day >= rule.secondHalf.createDay && day <= secondDue) {
        windows.push({
            from: calendarDate(year, monthIndex, 16),
            through: calendarDate(year, monthIndex + 1, 0),
            due: calendarDate(year, monthIndex, secondDue)
        });
    }
    return windows;
}

// A period that starts on the 1st is due in the month before; one that starts on the 16th, in its own month.
function scheduleTaskDue(from, rule = DEFAULT_PARK_SCHEDULE_RULE) {
    const [year, month] = from.split('-').map(Number);
    if (from.endsWith('-01')) {
        const due = new Date(Date.UTC(year, month - 2, 1));
        return calendarDate(due.getUTCFullYear(), due.getUTCMonth(),
            firstHalfDueDay(rule, due.getUTCFullYear(), due.getUTCMonth()));
    }
    return calendarDate(year, month - 1, Math.min(rule.secondHalf.dueDay, lastDayOfMonth(year, month - 1)));
}

async function requireParkScheduleRule(db) {
    const rule = await loadParkScheduleRule(db, DEFAULT_BUSINESS_CONTEXT);
    if (!rule) {
        throw Object.assign(new Error('Правило задачі на графік не знайдене.'),
            { statusCode: 409, code: 'PARK_SCHEDULE_RULE_MISSING' });
    }
    return rule;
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
const ownerParams = scopes => [[...scopes.keys()], DEFAULT_BUSINESS_CONTEXT];

function groupScheduleOwners(rows) {
    const groups = new Map();
    for (const row of rows) {
        if (!groups.has(row.role_type)) groups.set(row.role_type, []);
        groups.get(row.role_type).push(row);
    }
    return [...groups.values()];
}

async function listScheduleTaskOwners(db) {
    const scopes = ownerScopes(await requireParkScheduleRule(db));
    const { rows } = await db.query(
        `SELECT u.id, s.name, s.role_type ${eligibleOwnersSql} ORDER BY u.id`, ownerParams(scopes)
    );
    const warnings = await loadScheduleOwnerAccessWarnings(db, rows.map(row => row.id));
    return groupScheduleOwners(rows).map(group => {
        const accessWarning = group.map(row => warnings.get(Number(row.id))).find(Boolean);
        return {
            id: group[0].id,
            names: group.map(row => row.name),
            name: group.map(row => row.name).join(', '),
            label: scopes.get(group[0].role_type).label,
            ...(accessWarning ? { accessWarning } : {})
        };
    });
}

function warnScheduleOwnersWithoutAccess(db, tasks) {
    const owners = tasks.map(task => Number(task.owner_user_id ?? task.ownerUserId)).filter(Boolean);
    if (!owners.length) return;
    Promise.resolve(loadScheduleOwnerAccessWarnings(db, owners)).then(warnings => {
        for (const [userId, warning] of warnings) {
            log.warn('Park schedule deadline owner has no schedule edit right', { userId, code: 'park_schedule_owner_without_access', warning });
        }
    }).catch(() => {});
}

async function createPeriodTasks(db, createTask, period, rule, manual = null) {
    const scopes = ownerScopes(rule);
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
                    (($3::date + $4::time + interval '59 seconds') AT TIME ZONE 'Europe/Kyiv') AS deadline
             ${eligibleOwnersSql} ORDER BY u.id`,
            [...ownerParams(scopes), period.due, rule.dueTime]
        );
        const groups = groupScheduleOwners(rows);
        for (const group of groups) {
            if (manual && !group.some(member => member.id === manual.ownerUserId)) continue;
            const [row, ...coAssignees] = group;
            const existing = await client.query(
                `SELECT 1 FROM tasks t LEFT JOIN staff legacy ON legacy.id::text = split_part(t.source_id, ':', 2)
                 WHERE t.business_context = $1 AND t.source_module = ANY($2::text[])
                   AND t.source_type IN ('recurring', 'manual') AND split_part(t.source_id, ':', 1) = $3
                   AND COALESCE(t.control_meta->>'parkScheduleProfession', legacy.role_type, split_part(t.source_id, ':', 2)) = $4
                   AND ($5::boolean IS FALSE OR (t.archived_at IS NULL AND t.status IS DISTINCT FROM 'cancelled'))
                 LIMIT 1`,
                [DEFAULT_BUSINESS_CONTEXT, [PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE],
                    period.from, row.role_type, Boolean(manual)]
            );
            if (existing.rowCount) continue;
            const scope = scopes.get(row.role_type);
            const { label } = scope;
            // The task stays in My Day every day from its creation until the due day.
            const start = period.start && period.start < period.due ? period.start : period.due;
            const task = await createTask({
                title: `Виставити графік: ${label} (${period.from} – ${period.through})`,
                description: 'Внесіть графік на вказаний період і позначте задачу виконаною.',
                assigned_to: row.username,
                owner_user_id: row.id,
                date: start,
                active_until: start < period.due ? period.due : null,
                deadline: row.deadline.toISOString(),
                created_by: manual ? manual.actor.username : 'system',
                created_by_user_id: manual ? manual.actor.id : null,
                source_type: manual ? 'manual' : 'recurring',
                source_module: manual ? MANUAL_SCHEDULE_TASK_SOURCE : PARK_SCHEDULE_DEADLINE_SOURCE,
                control_meta: { parkScheduleProfession: row.role_type },
                source_id: `${period.from}:${row.role_type}`,
                task_mode: 'work',
                category: 'admin',
                businessContext: DEFAULT_BUSINESS_CONTEXT,
                forceDuplicate: true
            }, { pool: client, afterCommit });
            if (task?.id) {
                await client.query(
                    `INSERT INTO park_schedule_deadline_evidence
                        (task_id, period_start, period_end, due_at, professions, reception_position)
                     SELECT $1, $2, $3, $4, $5, $6 WHERE $4::timestamptz >= statement_timestamp()`,
                    [task.id, period.from, period.through, row.deadline, scope.professions, scope.receptionPosition || null]
                );
                await saveCreationCoAssignees(client, task, coAssignees.map(member => member.id),
                    manual?.actor || null, 'park_schedule');
                created.push(task);
            }
        }
        if (manual && !created.length) {
            throw Object.assign(new Error('Для цього періоду задача вже є або відповідальний більше недоступний.'),
                { statusCode: 409, code: 'TASK_SCHEDULE_OWNER_OR_OCCURRENCE_UNAVAILABLE' });
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const notify of afterCommit) notify();
    warnScheduleOwnersWithoutAccess(db, created);
    return created;
}

async function createParkScheduleDeadlineTasks(db, createTask, date) {
    const rule = await requireParkScheduleRule(db);
    let count = 0;
    for (const period of parkScheduleDeadlineWindows(date, rule)) {
        count += (await createPeriodTasks(db, createTask, { ...period, start: date }, rule)).length;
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
    const rule = await requireParkScheduleRule(db);
    period.due = scheduleTaskDue(from, rule);
    period.start = todayKyivDate();
    const [task] = await createPeriodTasks(db, createTask, period, rule, { actor, ownerUserId: ownerId });
    return task;
}

module.exports = { createParkScheduleDeadlineTasks, parkScheduleDeadlineWindows, scheduleTaskDue, listScheduleTaskOwners,
    createManualScheduleTask, eligibleOwnersSql,
    loadScheduleOwnerAccessWarnings, SCHEDULE_OWNER_ACCESS_WARNING };
