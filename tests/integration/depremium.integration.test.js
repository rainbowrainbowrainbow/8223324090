/**
 * Real PostgreSQL coverage for migration 507 and services/depremium.js.
 * Run it only through: npm run test:integration:payroll-profiles:isolated
 */
'use strict';

const { after, before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { pool: appPool } = require('../../db');
const { authRequest, getToken, BASE_URL } = require('../helpers');
const {
    createDepremium, decideDepremium, loadDepremiumSettings, notifyDepremium, payrollReportExists,
    saveDepremiumSettings, voidDepremium
} = require('../../services/depremium');
const { getEmployeePayrollPreview } = require('../../services/payroll');

const enabled = process.env.RUN_DEPREMIUM_INTEGRATION === 'true';
const MONTH = '2025-03';
const CONTEXT = 'depremium_test';

function requireIsolatedDatabase() {
    assert.equal(enabled, true, 'set RUN_DEPREMIUM_INTEGRATION=true');
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL is required');
    return assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
}

describe('depremium path on PostgreSQL', { skip: !enabled, concurrency: 1 }, () => {
    let pool;
    let staffId;
    let base;
    let repeat;
    const actors = {};

    async function inTransaction(run) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await run(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    const create = (input = {}, actor = actors.author) => inTransaction(client => createDepremium(client, {
        input: { staff_id: staffId, month: MONTH, amount: 100, reason: 'Test', violation_date: '2025-03-10', ...input },
        businessContext: CONTEXT,
        actor
    }));
    const decide = (id, actor, decision = 'approve', reason) => inTransaction(client => decideDepremium(client, {
        id, decision, reason, businessContext: CONTEXT, actor
    }));
    const cancel = (id, reason) => inTransaction(client => voidDepremium(client, {
        id, reason, businessContext: CONTEXT, actor: actors.approver
    }));
    const saveSettings = (input, actor = actors.approver) => inTransaction(client => saveDepremiumSettings(client, {
        businessContext: CONTEXT, actor,
        input: { defaultSource: 'salary', repeatWindowDays: 90, approverUserIds: [actors.approver.id, actors.employee.id], ...input }
    }));
    const code = expected => error => {
        assert.equal(error.code, expected, error.message);
        return true;
    };
    async function deductions() {
        const row = await getEmployeePayrollPreview(staffId, MONTH, pool);
        assert.ok(row, 'the payroll preview has the employee');
        return row.lines.filter(line => line.group === 'deduction').map(line => [line.label, Math.abs(Number(line.amount))]);
    }

    before(async () => {
        const testDb = requireIsolatedDatabase();
        pool = new Pool({
            connectionString: testDb.url.toString(),
            ssl: testDb.isLocal ? false : { rejectUnauthorized: false },
            max: 4,
            connectionTimeoutMillis: 10_000
        });
        const suffix = `${process.pid}_${Date.now()}`;
        staffId = (await pool.query(
            `INSERT INTO staff (name, department, position, is_active)
             VALUES ($1, 'admin', 'Test', true) RETURNING id`, [`Depremium ${suffix}`]
        )).rows[0].id;
        for (const name of ['author', 'approver', 'employee']) {
            const username = `dep_${name}_${suffix}`;
            const { rows } = await pool.query(
                `INSERT INTO users (username, password_hash, role, name) VALUES ($1, 'x', 'director', $1) RETURNING id`, [username]
            );
            actors[name] = { id: rows[0].id, username, role: 'director' };
        }
        await pool.query(
            'INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, $3)',
            [actors.employee.id, staffId, 'Depremium employee']
        );
        const templates = await pool.query(`SELECT * FROM depremium_templates WHERE code IN ('DP-07', 'DP-08') ORDER BY code`);
        [base, repeat] = templates.rows;
        assert.equal(repeat.repeat_of_template_id, base.id);
    });

    after(async () => {
        await pool?.end();
        await appPool.end();
    });

    test('a record waits for another person and changes the salary only after approval', async () => {
        const { record } = await create();
        await assert.rejects(decide(record.id, actors.approver), code('DEPREMIUM_APPROVER_NOT_CHOSEN'));
        // A manager of payroll rules cannot appoint themselves, not even into an empty list.
        await assert.rejects(saveSettings({ approverUserIds: [actors.author.id] }, actors.author), code('DEPREMIUM_PEOPLE_LOCKED'));
        await saveSettings({}, { ...actors.author, isOwner: true });
        assert.equal(record.status, 'pending_review');
        assert.equal(record.deduction_source, 'salary');
        assert.deepEqual(await deductions(), []);

        await assert.rejects(decide(record.id, actors.author), code('DEPREMIUM_APPROVER_ONLY'));
        await assert.rejects(decide(record.id, actors.employee), code('DEPREMIUM_OWN_CARD'));

        const approved = await decide(record.id, actors.approver);
        assert.equal(approved.record.status, 'applied');
        assert.deepEqual(await deductions(), [['HR depremium', 100]]);

        await assert.rejects(cancel(record.id, ' '), code('DEPREMIUM_VOID_REASON_REQUIRED'));
        assert.equal(await payrollReportExists(pool, { staffId, month: MONTH }), false);
        const { rows: [report] } = await pool.query(
            'INSERT INTO payroll_reports (period_month, staff_id) VALUES ($1, $2) RETURNING id', [MONTH, staffId]);
        assert.equal(await payrollReportExists(pool, { staffId, month: MONTH }), true);
        await pool.query('DELETE FROM payroll_reports WHERE id = $1', [report.id]);
        await cancel(record.id, 'Помилка');
        assert.deepEqual(await deductions(), []);
        await assert.rejects(cancel(record.id, 'Ще раз'), code('DEPREMIUM_NOT_APPLIED'));

        const journal = await pool.query(
            'SELECT action_type FROM discipline_actions_log WHERE adjustment_id = $1 ORDER BY id', [record.id]
        );
        assert.deepEqual(journal.rows.map(row => row.action_type), ['create', 'approve', 'void']);
    });

    test('two simultaneous decisions leave exactly one', async () => {
        const { record } = await create();
        const results = await Promise.allSettled([
            decide(record.id, actors.approver),
            decide(record.id, actors.approver, 'reject', 'Ні')
        ]);
        assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
        assert.equal(results.find(item => item.status === 'rejected').reason.code, 'DEPREMIUM_ALREADY_DECIDED');
        const { rows } = await pool.query('SELECT status FROM salary_adjustments WHERE id = $1', [record.id]);
        if (rows[0].status === 'applied') await cancel(record.id, 'Прибрати');
    });

    test('one event is written once even when sent twice at the same time', async () => {
        const event_key = `event-${staffId}`;
        const results = await Promise.all([create({ event_key }), create({ event_key })]);
        assert.equal(results[0].record.id, results[1].record.id);
        assert.deepEqual(results.map(item => item.duplicate).sort(), [false, true]);

        await decide(results[0].record.id, actors.approver, 'reject', 'Помилка');
        const again = await create({ event_key });
        assert.equal(again.duplicate, false);
        await decide(again.record.id, actors.approver, 'reject', 'Прибрати');
    });

    test('a repeat counts the base violation inside the chosen window only', async () => {
        const mistake = await create({ template_id: base.id, amount: Number(base.amount) || 100 });
        await decide(mistake.record.id, actors.approver, 'reject', 'Помилка');
        const first = await create({ template_id: base.id, amount: Number(base.amount) || 100 });
        assert.equal(first.record.repeat_index, 1);
        await decide(first.record.id, actors.approver);
        const input = { template_id: repeat.id, amount: Number(repeat.amount) || 100, violation_date: '2025-03-31' };
        const inside = await create(input);
        assert.equal(inside.record.repeat_index, 2);

        await saveSettings({ repeatWindowDays: 7 });
        const outside = await create(input);
        assert.equal(outside.record.repeat_index, 1);
        await saveSettings({});
        await decide(inside.record.id, actors.approver, 'reject', 'Прибрати');
        await decide(outside.record.id, actors.approver, 'reject', 'Прибрати');
        await cancel(first.record.id, 'Прибрати');
    });

    test('a premium-sourced sum uses the premium first and takes the rest from the salary', async () => {
        await saveSettings({ defaultSource: 'premium' });
        assert.equal((await loadDepremiumSettings(pool, CONTEXT)).defaultSource, 'premium');
        await pool.query(
            `INSERT INTO salary_adjustments (staff_id, month, type, amount, reason, status) VALUES ($1, $2, 'bonus', 60, 'Test', 'applied')`,
            [staffId, MONTH]
        );
        const { record } = await create();
        assert.equal(record.deduction_source, 'premium');
        await saveSettings({});
        await decide(record.id, actors.approver);
        assert.deepEqual(await deductions(), [['Депреміювання з премії', 60], ['Депреміювання: залишок із зарплати', 40]]);
        await cancel(record.id, 'Прибрати');
    });

    test('only the chosen person approves, their own records included', async () => {
        await saveSettings({ approverUserIds: [actors.author.id] });
        // Whoever edits payroll rules cannot appoint themselves over the chosen person.
        await assert.rejects(saveSettings({ approverUserIds: [actors.approver.id] }), code('DEPREMIUM_PEOPLE_LOCKED'));
        await assert.rejects(saveSettings({ approverUserIds: [] }), code('DEPREMIUM_PEOPLE_LOCKED'));
        await saveSettings({ approverUserIds: [actors.author.id], repeatWindowDays: 30 });
        const { record } = await create();
        await assert.rejects(decide(record.id, actors.approver), code('DEPREMIUM_APPROVER_ONLY'));
        await decide(record.id, actors.author, 'reject', 'Прибрати');
        await assert.rejects(saveSettings({ approverUserIds: [2147483647] }, actors.author), code('DEPREMIUM_PERSON_UNKNOWN'));
        await saveSettings({}, actors.author);
    });

    test('a payroll-rules manager cannot change who gets messages, and a recipient must hold the right to approve', async () => {
        const locked = code('DEPREMIUM_PEOPLE_LOCKED');
        await assert.rejects(saveSettings({ notifyEmployee: true }, actors.author), locked);
        await assert.rejects(saveSettings({ copyUserIds: [actors.author.id] }, actors.author), locked);
        await saveSettings({ repeatWindowDays: 60 }, actors.author);

        const { rows: [animator] } = await pool.query(
            `INSERT INTO users (username, password_hash, role, name) VALUES ($1, 'x', 'animator', 'Animator') RETURNING id`,
            [`dep_animator_${process.pid}_${Date.now()}`]
        );
        for (const field of ['copyUserIds', 'approverUserIds']) {
            await assert.rejects(saveSettings({ [field]: [actors.approver.id, animator.id] }), code('DEPREMIUM_PERSON_UNKNOWN'), field);
        }
        await saveSettings({ copyUserIds: [actors.author.id], notifyEmployee: true });
        const sent = [];
        const notify = settings => notifyDepremium(pool, {
            kind: 'rejected', record: { staff_id: staffId, amount: 1, reason: 'x' }, staff: { name: 'Test' }, settings,
            sendTelegramMessage: async chat => { sent.push(String(chat)); }, log: { warn: assert.fail }
        });
        await pool.query('UPDATE users SET telegram_chat_id = id WHERE id = ANY($1::int[])', [[actors.author.id, animator.id]]);
        // The animator would get nothing even from settings saved in some other way.
        await notify({ approverUserIds: [], copyUserIds: [actors.author.id, animator.id], notifyEmployee: false });
        assert.deepEqual(sent, [String(actors.author.id)]);
        await saveSettings({});
    });

    test('a closed month accepts neither a record, nor a decision, nor a cancellation', async () => {
        const month = '2025-02';
        const waiting = await create({ month, violation_date: '2025-02-10' });
        const applied = await create({ month, violation_date: '2025-02-11' });
        await decide(applied.record.id, actors.approver);
        await pool.query(
            `INSERT INTO payroll_period_locks (period_month, is_locked) VALUES ($1, true)
             ON CONFLICT (period_month) DO UPDATE SET is_locked = true`, [month]
        );
        const closed = error => error.statusCode === 423;
        await assert.rejects(create({ month, violation_date: '2025-02-12' }), closed);
        await assert.rejects(decide(waiting.record.id, actors.approver), closed);
        await assert.rejects(cancel(applied.record.id, 'Помилка'), closed);
    });

    test('the migration chooses nobody; the operator script names only the exact active account', async () => {
        const read = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
        const script = read('scripts/provision-depremium-approver.sql');
        const key = 'depremium_settings:event_genix';
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`UPDATE users SET username = username || '_other' WHERE username = 'Sergey' AND id <> 4`);
            const account = (username, active) => client.query(
                `INSERT INTO users (id, username, password_hash, role, name, is_active) VALUES (4, $1, 'x', 'creator', 'Owner', $2)
                 ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, is_active = EXCLUDED.is_active`, [username, active]);
            const provision = async () => (await client.query(script, [4, 'Sergey'])).rows.length;
            const settings = () => loadDepremiumSettings(client, 'event_genix');
            await client.query('DELETE FROM settings WHERE key = $1', [key]);
            await account('Sergey', true);
            await client.query(read('db/migrations/507_depremium_source.sql'));
            assert.deepEqual((await settings()).approverUserIds, []);

            await account('someone_else', true);
            assert.equal(await provision(), 0);
            await account('Sergey', false);
            assert.equal(await provision(), 0);
            await account('Sergey', true);
            assert.equal(await provision(), 1);
            assert.deepEqual(await settings(), {
                defaultSource: 'salary', repeatWindowDays: 90, approverUserIds: [4], copyUserIds: [], notifyEmployee: false
            });
            assert.equal(await provision(), 0);

            const save = value => client.query('UPDATE settings SET value = $1 WHERE key = $2', [JSON.stringify(value), key]);
            await save({ defaultSource: 'premium', repeatWindowDays: 30, approverUserIds: [] });
            assert.equal(await provision(), 1);
            const kept = await settings();
            assert.deepEqual([kept.defaultSource, kept.repeatWindowDays, kept.approverUserIds], ['premium', 30, [4]]);
            await save({ approverUserIds: [5] });
            assert.equal(await provision(), 0);
            assert.deepEqual((await settings()).approverUserIds, [5]);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });

    test('the HTTP path creates, lists, refuses self-approval and reads the settings', async () => {
        const body = { staff_id: staffId, month: MONTH, type: 'penalty', amount: 100, reason: 'HTTP', violation_date: '2025-03-15' };
        const bad = await authRequest('POST', '/api/hr/salary/adjustment', { ...body, violation_date: '' });
        assert.equal(bad.status, 400);
        assert.equal(bad.data.code, 'DEPREMIUM_DATE_REQUIRED');

        const created = await authRequest('POST', '/api/hr/salary/adjustment', body);
        assert.equal(created.status, 200, JSON.stringify(created.data));
        assert.equal(created.data.needsReview, true);
        const id = created.data.data.id;

        const list = await authRequest('GET', `/api/hr/salary/depremium?month=${MONTH}&staff_id=${staffId}&status=pending_review`);
        assert.deepEqual(list.data.data.map(row => row.id), [id]);

        const own = await authRequest('PUT', `/api/hr/salary/adjustment/${id}/approve`, {});
        assert.equal(own.status, 409);
        assert.equal(own.data.code, 'DEPREMIUM_APPROVER_NOT_CHOSEN');
        assert.equal(list.data.approverChosen, false);
        assert.deepEqual(list.data.access, { create: true, decide: false, configure: true });
        assert.ok(list.data.staff.some(person => person.id === staffId));

        const settings = await authRequest('GET', '/api/hr/salary/depremium-settings');
        assert.equal(settings.status, 200);
        assert.equal(settings.data.data.defaultSource, 'salary');
        assert.ok(Array.isArray(settings.data.data.people));
        assert.equal(settings.data.data.notifyEmployee, false);

        const token = await getToken();
        for (const [method, url, payload] of [['GET', `/api/hr/salary/depremium?month=${MONTH}`], ['POST', '/api/hr/salary/adjustment', body],
            ['PUT', `/api/hr/salary/adjustment/${id}/approve`, {}], ['PUT', '/api/hr/salary/depremium-settings', {}]]) {
            const response = await fetch(`${BASE_URL}${url}`, {
                method,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Business-Context': 'dar' },
                body: payload && JSON.stringify(payload)
            });
            assert.equal(response.status, 403, `${method} ${url} from another business`);
        }
    });
});
