'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { createSubstitutionService } = require('../../services/staffSubstitutions');
const enabled = process.env.RUN_SUBSTITUTION_ACTUAL_DB === 'true';
const { authRequest } = require('../helpers');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

// Turns «Закривати минулі дні» off in this process and returns a restore of the previous setting.
async function disableScheduleDayLock(db) {
    const { SCHEDULE_DAY_LOCK_SETTINGS_KEY, saveScheduleDayLockSettings } = require('../../services/scheduleDayLock');
    const { settingsCache } = require('../../services/cache');
    const previous = (await db.query('SELECT value FROM settings WHERE key=$1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY])).rows[0];
    await saveScheduleDayLockSettings(db, { enabled: false }, 'substitution_qa_operator');
    return async () => {
        if (previous) await db.query('UPDATE settings SET value=$2 WHERE key=$1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY, previous.value]);
        else await db.query('DELETE FROM settings WHERE key=$1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY]);
        settingsCache.invalidate(SCHEDULE_DAY_LOCK_SETTINGS_KEY);
    };
}

async function removeOwnedParkFixture(db, fixture) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const businesses = await client.query(`DELETE FROM businesses b USING organizations o
            WHERE b.organization_id=o.id AND o.id=$2 AND o.slug=$3 AND b.id=ANY($1::bigint[]) RETURNING b.id`,
        [[fixture.park.id, fixture.dar.id], fixture.org.id, `work-${fixture.suffix}`]);
        assert.equal(businesses.rowCount, 2, 'remove only this test fixture business registry');
        const organization = await client.query('DELETE FROM organizations WHERE id=$1 AND slug=$2 RETURNING id',
            [fixture.org.id, `work-${fixture.suffix}`]);
        assert.equal(organization.rowCount, 1);
        await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
}

test('default services use the migrated schema for an unrelated permanent occupation', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal,true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER,'true');
    const db = new Pool({ connectionString:process.env.TEST_DATABASE_URL, ssl:false });
    let parkFixture;
    try {
        const staff = (await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
            VALUES($1,'manager','admin','Synthetic manager',true,100,'hour','core',false) RETURNING id`, [`Substitution QA ${randomUUID()}`])).rows[0];
        const actor = { id:1, username:'substitution_qa_operator', role:'creator' };
        const service = createSubstitutionService({pool:db});
        const catalog = await authRequest('GET','/api/staff-substitutions/catalog');
        assert.equal(catalog.status,200,JSON.stringify(catalog.data));
        const input = { sourceType:'standalone',sourceId:randomUUID(),staffId:staff.id,workDate:'2099-01-13',professionKey:'reception',
            payUnit:'fixed',payMode:'additional',rateMode:'individual',rate:'750.37',rateReason:'Synthetic one-off rate',
            workload:'Synthetic reception cover',reason:'Synthetic isolated QA',temporaryAdmission:true,admissionReason:'Synthetic skill assessment' };
        const quote = await service.preview('event_genix',actor,input);
        assert.deepEqual(quote.blockers,[]);
        assert.equal(quote.estimateMinor,75037);
        const row = await service.mutate('event_genix',actor,'create',{input,previewFingerprint:quote.fingerprint,effectsAcknowledged:true,requestKey:randomUUID()});
        assert.equal(row.state,'active');
        const completed = await service.mutate('event_genix',actor,'complete',{expectedVersion:1,reason:'Synthetic approved work',workConfirmed:true,
            workEvidence:'Synthetic completed scope',requestKey:randomUUID()},row.id);
        assert.equal(completed.completion.amountMinor,75037);
        assert.equal((await db.query('SELECT role_type FROM staff WHERE id=$1',[staff.id])).rows[0].role_type,'manager');
        assert.equal((await db.query('SELECT id FROM staff_role_assignments WHERE staff_id=$1',[staff.id])).rows.length,0);
        assert.equal((await service.history('event_genix',row.id)).events.length,2);
        const payroll = require('../../services/staffSubstitutionPayroll');
        const map = await payroll.loadPayrollSubstitutions(db,[staff.id],'2099-01-01','2099-01-31');
        assert.equal(payroll.applyPayrollSubstitutions({},map.get(staff.id)).substitutionLines[0].amount,750.37);
        const report=await require('../../services/payroll').getPayrollPreview(staff.id,'2099-01',db);
        assert.equal(report.lines.find(line=>line.lineType==='staff_substitution').amount,750.37);
        assert.equal(report.additionalAmount,750.37);
        const original=(await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
            VALUES($1,'reception','admin','Synthetic receptionist',true,150,'hour','core',false) RETURNING id`,[`Original QA ${randomUUID()}`])).rows[0];
        const shift=(await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
            VALUES($1,'2099-01-14','09:00','13:00',0,'reception') RETURNING id`,[original.id])).rows[0];
        const hrInput={...input,sourceType:'hr_shift',sourceId:String(shift.id),originalStaffId:original.id,workDate:'2099-01-14',
            startsAt:'2099-01-14T09:00:00+02:00',endsAt:'2099-01-14T13:00:00+02:00',payMode:'replace_base',originalTreatment:'retain'};
        const retainedWhole = await service.preview('event_genix', actor, hrInput);
        assert.deepEqual(retainedWhole.blockers, []);
        assert.equal(retainedWhole.payImpact.original.amountMinor, 60000);
        hrInput.originalTreatment='transfer_unworked_scope';
        const hrQuote=await service.preview('event_genix',actor,hrInput);
        assert.deepEqual(hrQuote.blockers,[]);
        const assigned=await service.mutate('event_genix',actor,'create',{input:hrInput,previewFingerprint:hrQuote.fingerprint,effectsAcknowledged:true,requestKey:randomUUID()});
        assert.equal((await db.query('SELECT staff_id FROM hr_shifts WHERE id=$1',[shift.id])).rows[0].staff_id,staff.id);
        const shiftSchedulePath = '/api/staff/schedule?from=2099-01-14&to=2099-01-14';
        const activeSchedule = await authRequest('GET', shiftSchedulePath);
        assert.equal(activeSchedule.status,200,JSON.stringify(activeSchedule.data));
        assert.equal(activeSchedule.data.data.some(row => row.staff_id === original.id),false);
        const shiftProvenance = activeSchedule.data.shiftSubstitutions
            .filter(item => item.id === String(assigned.id))
            .sort((a,b) => a.staff_id-b.staff_id);
        assert.deepEqual(shiftProvenance,[
            { id:String(assigned.id), date:'2099-01-14', staff_id:staff.id, role:'replacement', partial:false },
            { id:String(assigned.id), date:'2099-01-14', staff_id:original.id, role:'original', partial:false }
        ]);
        await assert.rejects(db.query("UPDATE hr_shifts SET planned_end='14:00' WHERE id=$1",[shift.id]),{code:'23514'});
        const revisedInput = { ...assigned.input, rate: '800.25', rateReason: 'Synthetic revised rate' };
        const revisedQuote = await service.preview('event_genix', actor, revisedInput, assigned.id);
        assert.deepEqual(revisedQuote.blockers, []);
        const revised = await service.mutate('event_genix', actor, 'revise', { input: revisedInput,
            previewFingerprint: revisedQuote.fingerprint, effectsAcknowledged: true, expectedVersion: 1,
            requestKey: randomUUID() }, assigned.id);
        assert.equal(revised.quote.estimateMinor, 80025);
        assert.equal(revised.input.startsAt, assigned.input.startsAt);
        const { events } = await service.history('event_genix', assigned.id);
        assert.equal(events[1].before_json.quote.estimateMinor, 75037);
        assert.equal(events[1].after_json.quote.estimateMinor, 80025);
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:2,reason:'Synthetic restore',requestKey:randomUUID()},assigned.id);
        assert.equal((await db.query('SELECT staff_id FROM hr_shifts WHERE id=$1',[shift.id])).rows[0].staff_id,original.id);
        const restoredSchedule = await authRequest('GET', shiftSchedulePath);
        assert.equal(restoredSchedule.status,200,JSON.stringify(restoredSchedule.data));
        assert.equal(restoredSchedule.data.shiftSubstitutions.some(item => item.id === String(assigned.id)),false);
        assert.equal((await db.query('SELECT staff_id FROM staff_schedule WHERE staff_id=$1 AND date=$2',[original.id,'2099-01-14'])).rows.length,1);
        const fromShift = (await db.query(`INSERT INTO hr_shifts (staff_id,shift_date,planned_start,planned_end,profession_key)
            VALUES($1,'2099-01-18','09:00','14:00','reception') RETURNING id`, [original.id])).rows[0];
        const intoShift = (await db.query(`INSERT INTO hr_shifts (staff_id,shift_date,planned_start,planned_end,profession_key)
            VALUES($1,'2099-01-18','13:00','17:00','manager') RETURNING id`, [staff.id])).rows[0];
        const existingSegment = (await db.query(`INSERT INTO hr_shift_segments (hr_shift_id,profession_key,planned_start,planned_end)
            VALUES($1,'manager','13:00','17:00') RETURNING id`, [intoShift.id])).rows[0];
        const loadPlan = async shift => (await require('../../services/hrShiftSegments')
            .loadHrShiftDayPlan(db, { hrShiftId: shift.id })).plan.segments
            .map(({ shiftStart, shiftEnd, professionKey }) => [shiftStart, shiftEnd, professionKey]);
        const partialInput = { ...hrInput, sourceId: String(fromShift.id), slotKey: 'partial', workDate: '2099-01-18',
            startsAt: '2099-01-18T10:00:00+02:00', endsAt: '2099-01-18T12:00:00+02:00' };
        const partialQuote = await service.preview('event_genix', actor, partialInput);
        assert.deepEqual(partialQuote.blockers, []);
        const partial = await service.mutate('event_genix', actor, 'create', { input: partialInput,
            previewFingerprint: partialQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        assert.deepEqual(await loadPlan(fromShift), [['09:00', '10:00', 'reception'], ['12:00', '14:00', 'reception']]);
        assert.deepEqual(await loadPlan(intoShift), [['10:00', '12:00', 'reception'], ['13:00', '17:00', 'manager']]);
        assert.equal((await db.query("SELECT id FROM hr_shift_segments WHERE hr_shift_id=$1 AND profession_key='manager'",
            [intoShift.id])).rows[0].id, existingSegment.id);
        await assert.rejects(db.query("UPDATE hr_shift_segments SET planned_end='16:30' WHERE hr_shift_id=$1 AND profession_key='manager'",
            [intoShift.id]), { code: '23514' });
        const partialRevision = { ...partial.input, rate: '800', rateReason: 'Synthetic partial rate revision' };
        const partialRequote = await service.preview('event_genix', actor, partialRevision, partial.id);
        assert.deepEqual(partialRequote.blockers, []);
        await service.mutate('event_genix', actor, 'revise', { input: partialRevision, expectedVersion: 1,
            previewFingerprint: partialRequote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() }, partial.id);
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion: 2, reason: 'Synthetic partial restore',
            requestKey: randomUUID() }, partial.id);
        assert.deepEqual(await loadPlan(fromShift), [['09:00', '14:00', 'reception']]);
        assert.deepEqual(await loadPlan(intoShift), [['13:00', '17:00', 'manager']]);
        const overlap = await service.preview('event_genix', actor, { ...partialInput,
            startsAt: '2099-01-18T12:00:00+02:00', endsAt: '2099-01-18T14:00:00+02:00' });
        assert.ok(overlap.blockers.some(item => item.code === 'HR_SHIFT_PLAN_SEGMENTS_OVERLAP'));
        const hourly = { ...partialInput, payUnit: 'hour', rate: '225', rateReason: 'Synthetic hourly rate' };
        const hourlyQuote = await service.preview('event_genix', actor, hourly);
        assert.deepEqual(hourlyQuote.blockers, []);
        const payable = await service.mutate('event_genix', actor, 'create', { input: hourly,
            previewFingerprint: hourlyQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        const { recordAttendanceClockIn, recordAttendanceClockOut } = require('../../services/hrAttendance');
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const attendance = { staffId: staff.id, recordDate: hourly.workDate, performedBy: actor.username };
            await recordAttendanceClockIn(client, { ...attendance, now: '2099-01-18T08:00:00Z' });
            await recordAttendanceClockOut(client, { ...attendance, now: '2099-01-18T15:00:00Z', settlementMode: 'actual_time' });
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally { client.release(); }
        const optionsForCompletion = await service.completionOptions('event_genix', payable.id);
        assert.deepEqual(optionsForCompletion.allocations.map(item => [item.professionKey, item.actualMinutes]), [['reception', 120]]);
        assert.ok(optionsForCompletion.attendanceId);
        const attendanceRecord = (await db.query('SELECT compensation_snapshot FROM hr_time_records WHERE id=$1',
            [optionsForCompletion.attendanceId])).rows[0];
        const otherAllocation = attendanceRecord.compensation_snapshot.compensationAllocations.findIndex(item => item.professionKey === 'manager');
        assert.ok(otherAllocation >= 0);
        const completion = { expectedVersion: 1, reason: 'Synthetic verified work', workConfirmed: true,
            workEvidence: '120 minutes of reception', actualMinutes: 120, attendanceId: optionsForCompletion.attendanceId };
        await assert.rejects(service.mutate('event_genix', actor, 'complete', { ...completion,
            requestKey: randomUUID(), baseAllocationIndices: [otherAllocation] }, payable.id),
        { code: 'SUBSTITUTION_BASE_SCOPE_REQUIRED' });
        await assert.rejects(service.mutate('event_genix', actor, 'cancel', { expectedVersion: 1, reason: 'Work started',
            requestKey: randomUUID() }, payable.id), { code: 'SUBSTITUTION_WORK_STARTED' });
        const settled = await service.mutate('event_genix', actor, 'complete', { ...completion, requestKey: randomUUID(),
            baseAllocationIndices: [optionsForCompletion.allocations[0].index],
        }, payable.id);
        assert.equal(settled.completion.amountMinor, 45000);
        const updatedPayroll = await require('../../services/payroll').getPayrollPreview(staff.id, '2099-01', db);
        assert.equal(updatedPayroll.lines.filter(line => line.lineType === 'staff_substitution' && line.amount === 450).length, 1);
        assert.ok(updatedPayroll.lines.some(line => line.group === 'base' && line.professionKey === 'manager' && line.quantity === 4));
        assert.ok(!updatedPayroll.lines.some(line => line.group === 'base' && line.professionKey === 'reception' && line.amount > 0));
        assert.ok(!updatedPayroll.payrollBlockingIssues?.length);
        const originalLedger = await require('../../services/staffSubstitutionPayroll')
            .loadPayrollSubstitutions(db, [original.id], hourly.workDate, hourly.workDate);
        assert.equal(originalLedger.has(original.id), false);
        const freshDay = (await db.query(`INSERT INTO hr_shifts (staff_id,shift_date,planned_start,planned_end,profession_key)
            VALUES($1,'2099-01-19','09:00','14:00','reception') RETURNING id`, [original.id])).rows[0];
        const fresh = { ...partialInput, sourceId: String(freshDay.id), workDate: '2099-01-19',
            startsAt: '2099-01-19T10:00:00+02:00', endsAt: '2099-01-19T12:00:00+02:00' };
        const freshQuote = await service.preview('event_genix', actor, fresh);
        assert.deepEqual(freshQuote.blockers, []);
        const freshClaim = await service.mutate('event_genix', actor, 'create', { input: fresh,
            previewFingerprint: freshQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        assert.equal((await db.query("SELECT id FROM hr_shifts WHERE staff_id=$1 AND shift_date='2099-01-19'", [staff.id])).rows.length, 1);
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion: 1, reason: 'Synthetic empty-day restore',
            requestKey: randomUUID() }, freshClaim.id);
        assert.equal((await db.query("SELECT id FROM hr_shifts WHERE staff_id=$1 AND shift_date='2099-01-19'", [staff.id])).rows.length, 0);
        assert.deepEqual(await loadPlan(freshDay), [['09:00', '14:00', 'reception']]);
        const night = (await db.query(`INSERT INTO hr_shifts (staff_id,shift_date,planned_start,planned_end,profession_key)
            VALUES($1,'2099-01-21','20:00','04:00','reception') RETURNING id`, [original.id])).rows[0];
        const nightInput = { ...hourly, sourceId: String(night.id), workDate: '2099-01-21',
            startsAt: '2099-01-21T23:00:00+02:00', endsAt: '2099-01-22T04:00:00+02:00' };
        const crossDate = { ...nightInput, endsAt: '2099-01-22T02:00:00+02:00' };
        const previewCrossDate = await service.preview('event_genix', actor, crossDate);
        assert.deepEqual(previewCrossDate.blockers, []);
        assert.equal(previewCrossDate.evidence.source.remainder.date, '2099-01-22');
        const createCrossDate = quote => service.mutate('event_genix', actor, 'create', { input: crossDate,
            previewFingerprint: quote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        const occupied = (await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,profession_key)
            VALUES($1,'2099-01-22','10:00','16:00','reception') RETURNING id`, [original.id])).rows[0];
        const blocked = await service.preview('event_genix', actor, crossDate);
        assert.ok(blocked.blockers.some(item => item.code === 'SUBSTITUTION_SHIFT_NEXT_DATE_OCCUPIED'));
        await assert.rejects(createCrossDate(previewCrossDate), { code:'SUBSTITUTION_PREVIEW_STALE' });
        assert.deepEqual(await loadPlan(night), [['20:00', '04:00', 'reception']]);
        assert.deepEqual(await loadPlan(occupied), [['10:00', '16:00', 'reception']]);
        await db.query('DELETE FROM hr_shifts WHERE id=$1', [occupied.id]);
        const crossDateClaim = await createCrossDate(await service.preview('event_genix', actor, crossDate));
        const loadRemainder = async () => (await db.query(
            "SELECT id FROM hr_shifts WHERE staff_id=$1 AND shift_date='2099-01-22'", [original.id])).rows[0];
        const remainder = await loadRemainder();
        assert.deepEqual(await loadPlan(night), [['20:00', '23:00', 'reception']]);
        assert.deepEqual(await loadPlan(remainder), [['02:00', '04:00', 'reception']]);
        await assert.rejects(db.query("UPDATE hr_shift_segments SET planned_end='05:00' WHERE hr_shift_id=$1", [remainder.id]),
            { constraint: 'staff_substitution_cross_date_remainder_guard' });
        await assert.rejects(db.query("DELETE FROM staff_schedule WHERE staff_id=$1 AND date='2099-01-22'", [original.id]),
            { constraint: 'staff_substitution_cross_date_remainder_guard' });
        const remainderPlan = await require('../../services/hrShiftSegments').loadHrShiftDayPlan(db, { hrShiftId: remainder.id });
        const attemptedEdit = {
            expectedUpdatedAt: remainderPlan.shift.plan_updated_at_token,
            primaryProfessionKey: 'reception',
            segments: [{ professionKey: 'reception', shiftStart: '02:00', shiftEnd: '05:00' }]
        };
        const responses = await Promise.all([
            authRequest('PUT', `/api/hr/shifts/${remainder.id}`, attemptedEdit),
            authRequest('PUT', '/api/staff/schedule', {
                ...attemptedEdit, staffId: original.id, date: '2099-01-22', status: 'working'
            }),
            authRequest('DELETE', `/api/hr/shifts/${remainder.id}`)
        ]);
        for (const response of responses) {
            assert.equal(response.status, 409, JSON.stringify(response.data));
            assert.equal(response.data.code, 'SUBSTITUTION_SOURCE_FROZEN');
        }
        assert.deepEqual(await loadPlan(remainder), [['02:00', '04:00', 'reception']]);
        const nextDaySchedule = await authRequest('GET', '/api/staff/schedule?from=2099-01-22&to=2099-01-22');
        assert.equal(nextDaySchedule.status, 200, JSON.stringify(nextDaySchedule.data));
        assert.deepEqual(nextDaySchedule.data.shiftSubstitutions.filter(item => item.id === crossDateClaim.id),
            [{ id: crossDateClaim.id, date:'2099-01-22', staff_id:original.id, role:'original', partial:true }]);
        const cancelCrossDate = id => service.mutate('event_genix', actor, 'cancel', {
            expectedVersion: 1, reason: 'Synthetic cross-date restoration', requestKey: randomUUID()
        }, id);
        await cancelCrossDate(crossDateClaim.id);
        assert.equal(await loadRemainder(), undefined);
        assert.deepEqual(await loadPlan(night), [['20:00', '04:00', 'reception']]);
        const nightQuote = await service.preview('event_genix', actor, nightInput);
        assert.deepEqual(nightQuote.blockers, []);
        const nightClaim = await service.mutate('event_genix', actor, 'create', { input: nightInput,
            previewFingerprint: nightQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        assert.deepEqual(await loadPlan(night), [['20:00', '23:00', 'reception']]);
        const nightReplacement = (await db.query("SELECT id FROM hr_shifts WHERE staff_id=$1 AND shift_date='2099-01-21'", [staff.id])).rows[0];
        assert.deepEqual(await loadPlan(nightReplacement), [['23:00', '04:00', 'reception']]);
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion: 1, reason: 'Synthetic night restoration',
            requestKey: randomUUID() }, nightClaim.id);
        assert.deepEqual(await loadPlan(night), [['20:00', '04:00', 'reception']]);
        const midnight = await service.preview('event_genix', actor, { ...nightInput,
            startsAt: '2099-01-21T20:00:00+02:00', endsAt: '2099-01-22T00:00:00+02:00' });
        assert.ok(!midnight.available, 'a midnight remainder needs an explicit date offset');
        const newNightClaim = await createCrossDate(await service.preview('event_genix', actor, crossDate));
        const nightClient = await db.connect();
        try {
            await nightClient.query('BEGIN');
            const attendance = { staffId: staff.id, recordDate: nightInput.workDate, performedBy: actor.username };
            await recordAttendanceClockIn(nightClient, { ...attendance, now: '2099-01-21T21:00:00Z' });
            await recordAttendanceClockOut(nightClient, { ...attendance, now: '2099-01-22T00:00:00Z', settlementMode: 'actual_time' });
            const morning = { staffId: original.id, recordDate: '2099-01-22', performedBy: actor.username };
            await recordAttendanceClockIn(nightClient, { ...morning, now: '2099-01-22T00:00:00Z' });
            await recordAttendanceClockOut(nightClient, { ...morning, now: '2099-01-22T02:00:00Z', settlementMode: 'actual_time' });
            await nightClient.query('COMMIT');
        } catch (error) {
            await nightClient.query('ROLLBACK');
            throw error;
        } finally { nightClient.release(); }
        await assert.rejects(cancelCrossDate(newNightClaim.id), { code:'SUBSTITUTION_WORK_STARTED' });
        const nightOptions = await service.completionOptions('event_genix', newNightClaim.id);
        assert.deepEqual(nightOptions.allocations.map(item => item.actualMinutes), [180]);
        const completedNight = await service.mutate('event_genix', actor, 'complete', { ...completion,
            actualMinutes: 180, attendanceId: nightOptions.attendanceId, workEvidence: 'Synthetic overnight attendance',
            baseAllocationIndices: [nightOptions.allocations[0].index], requestKey: randomUUID() }, newNightClaim.id);
        assert.equal(completedNight.completion.amountMinor, 67500);
        const morningRecord = (await db.query(`SELECT total_worked_minutes FROM hr_time_records
            WHERE staff_id=$1 AND record_date='2099-01-22'`, [original.id])).rows[0];
        assert.equal(Number(morningRecord.total_worked_minutes), 120);
        const morningPayroll = await require('../../services/payroll').getPayrollRangePreview({
            month: '2099-01', from: '2099-01-22', to: '2099-01-22', staffId: original.id
        }, db);
        assert.equal(morningPayroll.staff[0].netAmount, 300);
        const procurement=(await db.query("INSERT INTO procurement_lists(title,assigned_to) VALUES('Synthetic shopping work',$1) RETURNING id",[original.id])).rows[0];
        const options=await authRequest('GET',`/api/staff-substitutions/sources?sourceType=procurement&originalStaffId=${original.id}&workDate=2099-01-15`);
        assert.equal(options.status,200,JSON.stringify(options.data));
        assert.ok(options.data.data.some(item=>item.id===String(procurement.id)));
        const officeInput={...input,sourceType:'procurement',sourceId:String(procurement.id),originalStaffId:original.id,originalTreatment:'retain',workDate:'2099-01-15'};
        const previewResponse=await authRequest('POST','/api/staff-substitutions/preview',{input:officeInput});
        assert.equal(previewResponse.status,200,JSON.stringify(previewResponse.data));
        assert.deepEqual(previewResponse.data.data.blockers,[]);
        const saved=await authRequest('POST','/api/staff-substitutions',{input:officeInput,previewFingerprint:previewResponse.data.data.fingerprint,effectsAcknowledged:true,requestKey:randomUUID()});
        assert.equal(saved.status,200,JSON.stringify(saved.data));
        assert.equal((await db.query('SELECT assigned_to FROM procurement_lists WHERE id=$1',[procurement.id])).rows[0].assigned_to,staff.id);
        const procDetailPath = `/api/procurement/${procurement.id}`;
        const procDetail = await authRequest('GET',procDetailPath);
        assert.equal(procDetail.status,200,JSON.stringify(procDetail.data));
        const procurementAgreement = {id:String(saved.data.data.id),state:'active'};
        assert.deepEqual(procDetail.data.substitution,procurementAgreement);
        const procLists = await authRequest('GET','/api/procurement');
        assert.equal(procLists.status,200,JSON.stringify(procLists.data));
        assert.deepEqual(procLists.data.lists.find(item=>item.id===procurement.id)?.substitution,procurementAgreement);
        const cancelled=await authRequest('POST',`/api/staff-substitutions/${saved.data.data.id}/cancel`,{expectedVersion:1,reason:'Synthetic restore',requestKey:randomUUID()});
        assert.equal(cancelled.status,200,JSON.stringify(cancelled.data));
        assert.equal((await db.query('SELECT assigned_to FROM procurement_lists WHERE id=$1',[procurement.id])).rows[0].assigned_to,original.id);
        const restoredProcDetail = await authRequest('GET',procDetailPath);
        assert.equal(restoredProcDetail.status,200,JSON.stringify(restoredProcDetail.data));
        assert.equal(restoredProcDetail.data.substitution,null);
        const users=[];
        for(const person of [original,staff]) {
            const user=(await db.query(`INSERT INTO users(username,password_hash,name,role,is_active) VALUES($1,'synthetic-no-login','Synthetic linked manager','manager',true) RETURNING id`,[`sub_${randomUUID()}`])).rows[0];
            await db.query("INSERT INTO employee_profiles(user_id,staff_id,full_name,is_active) VALUES($1,$2,'Synthetic staff link',true)",[user.id,person.id]);
            users.push(user);
        }
        const task=(await db.query(`INSERT INTO tasks(title,status,priority,owner_user_id,business_context,created_by,visibility)
            VALUES('Synthetic bounded task','todo','normal',$1,'event_genix',$2,'team') RETURNING id`,[users[0].id,actor.username])).rows[0];
        const lead=(await db.query("INSERT INTO leads(client_name,assigned_to,business_context) VALUES('Synthetic lead',$1,'event_genix') RETURNING id",[users[0].id])).rows[0];
        const leadWorkspacePath = `/api/leads/${lead.id}/workspace`;
        const loadLeadWorkspace = async () => {
            const response = await authRequest('GET', leadWorkspacePath);
            assert.equal(response.status, 200, JSON.stringify(response.data));
            return response.data.workspace.lead;
        };
        // The dashboard personal_tasker widget is retired (dashboard D-05): it answers without task rows,
        // so substitution visibility is proven on the task board, cabinet and detail below.
        const assertDashboardTaskerRetired = async () => {
            const result = await authRequest('GET', '/api/dashboard/widgets/personal_tasker');
            assert.equal(result.status, 200, JSON.stringify(result.data));
            assert.equal(result.data.data.retired, true);
        };
        // Canonical task detail carries the substitution projection the retired dashboard tasker used to show.
        const visibleTaskDetail = async taskId => {
            const response = await authRequest('GET', `/api/tasks/${taskId}`);
            assert.equal(response.status, 200, JSON.stringify(response.data));
            return response.data;
        };
        const taskListPath = `/api/tasks?pagination=1&view=board&search=${task.id}`;
        const loadBoardTask = async () => {
            const result = await authRequest('GET', taskListPath);
            assert.equal(result.status, 200, JSON.stringify(result.data));
            return result.data.tasks.find(item => item.id === task.id);
        };
        const loadCabinetTask = async (user, business = 'event_genix') => {
            const { buildTaskCabinetProjection } = require('../../services/taskCabinetProjection');
            const projection = await buildTaskCabinetProjection({ pool: db, user: { ...user, role: 'manager' },
                businessScope: { mode: 'single', activeContext: business, selectedContexts: [business] },
                includeLegacyMetadata: false });
            return projection.all.find(item => item.id === task.id);
        };
        for(const [sourceType,sourceId,table,field] of [['task',task.id,'tasks','owner_user_id'],['lead',lead.id,'leads','assigned_to']]) {
            const assignment={...officeInput,sourceType,sourceId:String(sourceId),workDate:'2099-01-16'};
            const quoted=await service.preview('event_genix',actor,assignment);
            assert.deepEqual(quoted.blockers,[],sourceType);
            const savedRow=await service.mutate('event_genix',actor,'create',{input:assignment,previewFingerprint:quoted.fingerprint,effectsAcknowledged:true,requestKey:randomUUID()});
            assert.equal((await db.query(`SELECT ${field} AS owner FROM ${table} WHERE id=$1`,[sourceId])).rows[0].owner,users[1].id);
            if (sourceType === 'task') {
                await assertDashboardTaskerRetired();
                const expected = { id:String(savedRow.id), state:'active' };
                assert.deepEqual((await loadBoardTask())?.substitution, expected);
                assert.deepEqual((await loadCabinetTask(users[1]))?.substitution, expected);
                assert.equal(await loadCabinetTask(users[1], 'dar'), undefined);
                const otherBoard = await authRequest('GET', `${taskListPath}&businessContext=dar`);
                const taskVisibleInDar = otherBoard.status === 200 && otherBoard.data.tasks.some(item => item.id === task.id);
                assert.ok([200,403,404].includes(otherBoard.status) && !taskVisibleInDar, JSON.stringify(otherBoard.data));
                const detail = await authRequest('GET', `/api/tasks/${task.id}`);
                assert.equal(detail.status,200,JSON.stringify(detail.data));
                assert.deepEqual(detail.data.substitution, expected);
                const otherBusiness = await authRequest('GET', `/api/tasks/${task.id}?businessContext=dar`);
                assert.ok([403,404].includes(otherBusiness.status), JSON.stringify(otherBusiness.data));
            } else {
                const visibleLead = await loadLeadWorkspace();
                assert.equal(visibleLead.assignedTo, users[1].id);
                assert.deepEqual(visibleLead.substitution, { id: String(savedRow.id), state: 'active' });
                const otherBusiness = await authRequest('GET', `${leadWorkspacePath}?businessContext=dar`);
                assert.ok([403,404].includes(otherBusiness.status), JSON.stringify(otherBusiness.data));
            }
            await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,reason:'Synthetic restore',requestKey:randomUUID()},savedRow.id);
            assert.equal((await db.query(`SELECT ${field} AS owner FROM ${table} WHERE id=$1`,[sourceId])).rows[0].owner,users[0].id);
            if (sourceType === 'task') {
                assert.equal((await loadBoardTask())?.substitution, null);
                assert.equal((await loadCabinetTask(users[0]))?.substitution, null);
                const detail = await authRequest('GET', `/api/tasks/${task.id}`);
                assert.equal(detail.status,200,JSON.stringify(detail.data));
                assert.equal(detail.data.substitution,null);
            } else {
                const restoredLead = await loadLeadWorkspace();
                assert.equal(restoredLead.assignedTo, users[0].id);
                assert.equal(restoredLead.substitution, null);
            }
        }
        const onboarded = (await db.query("INSERT INTO staff(name,department,position) VALUES('Synthetic trainee','admin','QA') RETURNING id")).rows[0];
        const mentorScope = (await db.query(`INSERT INTO onboarding_progress(staff_id,responsible_user_id,status)
            VALUES($1,$2,'in_progress') RETURNING id`, [onboarded.id,users[0].id])).rows[0];
        const mentorInput = { ...officeInput, sourceType:'onboarding', sourceId:String(mentorScope.id), workDate:'2099-01-26' };
        const picker = await authRequest('GET', `/api/staff-substitutions/sources?sourceType=onboarding&workDate=2099-01-26&originalStaffId=${original.id}`);
        assert.equal(picker.status, 200, JSON.stringify(picker.data));
        assert.ok(picker.data.data.some(row => row.id === mentorInput.sourceId));
        const mentorQuote = await service.preview('event_genix', actor, mentorInput);
        assert.deepEqual(mentorQuote.blockers, []);
        const saveMentor = quote => service.mutate('event_genix', actor, 'create', { input:mentorInput, requestKey:randomUUID(),
            previewFingerprint:quote.fingerprint, effectsAcknowledged:true });
        const mentorClaim = await saveMentor(mentorQuote);
        const assertMentorProjection = async expected => {
            for (const suffix of ['onboarding-assignment', 'onboarding-processes']) {
                const response = await authRequest('GET', `/api/hr/staff/${onboarded.id}/${suffix}`);
                assert.equal(response.status, 200, JSON.stringify(response.data));
                const process = suffix === 'onboarding-assignment' ? response.data.data : response.data.data.general;
                assert.equal(process.id, mentorScope.id);
                assert.deepEqual(process.substitution, expected);
            }
        };
        await assertMentorProjection({ id: String(mentorClaim.id), state: 'active' });
        const taskOwners = async () => (await db.query(`SELECT id,owner_user_id FROM tasks WHERE source_type='onboarding'
            AND split_part(source_id,':',1)=$1 ORDER BY id`, [mentorInput.sourceId])).rows;
        const synced = await taskOwners();
        assert.ok(synced.length > 0 && synced.every(item => item.owner_user_id === users[1].id));
        const visibleMentorTask = await visibleTaskDetail(synced[0].id);
        assert.deepEqual(visibleMentorTask?.substitution, { id:String(mentorClaim.id), state:'active' });
        await assert.rejects(service.preview('event_genix', actor, { ...mentorInput, sourceType:'task', sourceId:String(synced[0].id),
            staffId:original.id, originalStaffId:staff.id }), { code:'SUBSTITUTION_USE_ONBOARDING_SOURCE' });
        await assert.rejects(db.query('UPDATE onboarding_progress SET responsible_user_id=$2 WHERE id=$1',
            [mentorScope.id,users[0].id]), { constraint:'staff_substitution_onboarding_active_guard' });
        await service.mutate('event_genix',actor,'cancel',{ expectedVersion:1, reason:'Synthetic mentor restoration', requestKey:randomUUID() },mentorClaim.id);
        assert.ok((await taskOwners()).every(item => item.owner_user_id === users[0].id));
        assert.equal((await db.query('SELECT responsible_user_id FROM onboarding_progress WHERE id=$1',[mentorScope.id])).rows[0].responsible_user_id, users[0].id);
        await assertMentorProjection(null);
        const payableMentor = await saveMentor(await service.preview('event_genix',actor,mentorInput));
        const finishMentor = { expectedVersion:1, reason:'Synthetic mentoring done', requestKey:randomUUID(),
            workEvidence:'Synthetic mentoring checklist reviewed', workConfirmed:true };
        const mentorCompletion = await service.mutate('event_genix',actor,'complete',finishMentor,payableMentor.id);
        assert.equal(mentorCompletion.completion.amountMinor, 75037);
        await assertMentorProjection({ id: String(payableMentor.id), state: 'completed' });
        assert.deepEqual((await service.mutate('event_genix',actor,'complete',finishMentor,payableMentor.id)).completion, mentorCompletion.completion);
        const caseUsernames = (await db.query('SELECT username FROM users WHERE id=ANY($1::int[]) ORDER BY id',
            [users.map(user => user.id)])).rows.map(user => user.username);
        const conversation = (await db.query(`INSERT INTO conversations(channel,external_id,status,assigned_to,business_context)
            VALUES('telegram',$1,'open',$2,'event_genix') RETURNING id`, [randomUUID(), caseUsernames[0]])).rows[0];
        const caseInput = { ...officeInput, sourceType:'inbox', sourceId:String(conversation.id), workDate:'2099-01-27' };
        const inboxPath = `/api/staff-substitutions/sources?sourceType=inbox&workDate=2099-01-27&originalStaffId=${original.id}`;
        const cases = await authRequest('GET',inboxPath);
        assert.equal(cases.status, 200, JSON.stringify(cases.data));
        assert.ok(cases.data.data.some(row => row.id === caseInput.sourceId));
        const caseQuote = await service.preview('event_genix',actor,caseInput);
        assert.deepEqual(caseQuote.blockers, []);
        const caseClaim = await service.mutate('event_genix',actor,'create',{ input:caseInput, requestKey:randomUUID(),
            effectsAcknowledged:true, previewFingerprint:caseQuote.fingerprint });
        const assignee = async () => (await db.query('SELECT assigned_to FROM conversations WHERE id=$1',[conversation.id])).rows[0].assigned_to;
        const omniContext = async () => {
            const response = await authRequest('GET', `/api/omni/conversations/${conversation.id}/context`);
            assert.equal(response.status,200,JSON.stringify(response.data));
            return response.data.data.conversation;
        };
        assert.equal(await assignee(),caseUsernames[1]);
        assert.deepEqual((await omniContext()).ownerSubstitution,{id:String(caseClaim.id),state:'active'});
        const inboxList = await authRequest('GET','/api/omni/conversations?limit=100');
        assert.equal(inboxList.status,200,JSON.stringify(inboxList.data));
        assert.deepEqual(inboxList.data.data.conversations.find(item=>item.id===conversation.id)?.ownerSubstitution,
            {id:String(caseClaim.id),state:'active'});
        const blockedCaseEdit = await authRequest('PATCH',`/api/omni/conversations/${conversation.id}`,{ assigned_to:caseUsernames[0] });
        assert.equal(blockedCaseEdit.status,409,JSON.stringify(blockedCaseEdit.data));
        assert.equal(await assignee(),caseUsernames[1]);
        await service.mutate('event_genix',actor,'cancel',{ expectedVersion:1, reason:'Synthetic inbox restoration',
            requestKey:randomUUID() },caseClaim.id);
        assert.equal(await assignee(),caseUsernames[0]);
        assert.equal((await omniContext()).ownerSubstitution,null);
        const freshCase = await service.preview('event_genix',actor,caseInput);
        const payableCase = await service.mutate('event_genix',actor,'create',{ input:caseInput, requestKey:randomUUID(),
            effectsAcknowledged:true, previewFingerprint:freshCase.fingerprint });
        const caseCompletion = await service.mutate('event_genix',actor,'complete',{ expectedVersion:1, reason:'Synthetic case completed',
            workConfirmed:true, workEvidence:'Synthetic case triage checked', requestKey:randomUUID() },payableCase.id);
        assert.equal(caseCompletion.completion.amountMinor,75037);
        assert.deepEqual((await omniContext()).ownerSubstitution,{id:String(payableCase.id),state:'completed'});
        const caseEarnings = (await require('../../services/payroll').getPayrollRangePreview(
            { month:'2099-01', from:caseInput.workDate, to:caseInput.workDate, staffId:staff.id },db)).staff[0];
        assert.deepEqual(caseEarnings.lines.filter(line => line.lineType === 'staff_substitution').map(line => line.amount),[750.37]);
        assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM conversation_messages WHERE conversation_id=$1',
            [conversation.id])).rows[0].count,0);
        const msg = (await db.query(`INSERT INTO conversation_messages(conversation_id,direction,content)
            VALUES($1,'outbound','Synthetic expectation') RETURNING id`,[conversation.id])).rows[0];
        await db.query(`UPDATE conversations SET reply_expected=true,awaiting_reply_since=NOW(),reply_expected_message_id=$2,
            reply_owner=$3,reply_owner_user_id=$4 WHERE id=$1`,[conversation.id,msg.id,caseUsernames[0],users[0].id]);
        const escalation = (await db.query(`INSERT INTO tasks(title,status,priority,owner_user_id,business_context,created_by,visibility,source_type,source_id)
            VALUES('Synthetic escalation','todo','normal',$1,'event_genix',$2,'team','conversation_reply',$3) RETURNING id`,
        [users[0].id,actor.username,String(msg.id)])).rows[0];
        const replyInput = { ...officeInput, sourceType:'inbox_reply',sourceId:String(msg.id),workDate:'2099-01-28' };
        const replyPicker = await authRequest('GET',`/api/staff-substitutions/sources?sourceType=inbox_reply&workDate=2099-01-28&originalStaffId=${original.id}`);
        assert.equal(replyPicker.status,200,JSON.stringify(replyPicker.data));
        assert.ok(replyPicker.data.data.some(item=>item.id===replyInput.sourceId));
        const saveReply = async input => service.mutate('event_genix',actor,'create',{input,requestKey:randomUUID(),
            effectsAcknowledged:true,previewFingerprint:(await service.preview('event_genix',actor,input)).fingerprint});
        const replyClaim = await saveReply(replyInput);
        const omniMessage = async messageId => {
            const response = await authRequest('GET', `/api/omni/conversations/${conversation.id}/messages?latest=true`);
            assert.equal(response.status,200,JSON.stringify(response.data));
            return response.data.data.messages.find(item=>item.id===messageId);
        };
        assert.deepEqual((await omniMessage(msg.id))?.replySubstitution,{id:String(replyClaim.id),state:'active'});
        const owners = async () => (await db.query(`SELECT c.reply_owner_user_id,t.owner_user_id,c.assigned_to, c.reply_expected_message_id
            FROM conversations c CROSS JOIN tasks t WHERE c.id=$1 AND t.id=$2`,[conversation.id,escalation.id])).rows[0];
        assert.deepEqual(await owners(),{reply_owner_user_id:users[1].id,owner_user_id:users[1].id,
            assigned_to:caseUsernames[1],reply_expected_message_id:msg.id});
        await assert.rejects(db.query('UPDATE tasks SET owner_user_id=$2 WHERE id=$1',[escalation.id,users[0].id]),
            {constraint:'staff_substitution_reply_active_guard'});
        const blockedReplyEdit = await authRequest('PATCH',`/api/work-queue/replies/${conversation.id}/owner`,{ownerUserId:users[0].id});
        assert.equal(blockedReplyEdit.status,409,JSON.stringify(blockedReplyEdit.data));
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,requestKey:randomUUID(),reason:'Synthetic reply undo'},replyClaim.id);
        assert.equal((await owners()).owner_user_id,users[0].id);
        assert.equal((await owners()).reply_owner_user_id,users[0].id);
        assert.equal((await omniMessage(msg.id))?.replySubstitution,null);
        const payableReply = await saveReply(replyInput);
        await db.query(`UPDATE conversations SET reply_expected=false,reply_expected_message_id=NULL,
            reply_owner_user_id=NULL,reply_owner=NULL WHERE id=$1`,[conversation.id]);
        await db.query("UPDATE tasks SET status='cancelled' WHERE id=$1",[escalation.id]);
        const finishedReply = await service.mutate('event_genix',actor,'complete',{expectedVersion:1,requestKey:randomUUID(),
            reason:'Synthetic response received',workConfirmed:true,workEvidence:'Synthetic message handled'},payableReply.id);
        assert.equal(finishedReply.completion.amountMinor,75037);
        assert.deepEqual((await omniMessage(msg.id))?.replySubstitution,{id:String(payableReply.id),state:'completed'});
        assert.equal((await db.query("SELECT count(*)::int AS count FROM reply_action_history WHERE conversation_id=$1 AND meta_json->>'substitutionId'=$2",
            [conversation.id,payableReply.id])).rows[0].count,1);
        const nextMsg = (await db.query(`INSERT INTO conversation_messages(conversation_id,direction,content)
            VALUES($1,'outbound','Synthetic next expectation') RETURNING id`,[conversation.id])).rows[0];
        await db.query(`UPDATE conversations SET reply_expected=true,awaiting_reply_since=NOW(),reply_expected_message_id=$2,
            reply_owner=$3,reply_owner_user_id=$4 WHERE id=$1`,[conversation.id,nextMsg.id,caseUsernames[0],users[0].id]);
        await db.query(`INSERT INTO tasks(title,status,priority,owner_user_id,business_context,created_by,visibility,source_type,source_id)
            VALUES('Synthetic next escalation','todo','normal',$1,'event_genix',$2,'team','conversation_reply',$3)`,
        [users[0].id,actor.username,String(nextMsg.id)]);
        const nextReply = await saveReply({ ...replyInput,sourceId:String(nextMsg.id) });
        assert.notEqual(nextReply.id,payableReply.id);
        assert.equal((await owners()).reply_expected_message_id,nextMsg.id);
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,requestKey:randomUUID(),reason:'Synthetic next reply undo'},nextReply.id);
        const { createOrReuseReplyEscalationTask, findActiveReplyExpectationByConversation } = require('../../services/replyEscalation');
        const { saveInboundMessage, clearReplyExpectation } = require('../../services/omni-hub');
        const pendingMessage = async (content) => {
            const pending = (await db.query(`INSERT INTO conversation_messages(conversation_id,direction,content)
                VALUES($1,'outbound',$2) RETURNING id`, [conversation.id, content])).rows[0];
            await db.query(`UPDATE conversations SET reply_expected=true,awaiting_reply_since=NOW(),
                reply_expected_message_id=$2,reply_owner=$3,reply_owner_user_id=$4,
                reply_sla_at=NOW()+INTERVAL '30 minutes' WHERE id=$1`,
            [conversation.id,pending.id,caseUsernames[0],users[0].id]);
            return { ...replyInput, sourceId:String(pending.id) };
        };
        const pending = await pendingMessage('Synthetic pending escalation');
        const pendingPicker = await authRequest('GET',`/api/staff-substitutions/sources?sourceType=inbox_reply&workDate=2099-01-28&originalStaffId=${original.id}`);
        assert.equal(pendingPicker.status,200,JSON.stringify(pendingPicker.data));
        assert.ok(pendingPicker.data.data.some(item=>item.id===pending.sourceId));
        const beforeHandoff = await findActiveReplyExpectationByConversation(conversation.id,{pool:db});
        const pendingClaim = await saveReply(pending);
        assert.equal((await owners()).reply_owner_user_id,users[1].id);
        const newEscalation = await createOrReuseReplyEscalationTask(beforeHandoff,{
            pool:db,now:'2099-01-28T12:00:00.000Z',today:'2099-01-28',skipHermesOutbox:true
        });
        assert.equal(newEscalation.created,true, newEscalation.reason);
        assert.equal(newEscalation.task.owner_user_id,users[1].id);
        assert.match(newEscalation.task.description,new RegExp(`Reply owner user id: ${users[1].id}$`));
        const visibleEscalation = await visibleTaskDetail(newEscalation.task.id);
        assert.deepEqual(visibleEscalation?.substitution, { id:String(pendingClaim.id), state:'active' });
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,requestKey:randomUUID(),
            reason:'Synthetic pending reply undo'},pendingClaim.id);
        assert.equal((await db.query('SELECT owner_user_id FROM tasks WHERE id=$1',[newEscalation.task.id])).rows[0].owner_user_id,users[0].id);
        const restoredEscalation = await visibleTaskDetail(newEscalation.task.id);
        assert.ok(restoredEscalation);
        assert.equal(restoredEscalation.substitution, null);
        assert.equal((await owners()).reply_owner_user_id,users[0].id);

        const cleared = await pendingMessage('Synthetic manual clear before escalation');
        const clearedClaim = await saveReply(cleared);
        await clearReplyExpectation(conversation.id);
        const answered = await pendingMessage('Synthetic response before escalation');
        const answeredClaim = await saveReply(answered);
        const beforeAnswer = await findActiveReplyExpectationByConversation(conversation.id,{pool:db});
        await saveInboundMessage(conversation.id,{channel:'telegram',content:'Synthetic inbound response',externalMessageId:randomUUID()});
        const replyConfirmation = {expectedVersion:1,requestKey:randomUUID(),reason:'Synthetic response received',
            workConfirmed:true,workEvidence:'Synthetic message handled'};
        await assert.rejects(service.mutate('event_genix',actor,'complete',replyConfirmation,clearedClaim.id),
            {code:'SUBSTITUTION_SOURCE_STALE'});
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,requestKey:randomUUID(),
            reason:'Synthetic manual clear ended work'},clearedClaim.id);
        const answeredResult = await service.mutate('event_genix',actor,'complete',replyConfirmation,answeredClaim.id);
        assert.equal(answeredResult.completion.amountMinor,75037);
        assert.deepEqual((await service.mutate('event_genix',actor,'complete',replyConfirmation,answeredClaim.id)).completion,answeredResult.completion);
        const staleEscalation = await createOrReuseReplyEscalationTask(beforeAnswer,{
            pool:db,now:'2099-01-28T12:00:00.000Z',today:'2099-01-28',skipHermesOutbox:true
        });
        assert.equal(staleEscalation.skipped,true);
        assert.equal(staleEscalation.task,null);
        const chatBookingId = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,room,room_resource_id,business_context)
            VALUES($1,'2099-01-29','10:00',60,'banquet-service','confirmed','На виніс','room-takeaway','event_genix')`,[chatBookingId]);
        const channel = (await db.query(`INSERT INTO chat_channels(slug,name,linked_booking_id)
            VALUES($1,'Synthetic Park channel',$2) RETURNING id`,[`sub-${randomUUID()}`,chatBookingId])).rows[0];
        await db.query('INSERT INTO chat_channel_members(channel_id,user_id) VALUES($1,$2),($1,$3)',[channel.id,actor.id,users[0].id]);
        const directChat = (await db.query(`INSERT INTO chat_tasks(channel_id,assigned_to,assigned_by,title)
            VALUES($1,$2,$3,'Synthetic chat task') RETURNING id`,[channel.id,users[0].id,actor.id])).rows[0];
        const chatInput={ ...officeInput, sourceType:'chat_task',sourceId:String(directChat.id),workDate:'2099-01-29' };
        const message = (await db.query(`INSERT INTO chat_messages(channel_id,user_id,seq,content)
            VALUES($1,$2,1,'Synthetic task source message') RETURNING id`, [channel.id,actor.id])).rows[0];
        const unscopedChannel = (await db.query(`INSERT INTO chat_channels(slug,name)
            VALUES($1,'Synthetic channel without booking') RETURNING id`, [`sub-${randomUUID()}`])).rows[0];
        await db.query(`INSERT INTO chat_channel_members(channel_id,user_id) VALUES($1,$2),($1,$3)`,
            [unscopedChannel.id,actor.id,users[0].id]);
        const unsupportedTasks = (await db.query(`INSERT INTO chat_tasks(channel_id,message_id,assigned_to,assigned_by,title)
            VALUES($1,$2,$4,$5,'Synthetic message task'),($3,NULL,$4,$5,'Synthetic unscoped task') RETURNING id`,
            [channel.id,message.id,unscopedChannel.id,users[0].id,actor.id])).rows;
        const chatPicker = await authRequest('GET', `/api/staff-substitutions/sources?sourceType=chat_task&workDate=2099-01-29&originalStaffId=${original.id}`);
        assert.equal(chatPicker.status, 200, JSON.stringify(chatPicker.data));
        assert.deepEqual(chatPicker.data.data.map(item => item.id), [chatInput.sourceId]);
        for (const task of unsupportedTasks) {
            await assert.rejects(service.preview('event_genix', actor, { ...chatInput, sourceId: String(task.id) }),
                { code: 'SUBSTITUTION_SOURCE_NOT_FOUND' });
        }
        assert.ok((await service.preview('event_genix',actor,chatInput)).blockers.some(item=>item.code==='SUBSTITUTION_CHAT_MEMBER_REQUIRED'));
        await db.query('INSERT INTO chat_channel_members(channel_id,user_id) VALUES($1,$2)',[channel.id,users[1].id]);
        const chatClaim=await saveReply(chatInput);
        const channelSubstitutions = `/api/chat/channels/${channel.id}/substitutions`;
        const legacyChatRead = await authRequest('GET', channelSubstitutions);
        assert.equal(legacyChatRead.status, 403, 'legacy account cannot read the Park Chat namespace');
        parkFixture = await createParkWorkFixture([]);
        try {
            assert.equal(parkFixture.root.id, actor.id, 'the HTTP operator is the registered Park member');
            await db.query(`UPDATE businesses SET modules=modules || '["notes","leads","omni"]'::jsonb WHERE id=$1`, [parkFixture.park.id]);
        } finally { await parkFixture.db.end(); }
        const activeChatRead = await authRequest('GET', channelSubstitutions);
        assert.equal(activeChatRead.status,200,JSON.stringify(activeChatRead.data));
        assert.deepEqual(activeChatRead.data, [{kind:'chat_task', itemId:directChat.id,
            title:'Synthetic chat task', taskId:null, id:String(chatClaim.id), state:'active'}]);
        const { listChannelSubstitutions } = require('../../services/staffSubstitutionChannelReadModel');
        assert.deepEqual(await listChannelSubstitutions(db, {...actor,id:users[0].id}, channel.id), []);
        assert.deepEqual(await listChannelSubstitutions(db, actor, unscopedChannel.id), []);
        await db.query('UPDATE chat_channels SET is_archived=true WHERE id=$1', [channel.id]);
        assert.deepEqual(await listChannelSubstitutions(db, actor, channel.id), []);
        await db.query('UPDATE chat_channels SET is_archived=false WHERE id=$1', [channel.id]);
        const chatOwner=async()=> (await db.query('SELECT assigned_to FROM chat_tasks WHERE id=$1',[directChat.id])).rows[0].assigned_to;
        assert.equal(await chatOwner(),users[1].id);
        await assert.rejects(db.query('UPDATE chat_tasks SET assigned_to=$2 WHERE id=$1',[directChat.id,users[0].id]),
            {constraint:'staff_substitution_chat_task_active_guard'});
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,requestKey:randomUUID(),reason:'Synthetic chat undo'},chatClaim.id);
        assert.equal(await chatOwner(),users[0].id);
        const payableChat = await saveReply(chatInput);
        await db.query("UPDATE chat_tasks SET status='done' WHERE id=$1",[directChat.id]);
        const finishedChat = await service.mutate('event_genix',actor,'complete',{expectedVersion:1,requestKey:randomUUID(),
            reason:'Synthetic channel task completed',workConfirmed:true,workEvidence:'Synthetic work checked'},payableChat.id);
        assert.equal(finishedChat.completion.amountMinor,75037);
        const meeting = (await db.query(`INSERT INTO meeting_notes(title,meeting_date,created_by,channel_id)
            VALUES('Synthetic Park meeting','2099-01-30',$1,$2) RETURNING id`,[actor.id,channel.id])).rows[0];
        const action = (await db.query(`INSERT INTO meeting_action_items(meeting_id,description,assigned_to,due_date)
            VALUES($1,'Synthetic meeting action',$2,'2099-01-30') RETURNING id`,[meeting.id,users[0].id])).rows[0];
        const unscopedMeeting = (await db.query(`INSERT INTO meeting_notes(title,meeting_date,created_by)
            VALUES('Synthetic unscoped meeting','2099-01-30',$1) RETURNING id`,[actor.id])).rows[0];
        const unscopedAction = (await db.query(`INSERT INTO meeting_action_items(meeting_id,description,assigned_to)
            VALUES($1,'Synthetic unscoped action',$2) RETURNING id`,[unscopedMeeting.id,users[0].id])).rows[0];
        const meetingInput={...officeInput,sourceType:'meeting_action',sourceId:String(action.id),workDate:'2099-01-30'};
        const listMeeting=await authRequest('GET',`/api/staff-substitutions/sources?sourceType=meeting_action&workDate=2099-01-30&originalStaffId=${original.id}`);
        assert.equal(listMeeting.status,200,JSON.stringify(listMeeting.data));
        assert.deepEqual(listMeeting.data.data.map(item=>item.id),[meetingInput.sourceId]);
        await assert.rejects(service.preview('event_genix', actor, { ...meetingInput, sourceId: String(unscopedAction.id) }),
            { code: 'SUBSTITUTION_SOURCE_NOT_FOUND' });
        await assert.rejects(service.preview('event_genix',{...actor,id:users[0].id},meetingInput),
            {code:'SUBSTITUTION_SOURCE_NOT_FOUND'});
        const meetingClaim=await saveReply(meetingInput);
        assert.deepEqual((await authRequest('GET', channelSubstitutions)).data.map(({kind,id,state}) => [kind,id,state]), [
            ['meeting_action',String(meetingClaim.id),'active'], ['chat_task',String(payableChat.id),'completed']
        ]);
        assert.deepEqual((await listChannelSubstitutions(db, {...actor,id:users[1].id}, channel.id)).map(row => row.kind),
            ['chat_task']);
        const readAction=async()=> (await db.query('SELECT assigned_to,status,task_id FROM meeting_action_items WHERE id=$1',[action.id])).rows[0];
        assert.equal((await readAction()).assigned_to,users[1].id);
        const createTasksUrl=`/api/notes/meeting/${meeting.id}/create-tasks`;
        const blockedConversion=await authRequest('POST',createTasksUrl,{});
        assert.equal(blockedConversion.status,409,JSON.stringify(blockedConversion.data));
        assert.deepEqual((await db.query("SELECT id FROM tasks WHERE source_type='meeting_action' AND source_id=$1",[String(action.id)])).rows,[]);
        await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,requestKey:randomUUID(),reason:'Synthetic meeting undo'},meetingClaim.id);
        assert.equal((await readAction()).assigned_to,users[0].id);
        const payableMeeting=await saveReply(meetingInput);
        const completedMeeting=await service.mutate('event_genix',actor,'complete',{expectedVersion:1,requestKey:randomUUID(),
            reason:'Synthetic meeting action completed',workConfirmed:true,workEvidence:'Synthetic action checked'},payableMeeting.id);
        assert.equal(completedMeeting.completion.amountMinor,75037);
        assert.deepEqual(await readAction(),{assigned_to:users[1].id,status:'done',task_id:null});
        const afterCompletion=await authRequest('POST',createTasksUrl,{});
        assert.equal(afterCompletion.status,200,JSON.stringify(afterCompletion.data));
        assert.equal(afterCompletion.data.created,0);

        const raceMeeting = (await db.query(`INSERT INTO meeting_notes(title,meeting_date,created_by,channel_id)
            VALUES('Synthetic concurrent meeting','2099-01-31',$1,$2) RETURNING id`,[actor.id,channel.id])).rows[0];
        const raceAction = (await db.query(`INSERT INTO meeting_action_items(meeting_id,description,assigned_to)
            VALUES($1,'Synthetic concurrent action',$2) RETURNING id`,[raceMeeting.id,users[0].id])).rows[0];
        const raceInput={...meetingInput,sourceId:String(raceAction.id),workDate:'2099-01-31'};
        const meetingOffer=await service.preview('event_genix',actor,raceInput);
        assert.equal(meetingOffer.available,true,JSON.stringify(meetingOffer.blockers));
        const conversionAndClaim=await Promise.allSettled([
            service.mutate('event_genix',actor,'create',{input:raceInput,requestKey:randomUUID(),
                effectsAcknowledged:true,previewFingerprint:meetingOffer.fingerprint}),
            authRequest('POST',`/api/notes/meeting/${raceMeeting.id}/create-tasks`,{})
        ]);
        assert.equal(conversionAndClaim[1].status,'fulfilled');
        if (conversionAndClaim[0].status==='fulfilled') {
            assert.equal(conversionAndClaim[1].value.status,409);
        } else {
            assert.equal(conversionAndClaim[1].value.status,200);
            assert.equal(conversionAndClaim[1].value.data.created,1);
            assert.ok(['SUBSTITUTION_PREVIEW_STALE','SUBSTITUTION_MEETING_ALIAS_CLAIMED'].includes(conversionAndClaim[0].reason.code),
                String(conversionAndClaim[0].reason));
        }
        const pendingAction = (await db.query(`INSERT INTO meeting_action_items(meeting_id,description,assigned_to)
            VALUES($1,'Synthetic double conversion',$2) RETURNING id`,[meeting.id,users[0].id])).rows[0];
        const doubledConversion = await Promise.all([authRequest('POST',createTasksUrl,{}),authRequest('POST',createTasksUrl,{})]);
        assert.ok(doubledConversion.every(response=>response.status===200),JSON.stringify(doubledConversion));
        assert.deepEqual(doubledConversion.map(response=>response.data.created).sort(),[0,1]);
        assert.equal((await db.query("SELECT id FROM tasks WHERE source_type='meeting_action' AND source_id=$1",[String(pendingAction.id)])).rowCount,1);
        const convertedTask = (await db.query('SELECT task_id FROM meeting_action_items WHERE id=$1', [pendingAction.id])).rows[0].task_id;
        assert.ok(convertedTask);
        // The canonical task owner can differ from the original meeting action assignee.
        await db.query('UPDATE tasks SET owner_user_id=$2 WHERE id=$1', [convertedTask,users[0].id]);
        const converted = await saveReply({...officeInput,sourceType:'task',sourceId:String(convertedTask),workDate:'2099-01-30'});
        const convertedRead = (await authRequest('GET', channelSubstitutions)).data.find(row => row.id === String(converted.id));
        assert.deepEqual(convertedRead, {kind:'meeting_action',itemId:pendingAction.id,title:'[Synthetic Park meeting] Synthetic double conversion',
            taskId:convertedTask,taskHref:`/profile?tab=myday&open=${convertedTask}&businessContext=event_genix`,
            id:String(converted.id),state:'active'});
        const meetingPayroll = (await require('../../services/payroll').getPayrollRangePreview(
            { month:'2099-01',from:meetingInput.workDate,to:meetingInput.workDate,staffId:staff.id },db)).staff[0];
        assert.deepEqual(meetingPayroll.lines.filter(line=>line.lineType==='staff_substitution').map(line=>line.amount),[750.37]);
        const leadTask = (await db.query(`INSERT INTO tasks(title,status,priority,owner_user_id,business_context,created_by,visibility,
            source_type,source_id,source_entity_type,source_entity_id)
            VALUES('Synthetic lead task','todo','normal',$1,'event_genix',$2,'team','lead',$3,'lead',$3) RETURNING id`,
        [users[0].id,actor.username,String(lead.id)])).rows[0];
        const leadAlias = { ...officeInput, sourceType: 'lead', sourceId: String(lead.id), workDate: '2099-01-24' };
        const taskAlias = { ...leadAlias, sourceType: 'task', sourceId: String(leadTask.id), workDate: '2099-01-25' };
        const quotedLead = await service.preview('event_genix', actor, leadAlias);
        const quotedTask = await service.preview('event_genix', actor, taskAlias);
        const submitAlias = (input, quote) => service.mutate('event_genix', actor, 'create', { input,
            previewFingerprint: quote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        const aliasRace = await Promise.allSettled([submitAlias(leadAlias, quotedLead), submitAlias(taskAlias, quotedTask)]);
        assert.equal(aliasRace.filter(result => result.status === 'fulfilled').length, 1);
        assert.ok(aliasRace.some(result => result.status === 'rejected'
            && ['SUBSTITUTION_PREVIEW_STALE','SUBSTITUTION_LEAD_ALIAS_CLAIMED'].includes(result.reason.code)));
        const wonLead = aliasRace[0].status === 'fulfilled';
        const losingQuote = await service.preview('event_genix', actor, wonLead ? taskAlias : leadAlias);
        assert.ok(losingQuote.blockers.some(item => item.code === 'SUBSTITUTION_LEAD_ALIAS_CLAIMED'));
        const winner = aliasRace[wonLead ? 0 : 1].value;
        assert.deepEqual((await loadLeadWorkspace()).substitution, wonLead ? { id: String(winner.id), state: 'active' } : null);
        const other = wonLead ? taskAlias : leadAlias;
        await assert.rejects(db.query(`INSERT INTO staff_substitutions
            (business_context,staff_id,original_staff_id,work_date,source_type,source_id,slot_key,state,version,input_json,quote_json,source_snapshot,created_by)
            VALUES('event_genix',$1,$2,$3,$4,$5,'primary','active',1,'{}','{}','{}',$6)`,
        [other.staffId,other.originalStaffId,other.workDate,other.sourceType,other.sourceId,actor.username]),
        { constraint: 'staff_substitution_lead_alias_guard' });
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion: 1, reason: 'Synthetic alias release',
            requestKey: randomUUID() }, winner.id);
        assert.deepEqual((await service.preview('event_genix', actor, wonLead ? taskAlias : leadAlias)).blockers, []);

        const animators=[];
        for(let i=0;i<3;i++) {
            const person=(await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
                VALUES($1,'animator','animators','Synthetic animator',true,100,'hour','core',false) RETURNING id`,[`QA Animator ${i}`])).rows[0];
            const day=(await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
                VALUES($1,'2099-01-17','09:00','18:00',0,'animator') RETURNING id`,[person.id])).rows[0];
            await db.query(`INSERT INTO hr_shift_segments(hr_shift_id,profession_key,planned_start,planned_end) VALUES($1,'animator','09:00','18:00')`,[day.id]);
            await db.query(`INSERT INTO staff_schedule(staff_id,date,status,shift_start,shift_end) VALUES($1,'2099-01-17','working','09:00','18:00')`,[person.id]);
            const occurrenceDay=(await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
                VALUES($1,'2099-01-16','09:00','18:00',0,'animator') RETURNING id`,[person.id])).rows[0];
            await db.query(`INSERT INTO hr_shift_segments(hr_shift_id,profession_key,planned_start,planned_end) VALUES($1,'animator','09:00','18:00')`,[occurrenceDay.id]);
            await db.query(`INSERT INTO staff_schedule(staff_id,date,status,shift_start,shift_end) VALUES($1,'2099-01-16','working','09:00','18:00')`,[person.id]);
            animators.push(person.id);
        }
        await require('../../services/staffScheduleMutations').reconcileAnimatorRosterDates(db,['2099-01-16','2099-01-17']);
        const getAfishaEvent = async (id, query = 'includeSubstitutions=true') => {
            const result = await authRequest('GET', `/api/afisha?${query}`);
            assert.equal(result.status, 200, JSON.stringify(result.data));
            const event = result.data.find(item => item.id === id);
            assert.ok(event, `Missing Afisha event ${id}`);
            return event;
        };
        for(const [slotKey,hour] of [['primary',13],['second',14]]) {
            const event=(await db.query(`INSERT INTO afisha(date,time,title,duration,type,line_id,second_line_id)
                VALUES('2099-01-17',$1,'Synthetic substitution event',60,'event',$2,$3) RETURNING id`,
            [`${hour}:00`,String(slotKey==='primary'?animators[0]:animators[2]),String(slotKey==='primary'?animators[2]:animators[0])])).rows[0];
            const assignment={...input,staffId:animators[1],originalStaffId:animators[0],professionKey:'animator',temporaryAdmission:false,
                sourceType:'afisha',sourceId:String(event.id),slotKey,workDate:'2099-01-17',originalTreatment:'retain',
                startsAt:`2099-01-17T${hour}:00:00+02:00`,endsAt:`2099-01-17T${hour+1}:00:00+02:00`,allowConcurrent:true,concurrentReason:'Event inside approved animator shift'};
            const sourceQuery = `/api/staff-substitutions/sources?sourceType=afisha&workDate=2099-01-17&originalStaffId=${animators[0]}`;
            const listed = await authRequest('GET', `${sourceQuery}&slotKey=${slotKey}`);
            const item = listed.data.data.find(row => row.id === String(event.id));
            assert.equal(item?.endTime, `${hour + 1}:00`);
            const otherSlot = await authRequest('GET', `${sourceQuery}&slotKey=${slotKey === 'primary' ? 'second' : 'primary'}`);
            assert.ok(!otherSlot.data.data.some(row => row.id === String(event.id)));
            const quoted=await service.preview('event_genix',actor,assignment);
            assert.deepEqual(quoted.blockers,[],slotKey);
            const savedRow=await service.mutate('event_genix',actor,'create',{input:assignment,previewFingerprint:quoted.fingerprint,effectsAcknowledged:true,requestKey:randomUUID()});
            const field=slotKey==='primary'?'line_id':'second_line_id';
            assert.equal(String((await db.query(`SELECT ${field} AS owner FROM afisha WHERE id=$1`,[event.id])).rows[0].owner),String(animators[1]));
            assert.deepEqual((await getAfishaEvent(event.id)).substitutions, [
                { id: String(savedRow.id), slotKey, state: 'active', animatorName: 'QA Animator 1' }
            ]);
            assert.equal((await getAfishaEvent(event.id, 'type=event')).substitutions, undefined);
            const foreignAfisha = await authRequest('GET', '/api/afisha?type=event&includeSubstitutions=true&businessContext=dar');
            assert.equal(foreignAfisha.status, 403, 'a Park-only member cannot read another business namespace');
            await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,reason:'Synthetic restore',requestKey:randomUUID()},savedRow.id);
            assert.deepEqual((await getAfishaEvent(event.id)).substitutions, []);
            assert.equal(String((await db.query(`SELECT ${field} AS owner FROM afisha WHERE id=$1`,[event.id])).rows[0].owner),String(animators[0]));
        }
        const greeting = (await db.query(`INSERT INTO afisha(date,time,original_time,title,duration,type,line_id)
            VALUES('2099-01-17','16:00','16:00','Synthetic fixed greeting',15,'greeting',$1) RETURNING id`,
        [String(animators[0])])).rows[0];
        await db.query("INSERT INTO afisha_birthday_slots(afisha_id,slot_key,time,mode) VALUES($1,'single','16:00','manual')",[greeting.id]);
        const greetingInput = { ...input, sourceType:'afisha', sourceId:String(greeting.id), slotKey:'single:primary',workDate:'2099-01-17',
            staffId:animators[1], originalStaffId:animators[0], professionKey:'animator', temporaryAdmission:false,
            originalTreatment:'retain', startsAt:'2099-01-17T16:00:00+02:00', endsAt:'2099-01-17T16:15:00+02:00',
            allowConcurrent:true, concurrentReason:'Greeting inside approved shift' };
        const greetingOptions = await authRequest('GET', `/api/staff-substitutions/sources?sourceType=afisha&workDate=2099-01-17&originalStaffId=${animators[0]}`);
        assert.equal(greetingOptions.data.data.find(item => item.id === greetingInput.sourceId)?.endTime, '16:15');
        const greetingQuote = await service.preview('event_genix',actor,greetingInput);
        assert.deepEqual(greetingQuote.blockers, []);
        const greetingClaim = await service.mutate('event_genix',actor,'create',{ input:greetingInput, requestKey:randomUUID(),
            effectsAcknowledged:true, previewFingerprint:greetingQuote.fingerprint });
        assert.equal((await db.query('SELECT line_id FROM afisha WHERE id=$1',[greeting.id])).rows[0].line_id, String(animators[0]));
        await assert.rejects(db.query("UPDATE afisha_birthday_slots SET time='16:30' WHERE afisha_id=$1",[greeting.id]),
            { constraint:'afisha_substitution_schedule_conflict' });
        const rescheduleGreeting = await authRequest('PATCH',`/api/afisha/${greeting.id}/birthday-slots/single`,
            { mode:'manual', time:'16:30', expectedMode:'manual', expectedTime:'16:00' });
        assert.equal(rescheduleGreeting.status,409,JSON.stringify(rescheduleGreeting.data));
        await service.mutate('event_genix',actor,'cancel',{ expectedVersion:1, reason:'Synthetic greeting restoration',
            requestKey:randomUUID() },greetingClaim.id);
        assert.equal((await db.query('SELECT line_id FROM afisha WHERE id=$1',[greeting.id])).rows[0].line_id, String(animators[0]));
        const auto = (await db.query(`INSERT INTO afisha(date,time,original_time,title,duration,type,line_id,second_line_id)
            VALUES('2099-01-16','12:00','12:00','Synthetic two-slot greeting',15,'birthday',$1,$2) RETURNING id`,
        [String(animators[0]),String(animators[2])])).rows[0];
        const slotsUrl = '/api/afisha/2099-01-16';
        const apiEvent = async () => {
            const response = await authRequest('GET',slotsUrl);
            assert.equal(response.status,200,JSON.stringify(response.data));
            return response.data.find(event => event.id===auto.id);
        };
        const list = await authRequest('GET',`/api/staff-substitutions/sources?sourceType=afisha&workDate=2099-01-16&originalStaffId=${animators[0]}`);
        assert.deepEqual(list.data.data.filter(item=>item.sourceId===String(auto.id)).map(item=>item.slotKey),['first:primary','second:primary']);
        const first = (await apiEvent()).birthday_slots[0];
        const autoInput = {...greetingInput,sourceId:String(auto.id),slotKey:'first:primary',workDate:'2099-01-16',
            startsAt:`2099-01-16T${first.time}:00+02:00`,
            endsAt:new Date(Date.parse(`2099-01-16T${first.time}:00+02:00`)+15*60000).toISOString()};
        const automatic = await saveReply(autoInput);
        const slotsBefore = (await apiEvent()).birthday_slots;
        assert.deepEqual(slotsBefore[0].line_ids,[String(animators[1]),String(animators[2])]);
        assert.deepEqual(slotsBefore[1].line_ids,[String(animators[0]),String(animators[2])]);
        const concurrentWrite = await db.connect();
        try {
            await concurrentWrite.query('BEGIN');
            await concurrentWrite.query("SELECT lock_afisha_substitution_days_v404(ARRAY['2099-01-16'])");
            await assert.rejects(db.query("UPDATE afisha SET original_time='12:05' WHERE id=$1",[auto.id]),
                {constraint:'afisha_substitution_schedule_busy'});
        } finally {
            await concurrentWrite.query('ROLLBACK');
            concurrentWrite.release();
        }
        const obstacle = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,room_resource_id)
            VALUES($1,'2099-01-16',$2,15,$3,'confirmed','event_genix','На виніс','room-takeaway')`,[obstacle,first.time,String(animators[1])]);
        const slotsAfter = (await apiEvent()).birthday_slots;
        const afishaAfter = await getAfishaEvent(auto.id, 'type=birthday&includeSubstitutions=true');
        assert.deepEqual(afishaAfter.substitutions, [
            { id: String(automatic.id), slotKey: 'first:primary', state: 'active', animatorName: 'QA Animator 1' }
        ]);
        assert.equal(afishaAfter.birthday_slots[0].time, slotsAfter[0].time);
        assert.notEqual(slotsAfter[0].time,slotsBefore[0].time);
        assert.deepEqual(slotsAfter[1],slotsBefore[1]);
        const movedClaim = await service.history('event_genix',automatic.id);
        const timing = movedClaim.events.at(-1);
        assert.equal(timing.action,'revise');
        assert.equal(timing.before_json.source.time,slotsBefore[0].time);
        assert.equal(timing.after_json.source.time,slotsAfter[0].time);
        const lockedRoster = await db.connect();
        try {
            await lockedRoster.query('BEGIN');
            await lockedRoster.query('SELECT id FROM staff WHERE id=$1 FOR UPDATE',[animators[1]]);
            await assert.rejects(db.query('DELETE FROM bookings WHERE id=$1',[obstacle]),
                {constraint:'afisha_substitution_schedule_busy'});
            assert.equal((await apiEvent()).birthday_slots[0].time,slotsAfter[0].time);
        } finally {
            await lockedRoster.query('ROLLBACK');
            lockedRoster.release();
        }
        const blockedObstacle = `SUB-${randomUUID()}`;
        await assert.rejects(db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,room_resource_id)
            VALUES($1,'2099-01-16','12:00',390,$2,'confirmed','event_genix','На виніс','room-takeaway')`,[blockedObstacle,String(animators[1])]),
            {constraint:'afisha_substitution_schedule_conflict'});
        assert.equal((await db.query('SELECT id FROM bookings WHERE id=$1',[blockedObstacle])).rowCount,0);
        assert.equal((await service.history('event_genix',automatic.id)).events.length,2);
        const completedGreeting = await service.mutate('event_genix',actor,'complete',{expectedVersion:2,requestKey:randomUUID(),
            reason:'Synthetic moved greeting completed',workConfirmed:true,workEvidence:'Synthetic slot presence verified'},automatic.id);
        assert.equal(completedGreeting.completion.amountMinor,75037);
        assert.deepEqual((await getAfishaEvent(auto.id)).substitutions, [
            { id: String(automatic.id), slotKey: 'first:primary', state: 'completed', animatorName: 'QA Animator 1' }
        ]);
        const greetingPayroll = (await require('../../services/payroll').getPayrollRangePreview(
            {month:'2099-01',from:autoInput.workDate,to:autoInput.workDate,staffId:animators[1]},db)).staff[0];
        assert.deepEqual(greetingPayroll.lines.filter(line=>line.lineType==='staff_substitution').map(line=>line.amount),[750.37]);
        await db.query('DELETE FROM bookings WHERE id=$1',[obstacle]);
        assert.equal((await apiEvent()).birthday_slots[0].time,slotsAfter[0].time);
        const rootId = `SUB-${randomUUID()}`;
        const childId = `SUB-${randomUUID()}`;
        const names = (await db.query('SELECT id,name FROM staff WHERE id=ANY($1) ORDER BY id', [animators])).rows.map(row => row.name);
        await db.query(`INSERT INTO bookings (id,date,time,duration,line_id,status,price,hosts,label,room,room_resource_id,
            business_context,linked_to,second_animator,extra_data)
            VALUES ($1,'2099-01-17','15:00',60,$3,'confirmed',650,2,'Synthetic booking','На виніс','room-takeaway',
                    'event_genix',NULL,$5,$7), ($2,'2099-01-17','15:00',60,$4,'confirmed',0,2,'Synthetic booking','На виніс',
                    'room-takeaway','event_genix',$1,$5,$6)`, [rootId, childId, String(animators[0]), String(animators[2]),
            names[2], { timelineIdentity: { lineId: String(animators[2]), resourceId: String(animators[2]), resourceType: 'animator' } },
            { bookingWorkspace: { secondAnimatorLineId: String(animators[2]) } }]);
        const bookingInput = { ...input, sourceType: 'booking', sourceId: rootId, staffId: animators[1],
            originalStaffId: animators[2], professionKey: 'animator', temporaryAdmission: false, slotKey: 'second',
            workDate: '2099-01-17', startsAt: '2099-01-17T15:00:00+02:00', endsAt: '2099-01-17T16:00:00+02:00',
            allowConcurrent: true, concurrentReason: 'Within roster shift', originalTreatment: 'retain' };
        const secondList = await authRequest('GET', `/api/staff-substitutions/sources?sourceType=booking&slotKey=second&workDate=2099-01-17&originalStaffId=${animators[2]}`);
        assert.equal(secondList.status, 200);
        assert.ok(secondList.data.data.some(item => item.id === rootId && item.endTime === '16:00'));
        const bookingQuote = await service.preview('event_genix', actor, bookingInput);
        assert.deepEqual(bookingQuote.blockers, []);
        const withoutBaseSegment = await service.preview('event_genix', actor, { ...bookingInput, payMode: 'replace_base' });
        assert.ok(withoutBaseSegment.blockers.some(item => item.code === 'SUBSTITUTION_BOOKING_BASE_SEGMENT_REQUIRED'));
        const overlapBooking = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings (id,date,time,duration,line_id,status,room,room_resource_id,business_context)
            VALUES ($1,'2099-01-17','15:30',30,$2,'confirmed','На виніс','room-takeaway','event_genix')`,
        [overlapBooking, String(animators[1])]);
        const busyQuote = await service.preview('event_genix', actor, bookingInput);
        assert.ok(busyQuote.blockers.some(item => item.code === 'SUBSTITUTION_BOOKING_CONFLICT'));
        await assert.rejects(service.mutate('event_genix', actor, 'create', { input: bookingInput, requestKey: randomUUID(),
            previewFingerprint: bookingQuote.fingerprint, effectsAcknowledged: true }), { code: 'SUBSTITUTION_PREVIEW_STALE' });
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [overlapBooking]);
        const freeQuote = await service.preview('event_genix', actor, bookingInput);
        const saveBooking = () => service.mutate('event_genix', actor, 'create', { input: bookingInput, requestKey: randomUUID(),
            previewFingerprint: freeQuote.fingerprint, effectsAcknowledged: true });
        const race = await Promise.allSettled([saveBooking(), saveBooking()]);
        assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
        const bookingClaim = race.find(result => result.status === 'fulfilled').value;
        const booked = async id => (await db.query('SELECT * FROM bookings WHERE id=$1', [id])).rows[0];
        assert.equal((await booked(rootId)).line_id, String(animators[0]));
        assert.equal((await booked(rootId)).second_animator, names[1]);
        assert.equal((await booked(rootId)).price, 650);
        assert.equal((await booked(childId)).line_id, String(animators[1]));
        assert.equal((await booked(childId)).linked_to, rootId);
        assert.equal((await booked(childId)).extra_data.timelineIdentity.lineId, String(animators[1]));
        const detail = await authRequest('GET', `/api/bookings/detail/${childId}`);
        assert.equal(detail.status, 200);
        assert.equal(detail.data.booking?.lineId ?? detail.data.lineId ?? detail.data.data?.lineId, String(animators[1]));
        const linkedReschedule = await authRequest('POST', `/api/bookings/${rootId}/linked-atomic`, { main: { time: '16:00' } });
        assert.equal(linkedReschedule.status, 409, JSON.stringify(linkedReschedule.data));
        assert.equal(linkedReschedule.data.code, 'BOOKING_SUBSTITUTION_ACTIVE');
        await assert.rejects(db.query("UPDATE bookings SET time='15:15' WHERE id=$1", [rootId]), { code: '23514' });
        await assert.rejects(db.query('DELETE FROM bookings WHERE id=$1', [childId]), { code: '23514' });
        const cancelResponse = await authRequest('DELETE', `/api/bookings/${rootId}`);
        assert.equal(cancelResponse.status, 409);
        assert.equal(cancelResponse.data.code, 'BOOKING_SUBSTITUTION_ACTIVE');
        await assert.rejects(db.query(`INSERT INTO booking_banquet_links(business_context,booking_a_id,booking_b_id)
            VALUES('event_genix',$1,$2)`, [rootId, childId]), { code: '23514' });
        const aliasedTask = (await db.query(`INSERT INTO tasks (title,status,priority,owner_user_id,business_context,created_by,visibility,source_type,source_id)
            VALUES ('Synthetic booking work','todo','normal',$1,'event_genix',$2,'team','booking',$3) RETURNING id`,
        [users[0].id, actor.username, childId])).rows[0];
        const aliasQuote = await service.preview('event_genix', actor, { ...officeInput, sourceType: 'task',
            sourceId: String(aliasedTask.id), workDate: '2099-01-17' });
        assert.ok(aliasQuote.blockers.some(item => item.code === 'SUBSTITUTION_USE_BOOKING_SOURCE'));
        const revision = { ...bookingInput, rate: '770', rateReason: 'Synthetic revised booking rate' };
        const revisionQuote = await service.preview('event_genix', actor, revision, bookingClaim.id);
        assert.deepEqual(revisionQuote.blockers, []);
        await service.mutate('event_genix', actor, 'revise', { input: revision, expectedVersion: 1,
            previewFingerprint: revisionQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() }, bookingClaim.id);
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion: 2, reason: 'Synthetic booking restore',
            requestKey: randomUUID() }, bookingClaim.id);
        assert.equal((await booked(childId)).line_id, String(animators[2]));
        assert.equal((await booked(rootId)).second_animator, names[2]);
        assert.deepEqual((await booked(rootId)).extra_data, { bookingWorkspace: { secondAnimatorLineId: String(animators[2]) } });
        assert.deepEqual((await booked(childId)).extra_data.timelineIdentity, {
            lineId: String(animators[2]), resourceId: String(animators[2]), resourceType: 'animator'
        });
        const legacyLink = (await db.query(`INSERT INTO booking_banquet_links(business_context,booking_a_id,booking_b_id)
            VALUES('event_genix',$1,$2) RETURNING id`, [rootId,childId])).rows[0].id;
        assert.ok((await service.preview('event_genix',actor,bookingInput)).blockers
            .some(item => item.code === 'SUBSTITUTION_BOOKING_LINK_UNSUPPORTED'));
        await db.query("UPDATE bookings SET program_code='SYNTHETIC_LEGACY' WHERE id=ANY($1::text[])", [[rootId,childId]]);
        const legacyQuote = await service.preview('event_genix',actor,bookingInput);
        assert.deepEqual(legacyQuote.blockers, []);
        assert.equal(legacyQuote.evidence.source.legacyLink.id, legacyLink);
        const createLegacy = quote => service.mutate('event_genix',actor,'create', { input:bookingInput,
            requestKey:randomUUID(), previewFingerprint:quote.fingerprint, effectsAcknowledged:true });
        await db.query("UPDATE booking_banquet_links SET relation_type='unreviewed' WHERE id=$1", [legacyLink]);
        await assert.rejects(createLegacy(legacyQuote), { code:'SUBSTITUTION_PREVIEW_STALE' });
        await db.query("UPDATE booking_banquet_links SET relation_type='banquet_activity' WHERE id=$1", [legacyLink]);
        const historicalClaim = await createLegacy(await service.preview('event_genix',actor,bookingInput));
        assert.equal((await booked(childId)).line_id, String(animators[1]));
        await assert.rejects(db.query('DELETE FROM booking_banquet_links WHERE id=$1', [legacyLink]), { code:'23514' });
        await service.mutate('event_genix',actor,'cancel', { expectedVersion:1, reason:'Synthetic legacy pair restoration',
            requestKey:randomUUID() }, historicalClaim.id);
        assert.equal((await booked(childId)).line_id, String(animators[2]));
        await db.query('DELETE FROM booking_banquet_links WHERE id=$1', [legacyLink]);
        const banquetId = `QAB-${randomUUID()}`;
        const banquetPrimary = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,price,hosts,label,room,room_resource_id,business_context)
            VALUES($1,'2099-01-17','15:00',60,'banquet-service','confirmed',450,0,'Synthetic banquet root','На виніс','room-takeaway','event_genix')`,
        [banquetPrimary]);
        const banquetFixture = await db.connect();
        try {
            await banquetFixture.query('BEGIN');
            await banquetFixture.query(`INSERT INTO banquet_groups(id,business_context,primary_booking_id,date,room,room_resource_id,guest_arrival_time,updated_at)
                VALUES($1,'event_genix',$2,'2099-01-17','На виніс','room-takeaway','14:45','2025-01-01')`, [banquetId,banquetPrimary]);
            await banquetFixture.query(`INSERT INTO banquet_group_bookings(group_id,business_context,booking_id,role)
                VALUES($1,'event_genix',$2,'primary'),($1,'event_genix',$3,'activity')`, [banquetId,banquetPrimary,rootId]);
            await banquetFixture.query('COMMIT');
        } catch (error) {
            await banquetFixture.query('ROLLBACK');
            throw error;
        } finally { banquetFixture.release(); }
        await db.query(`INSERT INTO booking_banquet_links(business_context,booking_a_id,booking_b_id)
            VALUES('event_genix',$1,$2)`, [banquetPrimary,rootId]);
        const banquetList = await authRequest('GET', `/api/staff-substitutions/sources?sourceType=booking&slotKey=second&workDate=2099-01-17&originalStaffId=${animators[2]}`);
        assert.equal(banquetList.status, 200);
        assert.match(banquetList.data.data.find(item => item.id === rootId).title, /Банкетне бронювання/);
        const groupBefore = (await db.query('SELECT * FROM banquet_groups WHERE id=$1',[banquetId])).rows[0];
        const primaryBefore = await booked(banquetPrimary);
        const quoteBanquet = await service.preview('event_genix', actor, bookingInput);
        assert.deepEqual(quoteBanquet.blockers, []);
        const banquetClaim = await service.mutate('event_genix', actor, 'create', { input: bookingInput, requestKey: randomUUID(),
            previewFingerprint: quoteBanquet.fingerprint, effectsAcknowledged: true });
        assert.equal((await booked(childId)).line_id, String(animators[1]));
        assert.equal((await booked(rootId)).second_animator, names[1]);
        assert.deepEqual(await booked(banquetPrimary), primaryBefore);
        const groupAfter = (await db.query('SELECT * FROM banquet_groups WHERE id=$1',[banquetId])).rows[0];
        assert.ok(groupAfter.updated_at > groupBefore.updated_at);
        const { updated_at, updated_by } = groupAfter;
        assert.deepEqual(groupAfter, { ...groupBefore, updated_at, updated_by });
        const logRow = (await db.query("SELECT data FROM history WHERE action='booking_substitution_assigned' AND data->>'substitutionId'=$1",
            [banquetClaim.id])).rows[0];
        assert.equal(logRow.data.groupId, banquetId);
        assert.equal(logRow.data.slotBookingId, childId);
        await assert.rejects(db.query("UPDATE banquet_groups SET status='closed' WHERE id=$1",[banquetId]),
            { constraint: 'booking_substitution_active_guard' });
        await assert.rejects(db.query('DELETE FROM banquet_group_bookings WHERE booking_id=$1',[rootId]),
            { constraint: 'booking_substitution_active_guard' });
        await assert.rejects(db.query("UPDATE banquet_group_bookings SET role='manual' WHERE booking_id=$1",[rootId]),
            { constraint: 'booking_substitution_active_guard' });
        const detachLink = await authRequest('DELETE', `/api/bookings/${banquetPrimary}/banquet-links/${rootId}`);
        assert.equal(detachLink.status, 409, JSON.stringify(detachLink.data));
        assert.equal(detachLink.data.code, 'BOOKING_SUBSTITUTION_ACTIVE');
        const cancelActivity = await authRequest('DELETE', `/api/banquets/${banquetId}/activities/${rootId}`);
        assert.equal(cancelActivity.status, 409, JSON.stringify(cancelActivity.data));
        assert.equal(cancelActivity.data.code, 'BOOKING_SUBSTITUTION_ACTIVE');
        await db.query("UPDATE bookings SET line_id=$2,status='confirmed' WHERE id=$1", [overlapBooking,String(animators[2])]);
        const undoBanquet = { expectedVersion: 1, reason: 'Synthetic banquet restoration', requestKey: randomUUID() };
        await assert.rejects(service.mutate('event_genix', actor, 'cancel', undoBanquet, banquetClaim.id),
            { code: 'SUBSTITUTION_BOOKING_CONFLICT' });
        assert.equal((await booked(childId)).line_id, String(animators[1]));
        assert.equal((await service.history('event_genix',banquetClaim.id)).events.length, 1);
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [overlapBooking]);
        await service.mutate('event_genix', actor, 'cancel', undoBanquet, banquetClaim.id);
        assert.equal((await booked(childId)).line_id, String(animators[2]));
        assert.equal((await booked(rootId)).second_animator, names[2]);
        const primaryInput = { ...bookingInput, slotKey: 'primary', originalStaffId: animators[0] };
        const primaryQuote = await service.preview('event_genix', actor, primaryInput);
        assert.deepEqual(primaryQuote.blockers, []);
        const primary = await service.mutate('event_genix', actor, 'create', { input: primaryInput, requestKey: randomUUID(),
            previewFingerprint: primaryQuote.fingerprint, effectsAcknowledged: true });
        assert.equal((await booked(rootId)).line_id, String(animators[1]));
        assert.equal((await booked(childId)).line_id, String(animators[2]));
        const duplicateSlot = await service.preview('event_genix', actor, bookingInput);
        assert.ok(duplicateSlot.blockers.some(item => item.code === 'SUBSTITUTION_DUPLICATE_SLOT'));
        const deniedActor = { id: 991, username: 'synthetic_animator', role: 'animator' };
        await assert.rejects(service.preview('event_genix', deniedActor, bookingInput), { code: 'SUBSTITUTION_SOURCE_FORBIDDEN' });
        const doneBooking = await service.mutate('event_genix', actor, 'complete', { expectedVersion: 1, reason: 'Synthetic verified booking',
            requestKey: randomUUID(), workConfirmed: true, workEvidence: '60 minutes of animation' }, primary.id);
        assert.equal(doneBooking.completion.amountMinor, 75037);
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=ANY($1)", [[rootId, childId]]);
        assert.equal((await service.history('event_genix', primary.id)).substitution.completion.amountMinor, 75037);
        const bookingPayroll = await require('../../services/payroll').getPayrollPreview(animators[1], '2099-01', db);
        assert.equal(bookingPayroll.lines.filter(line => line.lineType === 'staff_substitution' && line.amount === 750.37).length, 2);
        for (const staffId of animators.slice(0, 2)) {
            const shift = (await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,profession_key)
                VALUES($1,'2099-01-20','09:00','18:00','animator') RETURNING id`, [staffId])).rows[0];
            await db.query(`INSERT INTO hr_shift_segments(hr_shift_id,profession_key,planned_start,planned_end,sort_order)
                VALUES($1,'animator','09:00','17:00',0),($1,'animator','17:00','18:00',1)`, [shift.id]);
            await db.query(`INSERT INTO staff_schedule(staff_id,date,status,shift_start,shift_end)
                VALUES($1,'2099-01-20','working','09:00','18:00')`, [staffId]);
        }
        await require('../../services/staffScheduleMutations').reconcileAnimatorRosterDates(db, ['2099-01-20']);
        const animatorDate = '2099-01-23';
        const animatorShift = (await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,profession_key)
            VALUES($1,$2,'09:00','18:00','animator') RETURNING id`, [animators[0],animatorDate])).rows[0];
        await db.query(`INSERT INTO hr_shift_segments(hr_shift_id,profession_key,planned_start,planned_end)
            VALUES($1,'animator','09:00','18:00')`, [animatorShift.id]);
        await db.query(`INSERT INTO staff_schedule(staff_id,date,status,shift_start,shift_end)
            VALUES($1,$2,'working','09:00','18:00')`, [animators[0],animatorDate]);
        await require('../../services/staffScheduleMutations').reconcileAnimatorRosterDates(db, [animatorDate]);
        const animatorInput = { ...hourly, sourceId: String(animatorShift.id), workDate: animatorDate, professionKey: 'animator',
            originalStaffId: animators[0], staffId: animators[1], temporaryAdmission: false,
            startsAt: '2099-01-23T13:00:00+02:00', endsAt: '2099-01-23T14:00:00+02:00' };
        const blockedBookingId = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,room_resource_id)
            VALUES($1,$2,'13:00',60,$3,'confirmed','event_genix','На виніс','room-takeaway')`, [blockedBookingId,animatorDate,String(animators[0])]);
        const blockedAnimatorQuote = await service.preview('event_genix', actor, animatorInput);
        assert.ok(blockedAnimatorQuote.blockers.some(item => item.code === 'SUBSTITUTION_ANIMATOR_ASSIGNMENT_OUTSIDE_SHIFT'));
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [blockedBookingId]);
        const animatorQuote = await service.preview('event_genix', actor, animatorInput);
        assert.deepEqual(animatorQuote.blockers, []);
        const animatorClaim = await service.mutate('event_genix', actor, 'create', { input: animatorInput,
            previewFingerprint: animatorQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        const roster = () => require('../../services/booking').getAnimatorTimelineLines(animatorDate, db);
        const windows = async staffId => (await roster()).find(line => line.staffId === staffId)?.availabilityWindows
            .map(item => [item.start,item.end]);
        assert.deepEqual(await windows(animators[0]), [['09:00','13:00'],['14:00','18:00']]);
        assert.deepEqual(await windows(animators[1]), [['13:00','14:00']]);
        await db.query("UPDATE bookings SET line_id=$2,status='confirmed' WHERE id=$1", [blockedBookingId,String(animators[1])]);
        const cancelAnimator = { expectedVersion: 1, reason: 'Synthetic animator restore', requestKey: randomUUID() };
        await assert.rejects(service.mutate('event_genix', actor, 'cancel', cancelAnimator, animatorClaim.id),
            { code: 'SUBSTITUTION_ANIMATOR_ASSIGNMENT_OUTSIDE_SHIFT' });
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [blockedBookingId]);
        await service.mutate('event_genix', actor, 'cancel', cancelAnimator, animatorClaim.id);
        assert.deepEqual(await windows(animators[0]), [['09:00','18:00']]);
        assert.equal(await windows(animators[1]), undefined);
        for (const originalTreatment of ['retain', 'transfer_unworked_scope']) {
            for (const payMode of ['additional', 'replace_base']) {
                const combination = await service.preview('event_genix', actor, { ...animatorInput, originalTreatment, payMode });
                assert.deepEqual(combination.blockers, [], JSON.stringify({ originalTreatment, payMode }));
                assert.equal(combination.payImpact.original.amountMinor, 10000);
                assert.equal(combination.payImpact.replacement.amountMinor, 10000);
            }
        }
        const paidAnimatorInput = { ...animatorInput, originalTreatment: 'retain', payMode: 'additional', rate: '125.37' };
        const paidAnimatorQuote = await service.preview('event_genix', actor, paidAnimatorInput);
        assert.deepEqual(paidAnimatorQuote.blockers, []);
        assert.equal(paidAnimatorQuote.payImpact.original.amountMinor, 10000);
        assert.equal(paidAnimatorQuote.payImpact.replacement.amountMinor, 10000);
        const paidAnimator = await service.mutate('event_genix', actor, 'create', { input: paidAnimatorInput,
            previewFingerprint: paidAnimatorQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        const adjustedInput = { ...paidAnimatorInput, originalPayAmount: '75.05', replacementPayAmount: '90.25',
            payOverrideReason: 'Synthetic case-specific payroll amounts' };
        const manualPayQuote = await service.preview('event_genix', actor, adjustedInput, paidAnimator.id);
        assert.deepEqual(manualPayQuote.blockers, []);
        assert.deepEqual(manualPayQuote.payOverrides, { originalCalculatedMinor: 10000, replacementCalculatedMinor: 12537 });
        const manualPayRevision = { expectedVersion: 1, input: adjustedInput, previewFingerprint: manualPayQuote.fingerprint,
            effectsAcknowledged: true, requestKey: randomUUID() };
        const manuallyAdjustedAnimator = await service.mutate('event_genix', actor, 'revise', manualPayRevision, paidAnimator.id);
        assert.equal(manuallyAdjustedAnimator.version, 2);
        assert.deepEqual(await service.mutate('event_genix', actor, 'revise', manualPayRevision, paidAnimator.id),
            JSON.parse(JSON.stringify(manuallyAdjustedAnimator)));
        const finishAnimator = { expectedVersion: 2, reason: 'Synthetic approved premium',
            workConfirmed: true, workEvidence: 'Synthetic transferred animator hour', actualMinutes: 60 };
        await assert.rejects(service.mutate('event_genix', actor, 'complete',
            { ...finishAnimator, requestKey: randomUUID() }, paidAnimator.id), { code: 'SUBSTITUTION_ADDITIONAL_ATTENDANCE_REQUIRED' });
        await db.query('UPDATE staff SET hourly_rate=179 WHERE id=$1', [animators[0]]);
        const animatorAttendanceClient = await db.connect();
        try {
            await animatorAttendanceClient.query('BEGIN');
            const attendance = { staffId: animators[1], recordDate: animatorDate, performedBy: actor.username };
            await recordAttendanceClockIn(animatorAttendanceClient, { ...attendance, now: '2099-01-23T11:00:00Z' });
            await recordAttendanceClockOut(animatorAttendanceClient, { ...attendance, now: '2099-01-23T12:00:00Z', settlementMode: 'actual_time' });
            await animatorAttendanceClient.query('COMMIT');
        } catch (error) {
            await animatorAttendanceClient.query('ROLLBACK');
            throw error;
        } finally { animatorAttendanceClient.release(); }
        const finishedAnimator = await service.mutate('event_genix', actor, 'complete',
            { ...finishAnimator, requestKey: randomUUID() }, paidAnimator.id);
        assert.equal(finishedAnimator.completion.amountMinor, 9025);
        assert.equal(finishedAnimator.completion.originalPay.amountMinor, 7505);
        const payHistory = await service.history('event_genix', paidAnimator.id);
        assert.equal(payHistory.events[1].actor, actor.username);
        assert.equal(payHistory.events[1].before_json.quote.estimateMinor, 12537);
        assert.equal(payHistory.events[1].after_json.input.payOverrides.reason, adjustedInput.payOverrideReason);
        await assert.rejects(service.mutate('event_genix', actor, 'revise',
            { ...manualPayRevision, expectedVersion: 3, requestKey: randomUUID() }, paidAnimator.id), { code: 'SUBSTITUTION_FROZEN' });
        const { getPayrollRangePreview } = require('../../services/payroll');
        const range = { month: '2099-01', from: animatorDate, to: animatorDate };
        const replacementPreview = (await getPayrollRangePreview({ ...range, staffId: animators[1] }, db)).staff[0];
        assert.equal(replacementPreview.baseAmount, 100);
        assert.equal(replacementPreview.additionalAmount, 90.25);
        assert.equal(replacementPreview.grossAmount, 190.25);
        const originalPreview = (await getPayrollRangePreview({ ...range, staffId: animators[0] }, db)).staff[0];
        const retained = originalPreview.lines.filter(line => line.lineType === 'staff_substitution');
        assert.equal(retained.length, 1);
        assert.equal(retained[0].amount, 75.05);
        assert.equal(retained[0].group, 'base');
        assert.equal(originalPreview.baseAmount, 75.05);
        await db.query('UPDATE staff SET hourly_rate=193 WHERE id=$1', [animators[0]]);
        assert.equal((await db.query('SELECT id FROM hr_time_records WHERE staff_id=$1 AND record_date=$2',
            [animators[0],animatorDate])).rowCount, 0);
        const remainingAttendance = await db.connect();
        try {
            await remainingAttendance.query('BEGIN');
            const attendance = { staffId: animators[0], recordDate: animatorDate, performedBy: actor.username };
            await recordAttendanceClockIn(remainingAttendance, { ...attendance, now: '2099-01-23T07:00:00Z' });
            await recordAttendanceClockOut(remainingAttendance, { ...attendance, now: '2099-01-23T16:00:00Z', settlementMode: 'actual_time' });
            await remainingAttendance.query('COMMIT');
        } catch (error) {
            await remainingAttendance.query('ROLLBACK');
            throw error;
        } finally { remainingAttendance.release(); }
        const refreshedOriginal = (await getPayrollRangePreview({ ...range, staffId: animators[0] }, db)).staff[0];
        assert.equal(refreshedOriginal.lines.filter(line => line.lineType === 'staff_substitution').length, 1);
        assert.equal(refreshedOriginal.lines.find(line => line.lineType === 'staff_substitution').amount, 75.05);
        assert.equal(refreshedOriginal.baseAmount, 8 * 193 + 75.05);
        assert.deepEqual(refreshedOriginal.payrollBlockingIssues, []);
        const baseBookingId = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,price,hosts,label,room,room_resource_id,business_context)
            VALUES($1,'2099-01-20','17:00',60,$2,'confirmed',650,1,'Synthetic base replacement','На виніс','room-takeaway','event_genix')`,
        [baseBookingId, String(animators[0])]);
        const baseInput = { ...primaryInput, sourceId: baseBookingId, workDate: '2099-01-20',
            startsAt: '2099-01-20T17:00:00+02:00', endsAt: '2099-01-20T18:00:00+02:00',
            payUnit: 'hour', payMode: 'replace_base', rate: '200' };
        const baseQuote = await service.preview('event_genix', actor, baseInput);
        assert.deepEqual(baseQuote.blockers, []);
        const baseClaim = await service.mutate('event_genix', actor, 'create', { input: baseInput,
            previewFingerprint: baseQuote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() });
        assert.equal((await service.completionOptions('event_genix', baseClaim.id)).allocations.length, 0);
        const attendanceClient = await db.connect();
        try {
            await attendanceClient.query('BEGIN');
            const attendance = { staffId: animators[1], recordDate: '2099-01-20', performedBy: actor.username };
            await recordAttendanceClockIn(attendanceClient, { ...attendance, now: '2099-01-20T07:00:00Z' });
            await recordAttendanceClockOut(attendanceClient, { ...attendance, now: '2099-01-20T16:00:00Z', settlementMode: 'actual_time' });
            await attendanceClient.query('COMMIT');
        } catch (error) {
            await attendanceClient.query('ROLLBACK');
            throw error;
        } finally { attendanceClient.release(); }
        const baseOptions = await service.completionOptions('event_genix', baseClaim.id);
        assert.deepEqual(baseOptions.allocations.map(item => item.actualMinutes), [60]);
        assert.equal(baseOptions.allocations[0].startTime, '17:00');
        assert.equal(baseOptions.allocations[0].endTime, '18:00');
        await assert.rejects(service.mutate('event_genix', actor, 'complete', { expectedVersion: 1, reason: 'Invalid allocation',
            workConfirmed: true, workEvidence: 'Synthetic booked hour', actualMinutes: 60, attendanceId: baseOptions.attendanceId,
            baseAllocationIndices: [0], requestKey: randomUUID() }, baseClaim.id), { code: 'SUBSTITUTION_BASE_SCOPE_REQUIRED' });
        await service.mutate('event_genix', actor, 'complete', { expectedVersion: 1, reason: 'Synthetic allocated hour',
            workConfirmed: true, workEvidence: 'Synthetic booked hour', actualMinutes: 60, attendanceId: baseOptions.attendanceId,
            baseAllocationIndices: [baseOptions.allocations[0].index], requestKey: randomUUID() }, baseClaim.id);
        const replacedPayroll = (await getPayrollRangePreview({ month: '2099-01', from: '2099-01-20',
            to: '2099-01-20', staffId: animators[1] }, db)).staff[0];
        assert.equal(replacedPayroll.baseAmount, 800);
        assert.equal(replacedPayroll.lines.filter(line => line.lineType === 'staff_substitution' && line.amount === 200).length, 1);
        assert.deepEqual(replacedPayroll.payrollBlockingIssues, []);
        // Immutable accounting evidence stays in this disposable database, never a shared/live target.
    } finally {
        try { if (parkFixture) await removeOwnedParkFixture(db, parkFixture); }
        finally { await db.end(); }
    }
});

