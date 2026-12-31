'use strict';

// Breakages from a checklist in the indicators of a person, through the running app and real PostgreSQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { recordBreakage } = require('../helpers/checklist-breakage');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('breakages of a person count in the indicators and leave the pay alone', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture(['waiter']);
    const { db, api, actors: [person] } = f;
    t.after(async () => {
        await db.end();
        await require('../../db').pool.end();
    });
    const { loadParkHrMonthlyReport } = require('../../services/parkHrMonthlyReportRead');
    const { getSalaryReport } = require('../../services/payroll');
    const { taskKpiEligibleSql } = require('../../services/taskAutomationPolicy');
    const { kyivClock } = require('../../services/dashboardPeople');
    const { today } = kyivClock();
    const month = today.slice(0, 7);
    await db.query('UPDATE staff SET hourly_rate = 150 WHERE id = $1', [person.staffId]);
    await db.query(`INSERT INTO salary_adjustments (staff_id, month, type, amount, reason, created_by)
        VALUES ($1, $2, 'kpi_bonus', 500, 'Synthetic', 'synthetic')`, [person.staffId, month]);

    const indicators = async () => {
        const report = await loadParkHrMonthlyReport(db, { dateFrom: `${month}-01`, dateTo: today, now: new Date() });
        const row = (Array.isArray(report) ? report : report.data || report.staff || report.rows)
            .find(item => Number(item.staff_id) === person.staffId);
        const { tasks_assigned: assigned, tasks_done: done } = row.task_kpi || row;
        return { assigned, done };
    };
    const pay = async () => {
        const row = (await getSalaryReport(month, db)).staff.find(item => Number(item.staffId) === person.staffId);
        const { assigned, done } = row.kpiAuditSnapshot.metrics.tasks;
        return { tasks: { assigned, done }, money: { gross: row.grossAmount, net: row.netAmount, lines: row.lines.map(line => [line.lineType, line.amount]) } };
    };
    const before = await pay();
    assert.deepEqual(before.tasks, { assigned: 0, done: 0 });
    assert.equal(before.money.gross, 500);

    const ids = [];
    for (const title of ['Synthetic tap', 'Synthetic lamp', 'Synthetic door']) ids.push(await recordBreakage(f, { title, owner: person }));
    for (const id of ids.slice(0, 2)) {
        const { status, data } = await api(person, 'PATCH', `/api/tasks/${id}/status`, { status: 'done' });
        assert.equal(status, 200, JSON.stringify(data));
    }

    await t.test('three recorded, two repaired', async () => {
        assert.deepEqual(await indicators(), { assigned: 3, done: 2 });
        const after = await pay();
        assert.deepEqual(after.tasks, { assigned: 3, done: 2 });
        assert.deepEqual(after.money, before.money);
    });

    await t.test('drafts of the assistant, attendance and integrations stay out in every mark column', async () => {
        // The mark is put on a copy of the row in the query: the table allows only known entity types.
        const eligible = async (column, mark) => (await db.query(`SELECT ${taskKpiEligibleSql('t')} AS yes FROM tasks task
            CROSS JOIN LATERAL jsonb_populate_record(task, jsonb_build_object($2::text, $3::text)) t WHERE task.id = $1`, [ids[0], column, mark])).rows[0].yes;
        for (const column of ['source_module', 'source_entity_type', 'related_entity_type']) {
            for (const mark of ['ai', 'AI-helper', 'draft_ai', 'tasks_ai_draft_commit', 'attendance_review', 'hermes', 'crm_integrations']) {
                assert.equal(await eligible(column, mark), false, `${column} ${mark}`);
            }
            for (const mark of ['task_checklist_repair', 'training', 'email']) assert.equal(await eligible(column, mark), true, `${column} ${mark}`);
        }
    });

    await t.test('the closed test of the rounds is private and stays out', async () => {
        await db.query("UPDATE tasks SET visibility = 'private' WHERE id = $1", [ids[2]]);
        assert.deepEqual(await indicators(), { assigned: 2, done: 2 });
    });
});
