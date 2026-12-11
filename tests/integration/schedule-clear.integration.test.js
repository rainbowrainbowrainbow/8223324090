'use strict';

// Guarded schedule «clear» used by marker undo on a cell that was empty.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { clearStaffScheduleDay, mutateStaffScheduleEntry } = require('../../services/staffScheduleMutations');
const { loadPayrollAttendanceMetrics } = require('../../services/payroll');

const skip = process.env.RUN_FREELANCE_SHIFT_INTEGRATION !== 'true';

async function withRollback(run) {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString(), ssl: false });
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await run(client);
    } finally {
        await client.query('ROLLBACK');
        client.release();
        await db.end();
    }
}

async function fixture(client, suffix) {
    const professionKey = `qa_schedule_clear_${suffix}`;
    await client.query("INSERT INTO hr_professions (key, title, department) VALUES ($1, 'QA Clear', 'QA')", [professionKey]);
    const { rows: [staff] } = await client.query(
        "INSERT INTO staff (name, department, position, role_type) VALUES ($1, 'QA', 'QA', $2) RETURNING id",
        [`QA Schedule Clear ${suffix}`, professionKey]);
    const { rows: [{ tomorrow, later, yesterday }] } = await client.query(
        `SELECT ((clock_timestamp() AT TIME ZONE 'Europe/Kyiv')::date + 1)::text AS tomorrow,
                ((clock_timestamp() AT TIME ZONE 'Europe/Kyiv')::date + 2)::text AS later,
                ((clock_timestamp() AT TIME ZONE 'Europe/Kyiv')::date - 1)::text AS yesterday`);
    const plan = async (date, segments = [{ professionKey, shiftStart: '10:00', shiftEnd: '18:00' }]) => {
        const saved = await mutateStaffScheduleEntry(client,
            { staffId: staff.id, date, professionKey, status: 'working', segments }, { actor: 'qa' });
        assert.equal(saved.ok, true, saved.error);
        return saved;
    };
    // The guard the marker undo sends: plan version for a planned day, status + note for a day off.
    const version = async date => {
        const { rows: [row] } = await client.query(
            `SELECT COALESCE(hs.updated_at, hs.created_at) AS v, ss.status, ss.note
             FROM staff_schedule ss
             LEFT JOIN hr_shifts hs ON hs.staff_id = ss.staff_id AND hs.shift_date = ss.date::date
             WHERE ss.staff_id = $1 AND ss.date::date = $2::date`, [staff.id, date]);
        return row.v ? { expectedUpdatedAt: row.v.toISOString() } : { expectedStatus: row.status, expectedNote: row.note };
    };
    const rows = async date => (await client.query(
        `SELECT (SELECT COUNT(*) FROM staff_schedule WHERE staff_id = $1 AND date::date = $2::date)::int AS schedule,
                (SELECT COUNT(*) FROM hr_shifts WHERE staff_id = $1 AND shift_date = $2::date)::int AS shifts`,
        [staff.id, date])).rows[0];
    return { staff, professionKey, tomorrow, later, yesterday, plan, version, rows };
}