test('Park allocates one confirmed break across a partial shift and carries it through payroll', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    const service = createSubstitutionService({ pool: db });
    const actor = { id: 1, username: 'substitution_qa_operator', role: 'creator' };
    const workDate = '2099-02-18';
    const { loadHrShiftDayPlan } = require('../../services/hrShiftSegments');
    const { recordAttendanceClockIn, recordAttendanceClockOut } = require('../../services/hrAttendance');
    try {
        const [original, replacement] = (await db.query(`INSERT INTO staff
            (name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
            VALUES ($1,'reception','admin','Synthetic original',true,150,'hour','core',false),
                   ($2,'reception','admin','Synthetic replacement',true,100,'hour','core',false) RETURNING id`,
        [`Original break QA ${randomUUID()}`, `Replacement break QA ${randomUUID()}`])).rows;
        const shift = (await db.query(`INSERT INTO hr_shifts
            (staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
            VALUES ($1,$2,'09:00','17:00',30,'reception') RETURNING id`, [original.id, workDate])).rows[0];
        const input = { sourceType:'hr_shift', sourceId:String(shift.id), slotKey:'partial', workDate,
            staffId:replacement.id, originalStaffId:original.id, professionKey:'reception',
            startsAt:`${workDate}T12:00:00+02:00`, endsAt:`${workDate}T14:00:00+02:00`,
            payUnit:'hour', payMode:'replace_base', originalTreatment:'transfer_unworked_scope',
            rateMode:'individual', rate:'200', rateReason:'Synthetic rate', workload:'Synthetic shift',
            reason:'Synthetic confirmed break allocation' };
        const preview = patch => service.preview('event_genix', actor, { ...input, ...patch });
        assert.ok((await preview({})).blockers.some(item => item.code === 'SUBSTITUTION_SHIFT_BREAK_START_REQUIRED'));
        assert.ok((await preview({breakStartTime:'16:45'})).blockers.some(item => item.code === 'SUBSTITUTION_SHIFT_BREAK_OUT_OF_BOUNDS'));
        await assert.rejects(preview({breakStartTime:'13:45',startsAt:`${workDate}T12:00:30+02:00`,
            endsAt:`${workDate}T14:00:30+02:00`}), {code:'SUBSTITUTION_TIME_INVALID'});
        assert.ok((await preview({breakStartTime:'12:00',endsAt:`${workDate}T12:15:00+02:00`}))
            .blockers.some(item => item.code === 'HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION'));
        const minutesWithBreak = async breakStartTime => {
            const quote = await preview({breakStartTime});
            assert.deepEqual(quote.blockers, []);
            return quote.input.plannedMinutes;
        };
        assert.equal(await minutesWithBreak('10:00'), 120);
        assert.equal(await minutesWithBreak('12:30'), 90);
        const agreed = { ...input, breakStartTime:'13:45' };
        const create = async () => {
            const quote = await preview(agreed);
            assert.deepEqual(quote.blockers, []);
            return service.mutate('event_genix', actor, 'create', { input:agreed,
                previewFingerprint:quote.fingerprint, effectsAcknowledged:true, requestKey:randomUUID() });
        };
        const draft = await create();
        const planFor = async staffId => (await loadHrShiftDayPlan(db, { staffId, shiftDate:workDate }))?.plan.segments
            .map(({ shiftStart, shiftEnd, breakMinutes }) => [shiftStart, shiftEnd, breakMinutes]);
        assert.deepEqual(await planFor(original.id), [['09:00','12:00',0], ['14:00','17:00',15]]);
        assert.deepEqual(await planFor(replacement.id), [['12:00','14:00',15]]);
        assert.deepEqual(draft.quote.evidence.source.breakAllocation, { startTime:'13:45', endTime:'14:15',
            totalMinutes:30, beforeMinutes:0, replacementMinutes:15, afterMinutes:15 });
        assert.deepEqual([draft.input.breakMinutes, draft.input.plannedMinutes, draft.quote.estimateMinor], [15,105,35000]);
        await assert.rejects(service.preview('event_genix', actor, {...draft.input,breakStartTime:'13:30',rate:'200'}, draft.id),
            {code:'SUBSTITUTION_SCOPE_CHANGED'});
        const revisedInput = {...draft.input, rate:'180', rateReason:'Synthetic rate revision'};
        const revisedQuote = await service.preview('event_genix', actor, revisedInput, draft.id);
        assert.deepEqual(revisedQuote.blockers, []);
        const revision = await service.mutate('event_genix', actor, 'revise', { input:revisedInput,
            expectedVersion:1, requestKey:randomUUID(), previewFingerprint:revisedQuote.fingerprint,
            effectsAcknowledged:true }, draft.id);
        assert.deepEqual([revision.input.breakMinutes, revision.input.plannedMinutes, revision.quote.estimateMinor], [15,105,31500]);
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion:2, requestKey:randomUUID(),
            reason:'Synthetic restore' }, draft.id);
        assert.deepEqual(await planFor(original.id), [['09:00','17:00',30]]);
        assert.equal(await planFor(replacement.id), undefined);

        const saved = await create();
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            for (const [staffId, start, end] of [[original.id,'07:00','15:00'], [replacement.id,'10:00','12:00']]) {
                const attendance = { staffId, recordDate:workDate, performedBy:actor.username };
                await recordAttendanceClockIn(client, { ...attendance, now:`${workDate}T${start}:00Z` });
                await recordAttendanceClockOut(client, { ...attendance, now:`${workDate}T${end}:00Z`, settlementMode:'actual_time' });
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        await assert.rejects(service.mutate('event_genix', actor, 'cancel', { expectedVersion:1,
            requestKey:randomUUID(), reason:'Synthetic late cancellation' }, saved.id), {code:'SUBSTITUTION_WORK_STARTED'});
        const options = await service.completionOptions('event_genix', saved.id);
        assert.deepEqual(options.allocations.map(item => item.actualMinutes), [105]);
        const completed = await service.mutate('event_genix', actor, 'complete', { expectedVersion:1, requestKey:randomUUID(),
            reason:'Synthetic completion', workConfirmed:true, workEvidence:'Synthetic checked attendance', actualMinutes:105,
            attendanceId:options.attendanceId, baseAllocationIndices:[options.allocations[0].index] }, saved.id);
        assert.equal(completed.completion.amountMinor, 35000);
        const originalAttendance = (await db.query(`SELECT compensation_snapshot FROM hr_time_records
            WHERE staff_id=$1 AND record_date=$2`, [original.id, workDate])).rows[0];
        assert.deepEqual(originalAttendance.compensation_snapshot.compensationAllocations
            .filter(line => line.allocationType === 'base').map(line => line.actualMinutes), [180,165]);
        const { getPayrollRangePreview } = require('../../services/payroll');
        const report = staffId => getPayrollRangePreview({ month:'2099-02', from:workDate, to:workDate, staffId }, db);
        // Ordinary base pay retains the payroll calculator's whole-hryvnia rounding.
        assert.equal((await report(original.id)).staff[0].netAmount, 863);
        assert.equal((await report(replacement.id)).staff[0].netAmount, 350);
    } finally {
        await db.end();
    }
});

