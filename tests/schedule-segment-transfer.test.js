'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { intervalConflict } = require('../services/scheduleReplacementAvailability');
const { splitSelectedSegment } = require('../services/scheduleSegmentTransfer');

const block = (shiftStart, shiftEnd, id = 11) => ({id, shiftStart, shiftEnd, professionKey:'animator', workMode:'regular'});

test('Park membership returns the candidate preview and both changed schedule rows', () => {
    const {projectParkStaffSchedulePayload} = require('../services/parkStaffScheduleProjection');
    const project = data => projectParkStaffSchedulePayload('staff','/schedule/15/replace',{success:true,...data},{method:'POST'});
    const segment = {...block('12:00','14:00'), rate:500};
    const preview = project({candidates:[{staffId:2, privateNote:'hidden', conflict:null}],
        version:'v1', source:segment, transferred:segment, remaining:[block('09:00','12:00')]});
    assert.deepEqual(preview.source,{shiftStart:'12:00',shiftEnd:'14:00'});
    assert.deepEqual(preview.candidates,[{staffId:2,version:null,conflict:null}]);
    assert.deepEqual(preview.transferred,{shiftStart:'12:00',shiftEnd:'14:00'});
    assert.equal(preview.remaining[0].shiftEnd,'12:00');
    const saved = project({data:{id:5,staff_id:2},original:{id:15,staff_id:1}});
    assert.equal(saved.data.staff_id,2);
    assert.equal(saved.original.staff_id,1);
});

test('replacement availability compares physical intervals, including adjacent dates and absences', () => {
    const requested = [block('14:00','18:00')];
    const day = (offset, segments, status = 'working') => ({date:'2026-12-05', offset, segments, status});
    assert.equal(intervalConflict(requested, [day(0,[block('09:00','13:00')])]), null);
    assert.equal(intervalConflict(requested, [day(0,[block('09:00','14:00')])]), null);
    assert.match(intervalConflict(requested, [day(0,[block('09:00','15:00')])]).message, /09:00–15:00/);
    assert.ok(intervalConflict([block('00:30','02:00')], [day(-1,[block('23:00','01:00')])]));
    assert.ok(intervalConflict([block('23:00','02:00')], [day(1,[block('01:00','03:00')])]));
    assert.equal(intervalConflict([block('23:00','00:00')], [day(1,[],'sick')]), null);
    for (const status of ['sick','vacation']) assert.equal(intervalConflict(requested,[day(0,[],status)]).status,status);
});

test('preview splits the selected segment, conserves breaks and keeps unrelated IDs', () => {
    const untouched = block('19:00','21:00',23);
    const original = {...block('09:00','18:00'), breakMinutes:30};
    const plan = {segments:[original,untouched]};
    const transfer = splitSelectedSegment(plan,{segmentId:11,start:'12:00',end:'14:00',breakStart:'13:45'});
    assert.deepEqual(transfer.remaining.map(s => [s.id,s.shiftStart,s.shiftEnd]), [
        [11,'09:00','12:00'],[null,'14:00','18:00'],[23,'19:00','21:00']]);
    assert.equal(transfer.remaining[2],untouched);
    assert.equal(transfer.transferred.breakMinutes,15);
    assert.equal(transfer.remaining[1].breakMinutes,15);
    assert.equal(original.breakMinutes,30);
    assert.deepEqual(splitSelectedSegment(plan,{segmentId:23}).remaining,[original]);
    assert.throws(() => splitSelectedSegment(plan,{segmentId:11,start:'08:00',end:'14:00'}));
});
