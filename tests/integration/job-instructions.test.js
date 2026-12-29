'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { getToken, request, BASE_URL } = require('../helpers');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

test('job instructions keep versions, signatures and other positions apart', async t => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(BASE_URL);
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    const suffix = crypto.randomBytes(6).toString('hex');
    try {
        const creator = await getToken();
        const rootId = (await request('GET', '/api/auth/verify', null, creator)).data.user.id;
        const { rows: [org] } = await db.query("INSERT INTO organizations (slug, name) VALUES ($1, 'Synthetic Instructions QA') RETURNING id", ['instructions-' + suffix]);
        const { rows: [park] } = await db.query(`INSERT INTO businesses
            (organization_id, context_key, label, short_label, access_mode, modules)
            VALUES ($1, 'event_genix', 'Synthetic Park', 'Park', 'membership', '["training","hr","tasks","dashboard"]') RETURNING id`, [org.id]);
        await db.query("INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [org.id, rootId]);
        await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role, is_default)
            VALUES ($1, $2, $3, 'creator', true)`, [org.id, park.id, rootId]);
        const createActor = async (role, profession) => {
            const username = `instructions.${profession}.${suffix}`;
            const password = crypto.randomBytes(24).toString('base64url');
            const name = `Synthetic ${profession}`;
            const created = await request('POST', '/api/users', { username, password, name, role,
                businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix', activateMembership: true }, creator);
            assert.equal(created.status, 200, JSON.stringify(created.data));
            const id = Number(created.data.user.id);
            const staffId = 1000000 + id;
            await db.query("INSERT INTO staff (id, name, department, position, role_type) VALUES ($1, $2, 'admin', 'Synthetic QA', $3)", [staffId, name, profession]);
            await db.query(`INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, $3)
                ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET staff_id = EXCLUDED.staff_id`, [id, staffId, name]);
            const login = await request('POST', '/api/auth/login', { username, password });
            assert.equal(login.status, 200);
            return { id, staffId, name, token: login.data.token };
        };
        const animator = await createActor('animator', 'animator');
        const waiter = await createActor('waiter', 'waiter');
        const manager = await createActor('hr', 'hr');
        const api = async (actor, method, path, body, context = 'event_genix') => {
            const response = await fetch(BASE_URL + '/api/job-instructions' + path, { method,
                headers: { authorization: 'Bearer ' + actor.token, 'x-business-context': context, 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body) });
            const payload = await response.json();
            return { status: response.status, data: payload.data, code: payload.code, raw: payload };
        };
        const mine = async actor => {
            const result = await api(actor, 'GET', '/mine');
            assert.equal(result.status, 200, JSON.stringify(result.raw));
            return result.data;
        };
        const draft = (text, extra = {}) => ({ title: 'Synthetic instruction', versionLabel: '3.3', importance: 'minor', changeNote: '',
            sections: [{ heading: '1. Start', body: text }, { heading: '2. Finish', body: 'Second section' }], ...extra });
        const publish = async (text, extra) => {
            const saved = await api(manager, 'PUT', '/manage/animator/draft', draft(text, extra));
            assert.equal(saved.status, 200, JSON.stringify(saved.raw));
            const published = await api(manager, 'POST', '/manage/animator/publish', { revision: saved.data.draft.revision });
            assert.equal(published.status, 200, JSON.stringify(published.raw));
            return published.data.versions[0];
        };
        const acknowledge = (actor, versionId, key = 'animator') => api(actor, 'POST', `/mine/${key}/acknowledge`, { versionId });
        let first;

        await t.test('a worker cannot read drafts or manage', async () => {
            assert.equal((await api(animator, 'GET', '/manage')).status, 403);
            assert.equal((await api(animator, 'PUT', '/manage/animator/draft', draft('Forged'))).status, 403);
            assert.equal((await api(manager, 'PUT', '/manage/animator/draft', draft('DRAFT_CANARY'))).status, 200);
            assert.equal((await api(manager, 'PUT', '/manage/animator/draft', draft('Lost update'))).code, 'JOB_INSTRUCTION_DRAFT_CONFLICT');
            const data = await mine(animator);
            assert.equal(data.canManage, false);
            assert.equal(data.positions[0].state, 'no_text');
            assert.equal(JSON.stringify(data).includes('DRAFT_CANARY'), false);
            const published = await api(manager, 'POST', '/manage/animator/publish', { revision: 1 });
            assert.equal(published.status, 200, JSON.stringify(published.raw));
            [first] = published.data.versions;
            assert.equal(first.importance, 'important', 'the first version always needs a signature');
        });

        await t.test('each worker sees only own positions and live break limits', async () => {
            await db.query("UPDATE hr_professions SET break_max_count = 2, break_max_total_minutes = 40 WHERE key = 'animator'");
            const own = await mine(animator);
            assert.deepEqual(own.positions.map(item => item.key), ['animator']);
            assert.equal(own.positions[0].version.sections[0].body, 'DRAFT_CANARY');
            assert.deepEqual(own.positions[0].breaks, { maxCount: 2, maxTotalMinutes: 40 });
            assert.deepEqual((await mine(waiter)).positions.map(item => item.key), ['waiter']);
            assert.equal((await acknowledge(waiter, first.id)).status, 403);
        });

        await t.test('the first signature keeps its date and break limits', async () => {
            const signed = await acknowledge(animator, first.id);
            assert.equal(signed.status, 200, JSON.stringify(signed.raw));
            assert.equal(signed.data.positions[0].state, 'acknowledged');
            const { acknowledgedAt } = signed.data.positions[0].acknowledgement;
            await db.query("UPDATE hr_professions SET break_max_count = 3 WHERE key = 'animator'");
            assert.equal((await acknowledge(animator, first.id)).data.positions[0].acknowledgement.acknowledgedAt, acknowledgedAt);
            const { rows } = await db.query('SELECT staff_id, user_id, staff_name, break_max_count FROM job_instruction_acknowledgements WHERE version_id = $1', [first.id]);
            assert.deepEqual(rows, [{ staff_id: animator.staffId, user_id: animator.id, staff_name: animator.name, break_max_count: 2 }]);
        });

        await t.test('only an important version asks again and old signatures stay', async () => {
            await publish('Minor wording');
            assert.equal((await mine(animator)).positions[0].state, 'acknowledged');
            const important = await publish('Important rule', { importance: 'important', changeNote: 'New rule' });
            assert.equal((await mine(animator)).positions[0].state, 'pending');
            assert.equal((await acknowledge(animator, first.id)).code, 'JOB_INSTRUCTION_VERSION_CHANGED');
            assert.equal((await acknowledge(animator, important.id)).status, 200);
            const detail = (await api(manager, 'GET', '/manage/animator')).data;
            assert.deepEqual(detail.versions.map(item => [item.number, item.acknowledgements.length]), [[3, 1], [2, 0], [1, 1]]);
            assert.equal(detail.people.find(person => person.staffId === animator.staffId).state, 'acknowledged');
            const row = (await api(manager, 'GET', '/manage')).data.find(item => item.key === 'animator');
            assert.equal(row.version.number, 3);
            assert.ok(row.acknowledgedCount >= 1 && row.acknowledgedCount <= row.peopleCount);
        });

        await t.test('the database refuses to rewrite history', async () => {
            for (const sql of [
                "UPDATE job_instruction_versions SET title = 'Changed' WHERE id = $1",
                "UPDATE job_instruction_versions SET status = 'draft', version_number = NULL, published_at = NULL WHERE id = $1",
                'DELETE FROM job_instruction_versions WHERE id = $1',
                'UPDATE job_instruction_acknowledgements SET acknowledged_at = now() WHERE version_id = $1',
                'DELETE FROM job_instruction_acknowledgements WHERE version_id = $1'
            ]) await assert.rejects(db.query(sql, [first.id]), undefined, sql);
            await db.query('UPDATE job_instruction_acknowledgements SET user_id = NULL WHERE version_id = $1', [first.id]);
        });

        await t.test('access follows the staff card and the Park membership', async () => {
            await db.query(`INSERT INTO staff_role_assignments (staff_id, profession_key, status) VALUES ($1, 'animator', 'suspended')
                ON CONFLICT (staff_id, profession_key) DO UPDATE SET status = 'suspended'`, [animator.staffId]).catch(error => {
                throw new Error(`Could not suspend the synthetic assignment: ${error.message}`);
            });
            assert.deepEqual((await mine(animator)).positions, []);
            await db.query('UPDATE staff SET is_active = false WHERE id = $1', [waiter.staffId]);
            assert.equal((await mine(waiter)).linked, false);
            await db.query("UPDATE business_memberships SET action_denylist = ARRAY['hr.staff.manage'] WHERE business_id = $1 AND user_id = $2", [park.id, manager.id]);
            assert.equal((await api(manager, 'GET', '/manage')).status, 403);
        });
    } finally {
        await db.end();
    }
});
