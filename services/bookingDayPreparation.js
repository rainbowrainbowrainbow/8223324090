'use strict';

const { bookingInstant } = require('./bookingTaskRuleDecision');
const { bookingActionIdentity, listBookingActionTasks, lockBookingTaskBusiness, taskBookingOperation } = require('./bookingTaskOccurrence');
const { loadRuleBooking } = require('./bookingTaskRulePreview');
const { taskControlMeta } = require('./taskDetailContract');
const { isDecidedTaskForDate, isTerminalOrArchived } = require('./taskAutomationPolicy');
const { SHIFT_TASK_OWNERS_ENABLED } = require('../config/shiftTaskOwners');
const { assignBookingPreparation } = require('./bookingShiftAssignment');
const { namesActiveUser, shiftOwnerFields } = require('./shiftTaskOwner');

const ROOM = 'room_preparation';
const EQUIPMENT = 'equipment_check';
const CHECKLIST = 'day_of_preparation';
const parts = new Map([[CHECKLIST, [ROOM, EQUIPMENT]], [ROOM, [ROOM]], [EQUIPMENT, [EQUIPMENT]]]);
const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short' });

function bookingPreparationOperation(action, eventType, ruleCode) {
    if (!['booking.created', 'booking.t24', 'booking.day_of'].includes(eventType)) return null;
    if (parts.has(action.bookingOperation)) return action.bookingOperation;
    if (ruleCode === 'booking_created_tasks' && eventType === 'booking.created') {
        if (action.title === 'Підготувати зал {room}') return ROOM;
        if (action.title === 'Перевірити реквізит') return EQUIPMENT;
    }
    if (ruleCode === 'booking_t24_reminder' && eventType === 'booking.t24' && action.title === 'Підготовка до свята: {label}') return CHECKLIST;
    if (ruleCode === 'booking_day_prep' && eventType === 'booking.day_of' && action.title === '📋 Підготовка кімнати {room}: {label}') return CHECKLIST;
    return null;
}

function existingPreparationOperation(task) {
    const operation = taskBookingOperation(task);
    if (operation) return operation;
    const provenance = taskControlMeta(task).automationProvenance;
    if (provenance?.source !== 'event_rule_engine') return null;
    const code = provenance.ruleCode;
    const title = task.title || '';
    // Older event tasks carry the event type as their rule code.
    if (['booking.created', 'booking_created_tasks'].includes(code)) {
        if (title === 'Перевірити реквізит') return EQUIPMENT;
        if (title === 'Підготувати зал' || title.startsWith('Підготувати зал ')) return ROOM;
    }
    if (['booking.t24', 'booking_t24_reminder'].includes(code) && title.startsWith('Підготовка до свята:')) return CHECKLIST;
    if (['booking.day_of', 'booking_day_prep'].includes(code) && title.startsWith('📋 Підготовка кімнати')) return CHECKLIST;
    return null;
}

function preparationFields(operation, booking) {
    if (operation === ROOM) return {
        title: `Підготувати зал · ${booking.room || booking.id}`,
        description: 'Перевірити готовність залу, налаштувати звук, підготувати декор і перевірити чистоту.'
    };
    return {
        title: `Перевірити реквізит · ${booking.program_name || booking.id}`,
        description: 'Підготувати та перевірити реквізит до початку програми.'
    };
}

/** A person named in the rule stays; otherwise the task goes to whoever is on shift for this event. */
async function withShiftAssignment(client, { businessContext, booking, operation, fields, now }) {
    if (!SHIFT_TASK_OWNERS_ENABLED) return fields;
    const { owner, dueAt, marker } = await assignBookingPreparation(client, { businessContext, booking, operation, now });
    const named = await namesActiveUser(client, fields.assigned_to);
    return {
        ...fields,
        ...(named ? {} : shiftOwnerFields(owner)),
        ...(dueAt ? { deadline: dueAt } : {}),
        control_meta: {
            ...fields.control_meta,
            // Without an automatic owner the sync job never replaces the named person.
            shiftAssignment: named ? { ...marker, automaticOwnerId: null, reason: 'named_in_rule', professionKey: null } : marker
        }
    };
}

async function ensureDayOfBookingPreparation(pool, { businessContext, bookingId, bookingDate, operation, fields }, createTask) {
    const client = await pool.connect();
    const afterCommit = [];
    let created;
    try {
        await client.query('BEGIN');
        await lockBookingTaskBusiness(client, businessContext);
        const booking = await loadRuleBooking(client, { businessContext, bookingId, excludeQa: true });
        const now = Date.now();
        const startsAt = booking && bookingInstant(booking.date, booking.time);
        if (booking && ['confirmed', 'preliminary'].includes(booking.status) && booking.banquet_group_status !== 'cancelled'
            && booking.date === kyivDay.format(new Date(now)) && (!bookingDate || bookingDate === booking.date)
            && (startsAt === null || now < startsAt + Math.max(0, Number(booking.duration) || 0) * 60_000)) {
            const requested = parts.get(operation);
            const tasks = await listBookingActionTasks(client, { businessContext, booking, operation });
            const covered = new Set();
            for (const task of tasks) {
                const completedToday = task.status === 'done' && task.completed_at
                    && kyivDay.format(new Date(task.completed_at)) === booking.date;
                if (!isTerminalOrArchived(task) || completedToday || isDecidedTaskForDate(task, booking.date)) {
                    for (const part of parts.get(existingPreparationOperation(task)) || []) covered.add(part);
                }
            }
            const missing = requested.filter(part => !covered.has(part));
            if (missing.length) {
                const remainingOperation = missing.length === 2 ? CHECKLIST : missing[0];
                const original = fields(booking);
                const taskFields = await withShiftAssignment(client, {
                    businessContext, booking, operation: remainingOperation, now,
                    fields: missing.length === requested.length ? original : { ...original, ...preparationFields(remainingOperation, booking) }
                });
                created = await createTask({
                    ...taskFields,
                    businessContext, date: booking.date, source_type: 'booking', source_id: booking.id,
                    control_meta: { ...taskFields.control_meta, eventDate: booking.date, bookingAction: bookingActionIdentity(remainingOperation, booking) }
                }, { pool: client, afterCommit });
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const callback of afterCommit) await callback();
    return created;
}

module.exports = { bookingPreparationOperation, ensureDayOfBookingPreparation };
