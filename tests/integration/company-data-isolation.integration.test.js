'use strict';

// Real app, disposable database, two companies. Who may see or change what, and why:
// docs/access-decisions/ACCESS-2026-12-29-company-data-isolation.md

const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

// Moves an account of the fixture from Park to the other company, or gives it both.
async function placeActors(f, { foreign = [], both = [] }) {
    await f.db.query('UPDATE business_memberships SET business_id = $1 WHERE user_id = ANY($2)', [f.dar.id, foreign.map(a => a.id)]);
    await f.db.query("UPDATE users SET business_contexts = '{dar}', default_business_context = 'dar' WHERE id = ANY($1)", [foreign.map(a => a.id)]);
    await f.db.query('DELETE FROM employee_profiles WHERE user_id = ANY($1)', [foreign.map(a => a.id)]);
    for (const actor of both) {
        await f.db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role)
            SELECT organization_id, $1, user_id, role FROM business_memberships WHERE user_id = $2 AND business_id = $3`,
        [f.dar.id, actor.id, f.park.id]);
    }
}

test('accounts are seen and changed only by managers of their company', async t => {
    const f = await createParkWorkFixture(['director', 'director', 'director', 'manager', 'manager', 'manager']);
    const { db, api, root } = f;
    const [parkDirector, foreignDirector, bothDirector, parkManager, foreignManager, bothManager] = f.actors;
    try {
        await placeActors(f, { foreign: [foreignDirector, foreignManager], both: [bothDirector, bothManager] });
        const stored = async id => (await db.query(`SELECT name, role, extra_roles, is_active, password_hash, page_denylist,
            business_contexts FROM users WHERE id = $1`, [id])).rows[0];
        const changes = [
            ['PATCH', 'profile', { name: 'Synthetic renamed' }],
            ['PATCH', 'access', { role: 'animator' }],
            ['PATCH', 'role', { role: 'animator' }],
            ['POST', 'reset-password', { newPassword: 'synthetic-pass-1' }],
            ['PATCH', 'active', { isActive: false }]
        ];

        await t.test('the list shows people of the managed companies', async () => {
            const listed = async (actor, business) => {
                const response = await api(actor, 'GET', '/api/users', undefined, business);
                assert.equal(response.status, 200);
                return new Map(response.data.map(row => [row.id, row]));
            };
            const everyone = f.actors.map(actor => actor.id);
            const seen = map => everyone.filter(id => map.has(id));
            const foreign = await listed(foreignDirector, 'dar');
            assert.deepEqual(seen(foreign), [foreignDirector.id, bothDirector.id, foreignManager.id, bothManager.id]);
            assert.equal(foreign.get(foreignManager.id).can_mutate, true);
            assert.equal(foreign.get(bothManager.id).can_mutate, false, 'a person of both companies needs a manager of both');
            assert.equal(foreign.get(bothManager.id).can_toggle, false);
            const park = await listed(parkDirector);
            assert.deepEqual(seen(park), [parkDirector.id, bothDirector.id, parkManager.id, bothManager.id]);
            assert.equal(park.get(parkManager.id).can_mutate, true);
            for (const business of ['event_genix', 'dar']) {
                const both = await listed(bothDirector, business);
                assert.deepEqual(seen(both), everyone, 'a director of both companies keeps everyone');
                for (const person of [parkManager, foreignManager, bothManager]) assert.equal(both.get(person.id).can_mutate, true);
            }
            const owner = await listed(root);
            const { rows: [{ count }] } = await db.query('SELECT COUNT(*)::int AS count FROM users');
            assert.equal(owner.size, count, 'the owner keeps every account');
        });

        await t.test('an account card, its access and its history stay in the company', async () => {
            for (const [actor, business, target] of [[foreignDirector, 'dar', parkManager], [parkDirector, 'event_genix', foreignManager]]) {
                for (const path of ['workspace', 'effective-access', 'access-history?direction=all']) {
                    const refused = await api(actor, 'GET', `/api/users/${target.id}/${path}`, undefined, business);
                    assert.equal(refused.status, 404, path);
                }
            }
            for (const [actor, business, target] of [[parkDirector, 'event_genix', parkManager], [foreignDirector, 'dar', foreignManager],
                [bothDirector, 'dar', parkManager], [root, 'event_genix', foreignManager], [foreignDirector, 'dar', bothManager]]) {
                for (const path of ['workspace', 'effective-access', 'access-history?direction=all']) {
                    assert.equal((await api(actor, 'GET', `/api/users/${target.id}/${path}`, undefined, business)).status, 200, path);
                }
            }
            const shared = (await api(foreignDirector, 'GET', `/api/users/${bothManager.id}/effective-access?business=event_genix`,
                undefined, 'dar')).data.effectiveAccess;
            assert.equal(shared.businessContext, 'dar');
            assert.deepEqual(shared.businessOptions.map(item => item.key), ['dar']);
        });

        await t.test('changes of an account of another company are refused and change nothing', async () => {
            for (const [actor, business, target, status] of [[foreignDirector, 'dar', parkManager, 404], [parkDirector, 'event_genix', foreignManager, 404],
                [foreignDirector, 'dar', bothManager, 403], [parkDirector, 'event_genix', bothManager, 403]]) {
                const before = await stored(target.id);
                for (const [method, path, body] of changes) {
                    const refused = await api(actor, method, `/api/users/${target.id}/${path}`, body, business);
                    assert.equal(refused.status, status, `${method} ${path}`);
                }
                assert.deepEqual(await stored(target.id), before);
            }
        });

        await t.test('what a person of both companies did elsewhere is not in the history', async () => {
            const renamed = await api(bothDirector, 'PATCH', `/api/users/${parkManager.id}/profile`, { name: 'Synthetic history' });
            assert.equal(renamed.status, 200);
            const read = async (actor, business) => JSON.stringify([
                (await api(actor, 'GET', `/api/users/${bothDirector.id}/access-history?direction=all`, undefined, business)).data.history,
                (await api(actor, 'GET', `/api/users/${bothDirector.id}/workspace`, undefined, business)).data.history]);
            assert.ok(!(await read(foreignDirector, 'dar')).includes(parkManager.username));
            assert.ok((await read(parkDirector)).includes(parkManager.username));
        });

        await t.test('the own company, both companies and the owner work as before', async () => {
            for (const [actor, business, target] of [[parkDirector, 'event_genix', parkManager], [foreignDirector, 'dar', foreignManager],
                [bothDirector, 'dar', bothManager], [bothDirector, 'event_genix', foreignManager], [root, 'event_genix', foreignManager]]) {
                const [profile, access, , password, active] = changes;
                for (const [method, path, body] of [profile, access, password, active, ['PATCH', 'active', { isActive: true }], ['PATCH', 'access', { role: 'manager' }]]) {
                    const done = await api(actor, method, `/api/users/${target.id}/${path}`, body, business);
                    assert.equal(done.status, 200, `${method} ${path}: ${JSON.stringify(done.data)}`);
                }
            }
        });

        await t.test('a new account cannot be given a company the manager does not run', async () => {
            const create = (actor, business, contexts, name) => api(actor, 'POST', '/api/users', { username: `${name}.${f.suffix}`,
                password: 'synthetic-pass-1', name, role: 'manager', businessContexts: contexts, defaultBusinessContext: contexts[0] }, business);
            assert.equal((await create(foreignDirector, 'dar', ['event_genix'], 'synthetic.one')).status, 403);
            assert.equal((await create(parkDirector, 'event_genix', ['event_genix'], 'synthetic.two')).status, 200);
            const waiting = (await api(parkDirector, 'GET', '/api/users')).data.find(row => row.username === `synthetic.two.${f.suffix}`);
            assert.equal(waiting?.can_mutate, true, 'an account waiting for access stays with its company');
            const foreignList = (await api(foreignDirector, 'GET', '/api/users', undefined, 'dar')).data;
            assert.ok(!foreignList.some(row => row.id === waiting.id));
        });
    } finally {
        await db.end();
    }
});
