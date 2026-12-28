'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

test('candidate creation and resume uploads recover independently under the same vacancy', async t => {
    // The stock fixture checks the disposable runner, test database and loopback API.
    const { db, origin, headers, root } = await createParkWorkFixture([]);
    try {
        const { rows: [first, other] } = await db.query(`
            INSERT INTO job_vacancies (title, role_type, business_context)
            VALUES ('Synthetic A', 'animator', 'event_genix'), ('Synthetic B', 'animator', 'event_genix')
            RETURNING id`);
        const key = randomUUID();
        const candidate = { name: 'Synthetic candidate', notes: 'Synthetic private note' };
        const recover = { recoverPending: true };
        async function send(vacancy, body, operation) {
            const response = await fetch(origin + '/api/hr/vacancies/' + vacancy.id + '/applications', {
                method: 'POST',
                headers: { ...headers(root), 'Content-Type': 'application/json',
                    ...(operation ? { 'Idempotency-Key': operation } : {}) },
                body: JSON.stringify(body)
            });
            if (body.recoverPending && response.ok) assert.equal(response.headers.get('cache-control'), 'no-store');
            return { status: response.status, data: await response.json() };
        }
        const receipts = async operation => (await db.query(
            'SELECT response_body FROM integration_idempotency_keys WHERE idempotency_key=$1', [operation]
        )).rows.map(row => row.response_body);
        const results = await Promise.all([send(first, candidate, key), send(first, candidate, key)]);
        const id = results[0].data.application.id;
        await t.test('concurrent requests commit one application and store only its ID', async () => {
            assert.deepEqual(results.map(r => r.status), [200, 200]);
            assert.equal(results[1].data.application.id, id);
            assert.equal(results.filter(r => r.data.replayed).length, 1);
            assert.deepEqual(await receipts(key), [{ ids: [id] }]);
            assert.equal((await db.query('SELECT id FROM job_applications WHERE vacancy_id=$1', [first.id])).rowCount, 1);
            assert.equal((await send(first, { ...candidate, name: 'Changed' }, key)).status, 409);
        });
        await t.test('lookup needs the original operation and vacancy', async () => {
            assert.equal((await send(first, recover)).status, 400);
            assert.equal((await send(other, recover, key)).data.application, null);
            assert.deepEqual((await send(first, recover, key)).data.application, { id, name: candidate.name, file_count: 0 });
        });
        await t.test('repeating the attachment request leaves one exact file', async () => {
            const op = randomUUID();
            const bytes = Buffer.from('Synthetic resume');
            for (let i = 0; i < 2; i++) {
                const body = new FormData();
                body.append('files', new Blob([bytes], { type: 'text/plain' }), 'Резюме 1.txt');
                const response = await fetch(origin + '/api/hr/applications/' + id + '/resume-files', {
                    method: 'POST', headers: { ...headers(root), 'Idempotency-Key': op }, body
                });
                assert.equal(response.status, 200);
                await response.json();
            }
            const { rows } = await db.query(
                'SELECT file_data, original_name FROM job_application_resume_files WHERE application_id=$1', [id]);
            assert.deepEqual(rows, [{ file_data: bytes, original_name: 'Резюме 1.txt' }]);
            assert.equal((await send(first, recover, key)).data.application.file_count, 1);
        });
        await t.test('failed SQL rolls back the receipt and explicit new submissions stay independent', async () => {
            const op = randomUUID();
            assert.equal((await send(first, { ...candidate, birth_date: 'invalid' }, op)).status, 400);
            assert.deepEqual(await receipts(op), []);
            // An unsupported source forces the database CHECK to fail after the receipt claim.
            assert.equal((await send(first, { ...candidate, source: 'invalid_fixture_source' }, op)).status, 500);
            assert.deepEqual(await receipts(op), []);
            const retry = await send(first, candidate, op);
            const legacy = await send(first, candidate);
            assert.equal(retry.status, 200);
            assert.equal(legacy.status, 200);
            assert.equal(new Set([id, retry.data.application.id, legacy.data.application.id]).size, 3);
        });
        const write = async (method, path, body) => {
            const response = await fetch(origin + '/api/hr' + path, {
                method, headers: { ...headers(root), 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            return { status: response.status, data: await response.json() };
        };
        await t.test('vacancy integer boundaries, explicit clears and serialized partial range changes', async () => {
            const create = body => write('POST', '/vacancies', { title: 'Synthetic vacancy', role_type: 'animator', ...body });
            for (const bad of [-1, 1.5, 2147483648, true, [1], {}, '1e2', '2,5', '0xA', 'NaN', 'Infinity']) {
                assert.equal((await create({ salary_from: bad })).status, 400);
                assert.equal((await create({ target_hires: bad })).status, 400);
            }
            assert.equal((await create({ targetHires: 0 })).status, 400);
            assert.equal((await create({ salary_from: 11, salary_to: 10 })).status, 400);
            const { vacancy } = (await create({ salary_from: ' 00 ', salary_to: 0, targetHires: '2' })).data;
            assert.deepEqual([vacancy.salary_from, vacancy.salary_to, vacancy.target_hires], [0, 0, 2]);
            const change = body => write('PATCH', '/vacancies/' + vacancy.id, body);
            assert.equal((await change({ salary_from: 1, title: 'reject' })).status, 400);
            assert.equal((await change({ targetHires: [1] })).status, 400);
            const cleared = (await change({ salary_to: null, target_hires: '' })).data.vacancy;
            assert.deepEqual([cleared.title, cleared.salary_from, cleared.salary_to, cleared.target_hires],
                ['Synthetic vacancy', 0, null, null]);
            assert.equal((await change({ salary_to: 2147483647 })).status, 200);
            const race = await Promise.all([change({ salary_from: 90 }), change({ salary_to: 10 })]);
            assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
            const { rows: [row] } = await db.query('SELECT salary_from, salary_to FROM job_vacancies WHERE id=$1', [vacancy.id]);
            assert.ok(row.salary_from <= row.salary_to);
        });
        await t.test('application DOB and expected amount validate before committing, including replay and clear', async () => {
            const op = randomUUID();
            for (const birth_date of ['2023-02-29', '2099-01-01', '2000-01-01T00:00:00Z', '0000-01-01', [], false]) {
                const r = await send(first, { ...candidate, birth_date }, op);
                assert.equal(r.status, 400);
                assert.equal(r.data.field, 'birth_date');
            }
            const invalid = [-30, '-1', 2.5, 2147483648, -2147483649, '2e4', true, [5], {}];
            for (const salary_expectation of invalid) {
                assert.equal((await send(first, { ...candidate, salary_expectation }, op)).status, 400);
            }
            assert.deepEqual(await receipts(op), []);
            const payload = { ...candidate, birth_date: '2000-02-29', salary_expectation: 0 };
            const created = (await send(first, payload, op)).data.application;
            const replay = (await send(first, payload, op)).data;
            assert.ok(replay.replayed);
            for (const row of [created, replay.application]) {
                assert.deepEqual([row.id, row.birth_date, row.salary_expectation], [created.id, '2000-02-29', 0]);
            }
            const change = body => write('PATCH', '/applications/' + created.id, body);
            const saved = async () => (await db.query(
                'SELECT salary_expectation, birth_date::text FROM job_applications WHERE id=$1', [created.id])).rows[0];
            assert.equal((await change({ salary_expectation: 120 })).status, 200);
            assert.equal((await change({ notes: 'Keep' })).status, 200);
            for (const salary_expectation of invalid) assert.equal((await change({ salary_expectation })).status, 400);
            assert.equal((await change({ birth_date: '2099-12-31', salary_expectation: null })).status, 400);
            assert.deepEqual(await saved(), { salary_expectation: 120, birth_date: '2000-02-29' });
            assert.equal((await change({ salary_expectation: null })).status, 200);
            assert.deepEqual(await saved(), { salary_expectation: null, birth_date: '2000-02-29' });
            await db.query("UPDATE job_applications SET birth_date='2099-12-31' WHERE id=$1", [created.id]);
            assert.equal((await change({ birth_date: '2099-12-31', notes: 'Same row', interview_date: '2026-10-15' })).status, 200);
            const list = await fetch(origin + '/api/hr/vacancies/' + first.id + '/applications', { headers: headers(root) });
            const legacy = (await list.json()).applications.find(row => row.id === created.id);
            assert.equal(legacy.birth_date, '2099-12-31');
            assert.ok(legacy.birth_date_review);
            assert.equal(legacy.interview_day, '2026-10-15');
            assert.equal((await change({ birth_date: null, salary_expectation: 0 })).status, 200);
            assert.equal((await change({ birth_date: '2099-12-31' })).status, 400);
            assert.deepEqual(await saved(), { salary_expectation: 0, birth_date: null });
        });
    } finally {
        await db.end();
    }
});
