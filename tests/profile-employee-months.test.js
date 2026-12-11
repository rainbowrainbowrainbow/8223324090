'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadProfileEmployee } = require('../services/profileEmployee');
const { employeeMonthRange, loadEmployeeSalary, loadEmployeeResults } = require('../services/profileEmployeeMonths');

function request(context = 'event_genix') {
    return {
        headers: {},
        query: { business_context: context, staffId: 99, userId: 88 },
        user: {
            id: 7,
            businessMembershipAccess: { membershipEnabled: false },
            businessContexts: ['event_genix', 'dar'],
            defaultBusinessContext: 'event_genix'
        }
    };
}

test('the employee lookup uses only the authenticated account and rejects absent or ambiguous links', async () => {
    let rows = [{ id: 3 }];
    let calls = 0;
    const db = { async query(sql, params) {
        calls++;
        assert.match(sql, /JOIN staff s ON s.id = ep.staff_id/);
        assert.match(sql, /ep.user_id = \$1 AND ep.is_active = true/);
        // Hire month only bounds the profile month switcher; works for DATE and legacy VARCHAR columns.
        assert.match(sql, /LEFT\(s\.hire_date::text, 7\) AS hire_month/);
        assert.deepEqual(params, [7]);
        return { rows };
    } };
    assert.deepEqual((await loadProfileEmployee(db, request())).rows, [{ id: 3 }]);
    rows = [{ id: 3 }, { id: 4 }];
    assert.deepEqual((await loadProfileEmployee(db, request())).rows, []);
    rows = [];
    assert.deepEqual((await loadProfileEmployee(db, request())).rows, []);
    assert.deepEqual((await loadProfileEmployee(db, request('dar'))).rows, []);
    assert.equal(calls, 3);
});

test('salary reads a locked historical snapshot and verifies partial payment without recalculating', async () => {
    const range = employeeMonthRange('2024-02');
    assert.deepEqual(range, { month: '2024-02', from: '2024-02-01', to: '2024-03-01', previousFrom: '2024-01-01' });
    assert.equal(employeeMonthRange('2024-13'), null);
    const db = { async query(sql, params) {
        if (sql.includes('AS conflict')) {
            assert.deepEqual(params, [3, range.from, range.to, 'event_genix']);
            return { rows: [{ conflict: false }] };
        }
        if (sql.includes('FROM payroll_period_locks')) return { rows: [{ is_locked: true }] };
        if (sql.includes('FROM hr_time_records')) return { rows: [{ date: '2024-02-08', lateMinutes: 12 }] };
        if (sql.includes('FROM salary_adjustments')) return { rows: [
            { type: 'penalty', amount: '100', status: 'applied', ruleCode: 'DP-03', violationDate: '2024-02-08' },
            { type: 'penalty', amount: '300', status: 'pending_review', ruleCode: 'DP-04', violationDate: '2024-02-08' }
        ] };
        if (sql.includes('FROM payroll_reports WHERE')) {
            assert.deepEqual(params, [3, range.month]);
            return { rows: [{
                status: 'approved', gross_amount: '2100', deductions_amount: '100', net_amount: '2000',
                breakdown_json: { professionRateSummary: [{ profession_key: 'host', rate: 200, actual_minutes: 600 }],
                    metrics: { daysWorked: 3 }, transparency: { physicalHours: 10, baseRoleHours: 10, additionalRoleHours: 2 } }
            }] };
        }
        if (sql.includes('WITH report_installments')) {
            assert.deepEqual(params, [range.month, 3]);
            return { rows: ['advance', 'final'].map((kind, i) => ({
                report_id: 19, installment_id: i + 1, kind, business_context: 'event_genix',
                settlement_model: 'installments', report_net_amount: 2000,
                locked_amount: 1000, workflow_status: 'approved',
                payment_total: i ? 0 : 500,
                movements: i ? [] : [{ id: 1, movementType: 'payment', amount: 500,
                    actualPaymentDate: '2024-02-15', actorUsername: 'internal', financeTransactionId: 41 }]
            })) };
        }
        assert.fail('Unexpected query or historical recalculation: ' + sql);
    } };
    const salary = await loadEmployeeSalary(db, 3, range);
    assert.equal(salary.gross, 2100);
    assert.equal(salary.deductions, 100);
    assert.equal(salary.paid, 500);
    assert.equal(salary.balance, 1500);
    assert.equal(salary.detail.rates[0].rate, 200);
    assert.equal(salary.detail.additionalRoleHours, 2);
    assert.equal(salary.late[0].minutes, 12);
    assert.deepEqual(salary.late[0].adjustments, [{ amount: 100, status: 'applied' }]);
    assert.deepEqual(salary.installments[0].movements[0], { kind: 'payment', date: '2024-02-15', amount: 500 });
});

