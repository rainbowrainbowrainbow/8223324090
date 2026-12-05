'use strict';

const { timeToMinutes, hrShiftPlanUpdatedAt } = require('./hrShiftSegments');
const { mutateStaffScheduleEntry, loadScheduleEntryForUpdate } = require('./staffScheduleMutations');

function reject(message, status = 409) {
    throw Object.assign(new Error(message), { scheduleTransferStatus: status });
}

function splitSelectedSegment(plan, selection) {
    const segment = plan.segments.find(item => Number(item.id) === Number(selection.segmentId));
    if (!segment) reject('Вихід уже змінився. Оновіть графік.');
    const start = timeToMinutes(segment.shiftStart) + (segment.startDayOffset || 0) * 1440;
    const end = timeToMinutes(segment.shiftEnd)
        + (segment.endDayOffset ?? Number(segment.shiftEnd < segment.shiftStart)) * 1440;
    const minute = (time, hint) => {
        const raw = timeToMinutes(time);
        if (raw === null) reject('Вкажіть початок і завершення передачі.', 400);
        return raw + (raw < start || hint === 1 ? 1440 : 0);
    };
    const from = minute(selection.start || segment.shiftStart, segment.startDayOffset);
    const to = minute(selection.end || segment.shiftEnd, segment.endDayOffset === 1 && selection.end === segment.shiftEnd ? 1 : 0);
    if (from < start || to > end || from >= to) reject('Час передачі має бути в межах вибраного виходу.', 400);
    const whole = from === start && to === end;
    if (!whole && segment.additionalRoles?.some(role => role.compensationMode === 'paid_hourly')) {
        reject('Для поділу оплачуваного суміщення відкрийте підміну з обліком оплати.');
    }
    let breakStart = start;
    const minutes = segment.breakMinutes || 0;
    if (!whole && minutes) {
        breakStart = minute(selection.breakStart);
        if (breakStart < start || breakStart + minutes > end) reject('Перерва має бути в межах виходу.', 400);
    }
    const time = absolute => String(Math.floor(absolute / 60) % 24).padStart(2, '0') + ':' + String(absolute % 60).padStart(2, '0');
    const slice = (a, b, id) => ({...segment, id, shiftStart: time(a), shiftEnd: time(b),
        startDayOffset: Math.floor(a / 1440), endDayOffset: Math.floor(b / 1440),
        breakMinutes: Math.max(0, Math.min(b, breakStart + minutes) - Math.max(a, breakStart))});
    const remainder = [];
    if (from > start) remainder.push(slice(start, from, segment.id));
    if (to < end) remainder.push(slice(to, end, remainder.length ? null : segment.id));
    return { segment, whole, transferred: slice(from, to, null),
        remaining: plan.segments.flatMap(item => item === segment ? remainder : [item]) };
}

async function writeTransfer(client, req, source, destination, date, staffId, change) {
    if (change.segment.workMode === 'freelance') {
        const { prepareFreelanceReassignment } = require('./hrFreelanceWork');
        await prepareFreelanceReassignment(client, {
            shift:source.shift, plan:{...source.plan, segments:[change.segment]}
        }, staffId, date);
    }
    const originalId = source.shift.staff_id;
    const metadata = {originalStaffId: originalId, replacementStaffId: staffId, segmentId: change.segment.id,
        reason: req.body.reason || null, shiftStart: change.transferred.shiftStart, shiftEnd: change.transferred.shiftEnd};
    async function write(id, snapshot, segments, action) {
        const previous = await loadScheduleEntryForUpdate(client, id, date);
        if (!snapshot && previous && ['working','remote'].includes(previous.status)) {
            reject('У працівника є раніше створений план. Оновіть його перед передачею.');
        }
        const primary = segments.find(item => item.professionKey === snapshot?.plan.primaryProfessionKey) || segments[0];
        const result = await mutateStaffScheduleEntry(client, {
            staffId: id, date, status: segments.length ? snapshot?.plan.status || source.plan.status : 'dayoff',
            segments, primaryProfessionKey: primary?.professionKey, note: previous?.note || null,
            expectedUpdatedAt: snapshot && hrShiftPlanUpdatedAt(snapshot.shift)
        }, {actor: req, previousPlan: snapshot, previousScheduleEntry: previous, requireExpectedUpdatedAt: true,
            auditAction: action, source: 'staff.schedule.replace', sourceMetadata: metadata});
        if (!result.ok) reject(result.error, result.status || 409);
        return result;
    }
    const first = await write(originalId, source, change.remaining, 'staff_schedule_replacement_removed');
    const second = await write(staffId, destination, [...(destination?.plan.segments || []), change.transferred], 'staff_schedule_replacement_set');
    return {first, second};
}

module.exports = { splitSelectedSegment, writeTransfer };
