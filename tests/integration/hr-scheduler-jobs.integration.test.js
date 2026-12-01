'use strict';

const { after, before, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const {
    checkHrAutoClose,
    checkHrNoShow,
    __resetHrSchedulerStateForTests
} = require('../../services/hr');
const {
    cancelAttendanceClockOut, recordAttendanceClockIn, recordAttendanceClockOut, recordAttendanceStatus
} = require('../../services/hrAttendance');
const { lockAttendanceWriteTarget } = require('../../services/attendanceWriteLock');
const { guardScheduler } = require('../../services/schedulerGuard');

const enabled = process.env.RUN_HR_SCHEDULER_JOBS_INTEGRATION === 'true';
const LOCK_STATE_TIMEOUT_MS = 5_000;
const OPERATION_TIMEOUT_MS = 10_000;

function requireIsolatedDatabase() {
    assert.equal(enabled, true, 'set RUN_HR_SCHEDULER_JOBS_INTEGRATION=true');
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL is required');
    return assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, {
        ...process.env,
        DATABASE_URL: ''
    });
}

function createPool(testDb) {
    return new Pool({
        connectionString: testDb.url.toString(),
        ssl: testDb.isLocal ? false : { rejectUnauthorized: false },
        max: 8,
        connectionTimeoutMillis: 10_000
    });
}

function schedulerOptions(pool, date, time, overrides = {}) {
    return {
        db: pool,
        now: date + 'T' + time + ':00+03:00',
        getKyivDateStr: () => date,
        getKyivTimeStr: () => time,
        getKyivDate: () => ({
            getHours: () => Number(time.slice(0, 2)),
            getMinutes: () => Number(time.slice(3, 5))
        }),
        getConfiguredChatId: async () => null,
        sendTelegramMessage: async () => ({ ok: true }),
        ...overrides
    };
}

