'use strict';

const { normalizeMenuPosition } = require('./bookingPackage');
const { resolveCapability } = require('./accountAccessPolicy');

const CONTEXT = 'event_genix';
const READ_ROLES = Object.freeze(['creator', 'manager', 'cook', 'head_chef']);
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// AC-21: registry right instead of a primary-role check (default: manager).
function canRescheduleKitchenServing(user) {
    return Boolean(user) && resolveCapability(user, 'kitchen.queue.reschedule', { type: 'action' }).allowed;
}

function menuContainer(value) {
    let extra = value;
    if (typeof extra === 'string') {
        try {
            extra = JSON.parse(extra);
        } catch {
            return null;
        }
    }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
    for (const container of [extra.bookingPackage, extra.booking_package, extra]) {
        if (Array.isArray(container?.menuPositions)) return { extra, container, positions: container.menuPositions };
        if (Array.isArray(container?.menu_positions)) return { extra, container, positions: container.menu_positions };
    }
    return null;
}

function menuPositions(extra) {
    const positions = menuContainer(extra)?.positions || [];
    return positions
        .map((raw, index) => ({ raw, item: normalizeMenuPosition(raw, index) }))
        .filter(({ item }) => item);
}

function scheduledPositions(extra) {
    return menuPositions(extra).filter(({ item }) => item.servingTime);
}

function servingSchedule(extra) {
    return scheduledPositions(extra)
        .map(({ item }) => JSON.stringify([item.id, item.servingTime]))
        .sort();
}

function kitchenServingChanged(user, businessContext, before, after) {
    if (businessContext !== CONTEXT || canRescheduleKitchenServing(user)) return false;
    // Removing the menu removes its servings instead of transferring them to a new time.
    if (!menuPositions(after).length) return false;
    return JSON.stringify(servingSchedule(before)) !== JSON.stringify(servingSchedule(after));
}

function projectKitchenQueue(rows) {
    const servings = [];
    for (const row of rows) {
        const groups = new Map();
        for (const { item } of scheduledPositions(row.extra_data)) {
            const { servingTime, title, quantity, servingUnit } = item;
            if (!groups.has(servingTime)) groups.set(servingTime, []);
            groups.get(servingTime).push({ title, quantity, servingUnit });
        }
        for (const [time, items] of groups) {
            servings.push({ bookingId: row.id, version: row.version, room: row.room, time, items });
        }
    }
    return servings.sort((a, b) => a.time.localeCompare(b.time) || a.bookingId.localeCompare(b.bookingId));
}

function rescheduleKitchenServing(value, from, to) {
    const menu = menuContainer(value);
    const positions = scheduledPositions(menu?.extra).filter(({ item }) => item.servingTime === from);
    if (!positions.length) return null;
    for (const { raw } of positions) {
        raw.servingTime = to;
        raw.servingGroupId = raw.servingBatchId = 'serve-' + to.replace(':', '');
        for (const key of ['serving_time', 'serving_group_id', 'serving_batch_id']) delete raw[key];
    }
    const events = menu.container.serviceEvents ?? menu.container.service_events;
    for (const event of Array.isArray(events) ? events : []) {
        if ((event?.type ?? event?.eventType ?? event?.event_type) !== 'food_service') continue;
        if ((event.time ?? event.servingTime ?? event.serving_time) !== from) continue;
        event.time = to;
        delete event.servingTime;
        delete event.serving_time;
    }
    return menu.extra;
}

module.exports = { CONTEXT, READ_ROLES, TIME_PATTERN, canRescheduleKitchenServing, menuPositions,
    kitchenServingChanged, projectKitchenQueue, rescheduleKitchenServing };
