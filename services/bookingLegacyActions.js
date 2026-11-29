'use strict';

const { bookingActionHint, isBookingAction } = require('./bookingTaskOccurrence');
const { decideBookingTask } = require('./bookingTaskRuleDecision');
const { readBookingTaskPilot, pilotAllowsBookingTask, pilotHoldsLegacy } = require('./bookingTaskPilot');

function matchesCondition(condition, booking) {
    if (!condition) return false;
    const productId = booking.programId || booking.program_id;
    const category = booking.category;
    const pinataMode = booking.pinataMode || booking.pinata_mode;
    const isClientPinataService = pinataMode === 'client';

    if (Array.isArray(condition.product_ids)) {
        if (isClientPinataService && condition.product_ids.some(id => String(id).startsWith('pinata'))) return false;
        if (condition.product_ids.includes(productId)) return true;
    }
    if (Array.isArray(condition.categories)) {
        if (isClientPinataService && condition.categories.includes('pinata')) return false;
        if (condition.categories.includes(category)) return true;
    }
    return false;
}

function legacyTaskOperation(action = {}) {
    if (action.type !== 'create_task') return null;
    if (isBookingAction(action.bookingOperation)) return action.bookingOperation;
    return bookingActionHint(action.title);
}

function legacyGroupOperation(action, taskOperations) {
    if (action.type !== 'telegram_group') return null;
    const hint = action.bookingOperation || bookingActionHint(action.template);
    if (taskOperations.has(hint)) return hint;
    if (taskOperations.has('pinata_print') && /(?:замов|підготув|підтверд).{0,35}друк/iu.test(action.template || '')) {
        return 'pinata_print';
    }
    return null;
}

async function managedBookingRule(query, businessContext, operation, booking) {
    if (operation !== 'pinata_print' && operation !== 'banquet_tables') return null;
    const { readBookingTaskRules } = require('./bookingTaskRuleStore');
    const { rules } = await readBookingTaskRules(query, businessContext);
    if (!rules.some(rule => rule.operation === operation)) return null;
    const pilot = await readBookingTaskPilot(query, businessContext);
    const operationalBooking = operation === 'banquet_tables'
        ? { ...booking, banquet_tables: booking.group_tables ?? booking.banquet_tables }
        : booking;
    return rules.find(rule => rule.operation === operation && (
        pilotHoldsLegacy(pilot, rule, booking)
        || (rule.state === 'enabled' && pilotAllowsBookingTask(pilot, rule, booking)
            && decideBookingTask(rule, operationalBooking).outcome !== 'skip')
    )) || null;
}

module.exports = { legacyGroupOperation, legacyTaskOperation, managedBookingRule, matchesCondition };
