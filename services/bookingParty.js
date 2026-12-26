'use strict';

const { randomUUID } = require('node:crypto');
const { timeToMinutes, minutesToTime, checkServerConflicts, checkServerDuplicate, lockBookingConflictResources,
    getAnimatorTimelineLines, isLineConflictBlockingLine } = require('./booking');

function fail(message) {
    throw Object.assign(new Error(message), { publicMessage: message, status: 409, code: 'PARTY_ACTION_CONFLICT' });
}

// Never join bookings by customer name, date, group label or a client-supplied id.
function setPartyMembership(owners, enabled) {
    const partyId = enabled && owners.length > 1 ? randomUUID() : null;
    for (const owner of owners) {
        const extra = owner.extraData ||= {};
        delete extra.partyId;
        if (partyId) extra.partyId = partyId;
    }
}

async function loadParty(client, anchor, partyId, context) {
    if (!partyId || context !== 'event_genix' || anchor?.extra_data?.partyId !== partyId || anchor.linked_to) {
        fail('Склад свята змінився. Оновіть бронювання.');
    }
    const result = await client.query(
        `SELECT * FROM bookings WHERE business_context=$1 AND status<>'cancelled' AND linked_to IS NULL
            AND extra_data->>'partyId'=$2 ORDER BY id FOR UPDATE`, [context, partyId]);
    const owners = result.rows;
    if (owners.length < 2 || !owners.some(row => row.id === anchor.id)) fail('У святі залишилась одна програма. Оновіть форму.');
    const ids = owners.map(row => row.id);
    const { rows: children } = await client.query(
        `SELECT * FROM bookings WHERE business_context=$1 AND status<>'cancelled' AND linked_to=ANY($2::text[])
            ORDER BY id FOR UPDATE`, [context, ids]);
    return { owners, rows: [...owners, ...children] };
}

function translatedRows(rows, anchor, date, time) {
    const delta = timeToMinutes(time) - timeToMinutes(anchor.time);
    return rows.map(row => {
        if (row.date !== anchor.date) fail('Програми вже на різні дати. Переносьте їх окремо.');
        const start = timeToMinutes(row.time) + delta;
        if (start < 0 || start + Number(row.duration) > 1440) fail('Одна з програм виходить за межі доби.');
        const extra = { ...row.extra_data };
        if (extra.extraHost?.time) extra.extraHost = { ...extra.extraHost, time: minutesToTime(timeToMinutes(extra.extraHost.time) + delta) };
        const multi = extra.multiActivity;
        if (Array.isArray(multi?.schedule)) {
            extra.multiActivity = { ...multi, schedule: multi.schedule.map(slot => ({
                ...slot, startTime: slot.startTime && minutesToTime(timeToMinutes(slot.startTime) + delta),
                endTime: slot.endTime && minutesToTime(timeToMinutes(slot.endTime) + delta)
            })) };
        }
        return { ...row, date, time: minutesToTime(start), extra_data: extra };
    });
}

async function checkMove(client, rows, next, context, checkRoom) {
    const ids = rows.map(row => row.id);
    await lockBookingConflictResources(client, [...rows, ...next], context);
    const roster = await getAnimatorTimelineLines(next[0].date, client);
    // All slots move by the same delta, so intersections within the party cannot change.
    for (const row of next) {
        if (isLineConflictBlockingLine(row.line_id)
            && !roster.some(line => String(line.id) === row.line_id && !line.isUnavailable && line.assignmentAllowed !== false)) {
            fail('На цю дату у графіку немає одного з ведучих. Призначте його перед перенесенням.');
        }
        const conflict = await checkServerConflicts(client, row.date, row.line_id, row.time, row.duration, ids, context);
        if (conflict.overlap) fail('Ведучий зайнятий о ' + row.time + '. Усі програми залишились на попередньому місці.');
        if (await checkRoom(client, row, ids)) fail('Кімната зайнята о ' + row.time + '. Оберіть інший час.');
        if (!row.linked_to && await checkServerDuplicate(client, row.date, row.program_id, row.time, row.duration, ids, context)) {
            fail('Така програма вже є на цей час.');
        }
    }
}

module.exports = { setPartyMembership, loadParty, translatedRows, checkMove, fail };
