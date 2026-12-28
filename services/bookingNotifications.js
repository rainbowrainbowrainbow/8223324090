'use strict';

// Compare stored rows only. Notes, payments and internal identifiers stay out of shared chat.
function visible(row) {
    return Boolean(row?.id && row.status === 'confirmed' && !row.skip_notification && !row.linked_to
        && row.business_context === 'event_genix');
}

function changes(before, after) {
    if (!before || !after) return '';
    const name = row => row.extra_data?.timelineIdentity?.lineName || row.line_id;
    const host = row => row.extra_data?.extraHost?.name || row.extra_data?.extraHost?.lineId;
    const differences = [];
    function diff(label, left, right) {
        if (String(left || '') !== String(right || '')) differences.push(label + ' ' + (left || '—') + ' → ' + (right || '—'));
    }
    diff('дата', before.date, after.date);
    diff('час', before.time?.slice(0,5), after.time?.slice(0,5));
    diff('хвилин', before.duration, after.duration);
    diff('кімната', before.room, after.room);
    if (before.line_id !== after.line_id) diff('ведучий', name(before), name(after));
    diff('другий аніматор', before.second_animator, after.second_animator);
    diff('додатковий ведучий', host(before), host(after));
    diff('програма', before.program_name, after.program_name);
    return differences.join(' · ');
}

async function queueChange(client, before, after, actor, related = []) {
    await require('./chatCards/cards').queueBookingCardChange(client, before, after, actor);
    if (!visible(before) || !after || after.skip_notification || after.linked_to) return '';
    const reopened = after.status === 'preliminary';
    const summary = [changes(before, after), ...related].filter(Boolean).join(' | ');
    if (!reopened && (!summary || after.status !== 'confirmed')) return '';
    await require('./eventBus').publishInTransaction(client, reopened ? 'booking.reopened' : 'booking.changed', {
        booking_id: after.id, business_context: after.business_context, date: after.date, time: after.time,
        room: after.room, program_name: after.program_name, changes: summary, updated_by: actor?.username
    }, 'booking', after.id);
    return summary;
}

async function queueCancellation(client, row, actor) {
    if (!visible(row)) return;
    await require('./eventBus').publishInTransaction(client, 'booking.cancelled', {
        booking_id: row.id, business_context: row.business_context, date: row.date, time: row.time,
        room: row.room, label: row.label || row.program_name, program_code: row.program_code,
        cancelled_by: actor?.username
    }, 'booking', row.id, 'booking_cancelled_' + row.id);
}

function notifyBanquet(row, actor, type, summary) {
    if (!visible(row) || (type === 'edit' && !summary)) return;
    const { notifyTelegram } = require('./telegram');
    notifyTelegram(type, row, { username: actor?.username, bookingId: row.id, businessContext: row.business_context,
        lineName: row.extra_data?.timelineIdentity?.lineName, changes: summary })
        .catch(error => require('../utils/logger').createLogger('BookingNotifications').error(error.message));
}

module.exports = { visible, changes, queueChange, queueCancellation, notifyBanquet };
