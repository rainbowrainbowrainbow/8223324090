'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { main } = require('../../scripts/trusted-qa-frontline-pilot');
const { PROOF_PATH, PRODUCTION_BRANCH, resolvePilotTarget, verifyPilotRelease } = require('../../services/frontlinePilotTarget');
const PILOT_RAILWAY = require('../../config/frontlinePilotRailway');

test('hosted configuration rejects ordinary targets and unverified release metadata', () => {
    const targetId = PILOT_RAILWAY.targetId;
    const env = {
        FRONTLINE_PILOT_MODE: 'hosted',
        FRONTLINE_PILOT_TARGET_ID: targetId,
        FRONTLINE_PILOT_ORIGIN: PILOT_RAILWAY.origin,
        FRONTLINE_PILOT_DATABASE_URL: `postgres://frontline_pilot_${targetId}:synthetic@${PILOT_RAILWAY.databaseHost}/frontline_pilot_${targetId}?sslmode=verify-full`
    };
    assert.equal(resolvePilotTarget(env).databaseName, 'frontline_pilot_' + targetId);
    assert.throws(() => resolvePilotTarget({ ...env, FRONTLINE_PILOT_DATABASE_URL:
        'postgres://postgres:synthetic@work.example.invalid/railway?sslmode=verify-full' }), { code: 'FRONTLINE_PILOT_TARGET_MISMATCH' });
    assert.throws(() => resolvePilotTarget({ ...env, FRONTLINE_PILOT_DATABASE_URL:
        env.FRONTLINE_PILOT_DATABASE_URL.replace('verify-full', 'require') }), { code: 'FRONTLINE_PILOT_TARGET_MISMATCH' });
    assert.throws(() => resolvePilotTarget({ ...env, JWT_SECRET: 'a'.repeat(64), TEST_MODE: 'true',
        DATABASE_URL: env.FRONTLINE_PILOT_DATABASE_URL, RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_PUBLIC_DOMAIN: 'frontline-pilot-qa.up.railway.app' }, { runtime: true }), { code: 'FRONTLINE_PILOT_TARGET_MISMATCH' });
    const release = { success: true, testMode: true, commitSha: 'a'.repeat(40),
        sourceBranch: PRODUCTION_BRANCH, deploymentMetadata: { complete: true } };
    assert.doesNotThrow(() => verifyPilotRelease(release, 'a'.repeat(40), { testMode: true }));
    assert.throws(() => verifyPilotRelease(release, 'b'.repeat(40), { testMode: true }), { code: 'FRONTLINE_PILOT_RELEASE_DRIFT' });
    assert.throws(() => verifyPilotRelease({ ...release, deploymentMetadata: { complete: false } }, 'a'.repeat(40), { testMode: true }),
        { code: 'FRONTLINE_PILOT_RELEASE_DRIFT' });
});

