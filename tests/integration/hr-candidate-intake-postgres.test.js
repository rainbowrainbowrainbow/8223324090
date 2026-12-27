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
            assert.equal((await send(first, { ...candidate, birth_date: 'invalid' }, op)).status, 500);
            assert.deepEqual(await receipts(op), []);
            const retry = await send(first, candidate, op);
            const legacy = await send(first, candidate);
            assert.equal(retry.status, 200);
            assert.equal(legacy.status, 200);
            assert.equal(new Set([id, retry.data.application.id, legacy.data.application.id]).size, 3);
        });
    } finally {
        await db.end();
    }
});
