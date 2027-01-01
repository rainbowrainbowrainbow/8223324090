'use strict';

const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { createTask } = require('./taskEngine');
const { runLocationRoundReminders } = require('./locationRoundReminders');
const { runLocationRounds } = require('./locationRounds');
const { runShiftClosing } = require('./shiftClosing');
const { createParkScheduleDeadlineTasks } = require('./parkScheduleDeadlineTasks');
const { runRepairReports } = require('./repairReports');
const { buildMachineTaskControlMetaPatch } = require('./taskAutomationPolicy');
const { DEFAULT_TASK_BUSINESS_CONTEXT } = require('./taskBusinessScope');
const { DUTY_PROFESSIONS, SHIFT_TASK_OWNERS_ENABLED } = require('../config/shiftTaskOwners');
const { namesActiveUser, pickShiftTaskOwner, shiftOwnerFields, workdayMoments } = require('./shiftTaskOwner');

const log = createLogger('RecurringTasks');
const localClock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
});

function dueForDay(template, weekday) {
    switch (template.recurrence_pattern) {
        case 'daily': return true;
        case 'weekdays': return weekday <= 5;
        case 'weekly': return weekday === 1;
        case 'custom': return (template.recurrence_days || '').split(',').some(day => Number(day.trim()) === weekday);
        default: return false;
    }
}

/** A template without a real person goes to its position on shift, then to the duty admin or manager. */
async function recurringShiftOwner(client, template, context, date, now) {
    if (!SHIFT_TASK_OWNERS_ENABLED || await namesActiveUser(client, template.assigned_to)) return null;
    const role = String(template.owner_role || '').trim().toLowerCase();
    const { owner, reason, professionKey } = await pickShiftTaskOwner(client, {
        transaction: true, businessContext: context, now, at: workdayMoments(date, now),
        professions: [...new Set([role, ...DUTY_PROFESSIONS].filter(Boolean))]
    });
    return { owner, marker: { operation: 'recurring', automaticOwnerId: owner?.id || null, reason, professionKey } };
}

async function processOccurrence(db, context, id, date, weekday, now) {
    const client = await db.connect();
    const afterCommit = [];
    let created = false;
    try {
        await client.query('BEGIN');
        const { rows: [template] } = await client.query(
            `SELECT * FROM task_templates
             WHERE id = $1 AND COALESCE(business_context, $2) = $3 AND is_active FOR SHARE`,
            [id, DEFAULT_TASK_BUSINESS_CONTEXT, context]
        );
        if (template && dueForDay(template, weekday)) {
            const claim = await client.query(
                `INSERT INTO recurring_task_occurrences (business_context, template_id, occurrence_date)
                 VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
                [context, id, date]
            );
            if (claim.rowCount) {
                const { rows: [existing] } = await client.query(
                    `SELECT id FROM tasks
                     WHERE template_id = $1 AND date = $2 AND COALESCE(business_context, $3) = $4
                       AND source_type = 'recurring' ORDER BY id LIMIT 1`,
                    [id, date, DEFAULT_TASK_BUSINESS_CONTEXT, context]
                );
                const shift = existing ? null : await recurringShiftOwner(client, template, context, date, now);
                const task = existing || await createTask({
                    title: template.title,
                    description: template.description,
                    date,
                    priority: template.priority,
                    assigned_to: template.assigned_to,
                    ...shiftOwnerFields(shift?.owner),
                    created_by: 'system',
                    source_type: 'recurring',
                    template_id: id,
                    control_meta: {
                        ...buildMachineTaskControlMetaPatch('recurring_task_template', {
                            ruleId: id, ruleCode: template.recurrence_pattern
                        }),
                        ...(shift ? { shiftAssignment: shift.marker } : {})
                    },
                    category: template.category || 'admin',
                    subcategory: template.subcategory || null,
                    task_kind: template.default_task_kind === 'checklist' ? 'action' : template.default_task_kind || 'action',
                    owner_role: template.owner_role || null,
                    sla_minutes: template.sla_minutes || null,
                    businessContext: context
                }, { pool: client, afterCommit });
                await client.query(
                    `UPDATE recurring_task_occurrences SET task_id = $4
                     WHERE business_context = $1 AND template_id = $2 AND occurrence_date = $3`,
                    [context, id, date, task.id]
                );
                created = !existing && !task.duplicateSkipped;
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        log.warn('Recurring occurrence will retry', { context, templateId: id, date, errorCode: error.code || 'unknown' });
        return false;
    } finally {
        client.release();
    }
    for (const notify of afterCommit) notify();
    return created;
}

async function checkRecurringTasks({ db = pool, now = Date.now() } = {}) {
    const clock = Object.fromEntries(localClock.formatToParts(now).map(({ type, value }) => [type, value]));
    if (clock.hour === '00' && Number(clock.minute) < 5) return;
    const date = `${clock.year}-${clock.month}-${clock.day}`;
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay() || 7;
    const { rows } = await db.query(
        `SELECT template.id, COALESCE(template.business_context, $1) AS business_context, template.recurrence_pattern,
                template.recurrence_days
         FROM task_templates AS template
         WHERE template.is_active AND NOT EXISTS (
            SELECT 1 FROM recurring_task_occurrences AS run
            WHERE run.business_context = COALESCE(template.business_context, $1)
              AND run.template_id = template.id AND run.occurrence_date = $2
         )
         ORDER BY template.id`,
        [DEFAULT_TASK_BUSINESS_CONTEXT, date]
    );
    let created = 0;
    for (const row of rows) {
        if (dueForDay(row, weekday) && await processOccurrence(db, row.business_context, row.id, date, weekday, Number(now))) created++;
    }
    if (created) log.info('Recurring tasks created', { date, count: created });
    const scheduleTasks = await createParkScheduleDeadlineTasks(db, createTask, date);
    if (scheduleTasks) log.info('Park schedule tasks created', { date, count: scheduleTasks });
    // One failed step must not hold back the next one.
    const step = async (name, work) => {
        try {
            return await work();
        } catch (error) {
            log.error(`${name} failed`, { code: error.code, message: error.message });
            return 0;
        }
    };
    const rounds = await step('Location rounds', () => runLocationRounds(db, createTask, {
        now: new Date(now), onError: (error, rule) => log.error('Location round failed', { ruleId: rule.id, code: error.code, message: error.message })
    }));
    if (rounds) log.info('Location rounds created', { date, count: rounds });
    const closings = await step('Shift closing', () => runShiftClosing(db, createTask, { now: new Date(now) }));
    if (closings) log.info('Shift closing list created', { date });
    await step('Location round reminders', () => runLocationRoundReminders(db, { now: new Date(now), log }));
    await step('Repair reports', () => runRepairReports(db, { now: new Date(now), log }));
}

module.exports = { checkRecurringTasks };