test('isolated runtime limits four roles and retires a run after the operator process dies', async t => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    assert.match(target.databaseName, /^frontline_pilot_[a-f0-9]{12}_test$/);
    const db = new Client({ connectionString: target.url.toString() });
    await db.connect();
    const dir = mkdtempSync(join(tmpdir(), 'frontline-pilot-'));
    const origin = process.env.TEST_URL;
    const http = async (path, { method = 'GET', body, token, context = 'event_genix' } = {}) => {
        const response = await fetch(origin + path, {
            method, signal: AbortSignal.timeout(8000), headers: {
                'x-business-context': context, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {})
            }, body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, data: await response.json() };
    };
    let child;
    let childClosed;
    try {
        const proof = await http(PROOF_PATH);
        assert.equal(proof.status, 200);
        assert.equal(proof.data.frontlinePilot.mode, 'local');
        assert.equal((await db.query('SELECT 1 FROM staff')).rowCount, 0);
        assert.equal((await db.query('SELECT 1 FROM contractors')).rowCount, 0);
        assert.equal((await db.query('SELECT 1 FROM users WHERE username<>$1', [process.env.TEST_USER])).rowCount, 0);
        assert.equal((await http('/api/auth/login', { method: 'POST',
            body: { username: process.env.TEST_USER, password: process.env.TEST_PASS } })).status, 401);
        const { rows: [operator] } = await db.query('SELECT id FROM users WHERE username=$1', [process.env.TEST_USER]);
        const { rows: [org] } = await db.query(
            "INSERT INTO organizations(slug,name) VALUES ('frontline-park','Pilot Park') RETURNING id");
        const { rows: [park] } = await db.query(`INSERT INTO businesses(organization_id,context_key,label,short_label,access_mode,modules)
            VALUES ($1,'event_genix','Pilot Park','Park','membership','["chat","timeline","hr","tasks","dashboard","afisha"]') RETURNING id`, [org.id]);
        await db.query("INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,'owner')", [org.id, operator.id]);
        await db.query(`INSERT INTO business_memberships(organization_id,business_id,user_id,role,is_default)
            VALUES ($1,$2,$3,'creator',true)`, [org.id, park.id, operator.id]);
        const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
        const plan = { runId: 'frontlineqa-' + randomBytes(6).toString('hex'), operatorId: Number(operator.id), businessId: Number(park.id),
            date, roomId: 'room-qa-pilot-park', ttlMinutes: 5,
            releaseSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
            targetId: proof.data.frontlinePilot.targetId, pilotOrigin: origin, targetInstance: proof.data.frontlinePilot.instance };
        await db.query(`INSERT INTO timeline_resources(business_context,resource_id,type,name,metadata,is_active)
            VALUES ('event_genix',$1,'room','QA Pilot room','{"workArea":"game_zone"}',true),
                ('event_genix','room-qa-foreign','room','Foreign room','{"workArea":"game_zone"}',true)`, [plan.roomId]);
        await db.query(`INSERT INTO bookings(id,business_context,date,time,line_id,room_resource_id,room,label,program_name,category,duration,status,extra_data)
            VALUES ('non-pilot-synthetic','event_genix',$1,'14:15','foreign-line','room-qa-foreign','Foreign room','Foreign event','Foreign event','quest',60,'confirmed',
                '{"menuPositions":[{"title":"Foreign item","quantity":1,"servingTime":"14:15"}]}')`, [date]);
        const file = join(dir, 'plan.json');
        writeFileSync(file, JSON.stringify(plan), { flag: 'wx' });
        const flags = ['--plan-file', file];
        const roles = ['instructor', 'waiter', 'cleaning', 'cook'];
        const passwords = Object.fromEntries(roles.map(role => [role, randomBytes(24).toString('base64url')]));
        const env = { ...process.env, ...Object.fromEntries(roles.map(role => [
            'FRONTLINE_QA_' + role.toUpperCase() + '_PASSWORD', passwords[role]
        ])) };
        await t.test('plan is read-only and refuses a different instance or host', async () => {
            await assert.rejects(main(flags, { ...env, FRONTLINE_PILOT_ORIGIN: 'https://8223324090-production.up.railway.app' }),
                { code: 'FRONTLINE_PILOT_TARGET_MISMATCH' });
            const wrong = join(dir, 'wrong.json');
            writeFileSync(wrong, JSON.stringify({ ...plan, targetInstance: randomUUID() }), { flag: 'wx' });
            await assert.rejects(main(['--plan-file', wrong], env), { code: 'FRONTLINE_PILOT_TARGET_MISMATCH' });
            assert.equal((await db.query('SELECT 1 FROM trusted_qa_runs WHERE run_id=$1', [plan.runId])).rowCount, 0);
        });
        const review = await main(flags, env);
        const approved = [...flags, '--approved-hash', review.planHash];
        child = spawn(process.execPath, ['-e', `
            const { main } = require('./scripts/trusted-qa-frontline-pilot');
            main(process.argv.slice(1)).then(value => {
                process.send(value);
                setInterval(() => {}, 1000);
            }).catch(error => { process.send({ failed: error.code || 'operator_failed' }); process.exitCode = 1; });
        `, '--', ...approved, '--mode', 'apply'], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
        childClosed = once(child, 'exit');
        const created = await Promise.race([
            once(child, 'message').then(([message]) => message),
            childClosed.then(() => assert.fail('Operator stopped before committing'))
        ]);
        assert.equal(created.failed, undefined);
        assert.equal(created.entityCount, 32);
        const actors = {};
        const businessProfileRoute = '/api/auth/business-profile';
        assert.ok([401, 403].includes((await http(businessProfileRoute)).status));
        await t.test('each actor has only its own work and the cook sees only the registered serving', async () => {
            for (const actor of created.actors) {
                const login = await http('/api/auth/login', { method: 'POST',
                    body: { username: actor.username, password: passwords[actor.role] } });
                assert.equal(login.status, 200, actor.role);
                actors[actor.role] = { ...actor, token: login.data.token, refreshToken: login.data.refreshToken };
                const token = login.data.token;
                const profile = await http(businessProfileRoute, { token });
                assert.equal(profile.status, 200, actor.role);
                assert.equal(profile.data.user.role, actor.role);
                assert.equal(profile.data.user.accessContext.status, 'ready');
                assert.equal(profile.data.businessProfile.activeBusinessContext, 'event_genix');
                assert.deepEqual(profile.data.businessProfile.allowedBusinessIds, ['event_genix']);
                assert.deepEqual(profile.data.businessProfile.businesses.map(entry => Number(entry.businessId)), [Number(park.id)]);
                assert.deepEqual(profile.data.businessProfile.organizations.map(entry => Number(entry.id)), [Number(org.id)]);
                assert.equal(Object.hasOwn(profile.data.businessProfile.activeProfile, 'integrations'), false);
                const result = await http('/api/dashboard/widgets/my_schedule?view=personal-summary', { token });
                assert.equal(result.status, 200, actor.role);
                assert.equal(result.data.data.shifts.length, 2, actor.role);
                const own = await http('/api/tasks/' + actor.taskId, { token });
                assert.equal(own.status, 200);
                assert.equal((await http('/api/tasks/' + actor.taskId + '/complete', { method: 'POST', token, body: { reportId: 1 } })).status, 403);
                assert.equal((await http('/api/tasks/' + actor.taskId + '/complete', { method: 'POST', token,
                    body: { myDayOperationId: randomUUID(), version: own.data.version ?? own.data.task?.version ?? 1,
                        sourceSurface: 'profile_my_day' } })).status, 200);
                const other = created.actors.find(entry => entry.role !== actor.role);
                assert.equal((await http('/api/v1/tasks/' + other.taskId, { token })).status, 404);
            }
            const token = actors.instructor.token;
            assert.equal((await http('/api/bookings/detail/' + created.bookings[0], { token })).status, 200);
            assert.equal((await http('/api/bookings/detail/' + created.bookings[1], { token })).status, 404);
            assert.equal((await http('/api/bookings/detail/non-pilot-synthetic', { token })).status, 404);
            const timeline = await http('/api/bookings/' + date + '?timelineView=animators', { token });
            assert.equal(timeline.status, 200);
            assert.deepEqual(timeline.data.map(event => event.id), [created.bookings[0]]);
            assert.equal((await http('/api/payroll', { token })).status, 403);
            assert.equal((await http('/api/staff/checkins', { token })).status, 403);
            assert.equal((await http('/api/decisions/pending', { token: actors.waiter.token })).status, 403);
            assert.equal((await http('/api/telegram/webhook', { method: 'POST', body: {} })).status, 403);
            const queue = await http('/api/kitchen-queue?date=' + date, { token: actors.cook.token });
            assert.equal(queue.status, 200);
            assert.match(JSON.stringify(queue.data), /Тестова страва/);
            assert.doesNotMatch(JSON.stringify(queue.data), /Foreign item/);
            assert.equal((await http('/api/kitchen-queue?date=' + date, { token: actors.cook.token, context: 'dar' })).status, 403);
            const renewed = await http('/api/auth/refresh', { method: 'POST', body: { refreshToken: actors.cook.refreshToken } });
            assert.equal(renewed.status, 200);
            actors.cook = { ...actors.cook, token: renewed.data.token, refreshToken: renewed.data.refreshToken };
        });
        await t.test('business profile rejects out-of-scope requests and additional organization membership', async () => {
            const { token, accountId } = actors.instructor;
            assert.equal((await http(businessProfileRoute, { token, context: 'dar' })).status, 403);
            assert.equal((await http(businessProfileRoute, { method: 'POST', token, body: {} })).status, 403);

            const { rows: [outside] } = await db.query(
                "INSERT INTO organizations(slug,name) VALUES ('frontline-other','Other test organization') RETURNING id");
            try {
                await db.query("INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,'member')",
                    [outside.id, accountId]);
                assert.equal((await http(businessProfileRoute, { token })).status, 403);
            } finally {
                await db.query('DELETE FROM organization_memberships WHERE organization_id=$1 AND user_id=$2', [outside.id, accountId]);
                await db.query("DELETE FROM organizations WHERE id=$1 AND slug='frontline-other'", [outside.id]);
            }

            assert.equal((await http(businessProfileRoute, { token })).status, 200);
        });

        await t.test('an abruptly stopped operator loses access at expiry and the server cleans exactly that run', async () => {
            assert.equal(child.kill('SIGKILL'), true);
            await childClosed;
            assert.equal((await main([...approved, '--mode', 'status'], env)).state, 'active');
            await db.query(`UPDATE trusted_qa_runs SET created_at=NOW()-INTERVAL '6 minutes',expires_at=NOW()-INTERVAL '1 minute'
                WHERE run_id=$1`, [plan.runId]);
            const revoked = await http('/api/tasks/' + actors.cook.taskId, { token: actors.cook.token });
            assert.ok([401, 403].includes(revoked.status));
            assert.ok([401, 403].includes((await http(businessProfileRoute, { token: actors.cook.token })).status));
            const deadline = Date.now() + 35000;
            let observed;
            do {
                observed = await main([...approved, '--mode', 'status'], env);
                if (observed.state !== 'cleaned') await delay(750);
            } while (observed.state !== 'cleaned' && Date.now() < deadline);
            assert.equal(observed.state, 'cleaned');
            assert.equal((await main([...approved, '--mode', 'finish'], env)).idempotent, true);
            assert.equal((await db.query("SELECT 1 FROM bookings WHERE id='non-pilot-synthetic' AND status<>'cancelled'")).rowCount, 1);
            assert.equal((await db.query('SELECT 1 FROM hr_time_records')).rowCount, 0);
            assert.equal((await db.query('SELECT 1 FROM payroll_reports')).rowCount, 0);
            assert.equal((await db.query('SELECT 1 FROM telegram_crm_delivery_outbox')).rowCount, 0);
            assert.equal((await db.query('SELECT 1 FROM game_streaks WHERE user_id=ANY($1::int[])',
                [created.actors.map(actor => actor.accountId)])).rowCount, 0);
            assert.equal((await http('/api/auth/refresh', { method: 'POST', body: { refreshToken: actors.cook.refreshToken } })).status, 401);
        });
    } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
            await childClosed;
        }
        await db.end();
        rmSync(dir, { recursive: true });
    }
});