test('Park transfers and restores simultaneous shift roles and pays the actual workers separately', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    const service = createSubstitutionService({ pool: db });
    const actor = { id: 1, username: 'substitution_qa_operator', role: 'creator' };
    const workDate = '2099-02-19';
    const { loadHrShiftDayPlan } = require('../../services/hrShiftSegments');
    const { recordAttendanceClockIn, recordAttendanceClockOut } = require('../../services/hrAttendance');
    const { getPayrollRangePreview } = require('../../services/payroll');
    try {
        const [original, replacement] = (await db.query(`INSERT INTO staff
            (name,role_type,secondary_professions,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
            VALUES ($1,'reception','["manager","animator"]','admin','Synthetic original',true,150,'hour','core',false),
                   ($2,'reception','["manager","animator"]','admin','Synthetic replacement',true,100,'hour','core',false) RETURNING id`,
        [`Original roles QA ${randomUUID()}`, `Replacement roles QA ${randomUUID()}`])).rows;
        await db.query(`INSERT INTO staff_role_assignments
            (staff_id,profession_key,is_primary,status,admission_status,internship_status,created_by,updated_by)
            VALUES ($1,'manager',false,'active','approved','none',$3,$3),
                   ($1,'animator',false,'active','approved','none',$3,$3),
                   ($2,'manager',false,'active','approved','none',$3,$3),
                   ($2,'animator',false,'active','pending','none',$3,$3)`, [original.id,replacement.id,actor.username]);
        await db.query(`INSERT INTO staff_profession_rates (staff_id,profession_key,hourly_rate)
            VALUES ($1,'manager',120)`, [original.id]);
        const shift = (await db.query(`INSERT INTO hr_shifts
            (staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
            VALUES ($1,$2,'09:00','17:00',30,'reception') RETURNING id`, [original.id,workDate])).rows[0];
        const segment = (await db.query(`INSERT INTO hr_shift_segments
            (hr_shift_id,profession_key,planned_start,planned_end,break_minutes)
            VALUES ($1,'reception','09:00','17:00',30) RETURNING id`, [shift.id])).rows[0];
        await db.query(`INSERT INTO hr_shift_segment_roles (segment_id,profession_key,compensation_mode,pay_multiplier,policy_version)
            VALUES ($1,'manager','paid_hourly',1,'simultaneous-profession-pay-v1'),($1,'animator','unpaid',NULL,NULL)`, [segment.id]);

        const input = { sourceType:'hr_shift', sourceId:String(shift.id), slotKey:'partial', workDate,
            staffId:replacement.id, originalStaffId:original.id, professionKey:'reception',
            startsAt:`${workDate}T12:00:00+02:00`, endsAt:`${workDate}T14:00:00+02:00`, breakStartTime:'13:45',
            payUnit:'hour', payMode:'replace_base', originalTreatment:'transfer_unworked_scope',
            rateMode:'individual', rate:'200', rateReason:'Synthetic rate', workload:'Synthetic shift and roles',
            reason:'Synthetic simultaneous roles transfer' };
        const preview = () => service.preview('event_genix', actor, input);
        const create = quote => service.mutate('event_genix', actor, 'create', { input, previewFingerprint:quote.fingerprint,
            effectsAcknowledged:true, requestKey:randomUUID() });
        const planFor = async staffId => (await loadHrShiftDayPlan(db, { staffId, shiftDate:workDate }))?.plan.segments
            .map(part => [part.shiftStart, part.shiftEnd, part.plannedMinutes,
                part.additionalRoles.map(role => `${role.professionKey}:${role.compensationMode}`).sort()]);
        const roles = ['animator:unpaid','manager:paid_hourly'];
        assert.ok((await preview()).blockers.some(item => item.code === 'SUBSTITUTION_SHIFT_ROLE_ADMISSION_REQUIRED'));
        await db.query("UPDATE staff_role_assignments SET admission_status='approved' WHERE staff_id=$1 AND profession_key='animator'", [replacement.id]);
        assert.ok((await preview()).blockers.some(item => item.code === 'HR_SHIFT_PAID_ROLE_RATE_REQUIRED'));
        await db.query("INSERT INTO staff_profession_rates (staff_id,profession_key,hourly_rate) VALUES ($1,'manager',200)", [replacement.id]);
        const bookingId = `SUB-${randomUUID()}`;
        await require('../../services/staffScheduleMutations').reconcileAnimatorRosterDates(db, [workDate]);
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,room_resource_id)
            VALUES($1,$2,'12:15',30,$3,'confirmed','event_genix','На виніс','room-takeaway')`, [bookingId,workDate,String(original.id)]);
        assert.ok((await preview()).blockers.some(item => item.code === 'SUBSTITUTION_ANIMATOR_ASSIGNMENT_OUTSIDE_SHIFT'));
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [bookingId]);
        const stale = await preview();
        assert.deepEqual(stale.blockers, []);
        await db.query("UPDATE staff_profession_rates SET hourly_rate=240 WHERE staff_id=$1 AND profession_key='manager'", [replacement.id]);
        await assert.rejects(create(stale), { code:'SUBSTITUTION_PREVIEW_STALE' });
        assert.equal(await planFor(replacement.id), undefined);
        assert.deepEqual(await planFor(original.id), [['09:00','17:00',450,roles]]);

        const quote = await preview();
        assert.deepEqual(quote.blockers, []);
        assert.deepEqual([quote.input.plannedMinutes, quote.estimateMinor], [105,35000]);
        assert.deepEqual(quote.evidence.source.simultaneousRoles.map(role => [role.professionKey,role.rateMinor,role.amountMinor]).sort(),
            [['animator',undefined,undefined],['manager',24000,42000]]);
        const draft = await create(quote);
        const history = await service.history('event_genix', draft.id);
        assert.deepEqual(history.substitution.quote.evidence.source.simultaneousRoles, quote.evidence.source.simultaneousRoles);
        assert.deepEqual(await planFor(original.id), [['09:00','12:00',180,roles],['14:00','17:00',165,roles]]);
        assert.deepEqual(await planFor(replacement.id), [['12:00','14:00',105,roles]]);
        await db.query("UPDATE bookings SET line_id=$2,status='confirmed' WHERE id=$1", [bookingId,String(replacement.id)]);
        await assert.rejects(service.mutate('event_genix', actor, 'cancel', { expectedVersion:1, requestKey:randomUUID(),
            reason:'Synthetic restore with a conflicting assignment' }, draft.id), { code:'SUBSTITUTION_ANIMATOR_ASSIGNMENT_OUTSIDE_SHIFT' });
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [bookingId]);
        await service.mutate('event_genix', actor, 'cancel', { expectedVersion:1, requestKey:randomUUID(),
            reason:'Synthetic restore' }, draft.id);
        assert.deepEqual(await planFor(original.id), [['09:00','17:00',450,roles]]);
        assert.equal(await planFor(replacement.id), undefined);

        const saved = await create(await preview());
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            for (const [staffId, start, end] of [[original.id,'07:00','15:00'], [replacement.id,'10:00','12:00']]) {
                const attendance = { staffId, recordDate:workDate, performedBy:actor.username };
                await recordAttendanceClockIn(client, { ...attendance, now:`${workDate}T${start}:00Z` });
                await recordAttendanceClockOut(client, { ...attendance, now:`${workDate}T${end}:00Z`, settlementMode:'actual_time' });
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        const options = await service.completionOptions('event_genix', saved.id);
        assert.deepEqual(options.allocations.map(item => [item.professionKey,item.actualMinutes]), [['reception',105]]);
        const completed = await service.mutate('event_genix', actor, 'complete', { expectedVersion:1, requestKey:randomUUID(),
            reason:'Synthetic completion', workConfirmed:true, workEvidence:'Synthetic checked attendance', actualMinutes:105,
            attendanceId:options.attendanceId, baseAllocationIndices:[options.allocations[0].index] }, saved.id);
        assert.equal(completed.completion.amountMinor, 35000);
        const report = async staffId => (await getPayrollRangePreview({ month:'2099-02', from:workDate, to:workDate, staffId }, db)).staff[0];
        assert.equal((await report(original.id)).netAmount, 1553);
        assert.equal((await report(replacement.id)).netAmount, 770);
        const allocations = (await db.query(`SELECT staff_id,compensation_snapshot FROM hr_time_records
            WHERE staff_id=ANY($1::int[]) AND record_date=$2 ORDER BY staff_id`, [[original.id,replacement.id],workDate])).rows;
        assert.deepEqual(allocations.map(row => row.compensation_snapshot.compensationAllocations
            .filter(line => line.allocationType === 'simultaneous_additional')
            .map(line => [line.professionKey,line.actualMinutes,line.conditions.rate])),
        [[['manager',180,120],['manager',165,120]],[['manager',105,240]]]);
    } finally {
        await db.end();
    }
});

test('Park links a partial overnight substitution to independently settled freelance work', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    const service = createSubstitutionService({ pool: db });
    const actor = { id:1, username:'substitution_qa_operator', role:'creator' };
    const workDate = '2026-11-12';
    const nextDate = '2026-11-13';
    const { loadHrShiftDayPlan, saveHrShiftDayPlan } = require('../../services/hrShiftSegments');
    const { recordAttendanceClockIn, recordAttendanceClockOut } = require('../../services/hrAttendance');
    const { recordAttendanceBreak } = require('../../services/hrAttendanceBreaks');
    const { confirmFreelanceAttendance, insertFreelanceRateVersion, listFreelanceSettlement, writeFreelanceMovement }
        = require('../../services/hrFreelanceWork');
    const { getPayrollRangePreview } = require('../../services/payroll');
    // This fixture plans a day that is already past; the past-day lock (Г21) has its own tests.
    const restoreDayLock = await disableScheduleDayLock(db);
    try {
        const workers = (await db.query(`INSERT INTO staff
            (name,role_type,secondary_professions,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
            SELECT name,'reception','["manager","animator"]','admin','Synthetic night',true,100,'hour','core',false
            FROM unnest($1::text[]) name RETURNING id`, [[`Original ${randomUUID()}`, `Replacement ${randomUUID()}`]])).rows;
        const [original, replacement] = workers;
        const { rows: [freelancer] } = await db.query(`INSERT INTO staff (name,department,position,role_type,hourly_rate)
            VALUES ($1,'admin','Synthetic freelance','reception',120) RETURNING id`, [`Freelancer ${randomUUID()}`]);
        const freelanceClient = await db.connect();
        let freelance;
        try {
            await freelanceClient.query('BEGIN');
            await insertFreelanceRateVersion(freelanceClient, {
                professionKey: 'reception', staffId: freelancer.id, rateUnit: 'hour', rate: '120', effectiveFrom: workDate
            }, actor.username);
            const { plan } = await saveHrShiftDayPlan(freelanceClient, {
                staffId: freelancer.id, shiftDate: workDate, payload: {
                    primaryProfessionKey: 'reception', segments: [{ professionKey: 'reception', shiftStart: '22:00',
                        shiftEnd: '02:00', breakMinutes: 30, workMode: 'freelance' }]
                }
            });
            [freelance] = plan.segments;
            await freelanceClient.query('COMMIT');
        } catch (error) {
            await freelanceClient.query('ROLLBACK');
            throw error;
        } finally {
            freelanceClient.release();
        }
        const workerIds = workers.map(worker => worker.id);
        await db.query(`INSERT INTO staff_role_assignments
            (staff_id,profession_key,is_primary,status,admission_status,internship_status,created_by,updated_by)
            SELECT id,profession,false,'active','approved','none',$2,$2 FROM unnest($1::int[]) id
            CROSS JOIN unnest(ARRAY['manager','animator']) profession`, [workerIds,actor.username]);
        await db.query(`INSERT INTO staff_profession_rates (staff_id,profession_key,hourly_rate)
            SELECT id,'manager',240 FROM unnest($1::int[]) id`, [workerIds]);
        const shift = (await db.query(`INSERT INTO hr_shifts (staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
            VALUES ($1,$2,'20:00','04:00',30,'reception') RETURNING id`, [original.id,workDate])).rows[0];
        const segment = (await db.query(`INSERT INTO hr_shift_segments
            (hr_shift_id,profession_key,planned_start,planned_end,break_minutes) VALUES ($1,'reception','20:00','04:00',30)
            RETURNING id`, [shift.id])).rows[0];
        await db.query(`INSERT INTO hr_shift_segment_roles (segment_id,profession_key,compensation_mode,pay_multiplier,policy_version)
            VALUES ($1,'manager','paid_hourly',1,'simultaneous-profession-pay-v1'),($1,'animator','unpaid',NULL,NULL)`, [segment.id]);

        const input = { sourceType:'hr_shift', sourceId:String(shift.id), slotKey:'partial', workDate,
            freelanceSegmentId: freelance.id,
            staffId:replacement.id, originalStaffId:original.id, professionKey:'reception',
            startsAt:`${workDate}T23:00:00+02:00`, endsAt:`${nextDate}T02:00:00+02:00`, breakStartTime:'01:45',
            payUnit:'hour', payMode:'replace_base', originalTreatment:'transfer_unworked_scope',
            rateMode:'individual', rate:'200', rateReason:'Synthetic night rate', workload:'Synthetic work over midnight',
            reason:'Synthetic night transfer' };
        const preview = () => service.preview('event_genix', actor, input);
        const save = quote => service.mutate('event_genix', actor, 'create', { input, previewFingerprint:quote.fingerprint,
            effectsAcknowledged:true, requestKey:randomUUID() });
        const cancel = claim => service.mutate('event_genix', actor, 'cancel', { expectedVersion:1, requestKey:randomUUID(),
            reason:'Synthetic night restoration' }, claim.id);
        const plans = async (staffId, shiftDate) => (await loadHrShiftDayPlan(db, { staffId, shiftDate }))?.plan.segments
            .map(part => [part.shiftStart,part.shiftEnd,part.breakMinutes,part.additionalRoles.map(role => role.professionKey).sort()]);
        const roles = ['animator','manager'];
        const bookingId = `SUB-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,room_resource_id)
            VALUES($1,$2,'01:30',15,$3,'confirmed','event_genix','На виніс','room-takeaway')`, [bookingId,nextDate,String(original.id)]);
        assert.ok((await preview()).blockers.some(item => item.code === 'SUBSTITUTION_ANIMATOR_ASSIGNMENT_OUTSIDE_SHIFT'));
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [bookingId]);
        const quote = await preview();
        assert.deepEqual(quote.blockers, []);
        assert.equal(quote.freelanceLink.id, freelance.id);
        assert.equal(quote.input.plannedMinutes, 165);
        assert.deepEqual(quote.evidence.source.breakAllocation, { startDate:nextDate, startTime:'01:45', endDate:nextDate,
            endTime:'02:15', totalMinutes:30, beforeMinutes:0, replacementMinutes:15, afterMinutes:15 });
        const claim = await save(quote);
        assert.deepEqual(await plans(original.id,workDate), [['20:00','23:00',0,roles]]);
        assert.deepEqual(await plans(original.id,nextDate), [['02:00','04:00',15,roles]]);
        assert.deepEqual(await plans(replacement.id,workDate), [['23:00','02:00',15,roles]]);
        await db.query("UPDATE bookings SET line_id=$2,status='confirmed' WHERE id=$1", [bookingId,String(replacement.id)]);
        await assert.rejects(cancel(claim), { code:'SUBSTITUTION_ANIMATOR_ASSIGNMENT_OUTSIDE_SHIFT' });
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [bookingId]);
        await cancel(claim);
        assert.deepEqual(await plans(original.id,workDate), [['20:00','04:00',30,roles]]);
        assert.equal(await plans(original.id,nextDate), undefined);
        assert.equal(await plans(replacement.id,workDate), undefined);

        const completedScope = await save(await preview());
        assert.equal(completedScope.freelanceSegmentId, freelance.id);
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const attendance = { staffId:replacement.id, recordDate:workDate, performedBy:actor.username };
            await recordAttendanceClockIn(client, { ...attendance, now:`${workDate}T21:00:00Z` });
            await recordAttendanceClockOut(client, { ...attendance, now:`${nextDate}T00:00:00Z`, settlementMode:'actual_time' });
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally { client.release(); }
        const choices = await service.completionOptions('event_genix', completedScope.id);
        assert.deepEqual(choices.allocations.map(item => item.actualMinutes), [165]);
        await service.mutate('event_genix', actor, 'complete', { expectedVersion:1, requestKey:randomUUID(),
            reason:'Synthetic completion', workConfirmed:true, workEvidence:'Synthetic overnight attendance', actualMinutes:165,
            attendanceId:choices.attendanceId, baseAllocationIndices:[choices.allocations[0].index] }, completedScope.id);
        const payroll = await getPayrollRangePreview({ month:workDate.slice(0, 7), from:workDate, to:workDate, staffId:replacement.id }, db);
        assert.equal(payroll.staff[0].netAmount, 1210);

        const finance = await db.connect();
        try {
            await finance.query('BEGIN');
            const { rows: [fact] } = await finance.query(`INSERT INTO hr_time_records
                (staff_id, record_date, clock_in, clock_out, status, business_context, total_worked_minutes, break_intervals)
                VALUES ($1, $2, $3, $4, 'present', 'event_genix', 250, $5::jsonb)
                RETURNING id, updated_at::text AS version`, [freelancer.id, workDate, `${workDate}T22:00:00+02:00`,
                `${nextDate}T02:10:00+02:00`, JSON.stringify([{ startedAt: `${workDate}T23:45:00+02:00`, endedAt: null }])]);
            const corrected = await recordAttendanceBreak(finance, {
                recordId: fact.id, staffId: freelancer.id, recordDate: workDate, businessContext: 'event_genix',
                action: 'confirm', version: fact.version, endedAt: `${nextDate}T00:15:00+02:00`,
                reason: 'Synthetic night break reconciliation', performedBy: actor.username
            });
            const confirmed = await confirmFreelanceAttendance(finance, {
                staffId: freelancer.id, date: workDate, attendanceId: fact.id, recordVersion: corrected.record_version,
                allocations: [{ segmentId: completedScope.freelanceSegmentId, minutes: 220 }],
                allocationReason: 'Synthetic actual hours corrected by ten minutes'
            }, actor.username);
            assert.equal(confirmed.blocks[0].amount, 440);
            const { rows: [category] } = await finance.query(`INSERT INTO finance_categories (name,type,business_context)
                VALUES ($1,'expense','event_genix') RETURNING id`, [`Synthetic expense ${randomUUID()}`]);
            const { rows: [account] } = await finance.query(`INSERT INTO finance_accounts (name,business_context)
                VALUES ($1,'event_genix') RETURNING id`, [`Synthetic cash ${randomUUID()}`]);
            const payment = { segmentId: freelance.id, paymentDate: workDate, categoryId: category.id,
                accountId: account.id, paymentMethod: 'cash' };
            const status = async () => {
                const { paid, outstanding } = (await listFreelanceSettlement(finance, workDate))
                    .find(row => row.segment_id === freelance.id);
                return [paid, outstanding];
            };
            await writeFreelanceMovement(finance, { ...payment, amount: 80, reason: 'Synthetic advance',
                idempotencyKey: randomUUID() }, actor.username);
            assert.deepEqual(await status(), [80, 360]);
            await writeFreelanceMovement(finance, { ...payment, amount: 360, reason: 'Synthetic final payment',
                idempotencyKey: randomUUID() }, actor.username);
            assert.deepEqual(await status(), [440, 0]);
        } finally {
            await finance.query('ROLLBACK');
            finance.release();
        }
    } finally {
        await restoreDayLock();
        await db.end();
    }
});

test('Park posts completed-substitution corrections once and preserves frozen payroll', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    const service = createSubstitutionService({ pool: db });
    const { buildCanonicalPayrollInstallmentPreview, getPayrollPreview, getPayrollRangePreview, updatePayrollReportStatus } = require('../../services/payroll');
    const actor = { id: 1, username: 'substitution_qa_operator', role: 'creator' };
    try {
        const worker = (await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
            VALUES($1,'manager','admin','Synthetic worker',true,100,'hour','core',false) RETURNING id`, [`Correction QA ${randomUUID()}`])).rows[0];
        const input = { sourceType:'standalone', sourceId:randomUUID(), staffId:worker.id, workDate:'2099-07-12', professionKey:'reception',
            payUnit:'fixed', payMode:'additional', rateMode:'individual', rate:'450.35', rateReason:'Synthetic agreed pay',
            workload:'Synthetic completed duty', reason:'Synthetic setup', temporaryAdmission:true, admissionReason:'Synthetic assessment' };
        const quote = await service.preview('event_genix', actor, input);
        assert.deepEqual(quote.blockers, []);
        const agreement = await service.mutate('event_genix', actor, 'create', { input, previewFingerprint:quote.fingerprint,
            effectsAcknowledged:true, requestKey:randomUUID() });
        const endpoint = `/api/staff-substitutions/${agreement.id}/corrections`;
        const base = { payee:'replacement', postingMonth:'2099-07', correctedAmount:'500,40', reason:'Synthetic amount correction',
            requestKey:randomUUID(), expectedCorrectionId:null };
        const attempt = payload => service.correct('event_genix', actor, agreement.id, payload);
        await assert.rejects(attempt(base), { code:'SUBSTITUTION_CORRECTION_NOT_COMPLETED' });
        const completed = await service.mutate('event_genix', actor, 'complete', { expectedVersion:1, workConfirmed:true,
            workEvidence:'Synthetic completion', reason:'Synthetic confirmation', requestKey:randomUUID() }, agreement.id);
        await assert.rejects(attempt({ ...base, payee:'original' }), { code:'SUBSTITUTION_CORRECTION_PAYEE_INVALID' });
        await assert.rejects(attempt({ ...base, postingMonth:'2099-08' }), { code:'SUBSTITUTION_CORRECTION_MONTH_OPEN' });
        await assert.rejects(service.correct('dar', actor, agreement.id, base), { code:'SUBSTITUTION_BUSINESS_UNSUPPORTED' });
        const firstResponse = await authRequest('POST', endpoint, base);
        assert.equal(firstResponse.status, 200, JSON.stringify(firstResponse.data));
        const first = firstResponse.data.data;
        assert.deepEqual([first.beforeMinor, first.afterMinor, first.deltaMinor], [45035, 50040, 5005]);
        assert.equal((await authRequest('POST', endpoint, base)).data.data.id, first.id);
        const reused = await authRequest('POST', endpoint, { ...base, correctedAmount:'501' });
        assert.equal(reused.data.code, 'SUBSTITUTION_REQUEST_REUSED');
        const competitors = await Promise.allSettled(['480.20','490.27'].map(correctedAmount => attempt({ ...base,
            correctedAmount, expectedCorrectionId:first.id, requestKey:randomUUID() })));
        const accepted = competitors.find(result => result.status === 'fulfilled').value;
        assert.deepEqual(competitors.filter(result => result.status === 'rejected').map(result => result.reason.code),
            ['SUBSTITUTION_CORRECTION_STALE']);
        const report = await getPayrollPreview(worker.id, '2099-07', db);
        assert.equal(report.netAmount, accepted.afterMinor / 100);
        assert.deepEqual(report.lines.filter(line => line.lineType === 'staff_substitution_correction')
            .map(line => [line.meta.correctionId, line.amount]), [[first.id,50.05],[accepted.id,accepted.deltaMinor / 100]]);
        const advance = await getPayrollRangePreview({ month:'2099-07', from:'2099-07-01', to:'2099-07-15', staffId:worker.id }, db);
        assert.ok(advance.staff[0].lines.every(line => line.lineType !== 'staff_substitution_correction'));
        const frozenQuery = `SELECT to_jsonb(pr) AS snapshot FROM payroll_reports pr WHERE staff_id=$1 AND period_month='2099-07'`;
        const draft = (await db.query(`INSERT INTO payroll_reports(staff_id,period_month,status,net_amount,breakdown_json)
            VALUES($1,'2099-07','draft',450.35,'{}') RETURNING id`, [worker.id])).rows[0];
        await assert.rejects(updatePayrollReportStatus(draft.id, 'approved', actor), {
            code:'PAYROLL_SUBSTITUTION_CORRECTION_RECALCULATION_REQUIRED'
        });
        await db.query('UPDATE payroll_reports SET net_amount=$1, breakdown_json=$2 WHERE id=$3',
            [report.netAmount, JSON.stringify({ lines:report.lines }), draft.id]);
        await updatePayrollReportStatus(draft.id, 'approved', actor);
        const frozen = (await db.query(frozenQuery, [worker.id])).rows[0].snapshot;
        const followup = { ...base, correctedAmount:'525.01', expectedCorrectionId:accepted.id, requestKey:randomUUID() };
        await assert.rejects(attempt(followup), { code:'SUBSTITUTION_CORRECTION_PERIOD_FROZEN' });
        await db.query(`INSERT INTO payroll_period_locks(period_month,is_locked) VALUES('2099-09',true)`);
        await assert.rejects(attempt({ ...followup, postingMonth:'2099-09' }), { code:'SUBSTITUTION_CORRECTION_PERIOD_FROZEN' });
        const later = await attempt({ ...followup, postingMonth:'2099-08' });
        await db.query(`UPDATE staff SET termination_date='2099-07-31' WHERE id=$1`, [worker.id]);
        const nextMonth = await getPayrollPreview(worker.id, '2099-08', db);
        assert.equal(nextMonth.baseAmount, 0);
        assert.equal(nextMonth.netAmount, later.deltaMinor / 100);
        assert.deepEqual(nextMonth.businessContexts, ['event_genix']);
        assert.deepEqual(nextMonth.lines.map(line => line.meta.correctionId), [later.id]);
        const installment = await buildCanonicalPayrollInstallmentPreview({ month:'2099-08', staffId:worker.id }, db);
        assert.equal(installment.finalAmount, later.deltaMinor / 100);
        assert.deepEqual((await db.query(frozenQuery, [worker.id])).rows[0].snapshot, frozen);
        const history = await service.history('event_genix', agreement.id);
        assert.deepEqual(history.substitution.completion, completed.completion);
        assert.deepEqual(history.corrections.map(item => item.id), [first.id, accepted.id, later.id]);
        assert.equal(history.corrections[2].reason, base.reason);
        assert.equal(history.corrections[2].actor, actor.username);
        await assert.rejects(db.query('UPDATE staff_substitution_pay_corrections SET after_minor=0 WHERE id=$1', [later.id]), { code:'23514' });
        await assert.rejects(db.query(`INSERT INTO staff_substitution_pay_corrections
            (substitution_id,staff_id,payee,work_date,posting_month,before_minor,after_minor,actor,reason,request_key,request_hash)
            SELECT substitution_id,staff_id,'original',work_date,posting_month,before_minor,after_minor,actor,reason,$2,request_hash
            FROM staff_substitution_pay_corrections WHERE id=$1`, [later.id, randomUUID()]), { code:'23514' });
    } finally { await db.end(); }
});

