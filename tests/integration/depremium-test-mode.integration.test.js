/**
 * Real PostgreSQL proof that the depremium test mode (migration 518) never moves money.
 * Run it only through: node scripts/run-isolated-postgres-tests.js depremium-test
 */
'use strict';

const { after, before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { pool: appPool } = require('../../db');
const { authRequest, getToken, BASE_URL } = require('../helpers');
const depremiumTest = require('../../services/depremiumTest');
const { generatePayrollReports } = require('../../services/payroll');
const { employeeMonthRange, loadEmployeeSalary } = require('../../services/profileEmployeeMonths');

const enabled = process.env.RUN_DEPREMIUM_TEST_MODE === 'true';
const MONTH = '2025-03';
const API = '/api/hr/salary/depremium-test';
// Everything that decides, records or announces a payout.
const MONEY_TABLES = ['salary_adjustments', 'payroll_entries', 'payroll_reports', 'payroll_installments',
    'payroll_payment_movements', 'finance_transactions', 'discipline_actions_log'];
const MESSAGE_TABLES = ['notification_outbox', 'notification_queue', 'event_queue', 'outbox_events'];

describe('depremium test mode on PostgreSQL', { skip: !enabled, concurrency: 1 }, () => {
    let pool;
    let staffId;
    let twinId;
    const people = {};

    const context = username => ({ businessContext: 'event_genix', actor: { id: people[username] || 0, username } });
    const create = (input = {}, username = 'author') => depremiumTest.createRecord(pool, {
        ...context(username),
        input: { staff_id: staffId, month: MONTH, amount: 100, reason: 'Test', violation_date: '2025-03-10', ...input }
    });
    const decide = (id, decision = 'approve', reason, username = 'approver') =>
        depremiumTest.decideRecord(pool, { ...context(username), id, decision, reason });
    const workspace = async (month = MONTH) => depremiumTest.loadWorkspace(pool, { ...context('author'), month });
    const effect = async () => (await workspace()).effects.find(item => item.staffId === staffId);

    async function tableState(tables) {
        const state = {};
        for (const table of tables) {
            const { rows } = await pool.query(`SELECT COUNT(*)::int AS count, md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM ${table} t`);
            state[table] = rows[0];
        }
        return state;
    }

    async function visibleMoney() {
        const salary = await authRequest('GET', `/api/hr/salary?month=${MONTH}`);
        assert.equal(salary.status, 200, JSON.stringify(salary.data));
        const summary = await authRequest('GET', `/api/hr/depremium-summary?month=${MONTH}`);
        assert.equal(summary.status, 200, JSON.stringify(summary.data));
        return {
            rows: salary.data.data,
            totals: salary.data.totals,
            summary: summary.data.data,
            profile: await loadEmployeeSalary(pool, staffId, employeeMonthRange(MONTH)),
            money: await tableState(MONEY_TABLES)
        };
    }

    async function addStaff(name) {
        const { rows } = await pool.query(
            `INSERT INTO staff (name, department, position, role_type, hourly_rate, rate_unit, is_active)
             VALUES ($1, 'animators', 'Test', 'animator', 100, 'hour', true) RETURNING id`, [name]
        );
        const id = rows[0].id;
        await pool.query(
            `INSERT INTO hr_time_records (business_context, staff_id, record_date, clock_in, clock_out, total_worked_minutes, status)
             VALUES ('event_genix', $1, '2025-03-05', '2025-03-05 08:00+00', '2025-03-05 18:00+00', 600, 'completed')`, [id]
        );
        await pool.query(
            `INSERT INTO salary_adjustments (staff_id, month, type, amount, reason, status)
             VALUES ($1, $2, 'bonus', 60, 'Test', 'applied'), ($1, $2, 'tip', 500, 'Test', 'applied')`, [id, MONTH]
        );
        return id;
    }

    before(async () => {
        assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
        assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
        const testDb = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
        pool = new Pool({ connectionString: testDb.url.toString(), ssl: testDb.isLocal ? false : { rejectUnauthorized: false }, max: 4 });
        staffId = await addStaff('Test Worker');
        twinId = await addStaff('Test Twin');
        for (const username of ['employee']) {
            people[username] = (await pool.query(
                `INSERT INTO users (username, password_hash, role, name) VALUES ($1, 'x', 'director', $1) RETURNING id`, [username]
            )).rows[0].id;
        }
        await pool.query('INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, $3)',
            [people.employee, staffId, 'Test Worker']);
    });

    after(async () => {
        await pool?.end();
        await appPool.end();
    });

    test('the whole path over HTTP shows the effect and leaves every payroll sum, table and message queue as it was', async () => {
        const before = await visibleMoney();
        const messages = await tableState(MESSAGE_TABLES);
        const official = before.rows.find(row => row.staff_id === staffId).total_salary;
        assert.ok(official > 100, `the worker has a payout to protect: ${official}`);

        const created = await authRequest('POST', API, {
            staff_id: staffId, month: MONTH, amount: 100, reason: 'HTTP', violation_date: '2025-03-15', deduction_source: 'premium'
        });
        assert.equal(created.status, 200, JSON.stringify(created.data));
        assert.equal(created.data.data.status, 'pending_review');
        const id = created.data.data.id;
        const waiting = await authRequest('GET', `${API}?month=${MONTH}`);
        assert.equal(waiting.data.data.testMode, true);
        assert.deepEqual(waiting.data.data.access, { create: true, decide: true, configure: true });
        assert.deepEqual(waiting.data.data.effects, []);

        const approved = await authRequest('PUT', `${API}/${id}/approve`, {});
        assert.equal(approved.status, 200, JSON.stringify(approved.data));
        // One tester may walk the whole path, and the record says that live mode would not allow it.
        assert.equal(approved.data.data.rule_note, 'self_approval');
        const shown = (await authRequest('GET', `${API}?month=${MONTH}`)).data.data.effects[0];
        assert.deepEqual(
            [shown.currentNet, shown.premiumAvailable, shown.premiumTaken, shown.salaryTaken, shown.testNet],
            [official, 60, 60, 40, official - 100]
        );
        assert.deepEqual(await visibleMoney(), before);

        assert.equal((await authRequest('PUT', `${API}/${id}/void`, {})).status, 400);
        assert.equal((await authRequest('PUT', `${API}/${id}/void`, { reason: 'Done' })).status, 200);
        assert.equal((await authRequest('PUT', `${API}/${id}/erase`, { reason: 'Done' })).status, 404);
        assert.deepEqual(await visibleMoney(), before);
        // Messages are sent after the answer, so give a wrong one time to appear.
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.deepEqual(await tableState(MESSAGE_TABLES), messages);
    });

    test('an approved test record does not change the generated payroll report', async () => {
        const record = await create({ amount: 200 });
        await decide(record.id);
        const previous = process.env.PAYROLL_INSTALLMENTS_ACTIVATION_MONTH;
        process.env.PAYROLL_INSTALLMENTS_ACTIVATION_MONTH = MONTH;
        try {
            await generatePayrollReports(MONTH, { username: 'test' });
        } finally {
            if (previous === undefined) delete process.env.PAYROLL_INSTALLMENTS_ACTIVATION_MONTH;
            else process.env.PAYROLL_INSTALLMENTS_ACTIVATION_MONTH = previous;
        }
        const { rows } = await pool.query(
            `SELECT r.staff_id, r.net_amount, r.deductions_amount, SUM(i.calculated_amount) AS installments
             FROM payroll_reports r LEFT JOIN payroll_installments i ON i.payroll_report_id = r.id
             WHERE r.period_month = $1 AND r.staff_id = ANY($2::int[]) GROUP BY r.id`, [MONTH, [staffId, twinId]]
        );
        const report = id => { const { staff_id: _, ...sums } = rows.find(row => row.staff_id === id); return sums; };
        assert.equal(rows.length, 2);
        assert.ok(Number(report(staffId).net_amount) > 0);
        assert.deepEqual(report(staffId), report(twinId));
        await decide(record.id, 'void', 'Clean');
    });

    test('two simultaneous decisions leave exactly one and a decided record stays decided', async () => {
        const { id } = await create();
        const results = await Promise.allSettled([decide(id), decide(id, 'reject', 'No')]);
        assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
        assert.equal(results.find(item => item.status === 'rejected').reason.code, 'DEPREMIUM_ALREADY_DECIDED');
        const { status } = (await workspace()).records.find(row => row.id === id);
        if (status === 'applied') await decide(id, 'void', 'Clean');
    });

    test('one form is written once even when sent twice at the same time', async () => {
        const event_key = 'form:one';
        const [first, second] = await Promise.all([create({ event_key }), create({ event_key })]);
        assert.equal(first.id, second.id);
        await decide(first.id, 'reject', 'Mistake');
        const again = await create({ event_key });
        assert.notEqual(again.id, first.id);
        await decide(again.id, 'reject', 'Clean');
    });

    test('settings choose the source and the repeat window', async () => {
        const [base, repeat] = (await pool.query(
            `SELECT * FROM depremium_templates WHERE code IN ('DP-07', 'DP-08') ORDER BY code`)).rows;
        const save = input => depremiumTest.saveSettings(pool, {
            ...context('author'), input: { defaultSource: 'salary', repeatWindowDays: 90, ...input }
        });
        const amountOf = template => Number(template.amount) || 100;
        const first = await create({ template_id: base.id, amount: amountOf(base) });
        assert.deepEqual([first.deduction_source, first.repeat_index], ['salary', 1]);
        await decide(first.id);
        const input = { template_id: repeat.id, amount: amountOf(repeat), violation_date: '2025-03-31' };
        const inside = await create(input);
        assert.equal(inside.repeat_index, 2);
        await save({ repeatWindowDays: 7, templateSources: { [repeat.id]: 'premium' } });
        const outside = await create(input);
        assert.deepEqual([outside.deduction_source, outside.repeat_index], ['premium', 1]);
        await assert.rejects(save({ repeatWindowDays: 0 }), { code: 'DEPREMIUM_WINDOW_INVALID' });
        await save({});
        await decide(first.id, 'void', 'Clean');
        for (const record of [inside, outside]) await decide(record.id, 'reject', 'Clean');
    });

    test('tips never count as a premium', async () => {
        const record = await create({ amount: 90, deduction_source: 'premium' });
        const approved = await decide(record.id, 'approve', undefined, 'employee');
        assert.equal(approved.rule_note, 'own_card');
        const { premiumAvailable, premiumTaken, salaryTaken } = await effect();
        assert.deepEqual([premiumAvailable, premiumTaken, salaryTaken], [60, 60, 30]);
        await decide(record.id, 'void', 'Clean');
    });

    test('a closed month accepts neither a record nor a decision', async () => {
        const month = '2025-02';
        const waiting = await create({ month, violation_date: '2025-02-10' });
        await pool.query(
            `INSERT INTO payroll_period_locks (period_month, is_locked) VALUES ($1, true)
             ON CONFLICT (period_month) DO UPDATE SET is_locked = true`, [month]
        );
        await assert.rejects(create({ month, violation_date: '2025-02-12' }), { statusCode: 423 });
        await assert.rejects(decide(waiting.id), { statusCode: 423 });
    });

    test('a test record does not block the deletion check of an employee card', async () => {
        const { rows } = await pool.query(
            `INSERT INTO staff (name, department, position, is_active) VALUES ('Test Empty', 'admin', 'Test', true) RETURNING id`);
        const { loadAdditionalStaffDeletionBlockers } = require('../../services/staffDeletionReferences');
        await create({ staff_id: rows[0].id });
        assert.deepEqual(await loadAdditionalStaffDeletionBlockers(pool, rows[0].id, [], []), []);
    });

    test('another business sees and changes nothing over HTTP', async () => {
        const token = await getToken();
        const { id } = await create();
        for (const [method, path, body] of [['GET', `${API}?month=${MONTH}`], ['POST', API, { staff_id: staffId }],
            ['PUT', `${API}/${id}/approve`, {}], ['PUT', `${API}/settings`, {}]]) {
            const response = await fetch(`${BASE_URL}${path}`, {
                method,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Business-Context': 'dar' },
                body: body && JSON.stringify(body)
            });
            assert.equal(response.status, 403, `${method} ${path}`);
            assert.doesNotMatch(await response.text(), /Test Worker/);
        }
        assert.equal((await workspace()).records.find(row => row.id === id).status, 'pending_review');
    });
});
