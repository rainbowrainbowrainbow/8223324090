'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const ExcelJS = require('exceljs');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

test('Excel staff import commits new employees, tolerates retries and rolls back conflicting workbooks', async t => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const database = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.ok(database.isLocal);
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const pool = new Pool({ connectionString: database.url.href, ssl: false });
    t.after(() => pool.end());

    const login = await fetch(new URL('/api/auth/login', base), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const suffix = randomUUID().slice(0, 8);
    const name = `Ґанок ${suffix}`;
    const other = `Інший ${suffix}`;
    const collision = `Ganok ${suffix}`;

    async function upload(names) {
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Staff');
        sheet.addRow(['Адміністратор']);
        for (const employee of names) sheet.addRow([employee]);
        const form = new FormData();
        form.append('file', new Blob([await workbook.xlsx.writeBuffer()]), 'staff.xlsx');
        const response = await fetch(new URL('/api/staff/import-excel', base), {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: form
        });
        return { status: response.status, data: await response.json() };
    }

    const readStaff = async () => (await pool.query(
        'SELECT name, department, unique_person_key, is_active FROM staff WHERE name = ANY($1)',
        [[name, other, collision]]
    )).rows;
    const created = await upload([name]);
    assert.equal(created.status, 200);
    assert.equal(created.data.success, true);
    assert.equal(created.data.created, 1);
    const expected = [{ name, department: 'admin', unique_person_key: `ganok.${suffix}`, is_active: true }];
    assert.deepEqual(await readStaff(), expected);

    const retry = await upload([name]);
    assert.equal(retry.status, 200);
    assert.equal(retry.data.created, 0);
    assert.deepEqual(await readStaff(), expected);

    const failed = await upload([other, collision]);
    assert.equal(failed.status, 409);
    assert.equal(failed.data.success, false);
    assert.ok(failed.data.error);
    assert.deepEqual(await readStaff(), expected);
});