test('Park applies automatic and manual original-worker adjustments to daily and monthly payroll', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    const service = createSubstitutionService({ pool: db });
    const actor = { id: 1, username: 'substitution_qa_operator', role: 'creator' };
    const { recordAttendanceClockIn, recordAttendanceClockOut } = require('../../services/hrAttendance');
    const { getPayrollPreview, getPayrollRangePreview } = require('../../services/payroll');
    const workDate = '2099-02-17';
    try {
        for (const [rateUnit, manual] of [['day', true], ['month', true], ['day', false], ['month', false]]) {
            const staff = (await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
                VALUES ($1,'reception','admin','Synthetic original',true,1200,$2,'core',false),
                       ($3,'reception','admin','Synthetic replacement',true,100,'hour','core',false)
                RETURNING id`, [`QA original ${randomUUID()}`, rateUnit, `QA substitute ${randomUUID()}`])).rows;
            const [original, replacement] = staff;
            const profile = (await db.query(`INSERT INTO payroll_profiles(title,profession_key,profile_kind,status,created_by)
                VALUES($1,'reception','shared','active',$2) RETURNING id`, [`QA projected ${rateUnit} ${randomUUID()}`, actor.username])).rows[0];
            await db.query(`INSERT INTO payroll_profile_versions(profile_id,version_number,rate_unit,default_rate,effective_from,created_by)
                VALUES($1,1,$2,1200,'2099-02-01',$3)`, [profile.id, rateUnit, actor.username]);
            await db.query(`INSERT INTO staff_payroll_profile_assignments(staff_id,profession_key,profile_id,assignment_kind,effective_from,created_by)
                VALUES($1,'reception',$2,'explicit','2099-02-01',$3)`, [original.id, profile.id, actor.username]);
            const scheme = rateUnit === 'day' ? 'per_shift' : 'monthly_fixed';
            const config = rateUnit === 'day' ? { shiftRate:1200 } : { monthlyRate:1200,
                monthlyNormConfirmed:true, monthlyNormSource:'approved_norm', monthlyNormMinutes:manual ? 240 : 480,
                monthlyNormMonth:'2099-02' };
            await db.query(`INSERT INTO payroll_schemes(staff_id,scheme_type,title,is_active,config_json,effective_from,created_by)
                VALUES($1,$2,'Synthetic compensation',true,$3,'2099-02-01',$4)`,
            [original.id, scheme, JSON.stringify(config), actor.username]);
            const shift = (await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,break_minutes,profession_key)
                VALUES($1,$2,'09:00','14:00',0,'reception') RETURNING id`, [original.id, workDate])).rows[0];
            const input = { sourceType:'hr_shift', slotKey:'partial', sourceId:String(shift.id), workDate,
                staffId:replacement.id, originalStaffId:original.id, professionKey:'reception',
                startsAt:`${workDate}T13:00:00+02:00`, endsAt:`${workDate}T14:00:00+02:00`,
                payUnit:'hour', payMode:'additional', originalTreatment:'retain',
                workload:'Synthetic last hour', reason:'Synthetic adjustment', rateMode:'individual', rate:'100', rateReason:'Synthetic hourly rate',
                ...(manual ? { originalPayAmount:'-150.05', replacementPayAmount:'75.25', payOverrideReason:'Synthetic manual amounts' } : {}) };
            const quote = await service.preview('event_genix', actor, input);
            assert.deepEqual(quote.blockers, [], rateUnit);
            assert.equal(quote.payImpact.originalReference.rateUnit, rateUnit);
            const expectedRetentionMinor = rateUnit === 'day' ? 0 : 15000;
            if (!manual) assert.equal(quote.payImpact.fixedOriginal.estimatedMinor, expectedRetentionMinor);
            const claim = await service.mutate('event_genix', actor, 'create', { input, previewFingerprint:quote.fingerprint,
                effectsAcknowledged:true, requestKey:randomUUID() });
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                const originalTime = { staffId:original.id, recordDate:workDate, performedBy:actor.username };
                const replacementTime = { staffId:replacement.id, recordDate:workDate, performedBy:actor.username };
                await recordAttendanceClockIn(client, { ...originalTime, now:`${workDate}T07:00:00Z` });
                await recordAttendanceClockOut(client, { ...originalTime, now:`${workDate}T11:00:00Z`, settlementMode:'actual_time' });
                await recordAttendanceClockIn(client, { ...replacementTime, now:`${workDate}T11:00:00Z` });
                await recordAttendanceClockOut(client, { ...replacementTime, now:`${workDate}T12:00:00Z`, settlementMode:'actual_time' });
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            } finally { client.release(); }
            const completion = await service.mutate('event_genix', actor, 'complete', { expectedVersion:1,
                workConfirmed:true, actualMinutes:60, workEvidence:'Synthetic attendance', reason:'Synthetic confirmation',
                requestKey:randomUUID() }, claim.id);
            if (!manual) {
                assert.deepEqual(completion.completion.originalFixedPay, quote.payImpact.fixedOriginal);
                const payroll = await getPayrollPreview(original.id, '2099-02', db);
                assert.deepEqual(payroll.payrollBlockingIssues, [], rateUnit);
                assert.equal(payroll.baseAmount, rateUnit === 'day' ? 1200 : 750);
                const short = await getPayrollRangePreview({ month:'2099-02',from:workDate,to:workDate,staffId:original.id }, db);
                const credit = report => report.lines.find(line => line.meta?.substitutionId === claim.id)?.amount;
                assert.equal(credit(payroll), expectedRetentionMinor / 100);
                assert.equal(credit(short.staff[0]), expectedRetentionMinor / 100);
                const history = await service.history('event_genix', claim.id);
                assert.equal(history.fixedOriginal.amountMinor, expectedRetentionMinor);
                const correction = { payee:'original', postingMonth:'2099-03', expectedCorrectionId:null, correctedAmount:'150.50',
                    reason:'Synthetic correction to frozen fixed pay', requestKey:randomUUID() };
                await assert.rejects(service.correct('event_genix',actor,claim.id,correction),
                    { code:'SUBSTITUTION_CORRECTION_PAYEE_INVALID' });
                await db.query(`INSERT INTO payroll_reports(period_month,staff_id,status,breakdown_json)
                    VALUES('2099-02',$1,'approved',$2::jsonb)`, [original.id,JSON.stringify({ lines:payroll.lines })]);
                const frozenHistory = await service.history('event_genix', claim.id);
                assert.equal(frozenHistory.fixedOriginal.frozen, true);
                assert.equal(frozenHistory.correctionPayees.find(payee => payee.role === 'original').amountMinor, expectedRetentionMinor);
                const posted = await service.correct('event_genix',actor,claim.id,correction);
                assert.equal(posted.deltaMinor, 15050 - expectedRetentionMinor);
                assert.equal(await credit(await getPayrollPreview(original.id, '2099-02', db)), expectedRetentionMinor / 100);
                const nextPayroll = await getPayrollPreview(original.id, '2099-03', db);
                assert.equal(nextPayroll.lines.find(line => line.meta?.correctionId === posted.id).amount, posted.deltaMinor / 100);
                if (rateUnit === 'month') {
                    const recipient = (await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit)
                        VALUES($1,'reception','admin','Synthetic corrected payee',true,100,'hour') RETURNING id`,
                    [`QA actual payee ${randomUUID()}`])).rows[0];
                    const replacementPayroll = await getPayrollPreview(replacement.id, '2099-02', db);
                    await db.query(`INSERT INTO payroll_reports(period_month,staff_id,status,breakdown_json)
                        VALUES('2099-02',$1,'approved',$2::jsonb)`, [replacement.id,JSON.stringify({ lines:replacementPayroll.lines })]);
                    await assert.rejects(service.previewWorkCorrection('event_genix',claim.id,recipient.id),
                        { code:'SUBSTITUTION_WORK_CORRECTION_ATTENDANCE_REQUIRED' });
                    await assert.rejects(service.previewWorkCorrection('event_genix',claim.id,replacement.id),
                        { code:'SUBSTITUTION_WORK_CORRECTION_UNCHANGED' });
                    // The isolated fixture supplies a separately verified time record for the worker who actually covered the slot.
                    const attendance = (await db.query(`INSERT INTO hr_time_records(staff_id,record_date,clock_in,clock_out,
                        planned_start,planned_end,total_worked_minutes,status,business_context,compensation_snapshot)
                        SELECT $1,record_date,clock_in,clock_out,planned_start,planned_end,total_worked_minutes,status,business_context,compensation_snapshot
                        FROM hr_time_records WHERE id=$2 RETURNING id`, [recipient.id,completion.completion.attendanceId])).rows[0];
                    const options = await service.previewWorkCorrection('event_genix',claim.id,recipient.id);
                    assert.equal(options.attendanceId,attendance.id);
                    assert.equal(options.actualMinutes,60);
                    const body = {...options,postingMonth:'2099-03',correctedAmount:'85.25',reason:'Synthetic confirmed replacement',
                        requestKey:randomUUID()};
                    const [updated,replayed] = await Promise.all([service.correctWork('event_genix',actor,claim.id,body),
                        service.correctWork('event_genix',actor,claim.id,body)]);
                    assert.equal(updated.id,replayed.id);
                    const workHistory = await service.history('event_genix',claim.id);
                    assert.equal(workHistory.workCorrection.correctedAttendanceId,attendance.id);
                    assert.equal(workHistory.workCorrection.sourceAttendanceId,completion.completion.attendanceId);
                    assert.equal(workHistory.workCorrection.actor,actor.username);
                    assert.deepEqual(workHistory.substitution.completion,completion.completion);
                    const correctionLines = report => report.lines.filter(line => line.lineType === 'staff_substitution_correction')
                        .map(line => line.amount);
                    assert.deepEqual(correctionLines(await getPayrollPreview(replacement.id,'2099-03',db)),[-100]);
                    assert.deepEqual(correctionLines(await getPayrollPreview(recipient.id,'2099-03',db)),[85.25]);
                    const snapshot = (await db.query(`SELECT breakdown_json FROM payroll_reports WHERE period_month='2099-02' AND staff_id=$1`,
                        [replacement.id])).rows[0].breakdown_json;
                    assert.deepEqual(snapshot.lines,JSON.parse(JSON.stringify(replacementPayroll.lines)));
                }
                continue;
            }
            assert.equal(completion.completion.originalPay.amountMinor, -15005);
            assert.equal(completion.completion.amountMinor, 7525);
            const report = await getPayrollPreview(original.id, '2099-02', db);
            assert.deepEqual(report.payrollBlockingIssues, [], rateUnit);
            const lines = report.lines.filter(line => line.lineType === 'staff_substitution');
            assert.deepEqual(lines.map(line => [line.meta.substitutionId, line.amount]), [[claim.id, -150.05]]);
            assert.equal(report.baseAmount, 1049.95);
            const correctionInput = { postingMonth:'2099-02', expectedCorrectionId:null };
            const [originalCorrection, replacementCorrection] = await Promise.all([
                service.correct('event_genix', actor, claim.id, {
                    ...correctionInput, payee:'original', correctedAmount:'-120.01',
                    reason:'Synthetic original amount correction', requestKey:randomUUID()
                }),
                service.correct('event_genix', actor, claim.id, {
                    ...correctionInput, payee:'replacement', correctedAmount:'60.10',
                    reason:'Synthetic replacement amount correction', requestKey:randomUUID()
                })
            ]);
            assert.equal(originalCorrection.deltaMinor, 3004);
            assert.equal(replacementCorrection.deltaMinor, -1515);
            const correctedReport = await getPayrollPreview(original.id, '2099-02', db);
            assert.equal(correctedReport.baseAmount, report.baseAmount);
            assert.equal(correctedReport.netAmount, 1079.99);
            const replacementReport = await getPayrollPreview(replacement.id, '2099-02', db);
            const corrections = report => report.lines.filter(line => line.lineType === 'staff_substitution_correction')
                .map(line => [line.meta.correctionId, line.amount]);
            assert.deepEqual(corrections(correctedReport), [[originalCorrection.id, 30.04]]);
            assert.deepEqual(corrections(replacementReport), [[replacementCorrection.id, -15.15]]);
            const history = await service.history('event_genix', claim.id);
            assert.deepEqual(history.substitution.completion, completion.completion);
            assert.deepEqual(history.corrections.map(item => item.id).sort(),
                [originalCorrection.id, replacementCorrection.id].sort());
        }
    } finally { await db.end(); }
});

test('Park registers and substitutes typed operational tasks without transferring source authority', { skip:!enabled }, async () => {
    const db = new Pool({ connectionString:process.env.TEST_DATABASE_URL, ssl:false });
    const actor = { id:1, username:'substitution_qa_operator', role:'creator' };
    const service = createSubstitutionService({pool:db});
    const workDate = '2099-04-20';
    try {
        const workers = [];
        for (const role of ['original','replacement']) {
            const staff = (await db.query(`INSERT INTO staff(name,role_type,department,position,is_active,hourly_rate,rate_unit,hr_pool_status,is_freelance)
                VALUES($1,'manager','admin',$2,true,100,'hour','core',false) RETURNING id`, [`QA ${randomUUID()}`,role])).rows[0];
            const user = (await db.query(`INSERT INTO users(username,password_hash,name,role,is_active)
                VALUES($1,'synthetic-no-login',$2,'senior_manager',true) RETURNING id`, [`qa_${randomUUID()}`,`Synthetic ${role}`])).rows[0];
            await db.query('INSERT INTO employee_profiles(user_id,staff_id,full_name,is_active) VALUES($1,$2,$3,true)',[user.id,staff.id,role]);
            workers.push({staffId:staff.id,userId:user.id});
        }
        const [original,replacement] = workers;
        const customer = (await db.query("INSERT INTO customers(name,business_context) VALUES('Synthetic Park contact','event_genix') RETURNING id")).rows[0];
        const ticket = (await db.query(`INSERT INTO support_tickets(ticket_number,subject,customer_id,assigned_to)
            VALUES($1,'Synthetic request',$2,'legacy text') RETURNING id`, [`T-${randomUUID().slice(0,8)}`,customer.id])).rows[0];
        const content = (await db.query(`INSERT INTO content_items(title,category,assigned_to)
            VALUES('Synthetic draft','test','legacy text') RETURNING id`)).rows[0];
        const course = (await db.query(`INSERT INTO training_courses(title,instructor_id,source)
            VALUES('Synthetic Park course',$1,'hr_profession_seed') RETURNING id`,[original.userId])).rows[0];
        const lecture = (await db.query(`INSERT INTO training_course_lectures(course_id,title,scheduled_date)
            VALUES($1,'Synthetic dated delivery',$2) RETURNING id`,[course.id,workDate])).rows[0];
        const report = (await db.query(`INSERT INTO reports(type,description,business_context)
            VALUES('expense','Synthetic preparation','event_genix') RETURNING id`)).rows[0];
        const darReport = (await db.query(`INSERT INTO reports(type,description,business_context)
            VALUES('expense','Synthetic other business','dar') RETURNING id`)).rows[0];
        const route = '/api/staff-substitutions/operational-work';
        const register = (sourceType,sourceId,date=workDate) => authRequest('POST',route,
            {sourceType,sourceId,workDate:date,staffId:original.staffId,requestKey:randomUUID()});
        assert.equal((await register('report_preparation',darReport.id)).status,404);
        assert.equal((await register('training_delivery',lecture.id,'2099-04-21')).status,404);
        for (const [sourceType,sourceId] of [
            ['support_ticket',ticket.id],['content_item',content.id],['training_delivery',lecture.id],['report_preparation',report.id]
        ]) {
            const registered = await register(sourceType,sourceId);
            assert.equal(registered.status,200,`${sourceType} ${JSON.stringify(registered.data)}`);
            const { taskId } = registered.data.data;
            assert.deepEqual((await register(sourceType,sourceId)).data.data,{taskId,created:false});
            const options = await authRequest('GET',`/api/staff-substitutions/sources?sourceType=task&workDate=${workDate}&originalStaffId=${original.staffId}`);
            assert.ok(options.data.data.some(item => item.id === String(taskId)),JSON.stringify(options.data));
            const input = {sourceType:'task',sourceId:String(taskId),workDate,originalStaffId:original.staffId,staffId:replacement.staffId,
                professionKey:'manager',payUnit:'fixed',payMode:'additional',originalTreatment:'retain',rateMode:'individual',
                rate:'100',rateReason:'Synthetic rate',reason:'Synthetic change',workload:'Synthetic operational action',
                temporaryAdmission:true,admissionReason:'Synthetic scope readiness'};
            const quote = await service.preview('event_genix',actor,input);
            assert.deepEqual(quote.blockers,[],JSON.stringify(quote));
            assert.deepEqual(quote.evidence.source.workBinding,{source_type:sourceType,source_id:sourceId,work_date:workDate});
            const saved = await service.mutate('event_genix',actor,'create',{input,previewFingerprint:quote.fingerprint,
                effectsAcknowledged:true,requestKey:randomUUID()});
            const owner = async () => (await db.query('SELECT owner_user_id FROM tasks WHERE id=$1',[taskId])).rows[0].owner_user_id;
            assert.equal(await owner(),replacement.userId);
            await service.mutate('event_genix',actor,'cancel',{expectedVersion:1,reason:'Synthetic restoration',requestKey:randomUUID()},saved.id);
            assert.equal(await owner(),original.userId);
        }
        assert.deepEqual((await db.query('SELECT assigned_to,status FROM support_tickets WHERE id=$1',[ticket.id])).rows[0],
            {assigned_to:'legacy text',status:'open'});
        assert.deepEqual((await db.query('SELECT assigned_to,status,reviewed_by FROM content_items WHERE id=$1',[content.id])).rows[0],
            {assigned_to:'legacy text',status:'draft',reviewed_by:null});
        assert.equal((await db.query('SELECT instructor_id FROM training_courses WHERE id=$1',[course.id])).rows[0].instructor_id,original.userId);
        assert.deepEqual((await db.query('SELECT assigned_to,approval_task_id FROM reports WHERE id=$1',[report.id])).rows[0],
            {assigned_to:null,approval_task_id:null});
        const approval = (await db.query(`INSERT INTO tasks(title,owner_user_id,business_context,source_type,source_id)
            VALUES('Synthetic report approval',$1,'event_genix','report',$2) RETURNING id`,[original.userId,String(report.id)])).rows[0];
        const preview = await service.preview('event_genix',actor,{sourceType:'task',sourceId:String(approval.id),workDate,
            originalStaffId:original.staffId,staffId:replacement.staffId,professionKey:'manager',payUnit:'fixed',payMode:'additional',
            originalTreatment:'retain',rateMode:'individual',rate:'100',rateReason:'Synthetic rate',reason:'Synthetic change',
            workload:'Synthetic approval',temporaryAdmission:true,admissionReason:'Synthetic readiness'});
        assert.ok(preview.blockers.some(item => item.code === 'SUBSTITUTION_REPORT_APPROVAL_PROTECTED'));
    } finally { await db.end(); }
});

test('DAR substitutes one lesson occurrence and accrues teacher pay inside DAR', { skip: !enabled }, async () => {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    const api = (method, path, body) => authRequest(method, `/api/staff-substitutions${path}${path.includes('?') ? '&' : '?'}businessContext=dar`, body);
    try {
        await db.query(`INSERT INTO settings(key,value) VALUES ('timeline_display:dar',$1)
            ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify({ mode: 'education' })]);
        const cabinet = await authRequest('PUT', '/api/business/cabinet?businessContext=dar',
            { businessType: 'education', timelineMode: 'education', resourceModel: 'cabinet' });
        assert.equal(cabinet.status, 200, JSON.stringify(cabinet.data));
        const teachers = (await db.query(`INSERT INTO staff(name,department,position,is_active)
            VALUES('QA DAR original','education','Teacher',true),('QA DAR replacement','education','Teacher',true),
                ('QA DAR outsider','education','Teacher',true) RETURNING id,name`)).rows;
        const [original, replacement, outsider] = teachers;
        await db.query("INSERT INTO education_teacher_memberships(business_context,staff_id) VALUES('dar',$1),('dar',$2)",
            [original.id, replacement.id]);
        const date = '2099-02-10';
        const lessonId = `DAR-${randomUUID()}`;
        const siblingId = `DAR-${randomUUID()}`;
        const seriesId = randomUUID();
        const lesson = { mode: 'education_lesson', teacherId: String(original.id), teacherName: original.name, title: 'Synthetic lesson', seriesId };
        const extra = { educationLesson: lesson, education_lesson: { ...lesson, legacyMarker: true },
            bookingWorkspace: { lesson: { ...lesson, workspaceMarker: true } } };
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,extra_data)
             VALUES($1,$3,'10:00',60,'edu-cabinet-1','confirmed','dar','Кабінет 1',$4),
                   ($2,$3,'11:00',60,'edu-cabinet-1','confirmed','dar','Кабінет 1',$4)`,
        [lessonId, siblingId, date, extra]);
        const input = { sourceType: 'education_lesson', sourceId: lessonId, workDate: date, staffId: replacement.id,
            originalStaffId: original.id, professionKey: 'teacher', startsAt: '2099-02-10T10:00:00+02:00',
            endsAt: '2099-02-10T11:00:00+02:00', payUnit: 'hour', payMode: 'additional', originalTreatment: 'retain',
            rateMode: 'individual', rate: '325.50', workload: 'Synthetic class', reason: 'Synthetic substitution',
            rateReason: 'Synthetic agreed rate' };
        const catalog = await api('GET', '/catalog');
        assert.equal(catalog.status, 200, JSON.stringify(catalog.data));
        assert.deepEqual(catalog.data.data.staff.map(row => row.id).filter(id => teachers.some(teacher => teacher.id === id)).sort(),
            [original.id, replacement.id].sort());
        const sources = await api('GET', `/sources?sourceType=education_lesson&originalStaffId=${original.id}&workDate=${date}`);
        assert.equal(sources.status, 200, JSON.stringify(sources.data));
        assert.ok(sources.data.data.some(row => row.id === lessonId && row.startTime === '10:00'));
        const outside = await api('POST', '/preview', { input: { ...input, staffId: outsider.id } });
        assert.ok(outside.data.data?.blockers?.some(item => item.code === 'DAR_TEACHER_REQUIRED'));
        const preview = async terms => {
            const response = await api('POST', '/preview', { input: terms });
            assert.equal(response.status, 200, JSON.stringify(response.data));
            return response.data.data;
        };
        const rateInput = { staffId: replacement.id, effectiveFrom: '2099-02-01', payUnit: 'hour', rate: '320.25',
            reason: 'Synthetic dated rate' };
        const rate = await api('POST', '/teacher-rates', rateInput);
        assert.equal(rate.status, 200, JSON.stringify(rate.data));
        assert.equal((await api('POST', '/teacher-rates', rateInput)).data.data.rateMinor, 32025);
        assert.equal((await api('POST', '/teacher-rates', { ...rateInput, rate: '321' })).status, 409);
        const standard = await preview({ ...input, rateMode: 'standard' });
        assert.equal(standard.estimateMinor, 32025);
        assert.equal(standard.rate.source, 'dar_teacher_rate');
        const ratesPath = `/teacher-rates?staffId=${replacement.id}`;
        assert.equal((await api('GET', ratesPath)).data.data[0].rateMinor, 32025);
        assert.equal((await authRequest('GET', `/api/staff-substitutions${ratesPath}`)).status, 403);
        const quote = await preview(input);
        assert.deepEqual(quote.blockers, []);
        assert.equal(quote.estimateMinor, 32550);
        const request = { input, previewFingerprint: quote.fingerprint, effectsAcknowledged: true, requestKey: randomUUID() };
        const busyId = `DAR-${randomUUID()}`;
        await db.query(`INSERT INTO bookings(id,date,time,duration,line_id,status,business_context,room,extra_data)
            VALUES($1,$2,'10:30',60,'edu-cabinet-2','confirmed','dar','Кабінет 2',$3)`, [busyId, date,
            { educationLesson: { ...lesson, teacherId: String(replacement.id), teacherName: replacement.name } }]);
        assert.ok((await preview(input)).blockers.some(item => item.code === 'DAR_TEACHER_CONFLICT'));
        assert.equal((await api('POST', '/', request)).data.code, 'SUBSTITUTION_PREVIEW_STALE');
        await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [busyId]);
        const create = await api('POST', '/', request);
        assert.equal(create.status, 200, JSON.stringify(create.data));
        const id = create.data.data.id;
        assert.equal((await api('POST', '/', request)).data.data.id, id);
        const metadata = async bookingId => (await db.query('SELECT extra_data FROM bookings WHERE id=$1', [bookingId])).rows[0].extra_data;
        const updated = await metadata(lessonId);
        for (const entry of [updated.educationLesson, updated.education_lesson, updated.bookingWorkspace.lesson]) {
            assert.equal(entry.teacherId, String(replacement.id));
            assert.equal(entry.seriesId, seriesId);
        }
        assert.equal(updated.education_lesson.legacyMarker, true);
        assert.equal(updated.bookingWorkspace.lesson.workspaceMarker, true);
        assert.deepEqual(await metadata(siblingId), extra);
        await assert.rejects(db.query("UPDATE bookings SET time='10:15' WHERE id=$1", [lessonId]), { constraint: 'booking_substitution_active_guard' });
        assert.equal((await authRequest('GET', `/api/staff-substitutions/${id}/history`)).status, 404);
        const deleteLesson = await authRequest('DELETE', `/api/bookings/${lessonId}?businessContext=dar`);
        assert.equal(deleteLesson.status, 409, JSON.stringify(deleteLesson.data));
        assert.equal(deleteLesson.data.code, 'BOOKING_SUBSTITUTION_ACTIVE');
        const cancelSeries = await authRequest('POST', `/api/bookings/education-series/${seriesId}/cancel?businessContext=dar`, { scope: 'all' });
        assert.equal(cancelSeries.status, 409, JSON.stringify(cancelSeries.data));
        assert.equal(cancelSeries.data.code, 'BOOKING_SUBSTITUTION_ACTIVE');
        assert.equal((await db.query('SELECT status FROM bookings WHERE id=$1', [siblingId])).rows[0].status, 'confirmed');
        const cancel = await api('POST', `/${id}/cancel`, { requestKey: randomUUID(), expectedVersion: 1, reason: 'Synthetic restore' });
        assert.equal(cancel.status, 200, JSON.stringify(cancel.data));
        assert.deepEqual(await metadata(lessonId), extra);
        const second = await api('POST', '/', { ...request, requestKey: randomUUID(), previewFingerprint: (await preview(input)).fingerprint });
        assert.equal(second.status, 200);
        const newId = second.data.data.id;
        const finish = { expectedVersion: 1, requestKey: randomUUID(), reason: 'Synthetic confirmation',
            workConfirmed: true, workEvidence: 'Confirmed synthetic class', actualMinutes: 60 };
        const completed = await api('POST', `/${newId}/complete`, finish);
        assert.equal(completed.status, 200, JSON.stringify(completed.data));
        assert.equal(completed.data.data.completion.amountMinor, 32550);
        assert.deepEqual((await api('POST', `/${newId}/complete`, finish)).data, completed.data);
        const accruals = await api('GET', `/accruals?from=${date}&to=${date}`);
        assert.equal(accruals.status, 200);
        assert.equal(accruals.data.data.totalMinor, 32550);
        assert.equal(accruals.data.data.rows.length, 1);
        assert.equal(accruals.data.data.rows[0].id, String(newId));
        assert.equal(accruals.data.data.rows[0].lessonId, lessonId);
        const history = await api('GET', `/${accruals.data.data.rows[0].id}/history`);
        assert.equal(history.status, 200, JSON.stringify(history.data));
        assert.equal(history.data.data.substitution.input.sourceId, lessonId);
        assert.equal(history.data.data.substitution.completion.amountMinor, 32550);
        const parkHistory = await authRequest('GET', `/api/staff-substitutions/${newId}/history?businessContext=event_genix`);
        assert.ok([403, 404].includes(parkHistory.status));
        const park = await require('../../services/staffSubstitutionPayroll').loadPayrollSubstitutions(db, [replacement.id], date, date);
        assert.equal(park.size, 0);
        assert.ok((await preview({ ...input, originalStaffId: replacement.id, staffId: original.id })).blockers
            .some(item => item.code === 'SUBSTITUTION_DUPLICATE'));

        if (process.env.RUN_SUBSTITUTION_BROWSER === 'true') {
            const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
            const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
            try {
                const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
                const appOrigin = new URL(process.env.TEST_URL).origin;
                await context.route(url => url.origin !== appOrigin, route => route.abort());
                const page = await context.newPage();
                page.setDefaultTimeout(20000);
                await page.goto(process.env.TEST_URL, { waitUntil: 'commit' });
                await page.locator('#username').fill(process.env.TEST_USER);
                await page.locator('#password').fill(process.env.TEST_PASS);
                await page.locator('#loginForm button[type="submit"]').click();
                await page.locator('#mainApp').waitFor({ state: 'visible' });
                await page.goto(`${process.env.TEST_URL}/hr?businessContext=event_genix#schedule`, { waitUntil: 'commit' });
                const parkCatalog = page.waitForResponse(response => {
                    const url = new URL(response.url());
                    return url.pathname === '/api/staff-substitutions/catalog' && url.searchParams.get('businessContext') === 'event_genix';
                });
                await page.getByRole('button', { name: 'Інші дії з підмінами', exact: true }).click();
                await page.getByRole('menuitem', { name: 'Журнал підмін', exact: true }).click();
                assert.equal((await parkCatalog).ok(), true);
                await page.getByRole('combobox', { name: 'Працівник', exact: true }).waitFor();
                await page.goto(`${process.env.TEST_URL}/?businessContext=dar&date=${date}`, { waitUntil: 'commit' });
                const container = page.locator('#staffSubstitutionActions');
                await container.getByRole('button', { name: 'Підміни викладачів' }).waitFor();
                await container.getByRole('button', { name: 'Нарахування за підміни' }).click();
                const modal = page.locator('.form-modal-overlay:not(.confirm-exit)');
                await modal.locator('[data-key="from"]').fill(date);
                await modal.locator('[data-key="to"]').fill(date);
                await modal.getByRole('button', { name: 'Продовжити' }).click();
                const report = modal.locator('.form-modal-note');
                await report.filter({ hasText: /QA DAR replacement/ }).waitFor();
                assert.ok((await report.innerText()).includes(`заняття №${lessonId} · підміна №${newId}`));
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                const output = require('node:path').join(__dirname, '../../output/substitution-browser');
                await require('node:fs/promises').mkdir(output, { recursive: true });
                await page.screenshot({ path: require('node:path').join(output, 'dar-actual-mobile-accruals.png') });
                assert.equal(await modal.getByRole('combobox', { name: /^Підміна/ }).inputValue(), String(newId));
                await modal.getByRole('button', { name: 'Відкрити підміну' }).click();
                const details = page.getByRole('dialog', { name: `Підміна #${newId} · Виконано` });
                await details.getByText(/Факт: 325,50/).waitFor();
                assert.equal(await details.getByRole('button').count(), 1);
                await details.screenshot({ path: require('node:path').join(output, 'dar-actual-mobile-accrual-history.png') });
                await details.getByRole('button', { name: 'Закрити' }).click();
            } finally {
                await browser.close();
            }
        }
    } finally {
        await db.end();
    }
});
