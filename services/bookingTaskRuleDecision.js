'use strict';

const { normalizePinataFields } = require('./pinataMode');

const OPERATIONS = Object.freeze(['pinata_print', 'banquet_tables']);
const RULE_STATES = Object.freeze(['draft', 'enabled', 'paused']);
const MAX_LEAD_MINUTES = 30 * 24 * 60;
const kyivClock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const kyivOffset = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Kyiv', timeZoneName: 'longOffset'
});
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

function requireRuleField(condition, field) {
    if (condition) return;
    throw Object.assign(new Error(`Invalid booking task rule field: ${field}`), {
        status: 400, code: 'INVALID_BOOKING_TASK_RULE', field
    });
}

function normalizeSelection(values, field) {
    if (values === undefined) return [];
    requireRuleField(Array.isArray(values) && values.length <= 100, field);
    requireRuleField(values.every(value => typeof value === 'string' && value.trim() && value.length <= 120), field);
    return [...new Set(values.map(value => value.trim()))];
}

function normalizeBookingTaskRule(input, businessContext) {
    const value = input || {};
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    requireRuleField(name.length > 0 && name.length <= 120, 'name');
    requireRuleField(OPERATIONS.includes(value.operation), 'operation');
    const state = value.state ?? 'draft';
    requireRuleField(RULE_STATES.includes(state), 'state');
    for (const field of ['availableMinutesBefore', 'dueMinutesBefore']) {
        requireRuleField(Number.isSafeInteger(value[field]) && value[field] >= 0 && value[field] <= MAX_LEAD_MINUTES, field);
    }
    requireRuleField(value.availableMinutesBefore >= value.dueMinutesBefore, 'availableMinutesBefore');
    const assignment = value.assignment || {};
    requireRuleField(['person', 'shift'].includes(assignment.mode), 'assignment.mode');
    const target = assignment.mode === 'person'
        ? { userId: assignment.userId }
        : { professionKey: assignment.professionKey };
    if (assignment.mode === 'person') {
        requireRuleField(Number.isSafeInteger(target.userId) && target.userId > 0, 'assignment.userId');
    } else {
        requireRuleField(typeof target.professionKey === 'string' && /^[a-z0-9_]{1,80}$/.test(target.professionKey), 'assignment.professionKey');
    }
    const fallbackUserId = assignment.fallbackUserId ?? null;
    requireRuleField(fallbackUserId === null || (Number.isSafeInteger(fallbackUserId) && fallbackUserId > 0), 'assignment.fallbackUserId');
    return {
        name, operation: value.operation, state, businessContext,
        productIds: normalizeSelection(value.productIds, 'productIds'),
        categories: normalizeSelection(value.categories, 'categories'),
        availableMinutesBefore: value.availableMinutesBefore,
        dueMinutesBefore: value.dueMinutesBefore,
        assignment: { mode: assignment.mode, ...target, fallbackUserId }
    };
}

function bookingInstant(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
    const wall = Date.parse(`${date}T${time}:00Z`);
    if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 10) !== date) return null;
    const candidates = [-DAY_MS, DAY_MS].map(delta => {
        const zone = kyivOffset.formatToParts(wall + delta).find(part => part.type === 'timeZoneName');
        return Date.parse(`${date}T${time}:00${zone.value.slice(3)}`);
    });
    const matching = candidates.filter(instant => kyivClock.format(instant) === `${date} ${time}`);
    return matching.length ? Math.min(...matching) : Math.max(...candidates);
}

function decideBookingTask(rule, booking, now = Date.now()) {
    if (!booking) return { outcome: 'skip', reason: 'missing_booking' };
    if (booking.business_context !== rule.businessContext) return { outcome: 'skip', reason: 'different_business' };
    if (booking.status === 'cancelled' || booking.banquet_group_status === 'cancelled') {
        return { outcome: 'skip', reason: 'booking_cancelled' };
    }
    if (booking.status !== 'confirmed') return { outcome: 'skip', reason: 'booking_not_confirmed' };
    if (rule.productIds?.length && !rule.productIds.includes(booking.program_id)) {
        return { outcome: 'skip', reason: 'product_mismatch' };
    }
    if (rule.categories?.length && !rule.categories.includes(booking.category)) {
        return { outcome: 'skip', reason: 'category_mismatch' };
    }

    let sourceId;
    let startsAt;
    if (rule.operation === 'pinata_print') {
        if (normalizePinataFields(booking).pinataMode !== 'park') {
            return { outcome: 'skip', reason: 'not_park_pinata' };
        }
        sourceId = booking.id;
        startsAt = bookingInstant(booking.date, booking.time);
    } else if (rule.operation === 'banquet_tables') {
        if (!(Number(booking.banquet_tables) > 0)) return { outcome: 'skip', reason: 'no_tables' };
        sourceId = booking.banquet_group_id || booking.id;
        startsAt = bookingInstant(booking.date, booking.guest_arrival_time || booking.time);
    } else {
        return { outcome: 'skip', reason: 'unknown_operation' };
    }

    const endOfBooking = bookingInstant(booking.date, booking.time);
    if (!sourceId || startsAt === null || endOfBooking === null) return { outcome: 'skip', reason: 'booking_schedule_missing' };
    const availableAt = startsAt - rule.availableMinutesBefore * MINUTE_MS;
    const dueAt = startsAt - rule.dueMinutesBefore * MINUTE_MS;
    const expiresAt = Math.max(startsAt, endOfBooking) + Math.max(0, Number(booking.duration) || 0) * MINUTE_MS;
    const timing = {
        sourceId,
        availableAt: new Date(availableAt).toISOString(),
        dueAt: new Date(dueAt).toISOString(),
        expiresAt: new Date(expiresAt).toISOString()
    };
    if (now >= expiresAt) return { ...timing, outcome: 'expired', reason: 'event_ended' };
    if (now < availableAt) return { ...timing, outcome: 'waiting', reason: 'before_start_window' };
    return { ...timing, outcome: 'ready', reason: now >= dueAt ? 'due' : 'in_window' };
}

function coversPinataPrint(rule, booking) {
    return rule.state === 'enabled' && rule.operation === 'pinata_print'
        && (!rule.productIds.length || rule.productIds.includes(booking.program_id ?? booking.programId))
        && (!rule.categories.length || rule.categories.includes(booking.category))
        && normalizePinataFields(booking).pinataMode === 'park';
}

module.exports = { bookingInstant, decideBookingTask, normalizeBookingTaskRule, coversPinataPrint, OPERATIONS };
