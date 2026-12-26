'use strict';
const { before, after, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { loadPayrollConditionContext, resolvePayrollConditions, getPayrollDayConditions, savePayrollDayException } = require('../../services/hrPayrollConditions');
const { recordAttendanceClockIn, recordAttendanceClockOut, buildAttendanceCompensationPlanSnapshot } = require('../../services/hrAttendance');
const { lockAttendanceWriteTarget } = require('../../services/attendanceWriteLock');
const { calculateConditionSnapshots } = require('../../services/payrollConditionCalculation');
const { saveHrShiftDayPlan, loadHrShiftDayPlan } = require('../../services/hrShiftSegments');
const { checkHrAutoClose } = require('../../services/hr');
const { authRequest } = require('../helpers');
const enabled = process.env.RUN_PAYROLL_PROFILES_INTEGRATION === 'true';
describe('HR PAY dated conditions on disposable PostgreSQL', { skip: !enabled, concurrency: 1 }, () => {
    let db, staffId, profession, extraProfession, profileId;
    const date = '2198-10-03';
    const actor = { username: 'isolated_hr_pay' };
    before(async () => {
        assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
        assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
        const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
        db = new Pool({ connectionString: target.url.toString(), ssl: target.isLocal ? false : { rejectUnauthorized: false }, max: 5 });
        const suffix = `${process.pid}_${Date.now()}`;
        profession = `pay_base_${suffix}`.slice(0, 30); extraProfession = `pay_extra_${suffix}`.slice(0, 30);
        await db.query(`INSERT INTO hr_professions (key,title,department) VALUES ($1,'Synthetic base','QA'),($2,'Synthetic extra','QA')`, [profession, extraProfession]);
        staffId = Number((await db.query(`INSERT INTO staff (name,department,position,role_type,hourly_rate,rate_unit,is_active,secondary_professions)
            VALUES ('Synthetic HR PAY','qa','Synthetic',$1,100,'hour',true,$2::jsonb) RETURNING id`, [profession, JSON.stringify([extraProfession])])).rows[0].id);
        await db.query(`INSERT INTO staff_role_assignments (staff_id,profession_key,is_primary,status,admission_status,internship_status,created_by,updated_by)
            VALUES ($1,$2,true,'active','approved','none','isolated_hr_pay','isolated_hr_pay'),
            ($1,$3,false,'active','approved','none','isolated_hr_pay','isolated_hr_pay')`, [staffId, profession, extraProfession]);
        profileId = Number((await db.query(`INSERT INTO payroll_profiles (title,profession_key,profile_kind,is_default_for_profession,status,created_by)
            VALUES ('Synthetic daily extra',$1,'shared',true,'active','isolated_hr_pay') RETURNING id`, [extraProfession])).rows[0].id);
        await db.query(`INSERT INTO payroll_profile_versions (profile_id,version_number,rate_unit,default_rate,effective_from,created_by)
            VALUES ($1,1,'day',500,'2198-01-01','isolated_hr_pay')`, [profileId]);
    });
    // The runner owns and drops the entire disposable schema; append-only journals are never deleted individually.
    after(async () => { await db?.end(); });
    const payload = (overrides = {}) => ({ staffId, professionKey: profession, workDate: date,
        purpose: 'base_replacement', expectedVersion: 0, rate: 120, rateUnit: 'hour',
        reason: 'Synthetic one-day coverage', idempotencyKey: 'conditions-first', ...overrides });

    test('the manual endpoint ends the selected prior-date record when another shift is open today', async () => {
        const { rows: [dates] } = await db.query(`SELECT
            (now() AT TIME ZONE 'Europe/Kyiv')::date::text AS today,
            ((now() AT TIME ZONE 'Europe/Kyiv')::date - 1)::text AS previous`);
        const { rows } = await db.query(`INSERT INTO hr_time_records
            (staff_id, record_date, clock_in, planned_start, planned_end, status, business_context)
            VALUES ($1, $2::date, (($2::date + TIME '22:00') AT TIME ZONE 'Europe/Kyiv'),
                '22:00', '02:00', 'present', 'event_genix'),
                ($1, $3::date, clock_timestamp(), '09:00', '18:00', 'present', 'event_genix')
            RETURNING id, record_date::text AS record_date, clock_in`, [staffId, dates.previous, dates.today]);
        const previous = rows.find(row => row.record_date === dates.previous);
        const current = rows.find(row => row.record_date === dates.today);
        const response = await authRequest('POST', '/api/hr/clock-out', {
            staff_id: staffId, record_id: previous.id, clock_in: previous.clock_in.toISOString(),
            settlement_mode: 'actual_time'
        });
        assert.equal(response.status, 200, JSON.stringify({ error: response.data?.error, code: response.data?.code }));
        assert.equal(response.data.data.id, previous.id);
        assert.ok(response.data.data.clock_out);
        assert.equal((await db.query('SELECT clock_out FROM hr_time_records WHERE id = $1', [current.id])).rows[0].clock_out, null);
    });

    test('round-trips explicit night segments and freezes them when the employee arrives', async () => {
        const workDate = '2198-10-11';
        const copyDate = '2198-10-18';
        for (const day of [workDate, copyDate]) {
            await savePayrollDayException(db, payload({ workDate: day, professionKey: extraProfession,
                purpose: 'additional', rate: 200, idempotencyKey: `night-additional-${day}` }), actor);
        }
        const segments = [
            { professionKey: profession, shiftStart: '22:00', shiftEnd: '01:00', startDayOffset: 0, endDayOffset: 1,
                additionalRoles: [{ professionKey: extraProfession, compensationMode: 'paid_hourly', payMultiplier: 0.5 }] },
            { professionKey: extraProfession, shiftStart: '01:00', shiftEnd: '03:00', startDayOffset: 1, endDayOffset: 1 }
        ];
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await saveHrShiftDayPlan(client, { staffId, shiftDate: workDate, performedBy: actor.username,
                payload: { status: 'working', primaryProfessionKey: profession, segments } });
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
        const loaded = await loadHrShiftDayPlan(db, { staffId, shiftDate: workDate });
        assert.equal(loaded.plan.plannedMinutes, 300);
        const offsets = items => items.map(({ startDayOffset, endDayOffset }) => [startDayOffset, endDayOffset]);
        assert.deepEqual(offsets(loaded.plan.segments), [[0, 1], [1, 1]]);
        const legacyClient = await db.connect();
        try {
            await legacyClient.query('BEGIN');
            await assert.rejects(saveHrShiftDayPlan(legacyClient, { staffId, shiftDate: workDate,
                payload: { status: 'working', primaryProfessionKey: profession, segments: [
                    { professionKey: profession, shiftStart: '22:00', shiftEnd: '01:00' }
                ] } }), { code: 'HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT' });
        } finally {
            await legacyClient.query('ROLLBACK').catch(() => {});
            legacyClient.release();
        }
        const afterLegacyWrite = (await loadHrShiftDayPlan(db, { staffId, shiftDate: workDate })).plan;
        assert.deepEqual(offsets(afterLegacyWrite.segments), [[0, 1], [1, 1]]);
        const copied = await authRequest('POST', '/api/hr/shifts/copy-week', {
            source_week: workDate, target_week: copyDate
        });
        assert.equal(copied.status, 200, JSON.stringify({ error: copied.data?.error, code: copied.data?.code }));
        const copiedPlan = (await loadHrShiftDayPlan(db, { staffId, shiftDate: copyDate })).plan;
        assert.equal(copiedPlan.plannedMinutes, 300);
        assert.deepEqual(offsets(copiedPlan.segments), [[0, 1], [1, 1]]);
        assert.equal(copiedPlan.segments[0].additionalRoles[0].payMultiplier, 0.5);
        const local = async (day, time) => (await db.query(
            "SELECT ((($1::date + $2::integer) + $3::time) AT TIME ZONE 'Europe/Kyiv') AS timestamp", [workDate, day, time]
        )).rows[0].timestamp;
        const clockIn = await local(0, '22:00');
        await recordAttendanceClockIn(db, { staffId, recordDate: workDate, now: clockIn, performedBy: actor.username });
        const departure = await recordAttendanceClockOut(db, { staffId, recordDate: workDate, now: await local(1, '03:00'),
            clockIn, performedBy: actor.username, settlementMode: 'actual_time' });
        const additional = departure.record.compensation_snapshot.compensationAllocations
            .find(allocation => allocation.allocationType === 'simultaneous_additional');
        assert.equal(additional?.actualMinutes, 180);
        assert.equal(additional.payMultiplier, 0.5);
        const metrics = (await require('../../services/payroll').loadPayrollAttendanceMetrics(
            { staffIds: [staffId], from: workDate, to: workDate }, db)).get(staffId);
        assert.equal(metrics.physicalMinutes, 300);
    });

    test('records multiple factual breaks and requires explicit confirmation after departure', async () => {
        const { rows: [record] } = await db.query(`INSERT INTO hr_time_records
            (staff_id, record_date, clock_in, status, business_context)
            VALUES ($1, (now() AT TIME ZONE 'Europe/Kyiv')::date - 2,
                clock_timestamp() - INTERVAL '1 hour', 'present', 'event_genix')
            RETURNING id, record_date::text AS record_date, updated_at::text AS record_version`, [staffId]);
        const endpoint = `/api/hr/records/${record.id}/correct`;
        const request = (action, version, extra) => authRequest('PUT', endpoint, {
            record_version: version, break_action: action, ...extra
        });
        const update = async (action, version, extra) => {
            const result = await request(action, version, extra);
            assert.equal(result.status, 200, JSON.stringify({ error: result.data?.error, code: result.data?.code }));
            return result.data.data;
        };
        const attempts = await Promise.all([request('start', record.record_version), request('start', record.record_version)]);
        assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
        assert.equal(attempts.find(response => response.status === 409).data.code, 'ATTENDANCE_BREAK_STALE');
        const first = attempts.find(response => response.status === 200).data.data;
        assert.equal(first.break_intervals[0].endedAt, null);
        const duplicate = await request('start', first.record_version);
        assert.equal(duplicate.data.code, 'ATTENDANCE_BREAK_CANNOT_START');
        const ended = await update('finish', first.record_version);
        assert.ok(ended.break_intervals[0].endedAt);
        const second = await update('start', ended.record_version);
        const { rows: [departure] } = await db.query(
            'SELECT clock_timestamp() AS time');
        await recordAttendanceClockOut(db, { staffId, recordDate: record.record_date,
            now: departure.time, performedBy: actor.username });
        const load = async () => (await db.query(
            `SELECT *, updated_at::text AS record_version FROM hr_time_records WHERE id = $1`, [record.id]
        )).rows[0];
        const closed = await load();
        assert.ok(closed.clock_out);
        assert.equal(closed.break_intervals[1].endedAt, null);
        const ordinaryFinish = await request('finish', closed.record_version);
        assert.equal(ordinaryFinish.data.code, 'ATTENDANCE_BREAK_CONFIRM_REQUIRED');
        const confirmed = await update('confirm', closed.record_version, {
            notes: 'Synthetic check of factual return', break_ended_at: departure.time.toISOString()
        });
        assert.equal(confirmed.break_intervals.length, 2);
        assert.equal(confirmed.break_intervals[1].startedAt, second.break_intervals[1].startedAt);
        assert.equal(confirmed.break_intervals[1].endedAt, departure.time.toISOString());
        const after = await load();
        assert.equal(after.total_worked_minutes, closed.total_worked_minutes);
        assert.deepEqual(after.compensation_snapshot, closed.compensation_snapshot);
        const { rows: audits } = await db.query(`SELECT details FROM hr_audit_log
            WHERE action = 'attendance_break' AND details->>'recordId' = $1 ORDER BY id`, [String(record.id)]);
        assert.deepEqual(audits.map(row => row.details.action), ['start', 'finish', 'start', 'confirm']);
        assert.equal(audits.at(-1).details.reason, 'Synthetic check of factual return');
    });

    test('break limits follow the longer night profession, only warn and leave pay facts unchanged', async () => {
        const workDate = '2198-10-24';
        const catalog = (await authRequest('GET', '/api/hr/professions')).data.data;
        const extra = catalog.find(item => item.key === extraProfession);
        const saveLimits = async limits => {
            const saved = await authRequest('PUT', `/api/hr/professions/${extra.id}`, { title: extra.title, department: extra.department, ...limits });
            assert.equal(saved.status, 200, JSON.stringify(saved.data));
            const { rows: [row] } = await db.query('SELECT break_max_count, break_max_total_minutes FROM hr_professions WHERE id = $1', [extra.id]);
            return [row.break_max_count, row.break_max_total_minutes];
        };
        assert.deepEqual(await saveLimits({}), [null, null], 'nothing is seeded');
        assert.equal((await authRequest('PUT', `/api/hr/professions/${extra.id}`, { title: extra.title, breakMaxCount: 0 })).status, 400);
        assert.deepEqual(await saveLimits({ breakMaxCount: 1, breakMaxTotalMinutes: 20 }), [1, 20]);

        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await saveHrShiftDayPlan(client, { staffId, shiftDate: workDate, performedBy: actor.username,
                payload: { status: 'working', primaryProfessionKey: profession, segments: [
                    { professionKey: profession, shiftStart: '22:00', shiftEnd: '01:00', startDayOffset: 0, endDayOffset: 1 },
                    { professionKey: extraProfession, shiftStart: '01:00', shiftEnd: '06:00', startDayOffset: 1, endDayOffset: 1 }
                ] } });
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
        const local = async (day, time) => (await db.query(
            "SELECT ((($1::date + $2::integer) + $3::time) AT TIME ZONE 'Europe/Kyiv') AS timestamp", [workDate, day, time]
        )).rows[0].timestamp;
        // The endpoint uses the database clock, so the arrival is recorded as an hour ago on that planned day.
        const { rows: [record] } = await db.query(`INSERT INTO hr_time_records (staff_id, record_date, clock_in, status, business_context)
            VALUES ($1, $2::date, clock_timestamp() - INTERVAL '1 hour', 'present', 'event_genix')
            RETURNING id, updated_at::text AS version`, [staffId, workDate]);
        let version = record.version;
        const act = async action => {
            const result = await authRequest('PUT', `/api/hr/records/${record.id}/correct`, { record_version: version, break_action: action });
            assert.equal(result.status, 200, JSON.stringify(result.data));
            version = result.data.data.record_version;
            return result.data.data;
        };
        assert.deepEqual((await act('start')).break_warnings, []);
        assert.deepEqual(await saveLimits({ breakMaxCount: 5 }), [5, 20], 'an omitted limit is kept');
        await act('finish');
        // Breaks under a minute are hidden as accidental, so give the first one a real length.
        version = (await db.query(`UPDATE hr_time_records SET break_intervals = jsonb_build_array(jsonb_build_object(
                'startedAt', to_char((clock_timestamp() - INTERVAL '40 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'endedAt', to_char((clock_timestamp() - INTERVAL '10 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
            WHERE id = $1 RETURNING updated_at::text AS version`, [record.id])).rows[0].version;
        const second = await act('start');
        assert.equal(second.break_intervals.length, 2, 'the over-limit break has started');
        assert.deepEqual(second.break_warnings, ['Перевищено ліміт перерв: 2 з 1 за зміну', 'Перевищено ліміт часу перерв: 30 хв з 20 хв']);
        const ended = await act('finish');
        assert.ok(ended.break_intervals[1].endedAt);
        const { rows: [{ break_rules: rules }] } = await db.query('SELECT break_rules FROM hr_time_records WHERE id = $1', [record.id]);
        assert.deepEqual(rules, { professionKey: extraProfession, maxCount: 1, maxTotalMinutes: 20 });

        // The same departure is settled twice inside rolled back transactions: once with exceeded limits, once without rules.
        const clockIn = await local(0, '22:00');
        const now = await local(1, '06:00');
        const settle = async breakRules => {
            const tx = await db.connect();
            try {
                await tx.query('BEGIN');
                await tx.query(`UPDATE hr_time_records SET clock_in = $2, break_rules = $3::jsonb, break_intervals = $4::jsonb WHERE id = $1`,
                    [record.id, clockIn, breakRules && JSON.stringify(breakRules), JSON.stringify([
                        { startedAt: (await local(0, '23:30')).toISOString(), endedAt: (await local(1, '00:15')).toISOString() },
                        { startedAt: (await local(1, '03:00')).toISOString(), endedAt: (await local(1, '03:45')).toISOString() }])]);
                await recordAttendanceClockOut(tx, { staffId, recordDate: workDate, now, clockIn, performedBy: actor.username, settlementMode: 'actual_time' });
                const { rows: [row] } = await tx.query(`SELECT status, total_worked_minutes, late_minutes, early_leave_minutes, overtime_minutes,
                    compensation_snapshot FROM hr_time_records WHERE id = $1`, [record.id]);
                delete row.compensation_snapshot?.finalizedAt;
                const metrics = (await require('../../services/payroll').loadPayrollAttendanceMetrics(
                    { staffIds: [staffId], from: workDate, to: workDate }, tx)).get(staffId);
                return { row, metrics: { ...metrics, payrollBlockingIssues: metrics.payrollBlockingIssues?.length } };
            } finally {
                await tx.query('ROLLBACK').catch(() => {});
                tx.release();
            }
        };
        const exceeded = await settle(rules);
        assert.ok(exceeded.row.total_worked_minutes > 0);
        assert.deepEqual(exceeded, await settle(null));

        assert.deepEqual(await saveLimits({ breakMaxCount: null, breakMaxTotalMinutes: '' }), [null, null], 'limits can be cleared');
    });

    test('manual confirmation distinguishes the repeated Kyiv hour instead of guessing', async () => {
        const { rows: [record] } = await db.query(`INSERT INTO hr_time_records
            (staff_id, record_date, clock_in, clock_out, status, business_context, break_intervals)
            VALUES ($1, '2025-10-26', '2025-10-26 02:50+03', '2025-10-26 04:30+02',
                'present', 'event_genix', '[{"startedAt":"2025-10-26T00:05:00Z","endedAt":null}]')
            RETURNING id, updated_at::text AS record_version`, [staffId]);
        const endpoint = `/api/hr/records/${record.id}/correct`;
        const correction = { record_version: record.record_version, break_action: 'confirm',
            break_ended_at_local: '2025-10-26T03:30', notes: 'Synthetic first occurrence' };
        const ambiguous = await authRequest('PUT', endpoint, correction);
        assert.equal(ambiguous.status, 400);
        assert.equal(ambiguous.data.code, 'ATTENDANCE_BREAK_TIME_AMBIGUOUS');
        const confirmed = await authRequest('PUT', endpoint, { ...correction, break_offset: '+03:00' });
        assert.equal(confirmed.status, 200, JSON.stringify({ error: confirmed.data?.error, code: confirmed.data?.code }));
        assert.equal(confirmed.data.data.break_intervals[0].endedAt, '2025-10-26T00:30:00.000Z');
    });

    test('a persisted half rate survives attendance review and pays only after factual departure', async () => {
        const workDate = '2198-10-10';
        const exception = await savePayrollDayException(db, payload({ workDate, professionKey: extraProfession, purpose: 'additional',
            rate: 200, idempotencyKey: 'half-rate-hourly' }), actor);
        assert.equal(exception.workDate, workDate);
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await saveHrShiftDayPlan(client, { staffId, shiftDate: workDate, performedBy: actor.username,
                payload: { status: 'working', primaryProfessionKey: profession, segments: [
                    { professionKey: profession, shiftStart: '12:00', shiftEnd: '20:00', breakMinutes: 0,
                        additionalRoles: [{ professionKey: extraProfession, compensationMode: 'paid_hourly', payMultiplier: 0.5 }] }
                ] } });
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
        const loaded = await loadHrShiftDayPlan(db, { staffId, shiftDate: workDate });
        assert.equal(loaded.plan.segments[0].additionalRoles[0].payMultiplier, 0.5);
        const local = async time => (await db.query(
            "SELECT (($1::date + $2::time) AT TIME ZONE 'Europe/Kyiv') AS timestamp", [workDate, time]
        )).rows[0].timestamp;
        await recordAttendanceClockIn(db, { staffId, recordDate: workDate, now: await local('12:00'), performedBy: actor.username });
        assert.equal((await checkHrAutoClose({ db, now: await local('20:29') })).closed, 0);
        assert.equal((await checkHrAutoClose({ db, now: await local('20:30') })).closed, 1);
        const loadMetrics = async () => (await require('../../services/payroll').loadPayrollAttendanceMetrics(
            { staffIds: [staffId], from: workDate, to: workDate }, db)).get(staffId);
        const pending = await loadMetrics();
        assert.equal(pending.physicalMinutes, 0);
        assert.ok(pending.payrollBlockingIssues.some(issue => issue.code === 'PAYROLL_ATTENDANCE_OPEN' && issue.reviewRequired));
        const review = (await db.query(`SELECT id, updated_at::text AS record_version FROM hr_time_records
            WHERE staff_id = $1 AND record_date = $2::date`, [staffId, workDate])).rows[0];
        const endpoint = `/api/hr/records/${review.id}/correct`;
        const correction = { clock_out_time: '20:00', notes: 'Synthetic admin review' };
        const stale = await authRequest('PUT', endpoint, { ...correction, record_version: 'stale' });
        assert.equal(stale.status, 409, JSON.stringify(stale.data));
        assert.equal(stale.data.code, 'ATTENDANCE_REVIEW_STALE');
        const result = await authRequest('PUT', endpoint, { ...correction, record_version: review.record_version });
        assert.equal(result.status, 200, JSON.stringify({ error: result.data?.error }));
        assert.equal(result.data.data.auto_closed, false);
        assert.equal(result.data.data.clock_out, (await local('20:00')).toISOString());
        assert.equal((await authRequest('PUT', endpoint, { ...correction, record_version: review.record_version })).status, 409);
        const metrics = await loadMetrics();
        const pay = calculateConditionSnapshots(metrics, 1.5);
        assert.deepEqual(pay.blockingIssues, []);
        assert.equal(metrics.physicalMinutes, 480);
        assert.equal(pay.additionalAmount, 800);
        assert.equal(pay.additionalLines[0].multiplier, 0.5);
    });

    test('append-only journal rejects invalid active rows and unsafe mutation', async () => {
        await assert.rejects(db.query(`INSERT INTO payroll_day_exceptions
            (staff_id,profession_key,work_date,purpose,version,state,reason,created_by,idempotency_key,request_hash)
            VALUES ($1,$2,$3,'base_replacement',1,'active','Synthetic','isolated_hr_pay','null-rate-key',repeat('a',64))`,
        [staffId, profession, date]), error => error.code === '23514');
        const saved = await savePayrollDayException(db, payload(), actor);
        assert.equal(saved.version, 1);
        await assert.rejects(db.query('UPDATE payroll_day_exceptions SET rate=900 WHERE id=$1', [saved.id]), error => error.code === '23514');
        await assert.rejects(db.query('DELETE FROM payroll_day_exceptions WHERE id=$1', [saved.id]), error => error.code === '23514');
    });
    test('repeated request replays, changed body conflicts and concurrent editors cannot overwrite', async () => {
        assert.equal((await savePayrollDayException(db, payload(), actor)).replayed, true);
        await assert.rejects(savePayrollDayException(db, payload({ rate: 999 }), actor), error => error.code === 'PAYROLL_DAY_EXCEPTION_IDEMPOTENCY_CONFLICT');
        const results = await Promise.allSettled([
            savePayrollDayException(db, payload({ expectedVersion: 1, rate: 130, idempotencyKey: 'editor-one' }), actor),
            savePayrollDayException(db, payload({ expectedVersion: 1, rate: 140, idempotencyKey: 'editor-two' }), actor)
        ]);
        assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
        assert.equal(results.find(row => row.status === 'rejected').reason.code, 'PAYROLL_DAY_EXCEPTION_VERSION_CONFLICT');
        const read = await getPayrollDayConditions(db, staffId, profession, date);
        assert.equal(read.available, true); assert.equal(read.frozen, false); assert.equal(read.exceptionVersion, 2);
        const choices = await getPayrollDayConditions(db, staffId, extraProfession, date, 'additional');
        assert.equal(choices.choices[0].rate, 500); assert.equal(choices.choices[0].rateUnit, 'day');
        const context = await loadPayrollConditionContext(db, [staffId], { from: '2198-10-02', to: '2198-10-04' });
        assert.equal(resolvePayrollConditions(context, staffId, profession, '2198-10-02').rate, 100);
        assert.equal(resolvePayrollConditions(context, staffId, profession, '2198-10-04').rate, 100);
        assert.ok([130,140].includes(resolvePayrollConditions(context, staffId, profession, date).rate));
    });
    test('selected profile is verified server-side, freezes its source and rejects stale amount', async () => {
        const read = await getPayrollDayConditions(db,staffId,extraProfession,'2198-10-09','additional');
        const choice = read.choices[0];
        const request = payload({professionKey:extraProfession,workDate:'2198-10-09',purpose:'additional',rate:500,rateUnit:'day',
            selectedProfileId:choice.profileId,selectedProfileVersionId:choice.profileVersionId,idempotencyKey:'selected-profile-day',expectedPlanUpdatedAt:null});
        await assert.rejects(savePayrollDayException(db,{...request,expectedPlanUpdatedAt:'stale-plan'},actor),error=>error.code==='HR_SHIFT_PLAN_STALE');
        await assert.rejects(savePayrollDayException(db,{...request,rate:1},actor),error=>error.code==='PAYROLL_DAY_PROFILE_STALE');
        const saved=await savePayrollDayException(db,request,actor);
        assert.equal(saved.selectedProfile.profileVersionId,choice.profileVersionId);
        assert.equal(saved.selectedProfile.title,choice.title);
        assert.equal((await savePayrollDayException(db,request,actor)).replayed,true);
        const applied=await getPayrollDayConditions(db,staffId,extraProfession,'2198-10-09','additional');
        assert.equal(applied.conditions.profileVersionId,choice.profileVersionId);
        assert.equal(applied.conditions.effectiveFrom,'2198-10-09');
        assert.equal(applied.conditions.effectiveTo,'2198-10-09');
    });
    test('temporary assignment overlaps permanent terms but two permanent assignments are rejected', async () => {
        await db.query(`INSERT INTO staff_payroll_profile_assignments (staff_id,profession_key,profile_id,assignment_kind,effective_from,created_by,updated_by)
            VALUES ($1,$2,$3,'explicit','2198-01-01','isolated_hr_pay','isolated_hr_pay')`, [staffId, extraProfession, profileId]);
        await db.query(`INSERT INTO staff_payroll_profile_assignments (staff_id,profession_key,profile_id,assignment_kind,effective_from,effective_to,created_by,updated_by)
            VALUES ($1,$2,$3,'temporary',$4,$4,'isolated_hr_pay','isolated_hr_pay')`, [staffId, extraProfession, profileId, date]);
        await assert.rejects(db.query(`INSERT INTO staff_payroll_profile_assignments (staff_id,profession_key,profile_id,assignment_kind,effective_from,created_by,updated_by)
            VALUES ($1,$2,$3,'explicit','2198-05-01','isolated_hr_pay','isolated_hr_pay')`, [staffId, extraProfession, profileId]), error => ['23514','23P01'].includes(error.code));
    });
    test('clock-in freezes both components, later catalog edits and repeat clock-out preserve pay', async () => {
        await db.query(`UPDATE hr_compensation_policies SET status='active', effective_from='2198-01-01' WHERE policy_version='simultaneous-profession-pay-v1'`);
        const shiftId = (await db.query(`INSERT INTO hr_shifts (staff_id,shift_date,planned_start,planned_end,break_minutes,shift_type,profession_key,created_by)
            VALUES ($1,$2,'10:00','18:00',30,'regular',$3,'isolated_hr_pay') RETURNING id`, [staffId,date,profession])).rows[0].id;
        const segments = (await db.query(`INSERT INTO hr_shift_segments (hr_shift_id,profession_key,planned_start,planned_end,break_minutes,sort_order,created_by,updated_by)
            VALUES ($1,$2,'10:00','14:00',30,0,'isolated_hr_pay','isolated_hr_pay'),($1,$2,'14:00','18:00',0,1,'isolated_hr_pay','isolated_hr_pay') RETURNING id`, [shiftId,profession])).rows;
        for (const segment of segments) await db.query(`INSERT INTO hr_shift_segment_roles (segment_id,profession_key,compensation_mode,pay_multiplier,policy_version)
            VALUES ($1,$2,'paid_hourly',1,'simultaneous-profession-pay-v1')`, [segment.id,extraProfession]);
        const client = await db.connect();
        let capturedRate;
        try {
            await client.query('BEGIN'); await lockAttendanceWriteTarget(client,{staffId,date});
            const result = await recordAttendanceClockIn(client, {staffId,recordDate:date,now:date+'T07:00:00Z',performedBy:actor.username});
            assert.equal(result.record.compensation_snapshot.state,'planned');
            capturedRate = result.record.compensation_snapshot.compensationAllocations[0].rate;
            await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally {client.release();}
        await assert.rejects(savePayrollDayException(db,payload({expectedVersion:2,rate:170,idempotencyKey:'after-clock-in'}),actor), error=>error.code==='PAYROLL_DAY_EXCEPTION_FROZEN');
        await db.query('UPDATE staff SET hourly_rate=999 WHERE id=$1',[staffId]);
        await db.query('UPDATE payroll_profile_versions SET default_rate=900 WHERE profile_id=$1',[profileId]);
        const closed = await recordAttendanceClockOut(db,{staffId,recordDate:date,now:date+'T15:00:00Z',settlementMode:'actual_time',performedBy:actor.username});
        const snapshot = closed.record.compensation_snapshot;
        assert.equal(snapshot.totals.physicalMinutes,450);
        assert.equal(snapshot.totals.baseMinutes,450);
        assert.equal(snapshot.totals.simultaneousAdditionalMinutes,450);
        const result=calculateConditionSnapshots({conditionDays:[{date,worked:true,paidPlannedFactor:1,snapshot}]},1.5);
        assert.deepEqual(result.blockingIssues,[]);
        assert.equal(result.baseAmount,Math.round(capturedRate*7.5));
        assert.equal(result.additionalAmount,500);
        assert.equal(result.additionalLines.length,1);
        const read = await getPayrollDayConditions(db,staffId,extraProfession,date,'additional');
        assert.equal(read.frozen,true); assert.equal(read.conditions.rate,500);
        assert.equal(read.choices[0].rate,900); // Current catalog is separate from the immutable applied conditions.
        const repeat=await recordAttendanceClockOut(db,{staffId,recordDate:date,now:date+'T16:00:00Z',performedBy:actor.username});
        assert.deepEqual(repeat.record.compensation_snapshot,snapshot);
    });
    test('voiding a day exception restores inheritance only on its own date', async () => {
        const future = payload({workDate:'2198-10-04',idempotencyKey:'future-exception'});
        await savePayrollDayException(db,future,actor);
        await savePayrollDayException(db,{...future,state:'voided',expectedVersion:1,idempotencyKey:'future-exception-void'},actor);
        const read = await getPayrollDayConditions(db,staffId,profession,'2198-10-04');
        assert.equal(read.exceptionVersion,2); assert.equal(read.conditions.rate,999);
        assert.equal(read.conditions.exception,null);
        assert.equal((await getPayrollDayConditions(db,staffId,profession,date)).frozen,true);
    });
    test('a permanent monthly role is not also added to a block where it is already the base profession', async () => {
        await db.query("UPDATE payroll_profile_versions SET rate_unit='month',default_rate=6000 WHERE profile_id=$1",[profileId]);
        const snapshot = await buildAttendanceCompensationPlanSnapshot(db,{staffId,recordDate:'2198-10-04',
            plan:{professionKey:extraProfession,plannedStart:'10:00',plannedEnd:'18:00',
                segments:[{id:1,professionKey:extraProfession,shiftStart:'10:00',shiftEnd:'18:00',breakMinutes:0,additionalRoles:[]}]}});
        assert.equal(snapshot.plan.segments.length,1);
        assert.equal(snapshot.plan.segments[0].professionKey,extraProfession);
        assert.equal(snapshot.compensationAllocations.length,1);
        assert.equal(snapshot.compensationAllocations[0].allocationType,'base');
        assert.equal(snapshot.compensationAllocations[0].conditions.rateUnit,'month');
    });
    test('monthly base accepts a separate day top-up, while day replacement of that base is rejected', async () => {
        await db.query("UPDATE staff SET rate_unit='month',hourly_rate=30000 WHERE id=$1",[staffId]);
        const future = payload({workDate:'2198-10-05',rate:250,rateUnit:'day',idempotencyKey:'monthly-topup'});
        await assert.rejects(savePayrollDayException(db,future,actor),error=>error.code==='PAYROLL_DAY_EXCEPTION_UNIT_CONFLICT');
        await savePayrollDayException(db,{...future,purpose:'additional'},actor);
        const base = await getPayrollDayConditions(db,staffId,profession,'2198-10-05');
        const extra = await getPayrollDayConditions(db,staffId,profession,'2198-10-05','additional');
        assert.equal(base.conditions.rate,30000); assert.equal(base.conditions.rateUnit,'month');
        assert.equal(extra.conditions.rate,250); assert.equal(extra.conditions.rateUnit,'day');
        assert.equal((await getPayrollDayConditions(db,staffId,profession,'2198-10-06','additional')).conditions.rate,0);
    });
    test('admission blocker does not erase an existing daily or monthly profile rate', async () => {
        await db.query("UPDATE staff_role_assignments SET admission_status='pending' WHERE staff_id=$1 AND profession_key=$2",[staffId,extraProfession]);
        try {
            const read=await getPayrollDayConditions(db,staffId,extraProfession,'2198-10-06','additional');
            assert.equal(read.available,false);assert.equal(read.blocker.code,'admission_required');
            assert.equal(read.conditions.rate,6000);assert.equal(read.conditions.rateUnit,'month');
        } finally {
            await db.query("UPDATE staff_role_assignments SET admission_status='approved' WHERE staff_id=$1 AND profession_key=$2",[staffId,extraProfession]);
        }
    });
    test('monthly base and permanent additional salary are grouped once across two real attendance dates', async () => {
        await db.query(`INSERT INTO payroll_schemes(staff_id,scheme_type,title,is_active,config_json,effective_from,effective_to,created_by,updated_by)
            VALUES($1,'monthly_fixed','Synthetic month',true,$2::jsonb,'2198-11-01','2198-11-30','isolated_hr_pay','isolated_hr_pay')`,
        [staffId,JSON.stringify({monthlyAmount:30000,monthlyNormMinutes:900,monthlyNormMonth:'2198-11',monthlyNormConfirmed:true,monthlyNormSource:'synthetic_approved_norm'})]);
        for(const workDate of ['2198-11-01','2198-11-02']){
            const id=(await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,break_minutes,shift_type,profession_key,created_by)
                VALUES($1,$2,'10:00','18:00',30,'regular',$3,'isolated_hr_pay') RETURNING id`,[staffId,workDate,profession])).rows[0].id;
            await db.query(`INSERT INTO hr_shift_segments(hr_shift_id,profession_key,planned_start,planned_end,break_minutes,sort_order,created_by,updated_by)
                VALUES($1,$2,'10:00','14:00',30,0,'isolated_hr_pay','isolated_hr_pay'),($1,$2,'14:00','18:00',0,1,'isolated_hr_pay','isolated_hr_pay')`,[id,profession]);
            await recordAttendanceClockIn(db,{staffId,recordDate:workDate,now:workDate+'T08:00:00Z',performedBy:actor.username});
            await recordAttendanceClockOut(db,{staffId,recordDate:workDate,now:workDate+'T16:00:00Z',settlementMode:'actual_time',performedBy:actor.username});
        }
        const metrics=(await require('../../services/payroll').loadPayrollAttendanceMetrics({staffIds:[staffId],from:'2198-11-01',to:'2198-11-30'},db)).get(staffId);
        const result=calculateConditionSnapshots(metrics,1.5);
        assert.deepEqual(result.blockingIssues,[]);
        assert.equal(result.baseAmount,30000);assert.equal(result.additionalAmount,6000);
        assert.equal(result.baseLines.length,1);assert.equal(result.additionalLines.length,1);
        assert.equal(result.baseLines[0].quantity,1);assert.equal(result.additionalLines[0].quantity,1);
        assert.equal(metrics.physicalMinutes,900);
    });
    test('readiness audit reads real PostgreSQL in READ ONLY and uses the same effective profile', async () => {
        const {readDatabaseInputs}=require('../../scripts/audit-hr-pay-readiness');
        const {buildHrPayReadiness}=require('../../services/hrPayReadiness');
        const client=await db.connect();
        try {
            const inputs=await readDatabaseInputs(client,'2198-11-01');
            assert.equal(inputs.exceptionsAvailable,true);assert.deepEqual(inputs.sourceErrors,[]);
            const report=buildHrPayReadiness(inputs);
            const extra=report.rows.find(row=>row.staffId===staffId&&row.professionKey===extraProfession);
            assert.equal(extra.effectiveUnit,'month');assert.deepEqual(extra.findings,[]);
            assert.doesNotMatch(JSON.stringify(report),/Synthetic HR PAY|Synthetic daily extra|"rate":|"default_rate":/);
            assert.equal((await client.query("SELECT current_setting('transaction_read_only') AS value")).rows[0].value,'off');
        } finally {client.release();}
    });
    test('an inactive legacy scheme cannot override the base wage or supply a monthly norm', async () => {
        await db.query(`INSERT INTO payroll_schemes(staff_id,scheme_type,title,is_active,config_json,effective_from,created_by,updated_by)
            VALUES($1,'per_shift','Disabled synthetic scheme',false,'{"perShiftRate":9000}'::jsonb,'2198-12-01','isolated_hr_pay','isolated_hr_pay')`,[staffId]);
        const read=await getPayrollDayConditions(db,staffId,profession,'2198-12-01');
        assert.equal(read.conditions.rateUnit,'month');assert.equal(read.conditions.rate,30000);
        assert.equal(read.conditions.monthlyNorm.monthlyNormConfirmed,false);
    });
    test('absence creates no hourly or daily payout and no physical hours', async () => {
        await db.query("UPDATE staff SET rate_unit='day',hourly_rate=700 WHERE id=$1",[staffId]);
        const workDate='2198-12-02';
        await db.query(`INSERT INTO hr_shifts(staff_id,shift_date,planned_start,planned_end,break_minutes,shift_type,profession_key,created_by)
            VALUES($1,$2,'10:00','18:00',30,'regular',$3,'isolated_hr_pay')`,[staffId,workDate,profession]);
        const result=await require('../../services/hrAttendance').recordAttendanceStatus(db,{staffId,recordDate:workDate,status:'no_show',
            now:workDate+'T16:00:00Z',source:'isolated_no_show',performedBy:actor.username});
        assert.equal(result.compensationSnapshot.totals.physicalMinutes,0);
        const metrics=(await require('../../services/payroll').loadPayrollAttendanceMetrics({staffIds:[staffId],from:workDate,to:workDate},db)).get(staffId);
        const pay=calculateConditionSnapshots(metrics,1.5);
        assert.equal(pay.baseAmount,0);assert.equal(pay.additionalAmount,0);assert.equal(metrics.physicalMinutes,0);
        assert.equal(pay.baseLines.length,0);
        assert.ok(pay.blockingIssues.some(issue=>issue.code==='PAYROLL_LEAVE_POLICY_UNDEFINED')); // No invented absence formula.
    });
    test('a reviewed payroll snapshot rejects new dated overrides and remains unchanged', async () => {
        const inserted=(await db.query(`INSERT INTO payroll_reports(period_month,staff_id,gross_amount,net_amount,status,breakdown_json,created_by,updated_by)
            VALUES('2198-12',$1,700,700,'approved','{"schemaVersion":2,"syntheticClosed":true}'::jsonb,'isolated_hr_pay','isolated_hr_pay') RETURNING *`,[staffId])).rows[0];
        await assert.rejects(savePayrollDayException(db,payload({workDate:'2198-12-03',rate:800,rateUnit:'day',idempotencyKey:'closed-month-attempt'}),actor),
            error=>error.code==='PAYROLL_DAY_EXCEPTION_HISTORY_LOCKED');
        const after=(await db.query('SELECT * FROM payroll_reports WHERE id=$1',[inserted.id])).rows[0];
        assert.deepEqual(after,inserted);
        assert.equal((await db.query("SELECT id FROM payroll_day_exceptions WHERE staff_id=$1 AND work_date='2198-12-03'",[staffId])).rows.length,0);
    });
});
