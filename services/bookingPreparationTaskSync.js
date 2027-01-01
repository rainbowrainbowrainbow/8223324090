'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { legacyConfigBusinessSql } = require('./legacyBookingRuleScope');
const { bookingActionHint, lockBookingTaskBusiness, taskBookingOperation } = require('./bookingTaskOccurrence');
const { readBookingTaskRules } = require('./bookingTaskRuleStore');
const { decideBookingTask } = require('./bookingTaskRuleDecision');
const { syncBookingTshirtSizesTask } = require('./bookingTshirtTaskSync');
const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');

function preparationProgram(row) {
    return ['mk_tshirt', 'pinata', 'pinata_custom'].includes(row?.program_id)
        || row?.pinata_mode === 'park' || row?.category === 'pinata';
}

// Only service-owned preparation tasks are managed here. Manual tasks and
// completed work remain part of the booking history, even after cancellation.
async function syncBookingPreparationTasks(client, row, { businessContext, actor, previous }) {
    if (!row?.id || row.linked_to) return;
    if (row.program_id === 'mk_tshirt' && row.status !== 'preliminary') {
        await syncBookingTshirtSizesTask(client, row, { businessContext, actor });
    }
    if (businessContext !== DEFAULT_BUSINESS_CONTEXT) return;
    const cancelled = row.status === 'cancelled';
    // Every way of cancelling an event with a menu comes through here, inside its transaction.
    if (cancelled) {
        await require('./chatCards/kitchenReady').withdrawReadyMarks(client, row.id);
        await require('./graduationOpsAutomation').stopGraduationOfBooking(client, row.id, businessContext);
    }
    if (!preparationProgram(row) && !preparationProgram(previous)) return;
    const reopened = row.status === 'preliminary';
    if (!cancelled && !reopened && (!previous || (previous.date === row.date && previous.time === row.time
        && previous.program_id === row.program_id && previous.pinata_mode === row.pinata_mode))) return;

    await lockBookingTaskBusiness(client, businessContext);
    const { rows } = await client.query(
        `SELECT t.*, r.actions AS rule_actions, r.trigger_condition, r.days_before
           FROM tasks t
           LEFT JOIN automation_rules r ON r.id::text = t.control_meta #>> '{automationProvenance,ruleId}'
            AND ${legacyConfigBusinessSql('trigger_condition', 'r')} = t.business_context
          WHERE t.business_context = $1 AND t.source_type = 'booking' AND t.source_id = $2
            AND t.created_by = 'rule_engine' AND t.created_by_user_id IS NULL
            AND COALESCE(t.visibility,'team') = 'team' AND COALESCE(t.task_mode,'work') = 'work'
            AND t.archived_at IS NULL AND t.status NOT IN ('done','completed','cancelled','archived')
            AND (t.source_module = 'booking_task_rules'
                OR t.control_meta @> '{"automationProvenance":{"source":"booking_automation","serviceOwned":true}}'::jsonb)
          ORDER BY t.id FOR UPDATE OF t`,
        [businessContext, String(row.id)]
    );
    for (const task of rows) {
        const operation = taskBookingOperation(task);
        if (task.source_module === 'booking_task_rules') {
            if (operation !== 'pinata_print') continue;
            await syncRulePrint(client, row, task, actor, businessContext);
            continue;
        }
        // The shirt order rule predates typed bookingAction metadata.
        const shirtOrder = !operation && task.trigger_condition?.product_ids?.includes('mk_tshirt')
            && bookingActionHint(task.title) === 'tshirt_order';
        if (!shirtOrder && !['tshirt_order', 'tshirt_sizes', 'pinata_print'].includes(operation)) continue;
        const { calculateTaskDate, interpolate, matchesCondition } = require('./bookingAutomation');
        const obsolete = task.trigger_condition && !matchesCondition(task.trigger_condition, row);
        if (cancelled || reopened || obsolete) {
            await client.query(
                `UPDATE tasks SET status = 'cancelled', workflow_state = 'archived', schedule_status = 'cancelled',
                        archived_at = NOW(), archive_reason = $2, updated_at = NOW(), version = COALESCE(version,1) + 1
                  WHERE id = $1`,
                [task.id, cancelled ? 'booking_rule_cancelled' : 'booking_rule_no_longer_applies']
            );
            await logTaskActionEvent({
                taskId: task.id, actor, sourceSurface: 'booking_preparation', actionType: TASK_ACTION_TYPES.CANCELLED,
                oldValue: { status: task.status }, newValue: { status: 'cancelled', bookingId: row.id }
            }, { pool: client });
            continue;
        }
        if (!Array.isArray(task.rule_actions)) continue;
        const action = task.rule_actions.find(item => item.type === 'create_task' && interpolate(item.title, previous) === task.title);
        const title = action ? interpolate(action.title, row) : task.title;
        const date = calculateTaskDate(row.date, task.days_before);
        if (task.date === date && task.title === title) continue;
        await client.query(
            `UPDATE tasks SET date = $2, title = $3, updated_at = NOW(), version = COALESCE(version,1) + 1
              WHERE id = $1`, [task.id, date, title]
        );
        await logMove(client, task, actor, date);
    }
}

async function logMove(client, task, actor, date) {
    await logTaskActionEvent({
        taskId: task.id, actor, sourceSurface: 'booking_preparation', actionType: TASK_ACTION_TYPES.RESCHEDULED,
        oldValue: { date: task.date }, newValue: { date, bookingId: task.source_id }
    }, { pool: client });
}

async function syncRulePrint(client, booking, task, actor, businessContext) {
    const { archiveRuleTask, taskCopy } = require('./bookingTaskRuleWorker');
    if (booking.status === 'cancelled') return archiveRuleTask(client, task, 'booking_rule_cancelled');
    if (booking.status === 'preliminary') return archiveRuleTask(client, task, 'booking_rule_no_longer_applies');
    const { rules } = await readBookingTaskRules(client, businessContext);
    const meta = task.control_meta.bookingRule;
    const rule = rules.find(item => item.id === meta?.ruleId && item.operation === 'pinata_print');
    if (!rule) return;
    const decision = decideBookingTask(rule, booking);
    if (decision.outcome === 'skip') return archiveRuleTask(client, task, 'booking_rule_no_longer_applies');
    if (decision.outcome === 'expired') return archiveRuleTask(client, task, 'booking_rule_expired');
    const { title, description } = taskCopy(rule, booking);
    const result = await client.query(
        `UPDATE tasks SET title = $2, description = $3,
                date = ($4::timestamptz AT TIME ZONE 'Europe/Kyiv')::date::text,
                deadline = $4::timestamptz AT TIME ZONE 'UTC',
                control_meta = control_meta || $5::jsonb, updated_at = NOW(), version = COALESCE(version,1) + 1
          WHERE id = $1 RETURNING date`,
        [task.id, title, description, decision.dueAt, JSON.stringify({
            bookingRule: { ...meta, dueAt: decision.dueAt, expiresAt: decision.expiresAt }
        })]
    );
    await logMove(client, task, actor, result.rows[0].date);
}

module.exports = { syncBookingPreparationTasks };