async function withDeadline(promise, label, timeoutMs = OPERATION_TIMEOUT_MS) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error(`${label} exceeded ${timeoutMs}ms`)),
                    timeoutMs
                );
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function waitForAdvisoryWait(observer, waiterPid, holderPid, isSettled, label) {
    const deadline = Date.now() + LOCK_STATE_TIMEOUT_MS;
    while (Date.now() < deadline) {
        if (isSettled()) {
            throw new Error(`${label} completed before PostgreSQL reported a blocked advisory lock`);
        }
        const result = await observer.query(
            `SELECT EXISTS (
                 SELECT 1
                   FROM pg_locks waiting
                   JOIN pg_locks held
                     ON held.locktype = waiting.locktype
                    AND held.database IS NOT DISTINCT FROM waiting.database
                    AND held.classid IS NOT DISTINCT FROM waiting.classid
                    AND held.objid IS NOT DISTINCT FROM waiting.objid
                    AND held.objsubid IS NOT DISTINCT FROM waiting.objsubid
                  WHERE waiting.pid = $1
                    AND held.pid = $2
                    AND waiting.locktype = 'advisory'
                    AND waiting.granted = false
                    AND held.granted = true
             ) AS waiting`,
            [waiterPid, holderPid]
        );
        if (result.rows[0]?.waiting === true) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    throw new Error(`${label} was not visible in pg_locks within ${LOCK_STATE_TIMEOUT_MS}ms`);
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function createStaff(pool, label, roleType = 'wardrobe') {
    const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const result = await pool.query(
        `INSERT INTO staff (name, department, position, role_type, is_active)
         VALUES ($1, 'admin', $2, $3, true)
         RETURNING id`,
        [`Fictional Scheduler ${label} ${suffix}`, `Disposable ${label}`, roleType]
    );
    return Number(result.rows[0].id);
}

async function createShift(pool, staffId, date, start = '09:00', end = '18:00', profession = 'wardrobe') {
    const shiftResult = await pool.query(
        `INSERT INTO hr_shifts (
            staff_id, shift_date, planned_start, planned_end,
            break_minutes, shift_type, profession_key, created_by
         )
         VALUES ($1, $2::date, $3::time, $4::time, 0, 'regular', $5, 'isolated_scheduler_test')
         RETURNING id`,
        [staffId, date, start, end, profession]
    );
    const shiftId = Number(shiftResult.rows[0].id);
    await pool.query(
        `INSERT INTO hr_shift_segments (
            hr_shift_id, profession_key, planned_start, planned_end,
            break_minutes, sort_order, created_by, updated_by
         )
         VALUES ($1, $2, $3::time, $4::time, 0, 0, 'isolated_scheduler_test', 'isolated_scheduler_test')`,
        [shiftId, profession, start, end]
    );
    return shiftId;
}

async function settingValue(pool, key) {
    const result = await pool.query('SELECT value FROM settings WHERE key = $1', [`last_hr_${key}`]);
    return result.rows[0]?.value || null;
}

async function countAudit(pool, action, staffId) {
    const result = await pool.query(
        `SELECT COUNT(*)::integer AS count
           FROM hr_audit_log
          WHERE action = $1
            AND staff_id = $2`,
        [action, staffId]
    );
    return Number(result.rows[0].count || 0);
}

describe('HR scheduler jobs on isolated PostgreSQL', { skip: !enabled, concurrency: 1 }, () => {
    let pool;

    before(async () => {
        pool = createPool(requireIsolatedDatabase());
    });

    beforeEach(() => {
        __resetHrSchedulerStateForTests();
    });

    after(async () => {
        await pool?.end();
    });

    test('scheduler guard gives one of two PostgreSQL connections the side-effect claim', async () => {
        const testDb = requireIsolatedDatabase();
        const firstPool = new Pool({
            connectionString: testDb.url.toString(), ssl: testDb.isLocal ? false : { rejectUnauthorized: false }, max: 1
        });
        const secondPool = new Pool({
            connectionString: testDb.url.toString(), ssl: testDb.isLocal ? false : { rejectUnauthorized: false }, max: 1
        });
        const name = `integrationSchedulerClaim-${process.pid}-${Date.now()}`;
        const entered = deferred();
        const release = deferred();
        let sideEffects = 0;

        try {
            const first = guardScheduler(name, async () => {
                sideEffects += 1;
                entered.resolve();
                await release.promise;
            }, { dedup: 'daily', dbPool: firstPool, leaseMs: 2_000, heartbeatMs: 250 })();
            await entered.promise;
            const second = guardScheduler(name, async () => { sideEffects += 1; }, {
                dedup: 'daily', dbPool: secondPool, leaseMs: 2_000, heartbeatMs: 250
            })();

            await withDeadline(second, 'second scheduler claim');
            assert.equal(sideEffects, 1);
            release.resolve();
            await withDeadline(first, 'first scheduler claim');
            const stored = await pool.query(
                'SELECT result, consecutive_failures, error_message FROM scheduler_executions WHERE scheduler_name = $1',
                [name]
            );
            assert.deepEqual(stored.rows[0], { result: 'success', consecutive_failures: 0, error_message: null });
        } finally {
            release.resolve();
            await pool.query('DELETE FROM scheduler_executions WHERE scheduler_name = $1', [name]);
            await Promise.all([firstPool.end(), secondPool.end()]);
        }
    });

    test('scheduler guard heartbeat protects a long job and expired claims recover', async () => {
        const testDb = requireIsolatedDatabase();
        const firstPool = new Pool({
            connectionString: testDb.url.toString(), ssl: testDb.isLocal ? false : { rejectUnauthorized: false }, max: 1
        });
        const secondPool = new Pool({
            connectionString: testDb.url.toString(), ssl: testDb.isLocal ? false : { rejectUnauthorized: false }, max: 1
        });
        const name = `integrationSchedulerLease-${process.pid}-${Date.now()}`;
        const entered = deferred();
        const release = deferred();
        let sideEffects = 0;

        try {
            const first = guardScheduler(name, async () => {
                sideEffects += 1;
                entered.resolve();
                await release.promise;
            }, { dedup: null, dbPool: firstPool, leaseMs: 100, heartbeatMs: 50 })();
            await entered.promise;
            await new Promise(resolve => setTimeout(resolve, 180));
            await guardScheduler(name, async () => { sideEffects += 1; }, {
                dedup: null, dbPool: secondPool, leaseMs: 100, heartbeatMs: 50
            })();
            assert.equal(sideEffects, 1, 'heartbeat must retain the active claim');
            release.resolve();
            await withDeadline(first, 'long scheduler claim');

            await pool.query(
                `UPDATE scheduler_executions
                    SET result = 'running', last_run_at = NOW() - INTERVAL '1 second', error_message = 'claim:crashed'
                  WHERE scheduler_name = $1`,
                [name]
            );
            await guardScheduler(name, async () => { sideEffects += 1; }, {
                dedup: null, dbPool: secondPool, leaseMs: 100, heartbeatMs: 50
            })();
            assert.equal(sideEffects, 2, 'expired process claims must be recoverable');
        } finally {
            release.resolve();
            await pool.query('DELETE FROM scheduler_executions WHERE scheduler_name = $1', [name]);
            await Promise.all([firstPool.end(), secondPool.end()]);
        }
    });

    test('scheduler guard does not hold the only pool connection while owner work runs', async () => {
        const testDb = requireIsolatedDatabase();
        const singleConnectionPool = new Pool({
            connectionString: testDb.url.toString(),
            ssl: testDb.isLocal ? false : { rejectUnauthorized: false },
            max: 1,
            connectionTimeoutMillis: 1_000
        });
        const name = `integrationSchedulerPool-${process.pid}-${Date.now()}`;

        try {
            await withDeadline(guardScheduler(name, async () => {
                const result = await singleConnectionPool.query('SELECT 1 AS ok');
                assert.equal(result.rows[0].ok, 1);
            }, { dedup: 'daily', dbPool: singleConnectionPool })(), 'single-connection scheduler job', 3_000);
        } finally {
            await pool.query('DELETE FROM scheduler_executions WHERE scheduler_name = $1', [name]);
            await singleConnectionPool.end();
        }
    });

    test('checkHrAutoClose finds no due attendance in an empty window', async () => {
        const date = '2099-08-21';
        const result = await checkHrAutoClose(schedulerOptions(pool, date, '23:55'));
        assert.equal(result.processed, 0);
        assert.equal(result.closed, 0);
        assert.equal(result.errors, 0);
        assert.equal(result.markerSaved, undefined);
        assert.equal(await settingValue(pool, 'auto_close'), null);
    });

    test('checkHrAutoClose queues eligible records once and preserves the real departure', async () => {
        const date = '2099-08-22';
        const staffId = await createStaff(pool, 'auto-close-success');
        await createShift(pool, staffId, date, '09:00', '18:00');
        await pool.query(
            `INSERT INTO hr_time_records (
                business_context, staff_id, record_date, clock_in, planned_start, planned_end, status
             )
             VALUES ('event_genix', $1, $2::date, $3::timestamptz, '09:00', '18:00', 'present')`,
            [staffId, date, `${date}T06:00:00.000Z`]
        );

        const first = await checkHrAutoClose(schedulerOptions(pool, date, '23:55'));
        const second = await checkHrAutoClose(schedulerOptions(pool, date, '23:55'));
        const stored = await pool.query(
            `SELECT status, auto_closed, clock_out IS NOT NULL AS has_clock_out,
                    jsonb_typeof(compensation_snapshot) AS snapshot_type
               FROM hr_time_records
              WHERE staff_id = $1 AND record_date = $2::date`,
            [staffId, date]
        );

        assert.equal(first.closed, 1);
        assert.equal(first.errors, 0);
        assert.deepEqual(second, { processed: 0, closed: 0, errors: 0 });
        assert.equal(stored.rows[0].status, 'manual_review');
        assert.equal(stored.rows[0].auto_closed, true);
        assert.equal(stored.rows[0].has_clock_out, false);
        assert.equal(stored.rows[0].snapshot_type, null);
        assert.equal(await countAudit(pool, 'auto_close', staffId), 1);
        assert.equal(await countAudit(pool, 'compensation_snapshot_created', staffId), 0);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await lockAttendanceWriteTarget(client, { staffId, date });
            const result = await recordAttendanceClockOut(client, {
                staffId, recordDate: date, actualTime: date + 'T18:45:00+03:00'
            });
            assert.equal(result.record.auto_closed, false);
            assert.ok(result.record.clock_out);
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
    });

    test('checkHrAutoClose gives an overdue shift 30 minutes after manual reopening', async () => {
        const date = '2099-08-30';
        const staffId = await createStaff(pool, 'reopened-overdue');
        await createShift(pool, staffId, date, '09:00', '18:00');
        const input = {
            staffId, recordDate: date, businessContext: 'event_genix',
            performedBy: 'isolated_scheduler_test', source: 'hr_today', method: 'manual'
        };
        const client = await pool.connect();
        let recordId;
        let arrivalStatus;
        try {
            await client.query('BEGIN');
            const { record: arrived } = await recordAttendanceClockIn(client, { ...input, now: date + 'T06:00:00Z' });
            recordId = arrived.id;
            arrivalStatus = arrived.status;
            const { record: closed } = await recordAttendanceClockOut(client, {
                ...input, expectedVersion: arrived.record_version, now: date + 'T16:00:00Z'
            });
            await cancelAttendanceClockOut(client, { ...input, recordId, version: closed.record_version });
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }

        // Align the real reopen event with the scheduler's synthetic date, across Kyiv midnight.
        const { rows: [{ reopened_at: reopenedAt }] } = await pool.query(
            `UPDATE hr_audit_log SET created_at = $2::timestamptz
             WHERE staff_id = $1 AND action = 'clock_out_cancelled' RETURNING created_at AS reopened_at`,
            [staffId, date + 'T23:48:12.500+03:00']
        );
        // An ordinary edit must not move the deadline or end the grace period.
        await pool.query('UPDATE hr_time_records SET updated_at = $2 WHERE id = $1',
            [recordId, new Date(reopenedAt.getTime() + 60_000)]);
        const readStatus = async () => (await pool.query(
            'SELECT auto_closed, status, clock_out FROM hr_time_records WHERE id = $1', [recordId]
        )).rows[0];
        const endOfGrace = reopenedAt.getTime() + 30 * 60_000;
        assert.equal((await checkHrAutoClose({ db: pool, now: endOfGrace - 1 })).closed, 0);
        assert.deepEqual(await readStatus(), { auto_closed: false, status: arrivalStatus, clock_out: null });
        assert.equal(await countAudit(pool, 'auto_close', staffId), 0);

        assert.equal((await checkHrAutoClose({ db: pool, now: endOfGrace })).closed, 1);
        assert.deepEqual(await readStatus(), { auto_closed: true, status: 'manual_review', clock_out: null });
        assert.equal(await countAudit(pool, 'auto_close', staffId), 1);
    });

    test('checkHrAutoClose exposes row-lock blocking and overlap skip behavior', async () => {
        const date = '2099-08-23';
        const staffId = await createStaff(pool, 'auto-close-lock');
        await createShift(pool, staffId, date);
        await pool.query(
            `INSERT INTO hr_time_records (
                business_context, staff_id, record_date, clock_in, planned_start, planned_end, status
             )
             VALUES ('event_genix', $1, $2::date, $3::timestamptz, '09:00', '18:00', 'present')`,
            [staffId, date, `${date}T06:00:00.000Z`]
        );

        const enteredWriter = deferred();
        const releaseWriter = deferred();
        let holderPid = null;
        const firstRun = checkHrAutoClose(schedulerOptions(pool, date, '23:55', {
            lockAttendanceWriteTarget: async (client, input) => {
                await lockAttendanceWriteTarget(client, input);
                const pidResult = await client.query('SELECT pg_backend_pid() AS pid');
                holderPid = Number(pidResult.rows[0].pid);
                enteredWriter.resolve();
                await releaseWriter.promise;
            }
        }));
        await withDeadline(Promise.race([enteredWriter.promise, firstRun.then(() => {
            throw new Error('Auto-close completed before acquiring the fixture attendance lock');
        })]), 'auto-close attendance lock entry');
        const overlap = await checkHrAutoClose(schedulerOptions(pool, date, '23:55'));
        assert.deepEqual(overlap, { skipped: true, reason: 'already_running' });

        const waiter = await pool.connect();
        const observer = await pool.connect();
        let waiterSettled = false;
        let waiterLockPromise;
        try {
            const waiterPidResult = await waiter.query('SELECT pg_backend_pid() AS pid');
            const waiterPid = Number(waiterPidResult.rows[0].pid);
            await waiter.query('BEGIN');
            waiterLockPromise = lockAttendanceWriteTarget(waiter, { staffId, date }).then(value => {
                waiterSettled = true;
                return value;
            });
            await waitForAdvisoryWait(observer, waiterPid, holderPid, () => waiterSettled, 'HR auto-close row lock');
            assert.equal(waiterSettled, false);
            releaseWriter.resolve();
            await withDeadline(firstRun, 'auto-close first run');
            await withDeadline(waiterLockPromise, 'auto-close waiter lock acquisition');
            await waiter.query('ROLLBACK');
        } finally {
            releaseWriter.resolve();
            await waiter.query('ROLLBACK').catch(() => {});
            await Promise.allSettled([waiterLockPromise]);
            waiter.release();
            observer.release();
        }
    });

    test('independent scheduler instances recheck candidates after a manual departure', async () => {
        const modulePath = require.resolve('../../services/hr');
        const originalModule = require.cache[modulePath];
        let otherAutoClose;
        try {
            delete require.cache[modulePath];
            otherAutoClose = require(modulePath).checkHrAutoClose;
        } finally {
            require.cache[modulePath] = originalModule;
        }

        const date = '2099-08-25';
        const confirmed = await createStaff(pool, 'manual-departure-race');
        const pending = await createStaff(pool, 'scheduler-instances-race');
        await pool.query(`INSERT INTO hr_time_records
            (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status)
            SELECT 'event_genix', staff_id, $2::date, $3::timestamptz, '09:00', '18:00', 'present'
            FROM unnest($1::int[]) AS candidates(staff_id)`, [[confirmed, pending], date, `${date}T06:00:00Z`]);

        const bothScanned = deferred();
        const resumeWorkers = deferred();
        let scans = 0;
        const candidateDb = {
            async query(...args) {
                const result = await pool.query(...args);
                if (++scans === 2) bothScanned.resolve();
                await resumeWorkers.promise;
                return result;
            },
            connect: () => pool.connect()
        };
        const options = schedulerOptions(candidateDb, date, '23:55');
        const workers = [checkHrAutoClose(options), otherAutoClose(options)];
        const finished = Promise.allSettled(workers);
        try {
            await withDeadline(bothScanned.promise, 'both auto-close scans');
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                await lockAttendanceWriteTarget(client, { staffId: confirmed, date });
                await recordAttendanceClockOut(client, { staffId: confirmed, recordDate: date,
                    actualTime: `${date}T18:40:00+03:00` });
                await client.query('COMMIT');
            } finally {
                await client.query('ROLLBACK').catch(() => {});
                client.release();
            }
        } finally {
            resumeWorkers.resolve();
            await finished;
        }
        const [first, second] = await Promise.all(workers);
        assert.equal(first.processed, 2);
        assert.equal(second.processed, 2);
        assert.equal(first.closed + second.closed, 1);
        assert.equal(await countAudit(pool, 'auto_close', confirmed), 0);
        assert.equal(await countAudit(pool, 'auto_close', pending), 1);
        const rows = (await pool.query('SELECT staff_id, auto_closed, clock_out FROM hr_time_records WHERE staff_id = ANY($1::int[])',
            [[confirmed, pending]])).rows;
        assert.equal(rows.find(row => row.staff_id === confirmed).clock_out.toISOString(), `${date}T15:40:00.000Z`);
        assert.equal(rows.find(row => row.staff_id === pending).clock_out, null);
    });

    test('checkHrAutoClose retries a failed review transaction without a partial record', async () => {
        const date = '2099-08-24';
        const staffId = await createStaff(pool, 'auto-close-failure');
        await createShift(pool, staffId, date);
        await pool.query(
            `INSERT INTO hr_time_records (
                business_context, staff_id, record_date, clock_in, planned_start, planned_end, status
             )
             VALUES ('event_genix', $1, $2::date, $3::timestamptz, '09:00', '18:00', 'present')`,
            [staffId, date, `${date}T06:00:00.000Z`]
        );

        let thrown;
        await assert.rejects(async () => {
            await checkHrAutoClose(schedulerOptions(pool, date, '23:55', {
                lockAttendanceWriteTarget: async () => {
                    throw new Error('planned auto-close writer failure');
                }
            }));
        }, err => {
            thrown = err;
            return /checkHrAutoClose failed for 1 record/.test(err.message);
        });
        const stored = await pool.query(
            `SELECT clock_out, auto_closed
               FROM hr_time_records
              WHERE staff_id = $1 AND record_date = $2::date`,
            [staffId, date]
        );

        assert.equal(thrown.result.errors, 1);
        assert.equal(thrown.result.closed, 0);
        assert.notEqual(await settingValue(pool, 'auto_close'), date);
        assert.equal(stored.rows[0].clock_out, null);
        assert.equal(stored.rows[0].auto_closed, false);
        assert.equal(await countAudit(pool, 'auto_close', staffId), 0);
    });

    test('review deadline crosses Kyiv midnight and catches up only one previous day', async () => {
        const night = await createStaff(pool, 'overnight-review');
        const noPlan = await createStaff(pool, 'no-plan-review');
        const tooOld = await createStaff(pool, 'outside-review-window');
        await pool.query(`INSERT INTO hr_time_records
            (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status)
            VALUES ('event_genix', $1, '2099-10-24', '2099-10-24T19:00:00Z', '22:00', '05:00', 'present'),
                   ('event_genix', $2, '2099-10-24', '2099-10-24T19:00:00Z', NULL, NULL, 'unscheduled'),
                   ('event_genix', $3, '2099-10-23', '2099-10-23T19:00:00Z', NULL, NULL, 'unscheduled')`,
        [night, noPlan, tooOld]);
        const kyivInstant = async time => (await pool.query(
            "SELECT (('2099-10-25'::date + $1::time) AT TIME ZONE 'Europe/Kyiv') AS instant", [time]
        )).rows[0].instant;
        assert.equal((await checkHrAutoClose({ db: pool, now: await kyivInstant('05:29') })).closed, 1);
        assert.equal((await checkHrAutoClose({ db: pool, now: await kyivInstant('05:30') })).closed, 1);
        const rows = (await pool.query('SELECT staff_id, auto_closed, clock_out FROM hr_time_records WHERE staff_id = ANY($1::int[])',
            [[night, noPlan, tooOld]])).rows;
        assert.equal(rows.find(row => row.staff_id === tooOld).auto_closed, false);
        for (const id of [night, noPlan]) {
            assert.equal(rows.find(row => row.staff_id === id).auto_closed, true);
            assert.equal(rows.find(row => row.staff_id === id).clock_out, null);
        }
        const audit = (await pool.query("SELECT staff_id, details FROM hr_audit_log WHERE action = 'auto_close' AND staff_id = ANY($1::int[])",
            [[night, noPlan]])).rows;
        assert.equal(audit.find(row => row.staff_id === night).details.estimated_end_local, '2099-10-25 05:00:00');
        assert.equal(audit.find(row => row.staff_id === noPlan).details.estimated_end_local, null);
    });

    test('checkHrNoShow records an empty successful daily tick without creating terminal rows', async () => {
        const date = '2099-08-25';
        const result = await checkHrNoShow(schedulerOptions(pool, date, '13:00'));
        assert.equal(result.processed, 0);
        assert.equal(result.marked, 0);
        assert.equal(result.errors, 0);
        assert.equal(result.markerSaved, true);
        assert.equal(await settingValue(pool, 'no_show'), date);
    });

    test('checkHrNoShow creates one terminal snapshot and skips duplicate ticks', async () => {
        const date = '2099-08-26';
        const staffId = await createStaff(pool, 'no-show-success');
        await createShift(pool, staffId, date, '09:30', '18:00');

        const first = await checkHrNoShow(schedulerOptions(pool, date, '13:00'));
        const second = await checkHrNoShow(schedulerOptions(pool, date, '13:00'));
        const stored = await pool.query(
            `SELECT status, clock_in, total_worked_minutes, jsonb_typeof(compensation_snapshot) AS snapshot_type
               FROM hr_time_records
              WHERE staff_id = $1 AND record_date = $2::date`,
            [staffId, date]
        );

        assert.equal(first.marked, 1);
        assert.equal(first.errors, 0);
        assert.deepEqual(second, { skipped: true, reason: 'memory_dedup', date });
        assert.equal(stored.rows.length, 1);
        assert.equal(stored.rows[0].status, 'no_show');
        assert.equal(stored.rows[0].clock_in, null);
        assert.equal(stored.rows[0].total_worked_minutes, 0);
        assert.equal(stored.rows[0].snapshot_type, 'object');
        assert.equal(await countAudit(pool, 'no_show', staffId), 1);
        assert.equal(await countAudit(pool, 'compensation_snapshot_created', staffId), 1);
    });

    test('checkHrNoShow exposes row-lock blocking and overlap skip behavior', async () => {
        const date = '2099-08-27';
        const staffId = await createStaff(pool, 'no-show-lock');
        await createShift(pool, staffId, date, '09:30', '18:00');

        const enteredWriter = deferred();
        const releaseWriter = deferred();
        let holderPid = null;
        const firstRun = checkHrNoShow(schedulerOptions(pool, date, '13:00', {
            recordAttendanceStatus: async (client, input) => {
                const pidResult = await client.query('SELECT pg_backend_pid() AS pid');
                holderPid = Number(pidResult.rows[0].pid);
                enteredWriter.resolve();
                await releaseWriter.promise;
                return recordAttendanceStatus(client, input);
            }
        }));
        await enteredWriter.promise;
        const overlap = await checkHrNoShow(schedulerOptions(pool, date, '13:00'));
        assert.deepEqual(overlap, { skipped: true, reason: 'already_running' });

        const waiter = await pool.connect();
        const observer = await pool.connect();
        let waiterSettled = false;
        let waiterLockPromise;
        try {
            const waiterPidResult = await waiter.query('SELECT pg_backend_pid() AS pid');
            const waiterPid = Number(waiterPidResult.rows[0].pid);
            await waiter.query('BEGIN');
            waiterLockPromise = lockAttendanceWriteTarget(waiter, { staffId, date }).then(value => {
                waiterSettled = true;
                return value;
            });
            await waitForAdvisoryWait(observer, waiterPid, holderPid, () => waiterSettled, 'HR no-show row lock');
            assert.equal(waiterSettled, false);
            releaseWriter.resolve();
            await withDeadline(firstRun, 'no-show first run');
            await withDeadline(waiterLockPromise, 'no-show waiter lock acquisition');
            await waiter.query('ROLLBACK');
        } finally {
            releaseWriter.resolve();
            await waiter.query('ROLLBACK').catch(() => {});
            await Promise.allSettled([waiterLockPromise]);
            waiter.release();
            observer.release();
        }
    });

    test('checkHrNoShow does not mark the daily tick successful after service failure', async () => {
        const date = '2099-08-28';
        const staffId = await createStaff(pool, 'no-show-failure');
        await createShift(pool, staffId, date, '09:30', '18:00');

        let thrown;
        await assert.rejects(async () => {
            await checkHrNoShow(schedulerOptions(pool, date, '13:00', {
                recordAttendanceStatus: async () => {
                    throw new Error('planned no-show writer failure');
                }
            }));
        }, err => {
            thrown = err;
            return /checkHrNoShow failed for 1 record/.test(err.message);
        });
        const stored = await pool.query(
            `SELECT COUNT(*)::integer AS count
               FROM hr_time_records
              WHERE staff_id = $1 AND record_date = $2::date`,
            [staffId, date]
        );

        assert.equal(thrown.result.errors, 1);
        assert.equal(thrown.result.markerSaved, false);
        assert.notEqual(await settingValue(pool, 'no_show'), date);
        assert.equal(stored.rows[0].count, 0);
        assert.equal(await countAudit(pool, 'no_show', staffId), 0);
    });
});
