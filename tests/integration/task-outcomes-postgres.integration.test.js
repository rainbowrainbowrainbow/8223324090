'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('task outcomes, excuses and overdue signals work on the real schema', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString(), options: '-c timezone=UTC' });
    t.after(() => db.end());

    // The routes run these actions in their own transaction; `pool` stands for the caller's open one.
    const inTransaction = action => async (id, body, actor, options) => {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await action(id, body, actor, { ...options, pool: client });
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    };
    const outcomes = require('../../services/taskOutcome');
    const decideTaskExcuse = inTransaction(outcomes.decideTaskExcuse);
    const requestTaskExcuse = inTransaction(outcomes.requestTaskExcuse);
    const setTaskOutcome = inTransaction(outcomes.setTaskOutcome);
    const { runTaskOverdueSignals } = require('../../services/taskOverdueSignals');
    const { taskKpiStatusSql, taskTerminalExclusionSql } = require('../../services/taskAutomationPolicy');
    const { createTask } = require('../../services/taskEngine');

    const user = async (name, role) => (await db.query(
        "INSERT INTO users(username, password_hash, name, role) VALUES ($1, 'test-only', $1, $2) RETURNING id, username, name, role",
        [`outcome_${name}`, role]
    )).rows[0];
    const worker = await user('worker', 'waiter');
    const director = await user('director', 'director');
    const stranger = await user('stranger', 'waiter');
    const notices = [];
    const options = { sourceSurface: 'profile_my_cabinet', publish: async notice => { notices.push(notice); } };

    async function task(title, deadline, extra = {}) {
        const created = await createTask({
            title, deadline, businessContext: 'event_genix', created_by: 'isolated_test',
            owner_user_id: worker.id, assigned_to: worker.name, ...extra
        }, { pool: db, skipNotifications: true });
        return created.id || created.task?.id;
    }
    const row = async id => (await db.query(
        `SELECT t.*, ${taskKpiStatusSql('t')} AS kpi_status, ${taskTerminalExclusionSql('t')} AS kpi_excluded FROM tasks t WHERE id = $1`, [id]
    )).rows[0];
    const history = async id => (await db.query('SELECT action_type FROM task_action_history WHERE task_id = $1 ORDER BY id', [id])).rows.map(event => event.action_type);
    const past = '2026-12-01T10:00:00.000Z';

    // «Не виконано» closes the task and leaves it in the indicators as an overdue one.
    const missed = await task('Fixture missed', past);
    await assert.rejects(setTaskOutcome(missed, { outcome: 'missed' }, stranger, options), error => [403, 404].includes(error.statusCode));
    await setTaskOutcome(missed, { outcome: 'missed', reason: 'не встигли' }, worker, options);
    let saved = await row(missed);
    assert.deepEqual([saved.status, saved.outcome, saved.kpi_status, saved.kpi_excluded], ['archived', 'missed', 'todo', false]);
    assert.ok(saved.archived_at && saved.outcome_at && saved.missed_at);
    await assert.rejects(setTaskOutcome(missed, { outcome: 'missed' }, worker, options), { statusCode: 409 });

    // A reason can still be explained afterwards, and the assignee cannot accept it alone.
    await assert.rejects(requestTaskExcuse(missed, { reason: ' ' }, worker, options), { statusCode: 400 });
    await requestTaskExcuse(missed, { reason: 'не було світла' }, worker, options);
    await assert.rejects(requestTaskExcuse(missed, { reason: 'ще раз' }, worker, options), { statusCode: 409 });
    await assert.rejects(decideTaskExcuse(missed, { decision: 'excused' }, worker, options), { statusCode: 403 });
    await decideTaskExcuse(missed, { decision: 'excused' }, director, options);
    saved = await row(missed);
    assert.deepEqual([saved.outcome, saved.excuse_decision, saved.outcome_reason, saved.kpi_excluded],
        ['excused', 'excused', 'не було світла', true]);
    assert.deepEqual(notices.map(notice => notice.event), ['missed', 'requested', 'excused'], 'one notice per saved change');
    assert.deepEqual((await history(missed)).filter(type => /outcome|excuse/.test(type)),
        ['task_outcome_set', 'task_excuse_requested', 'task_excuse_decided']);

    // A rejected reason changes nothing in the indicators and the task stays open.
    const rejected = await task('Fixture rejected', past);
    await requestTaskExcuse(rejected, { reason: 'забули' }, worker, options);
    await decideTaskExcuse(rejected, { decision: 'rejected', reason: 'не причина' }, director, options);
    saved = await row(rejected);
    assert.deepEqual([saved.status, saved.outcome, saved.excuse_decision, saved.kpi_excluded], ['todo', null, 'rejected', false]);

    // «Створено помилково» belongs to whoever may judge the task.
    const mistake = await task('Fixture mistake', past);
    await assert.rejects(setTaskOutcome(mistake, { outcome: 'created_by_mistake' }, worker, options), { statusCode: 403 });
    await setTaskOutcome(mistake, { outcome: 'created_by_mistake' }, director, options);
    saved = await row(mistake);
    assert.deepEqual([saved.status, saved.outcome, saved.kpi_excluded], ['archived', 'created_by_mistake', true]);

    // Signals: the journal writes one row per task, deadline and mark, and never messages anyone.
    const now = new Date('2099-12-08T14:00:00Z');
    const soon = await task('Fixture soon', '2099-12-08T14:25:00.000Z');
    const event = await task('Fixture event', '2099-12-08T13:58:00.000Z', { source_type: 'booking', source_id: 'outcome-fixture' });
    const deps = {
        now, workingHours: { weekday: { start: '12:00', end: '20:00' }, weekend: { start: '10:00', end: '20:00' } },
        pickOwner: async () => ({ owner: { id: director.id } }),
        deliverers: { crm: async () => { throw new Error('the journal must not send'); } }
    };
    await Promise.all([runTaskOverdueSignals(db, deps), runTaskOverdueSignals(db, deps)]);
    await runTaskOverdueSignals(db, { ...deps, pickOwner: async () => ({ owner: { id: stranger.id } }) });
    const { rows: signals } = await db.query(
        'SELECT task_id, recipient_user_id, kind, status FROM task_overdue_signals WHERE task_id = ANY($1::int[]) ORDER BY task_id',
        [[soon, event]]
    );
    assert.deepEqual(signals, [
        { task_id: soon, recipient_user_id: worker.id, kind: 'owner_30', status: 'logged' },
        { task_id: event, recipient_user_id: director.id, kind: 'duty_deadline', status: 'logged' }
    ]);

    // The hourly graduation check repairs its own tasks but never overrules a person's decision.
    const { syncGraduationOpsForQuote } = require('../../services/graduationOpsAutomation');
    const services = ['Fixture диплом', 'Fixture капсула часу'].map(name => ({ name }));
    const graduation = async number => {
        await db.query(
            `INSERT INTO bookings (id, date, time, line_id, label, program_name, duration, price, room, room_resource_id)
             VALUES ($1, '2099-06-10', '12:00', 'fixture-line', 'Fixture', 'Fixture', 60, 0, 'Жовтий стіл', 'room-yellow-table')`, [number]
        );
        return (await db.query(
            `INSERT INTO graduation_quotes (quote_number, booking_id, selected_services, status, created_by)
             VALUES ($1, $1, $2::jsonb, 'booked', $3) RETURNING id`, [number, JSON.stringify(services), worker.username]
        )).rows[0].id;
    };
    const sync = async quoteId => (await syncGraduationOpsForQuote(quoteId, { query: db, skipHermesOutbox: true })).tasks;
    const judged = await graduation('OUTCOME-FIXTURE-1');
    const { missingRoster: roster, capsulePrep: capsule, printReminder: print } = await sync(judged);

    await setTaskOutcome(roster.id, { outcome: 'missed', reason: 'не встигли' }, worker, options);
    await setTaskOutcome(print.id, { outcome: 'created_by_mistake' }, director, options);
    await requestTaskExcuse(capsule.id, { reason: 'немає реквізиту' }, worker, options);
    const closed = await Promise.all([row(roster.id), row(print.id)]);
    await sync(judged);
    await sync(judged);
    assert.deepEqual(await Promise.all([row(roster.id), row(print.id)]), closed, 'closed tasks stay exactly as people left them');
    saved = await row(capsule.id);
    assert.ok(saved.excuse_requested_at, 'the submitted reason survives the check');
    await decideTaskExcuse(capsule.id, { decision: 'excused' }, director, options);
    await sync(judged);
    saved = await row(capsule.id);
    assert.deepEqual([saved.status, saved.outcome, saved.excuse_decision], ['todo', 'excused', 'excused']);
    const { rows: [{ count }] } = await db.query(
        'SELECT COUNT(*)::int AS count FROM tasks WHERE source_id = $1 AND source_module = $2', [String(judged), 'graduation']
    );
    assert.equal(count, 3, 'no replacement task appears');

    // A task the check closed itself still comes back when it is needed again, with or without an accepted reason.
    const reused = await graduation('OUTCOME-FIXTURE-2');
    const { missingRoster: reopened } = await sync(reused);
    await requestTaskExcuse(reopened.id, { reason: 'список ще готують' }, worker, options);
    await decideTaskExcuse(reopened.id, { decision: 'excused' }, director, options);
    await db.query("INSERT INTO graduation_children (graduation_quote_id, full_name) VALUES ($1, 'Fixture child')", [reused]);
    await sync(reused);
    assert.equal((await row(reopened.id)).status, 'done');
    await db.query('DELETE FROM graduation_children WHERE graduation_quote_id = $1', [reused]);
    await sync(reused);
    saved = await row(reopened.id);
    assert.deepEqual([saved.status, saved.archived_at, saved.outcome], ['todo', null, 'excused']);
});
