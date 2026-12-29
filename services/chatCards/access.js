'use strict';

/**
 * Who may open an event card, and which of its fields.
 * Decision: docs/access-decisions/ACCESS-2026-12-28-chat-event-card.md
 */
const { resolveCapability } = require('../accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { canUseParkWorkModule } = require('../parkWorkModuleAccess');
const { canReadParkChatBooking } = require('../parkChatAccess');

const GROUP_RIGHTS = Object.freeze({
    place: 'chat.event_card.place',
    program: 'chat.event_card.program',
    menu: 'chat.event_card.menu',
    sum: 'chat.event_card.sum',
    contacts: 'chat.event_card.contacts'
});

// A change of any event, also off shift, when the event has no chat of its own.
const FOLLOW_ALL_RIGHT = 'chat.event_card.follow_all';

// Order is the order on the screen. `tracked` fields post a change card.
const FIELDS = Object.freeze([
    { key: 'date', label: 'Дата', group: 'place', tracked: true },
    { key: 'time', label: 'Час', group: 'place', tracked: true },
    { key: 'room', label: 'Кімната', group: 'place', tracked: true },
    { key: 'program', label: 'Програма', group: 'program', tracked: true },
    { key: 'host', label: 'Аніматор', group: 'program', tracked: true },
    { key: 'child', label: 'Дитина', group: 'program' },
    { key: 'kids', label: 'Дітей', group: 'program', tracked: true },
    { key: 'menu', label: 'Меню', group: 'menu', tracked: true },
    { key: 'sum', label: 'Сума', group: 'sum', tracked: true },
    { key: 'customer', label: 'Клієнт', group: 'contacts' },
    { key: 'phone', label: 'Телефон', group: 'contacts' }
].map(Object.freeze));

function holds(user, right) {
    return resolveCapability(user, right, { type: 'action' }).allowed === true;
}

/** The fields this person may see, in screen order. */
function allowedFields(user) {
    const groups = Object.keys(GROUP_RIGHTS).filter(group => holds(user, GROUP_RIGHTS[group]));
    return FIELDS.filter(field => groups.includes(field.group));
}

/**
 * Accounts connected with the event: `assigned` are written into it, `onShift` work a regular (non-freelance)
 * shift on its date.
 */
async function loadEventPeople(db, booking) {
    const assigned = await db.query(
        `SELECT DISTINCT ep.user_id FROM bookings x
           JOIN employee_profiles ep ON ep.is_active IS NOT FALSE AND ep.user_id IS NOT NULL AND ep.staff_id IS NOT NULL
            AND (x.line_id = ep.staff_id::text OR x.second_animator = ep.staff_id::text)
          WHERE (x.id = $1 OR x.linked_to = $1) AND x.business_context = $2
            AND COALESCE(x.status, 'confirmed') <> 'cancelled'`,
        [booking.id, DEFAULT_BUSINESS_CONTEXT]
    );
    const onShift = await db.query(
        `SELECT DISTINCT ep.user_id FROM staff_schedule ss
           JOIN staff s ON s.id = ss.staff_id AND s.is_active IS TRUE AND s.is_freelance IS NOT TRUE
           JOIN employee_profiles ep ON ep.staff_id = s.id AND ep.is_active IS NOT FALSE AND ep.user_id IS NOT NULL
          WHERE ss.date = $1 AND ss.status IN ('working', 'remote')
            AND COALESCE(ss.business_context, $2) = $2
            AND NOT EXISTS (
                SELECT 1 FROM hr_shifts hs JOIN hr_shift_segments seg ON seg.hr_shift_id = hs.id
                 WHERE hs.staff_id = ss.staff_id AND hs.shift_date = ss.date::date
                HAVING COUNT(*) > 0 AND BOOL_AND(COALESCE(seg.work_mode, 'regular') = 'freelance'))`,
        [String(booking.date).slice(0, 10), DEFAULT_BUSINESS_CONTEXT]
    );
    const ids = result => new Set(result.rows.map(row => Number(row.user_id)));
    return { assigned: ids(assigned), onShift: ids(onShift) };
}

function isOnDuty(people, userId) {
    return people.assigned.has(Number(userId)) || people.onShift.has(Number(userId));
}

/**
 * THE rule of the card. To narrow it (for example to the assigned people only), change this function.
 * It opens the card alone: never the booking, the timeline or the event chat.
 */
async function canOpenEventCard(db, user, booking, people = null) {
    if (!booking || booking.business_context !== DEFAULT_BUSINESS_CONTEXT) return false;
    if (!canUseParkWorkModule(user, 'chat') || !holds(user, GROUP_RIGHTS.place)) return false;
    return isOnDuty(people || await loadEventPeople(db, booking), user.id)
        || canReadParkChatBooking(db, user, booking.id);
}

module.exports = { FIELDS, FOLLOW_ALL_RIGHT, GROUP_RIGHTS, allowedFields, canOpenEventCard, holds, isOnDuty, loadEventPeople };