test('unverified payroll ownership prevents even a snapshot read', async () => {
    let calls = 0;
    const db = { async query(sql) {
        calls++;
        assert.match(sql, /business_context IS DISTINCT FROM/);
        return { rows: [{ conflict: true }] };
    } };
    assert.deepEqual(await loadEmployeeSalary(db, 3, employeeMonthRange('2024-02')),
        { state: 'unavailable', month: '2024-02' });
    assert.equal(calls, 1);
});

test('results compare Kyiv calendar months using linked staff and typed task ownership', async () => {
    const results = await loadEmployeeResults({ async query(sql, params) {
        const current = params[1] === '2024-01-01';
        if (sql.includes('WITH days AS')) {
            assert.deepEqual(params, [7, 'event_genix', '2024-01-01', '2024-02-01', '2024-01-26', '2024-02-01']);
            assert.match(sql, /t\.owner_user_id = \$1 AND t\.business_context = \$2/);
            assert.match(sql, /CASE WHEN completion\.id IS NULL THEN t\.owner_user_id ELSE completion\.actor_user_id END = \$1/);
            assert.match(sql, /generate_series\(0, \$4::date - \$3::date - 1\)/);
            assert.match(sql, /LEAST\(\$4::date, \$6::date \+ 1\)/);
            assert.match(sql, /t\.completed_at >= .*AT TIME ZONE 'Europe\/Kyiv' AT TIME ZONE 'UTC'/);
            return { rows: [
                { date: '2024-01-01', work: 3, personal: 0, overdue: 3 },
                { date: '2024-01-31', work: 0, personal: 1, overdue: 3 },
                { date: '2024-02-01', work: 2, personal: 0, overdue: 3 }
            ] };
        }
        if (sql.includes('WITH credited AS')) {
            assert.deepEqual(params.slice(0, 4), current
                ? [7, '2024-01-01', '2024-01-31', 'event_genix']
                : [7, '2023-12-01', '2023-12-31', 'event_genix']);
            assert.match(sql, /FILTER \(WHERE completed AND visible\)/);
            if (!current) return { rows: [{ assigned: 2, done: 2, rate: 100, details: [] }] };
            return { rows: [{ assigned: 8, done: 5, rate: 63, details: [
                { id: 91, title: 'Завершена задача', date: '2024-01-31', completedByYou: false }
            ] }] };
        }
        if (sql.includes('FROM tasks')) {
            assert.deepEqual(params, current
                ? [7, '2024-01-01', '2024-02-01', 'event_genix']
                : [7, '2023-12-01', '2024-01-01', 'event_genix']);
            // Primary owner (from the completion record) or a Park schedule co-assignee: taskKpiParticipantSql.
            assert.match(sql, /\$1 = CASE WHEN[\s\S]*new_value_json \? 'ownerUserId'[\s\S]*ELSE t\.owner_user_id END OR \([\s\S]*task_co_assignees participant/);
            assert.match(sql, /completion\.actor_user_id = \$1/);
            assert.match(sql, /Europe\/Kyiv/);
            return { rows: [{ completed: current ? 5 : 2, actuallyCompleted: current ? 6 : 1, overdue: 1 }] };
        }
        assert.equal(params[0], 3);
        if (sql.includes('FROM staff_substitutions')) {
            assert.deepEqual(params, [3, '2024-01-01', '2024-02-01', 'event_genix']);
            assert.match(sql, /staff_id = \$1 OR original_staff_id = \$1/);
            return { rows: [{ id:'91', date:'2024-01-08', role:'original', state:'completed', partial:true }] };
        }
        if (sql.includes('employee-not-arrived')) {
            // One rule: an overdue shift with no arrival (not the stored no_show row) is «не вийшов».
            assert.deepEqual(params, current ? [3, '2024-01-01', '2024-02-01'] : [3, '2023-12-01', '2024-01-01']);
            assert.match(sql, /FROM hr_shifts hs/);
            assert.match(sql, /INTERVAL '5 minutes'/);
            assert.match(sql, /'sick', 'vacation', 'day_off'/);
            return { rows: [{ count: current ? 2 : 0 }] };
        }
        if (sql.includes('FROM hr_time_records')) return { rows: current ? [
            { actual: '2024-01-02T08:00:00Z', planned: '10:00', lateMinutes: 0 },
            { actual: '2024-01-03T08:05:00Z', planned: '10:00', lateMinutes: 5 },
            { actual: '2024-01-04T08:05:00Z', planned: null },
            { status: 'absent' }
        ] : [] };
        if (sql.includes('FROM hr_staff_profession_checklist_progress')) return { rows: [{ completed: 0 }] };
        return { rows: [] };
    } }, { id: 3 }, 7, { activeContext: 'event_genix' }, employeeMonthRange('2024-01'),
    { now: new Date('2024-01-31T22:30:00Z') });
    assert.deepEqual(results.current.attendance, {
        daysRecorded: 4, present: 3, absent: 2, measuredArrivals: 2, onTime: 1, late: 1, lateMinutes: 5
    });
    assert.equal(results.previous.tasks.completed, 2);
    assert.equal(results.current.tasks.actuallyCompleted, 6);
    assert.deepEqual(results.taskKpi, {
        assigned: 8, done: 5, rate: 63, from: '2024-01-01', through: '2024-01-31',
        details: [{ id: 91, title: 'Завершена задача', date: '2024-01-31', completedByYou: false,
            link: '/profile?tab=myday&open=91&businessContext=event_genix' }]
    });
    assert.deepEqual(results.substitutions, [{ id:'91', date:'2024-01-08', role:'original', state:'completed', partial:true }]);
    assert.deepEqual(results.dailyTasks, {
        days: [
            { date: '2024-01-31', work: 0, personal: 1 },
            { date: '2024-02-01', work: 2, personal: 0 }
        ],
        monthDays: [
            { date: '2024-01-01', work: 3, personal: 0 },
            { date: '2024-01-31', work: 0, personal: 1 }
        ],
        overdue: 3
    });
});

test('open Kyiv month compares equal elapsed days when the previous month is shorter', () => {
    const { employeeMonthRange, employeeComparisonRanges } = require('../services/profileEmployeeMonths');
    const [march, february] = employeeComparisonRanges(employeeMonthRange('2025-03'), '2025-03-30');
    assert.equal(march.to, '2025-03-29');
    assert.equal(february.to, '2025-03-01');
    const [closed, prior] = employeeComparisonRanges(employeeMonthRange('2025-03'), '2025-04-01');
    assert.equal(closed.to, '2025-04-01');
    assert.equal(prior.to, '2025-03-01');
});

test('a recorded payroll with foreign business provenance is unavailable before settlement projection', async () => {
    const range = employeeMonthRange('2024-02');
    const db = { async query(sql) {
        if (sql.includes('AS conflict')) return { rows: [{ conflict: false }] };
        if (sql.includes('FROM payroll_period_locks')) return { rows: [{ is_locked: true }] };
        if (sql.includes('FROM hr_time_records') || sql.includes('FROM salary_adjustments')) return { rows: [] };
        if (sql.includes('FROM payroll_reports WHERE')) return { rows: [{
            status: 'approved', gross_amount: 99999, breakdown_json: { businessContexts: ['event_genix', 'dar'] }
        }] };
        assert.fail('Foreign report must not load payment data');
    } };
    assert.deepEqual(await loadEmployeeSalary(db, 3, range), { state: 'unavailable', month: range.month });
});
