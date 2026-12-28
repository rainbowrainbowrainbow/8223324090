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
    cancelAttendanceClockOut, recordAttendanceClockIn, recordAttendanceClockOut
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
        const leaseMs = 60_000;
        let sideEffects = 0;

        try {
            const first = guardScheduler(name, async () => {
                sideEffects += 1;
                entered.resolve();
                await release.promise;
            }, { dedup: null, dbPool: firstPool, leaseMs, heartbeatMs: 50 })();
            await entered.promise;
            // Age the claim past its lease in the database instead of racing a short
            // real lease against a busy runner. Only a heartbeat can make it fresh again.
            await pool.query(
                `UPDATE scheduler_executions SET last_run_at = NOW() - INTERVAL '10 minutes'
                  WHERE scheduler_name = $1 AND result = 'running'`,
                [name]
            );
            await withDeadline((async () => {
                for (;;) {
                    const { rows } = await pool.query(
                        `SELECT last_run_at > NOW() - INTERVAL '1 minute' AS fresh
                           FROM scheduler_executions WHERE scheduler_name = $1`,
                        [name]
                    );
                    if (rows[0]?.fresh) return;
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
            })(), 'heartbeat renewing the claim');
            await guardScheduler(name, async () => { sideEffects += 1; }, {
                dedup: null, dbPool: secondPool, leaseMs, heartbeatMs: 50
            })();
            assert.equal(sideEffects, 1, 'heartbeat must retain the active claim');
            release.resolve();
            await withDeadline(first, 'long scheduler claim');

            await pool.query(
                `UPDATE scheduler_executions
                    SET result = 'running', last_run_at = NOW() - INTERVAL '10 minutes', error_message = 'claim:crashed'
                  WHERE scheduler_name = $1`,
                [name]
            );
            await guardScheduler(name, async () => { sideEffects += 1; }, {
                dedup: null, dbPool: secondPool, leaseMs, heartbeatMs: 50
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

        const first = await checkHrAutoClose(schedulerOptions(pool, date, '23:55', { closeByPlan: false }));
        const second = await checkHrAutoClose(schedulerOptions(pool, date, '23:55', { closeByPlan: false }));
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
        assert.equal((await checkHrAutoClose({ db: pool, now: endOfGrace - 1, closeByPlan: false })).closed, 0);
        assert.deepEqual(await readStatus(), { auto_closed: false, status: arrivalStatus, clock_out: null });
        assert.equal(await countAudit(pool, 'auto_close', staffId), 0);

        assert.equal((await checkHrAutoClose({ db: pool, now: endOfGrace, closeByPlan: false })).closed, 1);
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
            closeByPlan: false,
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
        const options = schedulerOptions(candidateDb, date, '23:55', { closeByPlan: false });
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
                closeByPlan: false,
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
        // Plan close (catch-up of the 23:50 run) closes the overnight shift; the review queue takes the one without a plan.
        assert.equal((await checkHrAutoClose({ db: pool, now: await kyivInstant('05:29') })).closed, 2);
        assert.equal((await checkHrAutoClose({ db: pool, now: await kyivInstant('05:30') })).closed, 0);
        const rows = (await pool.query('SELECT staff_id, auto_closed, clock_out FROM hr_time_records WHERE staff_id = ANY($1::int[])',
            [[night, noPlan, tooOld]])).rows;
        assert.equal(rows.find(row => row.staff_id === tooOld).auto_closed, false);
        for (const id of [night, noPlan]) assert.equal(rows.find(row => row.staff_id === id).auto_closed, true);
        // Owner 2026-12-16: the overnight shift ends after 23:50, so it is closed at 23:50 of its day; no plan → review only.
        const dayCutoff = (await pool.query(
            "SELECT (('2099-10-24'::date + '23:50'::time) AT TIME ZONE 'Europe/Kyiv') AS instant"
        )).rows[0].instant;
        assert.equal(rows.find(row => row.staff_id === night).clock_out.toISOString(), dayCutoff.toISOString());
        assert.equal(rows.find(row => row.staff_id === noPlan).clock_out, null);
        const audit = (await pool.query("SELECT staff_id, details FROM hr_audit_log WHERE action = 'auto_close' AND staff_id = ANY($1::int[])",
            [[night, noPlan]])).rows;
        assert.equal(audit.find(row => row.staff_id === night).details.estimated_end_local, '2099-10-25 05:00:00');
        assert.equal(audit.find(row => row.staff_id === night).details.closed_by_plan, true);
        assert.equal(audit.find(row => row.staff_id === night).details.cut_at_day_end, true);
        assert.equal(audit.find(row => row.staff_id === noPlan).details.estimated_end_local, null);
    });

    // Owner decision 2026-12-16: after Kyiv midnight a forgotten shift closes at its planned end.
    test('checkHrAutoClose closes the day\'s open shift at 23:50 at its planned end, once, with pay by actual time', async () => {
        const date = '2099-11-10';
        const staffId = await createStaff(pool, 'plan-close');
        await createShift(pool, staffId, date, '09:00', '18:00');
        const input = { staffId, recordDate: date, businessContext: 'event_genix',
            performedBy: 'isolated_scheduler_test', source: 'hr_today', method: 'manual' };
        const client = await pool.connect();
        let recordId;
        try {
            await client.query('BEGIN');
            const { record } = await recordAttendanceClockIn(client, { ...input, now: date + 'T07:30:00Z' });
            recordId = record.id;
            await client.query('COMMIT');
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
        // Same evening: review queue only (no exit time yet).
        await checkHrAutoClose({ db: pool, now: date + 'T18:45:00+02:00' });
        const queued = (await pool.query('SELECT auto_closed, clock_out FROM hr_time_records WHERE id = $1', [recordId])).rows[0];
        assert.deepEqual(queued, { auto_closed: true, clock_out: null });

        assert.equal((await checkHrAutoClose({ db: pool, now: date + 'T23:49:00+02:00' })).closed, 0, 'not before 23:50');
        const first = await checkHrAutoClose({ db: pool, now: date + 'T23:50:00+02:00' });
        const second = await checkHrAutoClose({ db: pool, now: '2099-11-11T00:10:00+02:00' });
        assert.equal(first.closed, 1);
        assert.equal(second.closed, 0);
        const stored = (await pool.query(
            `SELECT auto_closed, status, clock_out, total_worked_minutes FROM hr_time_records WHERE id = $1`, [recordId]
        )).rows[0];
        const plannedEnd = (await pool.query(
            "SELECT (($1::date + '18:00'::time) AT TIME ZONE 'Europe/Kyiv') AS at", [date]
        )).rows[0].at;
        assert.equal(stored.auto_closed, true);
        assert.equal(stored.clock_out.toISOString(), plannedEnd.toISOString());
        assert.equal(stored.total_worked_minutes, Math.round((plannedEnd.getTime() - Date.parse(date + 'T07:30:00Z')) / 60000));
        const closeAudit = (await pool.query(
            "SELECT details FROM hr_audit_log WHERE action = 'clock_out' AND staff_id = $1 ORDER BY id DESC LIMIT 1", [staffId]
        )).rows[0].details;
        assert.equal(closeAudit.settlement_mode, 'actual_time');
        assert.equal(closeAudit.source, 'hr_auto_close_plan');
        const autoAudit = (await pool.query(
            "SELECT details FROM hr_audit_log WHERE action = 'auto_close' AND staff_id = $1 ORDER BY id", [staffId]
        )).rows.map(row => row.details);
        assert.equal(autoAudit.length, 2, 'review queue entry, then the plan close');
        assert.equal(autoAudit[1].closed_by_plan, true);
        assert.equal(autoAudit[1].was_queued_for_review, true);
    });

    // Г21: closing past days to schedule edits must not stop the nightly close of a past day's attendance.
    test('the past-day schedule lock refuses a plan edit but the plan close still closes that day', async () => {
        const { rows: [{ date }] } = await pool.query(
            "SELECT ((NOW() AT TIME ZONE 'Europe/Kyiv')::date - 3)::text AS date"
        );
        const staffId = await createStaff(pool, 'past-day-lock');
        await createShift(pool, staffId, date, '09:00', '18:00');
        await pool.query("DELETE FROM settings WHERE key = 'schedule_day_lock'");
        require('../../services/cache').settingsCache.invalidate('schedule_day_lock');
        const { rows: [row] } = await pool.query(`INSERT INTO hr_time_records
            (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status)
            VALUES ('event_genix', $1, $2::date, ($2::date + time '09:00') AT TIME ZONE 'Europe/Kyiv', '09:00', '18:00', 'present')
            RETURNING id`, [staffId, date]);

        const { saveHrShiftDayPlan } = require('../../services/hrShiftSegments');
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await assert.rejects(
                saveHrShiftDayPlan(client, {
                    staffId, shiftDate: date,
                    payload: { status: 'working', segments: [{ professionKey: 'wardrobe', shiftStart: '10:00', shiftEnd: '18:00' }] }
                }, { actor: 'isolated_scheduler_test', ignoreExpectedUpdatedAt: true }),
                err => err.code === 'SCHEDULE_DAY_LOCKED' && err.status === 409
            );
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }

        const { rows: [{ instant }] } = await pool.query(
            "SELECT (($1::date + time '23:50:30') AT TIME ZONE 'Europe/Kyiv') AS instant", [date]
        );
        assert.equal((await checkHrAutoClose({ db: pool, now: instant })).closed, 1);
        const stored = (await pool.query('SELECT clock_out, auto_closed FROM hr_time_records WHERE id = $1', [row.id])).rows[0];
        assert.equal(stored.auto_closed, true);
        assert.notEqual(stored.clock_out, null);
        const plan = (await pool.query(
            'SELECT planned_start::text AS planned_start FROM hr_shifts WHERE staff_id = $1 AND shift_date = $2::date', [staffId, date]
        )).rows[0];
        assert.equal(plan.planned_start, '09:00:00', 'the refused edit left the plan unchanged');
    });

    test('a plan that ends after 23:50 closes at 23:50 of the shift day', async () => {
        const date = '2099-11-15';
        const staffId = await createStaff(pool, 'plan-close-overnight');
        const { rows: [row] } = await pool.query(`INSERT INTO hr_time_records
            (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status)
            VALUES ('event_genix', $1, $2::date, '2099-11-15T18:00:00Z', '20:00', '02:00', 'present') RETURNING id`,
        [staffId, date]);
        assert.equal((await checkHrAutoClose({ db: pool, now: date + 'T23:50:30+02:00' })).closed, 1);
        const stored = (await pool.query('SELECT clock_out, auto_closed FROM hr_time_records WHERE id = $1', [row.id])).rows[0];
        assert.equal(stored.clock_out.toISOString(), '2099-11-15T21:50:00.000Z');
        assert.equal(stored.auto_closed, true);
        const audit = (await pool.query(
            "SELECT details FROM hr_audit_log WHERE action = 'auto_close' AND staff_id = $1", [staffId]
        )).rows[0].details;
        assert.equal(audit.cut_at_day_end, true);
        assert.equal(audit.closed_at_local, '2099-11-15 23:50:00');
    });

    test('plan close skips late arrivals, open breaks and closed payroll months', async () => {
        const date = '2099-11-20';
        const late = await createStaff(pool, 'plan-close-late');
        const onBreak = await createStaff(pool, 'plan-close-break');
        const locked = await createStaff(pool, 'plan-close-locked');
        await pool.query(`INSERT INTO hr_time_records
            (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status, break_intervals)
            VALUES ('event_genix', $1, $4::date, $4::date + time '19:00', '09:00', '18:00', 'late', NULL),
                   ('event_genix', $2, $4::date, $4::date + time '07:00', '09:00', '18:00', 'present',
                    jsonb_build_array(jsonb_build_object('startedAt', ($4::date + time '12:00')::timestamptz, 'endedAt', NULL))),
                   ('event_genix', $3, '2099-12-20', '2099-12-20T07:00:00Z', '09:00', '18:00', 'present', NULL)`,
        [late, onBreak, locked, date]);
        await pool.query(
            `INSERT INTO payroll_period_locks (period_month, is_locked, locked_at, locked_by)
             VALUES ('2099-12', TRUE, now(), 'isolated_scheduler_test')
             ON CONFLICT (period_month) DO UPDATE SET is_locked = TRUE`
        );
        try {
            await checkHrAutoClose({ db: pool, now: '2099-11-21T09:00:00+02:00' });
            await checkHrAutoClose({ db: pool, now: '2099-12-21T09:00:00+02:00' });
        } finally {
            await pool.query("UPDATE payroll_period_locks SET is_locked = FALSE WHERE period_month = '2099-12'");
        }
        const rows = (await pool.query(
            'SELECT staff_id, clock_out FROM hr_time_records WHERE staff_id = ANY($1::int[])', [[late, onBreak, locked]]
        )).rows;
        for (const row of rows) assert.equal(row.clock_out, null, `staff ${row.staff_id} is not closed by plan`);
        for (const id of [late, onBreak]) {
            const audit = (await pool.query(
                "SELECT details FROM hr_audit_log WHERE action = 'auto_close' AND staff_id = $1", [id]
            )).rows.map(row => row.details);
            assert.ok(audit.every(details => details.closed_by_plan !== true));
        }
    });

    // RED-SCHEDULE-ABSENCE (owner block, 2026-12-11): «не вийшов» is computed by the one rule;
    // the scheduler writes no attendance rows and only sends the Telegram notice once per shift.
    test('checkHrNoShow empty tick writes nothing and sends nothing', async () => {
        const date = '2099-08-25';
        const sent = [];
        const result = await checkHrNoShow(schedulerOptions(pool, date, '13:00', {
            getConfiguredChatId: async () => 'chat', sendTelegramMessage: async (chat, text) => sent.push(text)
        }));
        assert.equal(result.overdue, 0);
        assert.equal(result.notified, 0);
        assert.equal(result.marked, 0);
        assert.equal(sent.length, 0);
    });

    test('checkHrNoShow notifies once per overdue shift without writing attendance', async () => {
        const date = '2099-08-26';
        const missing = await createStaff(pool, 'no-show-missing');
        const later = await createStaff(pool, 'no-show-later');
        const arrived = await createStaff(pool, 'no-show-arrived');
        const sick = await createStaff(pool, 'no-show-sick');
        await createShift(pool, missing, date, '09:30', '18:00');
        await createShift(pool, later, date, '13:00', '20:00');
        await createShift(pool, arrived, date, '09:00', '18:00');
        await createShift(pool, sick, date, '09:00', '18:00');
        await pool.query(`INSERT INTO hr_time_records (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status)
            VALUES ('event_genix', $1, $3::date, $3::date + TIME '06:05', '09:00', '18:00', 'present'),
                   ('event_genix', $2, $3::date, NULL, NULL, NULL, 'sick')`, [arrived, sick, date]);
        const sent = [];
        const options = time => schedulerOptions(pool, date, time, {
            getConfiguredChatId: async () => 'chat', sendTelegramMessage: async (chat, text) => sent.push(text)
        });

        const before = await checkHrNoShow(options('09:35'));
        assert.equal(before.notified, 0, '09:30 shift is still «очікується» at 09:35');
        const first = await checkHrNoShow(options('09:36'));
        const repeat = await checkHrNoShow(options('12:00'));
        const atStart = await checkHrNoShow(options('13:05'));
        const afterStart = await checkHrNoShow(options('13:06'));

        assert.equal(first.notified, 1);
        assert.equal(repeat.notified, 0);
        assert.equal(atStart.notified, 0);
        assert.equal(afterStart.notified, 1);
        assert.equal(afterStart.overdue, 2);
        assert.equal(sent.length, 2);
        assert.match(sent[0], /Не відмітились на роботі/);
        assert.match(sent[0], /зміна з 09:30/);
        assert.match(sent[1], /зміна з 13:00/);
        for (const staffId of [missing, later]) {
            const stored = await pool.query('SELECT COUNT(*)::int AS count FROM hr_time_records WHERE staff_id = $1', [staffId]);
            assert.equal(stored.rows[0].count, 0, 'no no_show row is written');
            assert.equal(await countAudit(pool, 'no_show', staffId), 0);
        }
        const arrivedRow = await pool.query('SELECT status FROM hr_time_records WHERE staff_id = $1', [arrived]);
        assert.equal(arrivedRow.rows[0].status, 'present');
    });

    test('checkHrNoShow retries the notice when Telegram fails', async () => {
        const date = '2099-08-28';
        const staffId = await createStaff(pool, 'no-show-telegram-failure');
        await createShift(pool, staffId, date, '09:30', '18:00');
        await assert.rejects(checkHrNoShow(schedulerOptions(pool, date, '13:00', {
            getConfiguredChatId: async () => 'chat',
            sendTelegramMessage: async () => { throw new Error('planned telegram failure'); }
        })), /planned telegram failure/);
        const sent = [];
        const retry = await checkHrNoShow(schedulerOptions(pool, date, '13:01', {
            getConfiguredChatId: async () => 'chat', sendTelegramMessage: async (chat, text) => sent.push(text)
        }));
        assert.equal(retry.notified, 1);
        assert.equal(sent.length, 1);
        const stored = await pool.query('SELECT COUNT(*)::int AS count FROM hr_time_records WHERE staff_id = $1', [staffId]);
        assert.equal(stored.rows[0].count, 0);
    });

    test('SQL «не вийшов» rule matches the JS rule on the same fixtures', async () => {
        const { notArrivedDaysSql } = require('../../services/hrAttendanceRuleSql');
        const { classifyAttendance } = require('../../js/hr-attendance-rule');
        const day = '2099-09-10';
        const nextDay = '2099-09-11';
        const people = {};
        for (const label of ['due', 'not-yet', 'arrived', 'sick', 'marked', 'night', 'cancelled']) {
            people[label] = await createStaff(pool, `rule-sql-${label}`);
        }
        await createShift(pool, people.due, day, '09:00', '18:00');
        await createShift(pool, people['not-yet'], nextDay, '11:00', '20:00');
        await createShift(pool, people.arrived, day, '09:00', '18:00');
        await createShift(pool, people.sick, day, '09:00', '18:00');
        await createShift(pool, people.night, nextDay, '10:56', '23:00');
        await createShift(pool, people.cancelled, day, '09:00', '18:00');
        await pool.query(`INSERT INTO hr_time_records (business_context, staff_id, record_date, clock_in, planned_start, planned_end, status)
            VALUES ('event_genix', $1, $5::date, $5::date + TIME '06:00', '09:00', '18:00', 'present'),
                   ('event_genix', $2, $5::date, NULL, NULL, NULL, 'sick'),
                   ('event_genix', $3, $5::date, NULL, NULL, NULL, 'no_show'),
                   ('event_genix', $4, $5::date, NULL, NULL, NULL, 'arrival_cancelled')`,
        [people.arrived, people.sick, people.marked, people.cancelled, day]);
        const now = { date: nextDay, minutes: 11 * 60 + 2 };
        const ids = Object.values(people);
        const sqlRows = (await pool.query(`SELECT staff_id, day::text AS day FROM (${notArrivedDaysSql({
            fromExpr: '$1::date', toExpr: '$2::date', staffFilter: '{staff} = ANY($3::int[])', nowExpr: '$4::timestamp'
        })}) x ORDER BY staff_id, day`, [day, nextDay, ids, `${nextDay} 11:02:30`])).rows
            .map(row => `${row.staff_id}:${row.day}`);
        const shifts = (await pool.query(`SELECT hs.staff_id, hs.shift_date::text AS day, LEFT(hs.planned_start::text, 5) AS start,
                tr.status, tr.clock_in FROM hr_shifts hs
             LEFT JOIN hr_time_records tr ON tr.staff_id = hs.staff_id AND tr.record_date = hs.shift_date
             WHERE hs.staff_id = ANY($1::int[])`, [ids])).rows;
        const jsRows = shifts.filter(row => classifyAttendance({ date: row.day, plannedStart: row.start, scheduled: true,
            record: row.status ? row : null, now })?.state === 'absent').map(row => `${row.staff_id}:${row.day}`);
        jsRows.push(`${people.marked}:${day}`);
        assert.deepEqual(sqlRows, [...new Set(jsRows)].sort((a, b) => Number(a.split(':')[0]) - Number(b.split(':')[0])));
        assert.deepEqual(sqlRows.map(row => Number(row.split(':')[0])).sort((a, b) => a - b),
            [people.due, people.marked, people.night, people.cancelled].sort((a, b) => a - b));
    });
});