test('clear removes a plan-only day, writes «очищено» history and leaves payroll metrics unchanged', { skip }, async () => {
    await withRollback(async client => {
        const f = await fixture(client, 'ok');
        await f.plan(f.tomorrow);
        await f.plan(f.later);
        // A worked day in the same period: the only kind of day payroll attendance metrics read.
        await client.query(
            `INSERT INTO hr_time_records (staff_id, record_date, status, total_worked_minutes)
             VALUES ($1, $2, 'present', 480)`, [f.staff.id, f.later]);
        const range = { from: f.tomorrow, to: f.later, staffIds: [f.staff.id] };
        const metricsBefore = await loadPayrollAttendanceMetrics(range, client);

        const cleared = await clearStaffScheduleDay(client,
            { staffId: f.staff.id, date: f.tomorrow, clear: true, ...await f.version(f.tomorrow) },
            { actor: 'qa' });
        assert.equal(cleared.ok, true, cleared.error);
        assert.equal(cleared.cleared, true);
        assert.deepEqual(await f.rows(f.tomorrow), { schedule: 0, shifts: 0 });
        const { rows: [audit] } = await client.query(
            `SELECT details FROM hr_audit_log WHERE action = 'staff_schedule_cleared' AND staff_id = $1`, [f.staff.id]);
        assert.equal(audit.details.date, f.tomorrow);
        assert.equal(audit.details.before.status, 'working');
        assert.equal(audit.details.after, null);
        assert.deepEqual(await loadPayrollAttendanceMetrics(range, client), metricsBefore);

        // A day off has no hr_shifts row: its version is the schedule row time.
        const dayoff = await mutateStaffScheduleEntry(client,
            { staffId: f.staff.id, date: f.tomorrow, status: 'dayoff', segments: [] }, { actor: 'qa' });
        assert.equal(dayoff.ok, true, dayoff.error);
        const staleDayoff = await clearStaffScheduleDay(client,
            { staffId: f.staff.id, date: f.tomorrow, clear: true, expectedStatus: 'vacation', expectedNote: null }, { actor: 'qa' });
        assert.equal(staleDayoff.code, 'HR_SHIFT_PLAN_STALE');
        const again = await clearStaffScheduleDay(client,
            { staffId: f.staff.id, date: f.tomorrow, clear: true, ...await f.version(f.tomorrow) },
            { actor: 'qa' });
        assert.equal(again.ok, true, again.error);
        assert.deepEqual(await f.rows(f.tomorrow), { schedule: 0, shifts: 0 });
    });
});

test('clear refuses attendance, excused status, freelance, past day, stale version and foreign staff', { skip }, async () => {
    await withRollback(async client => {
        const f = await fixture(client, 'refuse');
        const tryClear = async (date, options = {}, expected) => clearStaffScheduleDay(client,
            { staffId: f.staff.id, date, clear: true, ...(expected ? { expectedUpdatedAt: expected } : await f.version(date)) },
            { actor: 'qa', ...options });

        await f.plan(f.tomorrow);
        const stale = await tryClear(f.tomorrow, {}, '2000-01-01T00:00:00.000Z');
        assert.equal(stale.code, 'HR_SHIFT_PLAN_STALE');
        const missing = await clearStaffScheduleDay(client, { staffId: f.staff.id, date: f.tomorrow, clear: true }, { actor: 'qa' });
        assert.equal(missing.code, 'SCHEDULE_CLEAR_VERSION_REQUIRED');
        const foreign = await tryClear(f.tomorrow, {
            actor: { user: { id: -1, username: 'qa-team' } },
            lockedScheduleScope: { scope: 'team', editableStaffIds: [f.staff.id + 100000] }
        });
        assert.equal(foreign.status, 403);
        assert.equal(foreign.code, 'schedule_team_scope_required');

        await client.query(
            "INSERT INTO hr_time_records (staff_id, record_date, status) VALUES ($1, $2, 'excused')", [f.staff.id, f.tomorrow]);
        const excused = await tryClear(f.tomorrow);
        assert.equal(excused.code, 'SCHEDULE_CLEAR_ATTENDANCE');
        await client.query("UPDATE hr_time_records SET status = 'present' WHERE staff_id = $1 AND record_date = $2",
            [f.staff.id, f.tomorrow]);
        const attended = await tryClear(f.tomorrow);
        assert.equal(attended.code, 'SCHEDULE_CLEAR_ATTENDANCE');
        assert.deepEqual(await f.rows(f.tomorrow), { schedule: 1, shifts: 1 });

        await f.plan(f.later, [{ professionKey: f.professionKey, workMode: 'freelance', shiftStart: '12:00', shiftEnd: '16:00' }]);
        const freelance = await tryClear(f.later);
        assert.equal(freelance.code, 'SCHEDULE_CLEAR_FREELANCE');

        await client.query(
            "INSERT INTO staff_schedule (staff_id, date, status) VALUES ($1, $2, 'dayoff')", [f.staff.id, f.yesterday]);
        const past = await tryClear(f.yesterday);
        assert.equal(past.code, 'SCHEDULE_CLEAR_PAST_DAY');
        assert.deepEqual(await f.rows(f.yesterday), { schedule: 1, shifts: 0 });
        const { rows: [{ count }] } = await client.query(
            "SELECT COUNT(*)::int AS count FROM hr_audit_log WHERE action = 'staff_schedule_cleared' AND staff_id = $1",
            [f.staff.id]);
        assert.equal(count, 0, 'refused clears write no history');
    });
});
