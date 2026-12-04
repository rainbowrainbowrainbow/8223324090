'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { describePlan, preflight, createRun, status, finishRun, SOURCE } = require('../../services/frontlinePilotQa');
const { runTrustedQaCleanupWatchdog } = require('../../services/trustedQaRuns');
const { main: operator } = require('../../scripts/trusted-qa-frontline-pilot');

const roles = ['instructor', 'waiter', 'cleaning', 'cook'];

test('frontline pilot registers exact role fixtures and retires only its own records', async t => {
    const f = await createParkWorkFixture(['waiter']);
    try {
        const roomId = 'room-qa-frontline-' + f.suffix;
        const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
        const plan = { runId: 'frontlineqa-' + f.suffix, operatorId: f.root.id, businessId: Number(f.park.id),
            releaseSha: 'a'.repeat(40), date, roomId, ttlMinutes: 15 };
        const { planHash } = describePlan(plan);
        const passwords = Object.fromEntries(roles.map(role => [role, crypto.randomBytes(24).toString('base64url')]));
        const tx = async fn => {
            const client = await f.db.connect();
            try {
                await client.query('BEGIN');
                const value = await fn(client);
                await client.query('COMMIT');
                return value;
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            } finally { client.release(); }
        };
        const login = (username, password) => fetch(f.origin + '/api/auth/login', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password })
        });
        const foreign = f.actors[0];
        await f.db.query(`INSERT INTO timeline_resources(business_context,resource_id,type,name,metadata,is_active)
            VALUES ('event_genix',$1,'room','QA Frontline room','{"workArea":"game_zone"}',true)`, [roomId]);
        await f.db.query(`INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status,business_context)
            VALUES ($1,$2,'09:00','17:00','working','event_genix')`, [foreign.staffId, date]);

        await t.test('review binds the four roles, date, room and isolated operator', async () => {
            assert.throws(() => describePlan({ ...plan, date: '2026-02-30' }), { code: 'FRONTLINE_PILOT_PLAN_INVALID' });
            assert.throws(() => describePlan({ ...plan, roles: ['creator'] }), { code: 'FRONTLINE_PILOT_PLAN_INVALID' });
            assert.throws(() => describePlan({ ...plan, roomId: 'real-room' }), { code: 'FRONTLINE_PILOT_PLAN_INVALID' });
            await assert.rejects(tx(db => createRun(db, plan, 'unapproved', passwords)), { code: 'FRONTLINE_PILOT_PLAN_HASH_MISMATCH' });
            await assert.rejects(preflight(f.db, { ...plan, operatorId: foreign.id }), { code: 'BASELINE_QA_OPERATOR_NOT_ISOLATED' });
            const { inventory } = await preflight(f.db, plan);
            assert.equal(Object.values(inventory).reduce((sum, count) => sum + count, 0), 32);
        });

        await t.test('an account collision rolls back all writes made before it', async () => {
            const retry = { ...plan, runId: 'frontlineqa-' + crypto.randomBytes(6).toString('hex') };
            const collision = retry.runId + '-cleaning';
            const { rows: [createdCollision] } = await f.db.query(`INSERT INTO users(username,name,password_hash,role,is_active)
                VALUES ($1,'Unrelated test identity','unusable','cleaning',false) RETURNING id`, [collision]);
            try {
                await assert.rejects(tx(db => createRun(db, retry, describePlan(retry).planHash, passwords)), { code: '23505' });
                assert.equal((await f.db.query('SELECT 1 FROM trusted_qa_runs WHERE run_id=$1', [retry.runId])).rowCount, 0);
                assert.equal((await f.db.query('SELECT 1 FROM users WHERE username=$1', [retry.runId + '-waiter'])).rowCount, 0);
                assert.equal((await f.db.query('SELECT 1 FROM staff WHERE name LIKE $1', ['%[' + retry.runId + ']'])).rowCount, 0);
            } finally { await f.db.query('DELETE FROM users WHERE id=$1', [createdCollision.id]); }
        });

        const created = await tx(db => createRun(db, plan, planHash, passwords));
        assert.deepEqual(created.actors.map(actor => actor.role), roles);
        assert.equal((await status(f.db, plan, planHash)).entityCount, 32);
        assert.ok(!Object.values(passwords).some(password => JSON.stringify(created).includes(password)));
        await assert.rejects(tx(db => createRun(db, plan, planHash, passwords)), { code: 'FRONTLINE_PILOT_RUN_ALREADY_OPEN' });

        await t.test('all four log in, read their own shifts and complete the registered task', async () => {
            for (const actor of created.actors) {
                const signedIn = await login(actor.username, passwords[actor.role]);
                assert.equal(signedIn.status, 200, actor.role);
                const data = await signedIn.json();
                actor.token = data.token;
                assert.equal(data.user.role, actor.role);
                const shift = await f.api(actor, 'GET', '/api/dashboard/widgets/my_schedule?view=personal-summary');
                assert.equal(shift.status, 200);
                assert.equal(shift.data.data.shifts.length, 2, actor.role);
                const own = await f.api(actor, 'GET', '/api/tasks/' + actor.taskId);
                assert.equal(own.status, 200);
                const done = await f.api(actor, 'POST', '/api/tasks/' + actor.taskId + '/complete', {});
                assert.equal(done.status, 200);
                assert.equal(done.data.task.status, 'done');
            }
            const [instructor, waiter, , cook] = created.actors;
            assert.equal((await f.api(instructor, 'GET', '/api/bookings/detail/' + created.bookings[0])).status, 200);
            assert.equal((await f.api(instructor, 'GET', '/api/bookings/detail/' + created.bookings[1])).status, 404);
            assert.equal((await f.api(waiter, 'GET', '/api/decisions/pending')).status, 403);
            const queue = await f.api(cook, 'GET', '/api/kitchen-queue?date=' + date);
            assert.equal(queue.status, 200);
            assert.ok(queue.data.servings.some(serving => serving.time === '14:15' && JSON.stringify(serving).includes('Тестова страва')));
        });

        await t.test('changed ownership or an extra dependency prevents the whole cleanup', async () => {
            const actor = created.actors[0];
            await f.db.query("UPDATE users SET role='creator' WHERE id=$1", [actor.accountId]);
            await assert.rejects(tx(db => finishRun(db, plan, planHash)), { code: 'FRONTLINE_PILOT_DRIFT' });
            await f.db.query("UPDATE users SET role='instructor' WHERE id=$1", [actor.accountId]);
            const extra = await f.db.query(`INSERT INTO staff_schedule(staff_id,date,status,business_context)
                VALUES ($1,'2099-05-05','working','event_genix') RETURNING id`, [actor.staffId]);
            await assert.rejects(tx(db => finishRun(db, plan, planHash)), { code: 'FRONTLINE_PILOT_UNREGISTERED_DEPENDENCY' });
            assert.equal((await status(f.db, plan, planHash)).state, 'active');
            assert.equal((await f.db.query('SELECT is_active FROM users WHERE id=$1', [actor.accountId])).rows[0].is_active, true);
            await f.db.query('DELETE FROM staff_schedule WHERE id=$1', [extra.rows[0].id]);

            const assignment = await f.db.query(
                "INSERT INTO staff_role_assignments(staff_id,profession_key) VALUES ($1,'waiter') RETURNING id",
                [actor.staffId]);
            await assert.rejects(tx(db => finishRun(db, plan, planHash)), { code: 'FRONTLINE_PILOT_UNREGISTERED_DEPENDENCY' });
            const after = await f.db.query('SELECT status FROM staff_role_assignments WHERE id=$1', [assignment.rows[0].id]);
            assert.equal(after.rows[0].status, 'active');
            await f.db.query('DELETE FROM staff_role_assignments WHERE id=$1', [assignment.rows[0].id]);
        });

        await t.test('exact cleanup retires sessions and fixtures while preserving another worker', async () => {
            const cleaned = await tx(db => finishRun(db, plan, planHash));
            assert.equal(cleaned.state, 'cleaned');
            assert.equal(cleaned.entityCount, 32);
            assert.equal((await tx(db => finishRun(db, plan, planHash))).idempotent, true);
            for (const actor of created.actors) {
                assert.equal((await login(actor.username, passwords[actor.role])).ok, false);
                const oldSession = await f.api(actor, 'GET', '/api/tasks/' + actor.taskId);
                assert.ok([401, 403].includes(oldSession.status));
            }
            assert.equal((await f.db.query('SELECT 1 FROM staff_schedule WHERE staff_id=$1 AND date=$2', [foreign.staffId, date])).rowCount, 1);
            assert.equal((await f.db.query('SELECT is_active FROM users WHERE id=$1', [foreign.id])).rows[0].is_active, true);
        });

        await t.test('expiry uses the existing watchdog without widening cleanup', async () => {
            const expiringPlan = { ...plan, runId: 'frontlineqa-' + crypto.randomBytes(6).toString('hex') };
            const hash = describePlan(expiringPlan).planHash;
            await tx(db => createRun(db, expiringPlan, hash, passwords));
            const { rows: [run] } = await f.db.query(`UPDATE trusted_qa_runs
                SET created_at=NOW()-INTERVAL '20 minutes',expires_at=NOW()-INTERVAL '5 minutes'
                WHERE run_id=$1 RETURNING id`, [expiringPlan.runId]);
            const client = await f.db.connect();
            try {
                await runTrustedQaCleanupWatchdog({ client, runDatabaseId: Number(run.id), allowedSources: [SOURCE] });
            } finally { client.release(); }
            assert.equal((await status(f.db, expiringPlan, hash)).state, 'cleaned');
        });

        await t.test('operator CLI binds the reviewed manifest and refuses remote targets', async () => {
            const cliPlan = { ...plan, runId: 'frontlineqa-' + crypto.randomBytes(6).toString('hex'),
                releaseSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() };
            const file = path.join(os.tmpdir(), cliPlan.runId + '.json');
            fs.writeFileSync(file, JSON.stringify(cliPlan), { flag: 'wx' });
            const args = ['--plan-file', file];
            const env = { TEST_DATABASE_URL: process.env.TEST_DATABASE_URL, TEST_DATABASE_RESET_CONFIRM: 'RESET_DISPOSABLE_TEST_DATABASE',
                ...Object.fromEntries(roles.map(role => [`FRONTLINE_QA_${role.toUpperCase()}_PASSWORD`, passwords[role]])) };
            try {
                await assert.rejects(operator(args, { ...env,
                    TEST_DATABASE_URL: 'postgres://qa@example.invalid/frontline_test',
                    TEST_DATABASE_ALLOW_REMOTE: 'ALLOW_REMOTE_DISPOSABLE_TEST_DATABASE' }), /requires a loopback/);
                const preview = await operator(args, env);
                assert.equal((await f.db.query('SELECT 1 FROM trusted_qa_runs WHERE run_id=$1', [cliPlan.runId])).rowCount, 0);
                await assert.rejects(operator([...args, '--mode', 'apply'], env), /exact --approved-hash/);
                const approved = [...args, '--approved-hash', preview.planHash];
                assert.equal((await operator([...approved, '--mode', 'apply'], env)).actors.length, 4);
                assert.equal((await operator([...approved, '--mode', 'status'], env)).state, 'active');
                assert.equal((await operator([...approved, '--mode', 'finish'], env)).state, 'cleaned');
            } finally { fs.unlinkSync(file); }
        });
    } finally { await f.db.end(); }
});
