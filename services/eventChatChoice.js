'use strict';

/**
 * Event chat choice: a manager decides in the event card whether the event gets a chat and who
 * joins it. Creating needs `edit_booking`; opening an existing chat only needs membership.
 * Only people who can already read the event are offered or accepted, because the chat itself
 * stays closed to everyone else (services/parkChatAccess.js).
 * Decision: docs/access-decisions/ACCESS-2026-12-26-event-chat-choice.md
 */

const { resolveCapability } = require('./accountAccessPolicy');
const { loadParkWorkParticipants } = require('./parkWorkModuleAccess');
const { canReadParkChatBooking, positiveId } = require('./parkChatAccess');

const MAX_PARTICIPANTS = 200;
// Each check costs up to two queries, so a long staff list must not take the whole pool.
const READ_CHECK_CONCURRENCY = 5;

function canCreateEventChat(user) {
    return resolveCapability(user, 'edit_booking', { type: 'action' }).allowed === true;
}

/** Unique ids, [] when omitted, or null when the value is not a valid list. */
function parseParticipantIds(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > MAX_PARTICIPANTS) return null;
    const ids = value.map(positiveId);
    return ids.includes(null) ? null : [...new Set(ids)];
}

/** Ids of chat users who can read the event; `candidateIds` null means everyone. */
async function loadEventChatReaders(db, bookingId, candidateIds = null) {
    const users = [...await loadParkWorkParticipants(db, 'chat', candidateIds)];
    const readers = new Set();
    let next = 0;
    async function worker() {
        while (next < users.length) {
            const [id, user] = users[next++];
            if (await canReadParkChatBooking(db, user, bookingId)) readers.add(id);
        }
    }
    await Promise.all(Array.from({ length: READ_CHECK_CONCURRENCY }, worker));
    return readers;
}

/** Accounts of the staff on the event, same mapping as services/bookingVisibility.js. */
async function loadEventStaffUserIds(db, bookingId) {
    const result = await db.query(
        `SELECT DISTINCT ep.user_id
           FROM bookings x
           JOIN employee_profiles ep
             ON COALESCE(ep.is_active, true) IS TRUE
            AND ep.staff_id IS NOT NULL AND ep.user_id IS NOT NULL
            AND (x.line_id = ep.staff_id::text OR x.second_animator = ep.staff_id::text)
          WHERE x.id = $1 OR x.linked_to = $1`,
        [bookingId]
    );
    return new Set(result.rows.map((row) => Number(row.user_id)));
}

/** People to pick from, the staff of the event first. The caller always joins, so is not listed. */
async function listEventChatPeople(db, { bookingId, callerId, users }) {
    const [readers, staff] = await Promise.all([
        loadEventChatReaders(db, bookingId),
        loadEventStaffUserIds(db, bookingId)
    ]);
    return users
        .filter((user) => readers.has(Number(user.id)) && Number(user.id) !== Number(callerId))
        .map((user) => ({
            id: Number(user.id),
            name: user.displayName,
            position: user.position || null,
            suggested: staff.has(Number(user.id))
        }))
        .sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name, 'uk'));
}

module.exports = { MAX_PARTICIPANTS, canCreateEventChat, parseParticipantIds, loadEventChatReaders, listEventChatPeople };
