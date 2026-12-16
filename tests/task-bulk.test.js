'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
const { canMutateTask, canReassignTask, canBulkManageTasks } = require('../services/taskPolicy');
const { runBulkTaskAction, isBanquetDepositTask } = require('../services/taskBulk');

const manager = { id: 1, role: 'creator', username: 'boss' };
const worker = { id: 2, role: 'animator', username: 'worker' };

function makeDeps(tasks, overrides = {}) {
    const log = { queries: [], completed: [], released: 0, events: [] };
    const rowsFor = sql => {
        const m = sql.match(/ANY\(\$1::int\[\]\)/);
        return m ? tasks : [];
    };
    const client = {
        async query(sql, params) {
            log.queries.push(String(sql).trim().split(/\s+/).slice(0, 3).join(' '));
            if (/^\s*SELECT/i.test(sql)) return { rows: tasks.filter(t => params[0].includes(t.id)) };
            if (/^\s*UPDATE/i.test(sql)) {
                const ids = params[0];
                log.updateSql = sql;
                const rows = tasks.filter(t => ids.includes(t.id)).map(t => ({ ...t, status: /archived/.test(sql) ? 'archived' : t.status }));
                return { rows, rowCount: rows.length };
            }
            return { rows: [] };
        },
        release() { log.released += 1; }
    };
    const deps = {
        pool: { query: client.query, connect: async () => client },
        buildTaskVisibilityScope: () => '',
        appendTaskBusinessScopeSql: () => '',
        canMutateTask,
        canReassignTask,
        async completeTask(id, actor) {
            if (overrides.failComplete?.[id]) throw Object.assign(new Error('boom'), overrideError(overrides.failComplete[id]));
            log.completed.push(id);
            return { task: { id, status: 'done', version: 3 } };
        },
        resolveTypedTaskOwner: async () => ({ ownerUserId: 9, assignedToSnapshot: 'Nine' }),
        bulkTaskHistoryEvent: (action, before, after) => ({ taskId: after.id, actionType: action }),
        async logBulkTaskActionEvents(events) { log.events.push(...events); },
        VALID_PRIORITIES: ['low', 'normal', 'high', 'urgent'],
        URGENT_PRIORITY_ESCALATION_MINUTES: 90,
        URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES: 60,
        ...overrides.deps
    };
    void rowsFor;
    return { deps, log };
}

function overrideError(spec) {
    return { code: spec.code, statusCode: spec.status };
}

const task = (id, extra = {}) => ({ id, status: 'todo', owner_user_id: 1, ...extra });

test('only creator, admin and manager may run mass task actions', () => {
    const allowed = ROLE_HIERARCHY.filter(role => canBulkManageTasks({ id: 5, role }));
    assert.deepEqual([...allowed].sort(), ['admin', 'creator', 'manager']);
    assert.equal(canBulkManageTasks({ id: 5, role: 'animator', extra_roles: ['manager'] }), true);
    assert.equal(canBulkManageTasks({ id: 5, role: 'director' }), false);
    assert.equal(canBulkManageTasks(null), false);
});

test('admin mass action stays limited to tasks the admin may change', async () => {
    const { deps } = makeDeps([task(1, { owner_user_id: 3 }), task(2, { owner_user_id: 99 })]);
    const admin = { id: 3, role: 'admin', username: 'adm' };
    const out = await runBulkTaskAction({ user: admin, scope: {}, body: { ids: [1, 2], action: 'archive' } }, deps);
    assert.equal(out.status, 200);
    const by = Object.fromEntries(out.body.results.map(r => [r.id, r]));
    assert.equal(by[1].ok, true);
    assert.equal(by[2].code, 'TASK_BULK_MUTATION_FORBIDDEN');
});

test('non-manager multi-id request is rejected with TASK_BULK_MANAGER_ONLY', async () => {
    const { deps } = makeDeps([task(1, { owner_user_id: 2 }), task(2, { owner_user_id: 2 })]);
    const out = await runBulkTaskAction({ user: worker, scope: {}, body: { ids: [1, 2], action: 'archive' } }, deps);
    assert.equal(out.status, 403);
    assert.equal(out.body.code, 'TASK_BULK_MANAGER_ONLY');
    assert.match(out.body.error, /«Творець», «Адміністратор» і «Менеджер»/);
});

test('duplicate ids count as a single task for the manager-only rule', async () => {
    const { deps, log } = makeDeps([task(1, { owner_user_id: 2 })]);
    const out = await runBulkTaskAction({ user: worker, scope: {}, body: { ids: [1, '1'], action: 'done' } }, deps);
    assert.equal(out.status, 200);
    assert.deepEqual(log.completed, [1]);
});

test('single-id done for the owner goes through completeTask and keeps success/affected', async () => {
    const { deps, log } = makeDeps([task(5, { owner_user_id: 2 })]);
    const out = await runBulkTaskAction({ user: worker, scope: {}, body: { ids: [5], action: 'done' } }, deps);
    assert.equal(out.status, 200);
    assert.equal(out.body.success, true);
    assert.equal(out.body.affected, 1);
    assert.deepEqual(log.completed, [5]);
    assert.equal(out.body.results[0].ok, true);
});

test('single-id archive of an own task still works for a non-manager (My Day)', async () => {
    const { deps, log } = makeDeps([task(5, { owner_user_id: 2 })]);
    const out = await runBulkTaskAction({ user: worker, scope: {}, body: { ids: [5], action: 'archive' } }, deps);
    assert.equal(out.status, 200);
    assert.equal(out.body.affected, 1);
    assert.equal(log.events.length, 1);
});

test('single-id forbidden and missing tasks keep their old codes and statuses', async () => {
    const { deps } = makeDeps([task(7, { owner_user_id: 99 })]);
    const forbidden = await runBulkTaskAction({ user: worker, scope: {}, body: { ids: [7], action: 'archive' } }, deps);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.code, 'TASK_BULK_MUTATION_FORBIDDEN');
    const missing = await runBulkTaskAction({ user: worker, scope: {}, body: { ids: [8], action: 'archive' } }, deps);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'TASK_BULK_TARGET_NOT_FOUND');
});

test('manager gets partial success with per-task reasons for done', async () => {
    const tasks = [
        task(1), task(2), task(3, { status: 'cancelled' }), task(4, { status: 'done' }),
        task(5, { source_type: 'banquet_deposit', source_id: 12 }),
        task(6, { visibility: 'private', owner_user_id: 99 }), task(7)
    ];
    const { deps, log } = makeDeps(tasks, { failComplete: { 2: { code: 'TASK_CHECKLIST_INCOMPLETE', status: 409 }, 6: { code: 'TASK_ACTION_FORBIDDEN', status: 403 } } });
    const out = await runBulkTaskAction({ user: manager, scope: {}, body: { ids: [1, 2, 3, 4, 5, 6, 7, 404], action: 'done' } }, deps);
    assert.equal(out.status, 200);
    assert.equal(out.body.success, true);
    assert.equal(out.body.affected, 2);
    assert.deepEqual(log.completed, [1, 7]);
    const by = Object.fromEntries(out.body.results.map(r => [r.id, r]));
    assert.equal(by[1].ok, true);
    assert.equal(by[2].code, 'TASK_CHECKLIST_INCOMPLETE');
    assert.equal(by[3].code, 'TASK_NOT_ACTIVE');
    assert.equal(by[4].ok, true);
    assert.equal(by[4].noop, true);
    assert.equal(by[5].code, 'TASK_BANQUET_DEPOSIT_REQUIRED');
    assert.equal(by[6].code, 'TASK_ACTION_FORBIDDEN');
    assert.equal(by[404].code, 'TASK_BULK_TARGET_NOT_FOUND');
    assert.ok(out.body.results.every(r => r.ok || r.error));
});

test('manager archive: mixed co-assignee/observer/own set returns per-task results and one transaction', async () => {
    const tasks = [task(1), task(2, { visibility: 'private', owner_user_id: 99 }), task(3, { status: 'archived' })];
    const { deps, log } = makeDeps(tasks);
    const out = await runBulkTaskAction({ user: manager, scope: {}, body: { ids: [1, 2, 3, 9], action: 'archive' } }, deps);
    assert.equal(out.status, 200);
    assert.equal(out.body.affected, 1);
    const by = Object.fromEntries(out.body.results.map(r => [r.id, r]));
    assert.equal(by[1].ok, true);
    assert.equal(by[2].code, 'TASK_BULK_MUTATION_FORBIDDEN');
    assert.equal(by[3].noop, true);
    assert.equal(by[9].code, 'TASK_BULK_TARGET_NOT_FOUND');
    assert.ok(log.queries.includes('BEGIN') && log.queries.includes('COMMIT'));
    assert.equal(log.released, 1);
});

test('when every task fails the response is not successful and lists reasons', async () => {
    const { deps } = makeDeps([]);
    const out = await runBulkTaskAction({ user: manager, scope: {}, body: { ids: [1, 2], action: 'archive' } }, deps);
    assert.equal(out.status, 404);
    assert.equal(out.body.success, false);
    assert.equal(out.body.results.length, 2);
});

test('assign and priority validate input and run per task for managers', async () => {
    const { deps, log } = makeDeps([task(1), task(2)]);
    const bad = await runBulkTaskAction({ user: manager, scope: {}, body: { ids: [1], action: 'priority', priority: 'nope' } }, deps);
    assert.equal(bad.status, 400);
    const ok = await runBulkTaskAction({ user: manager, scope: {}, body: { ids: [1, 2], action: 'priority', priority: 'urgent' } }, deps);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.affected, 2);
    assert.match(log.updateSql, /urgentPriority/);
    const assigned = await runBulkTaskAction({ user: manager, scope: {}, body: { ids: [1, 2], action: 'assign', assignTo: 9 } }, deps);
    assert.equal(assigned.body.affected, 2);
});

test('banquet deposit detection matches the client rule', () => {
    assert.equal(isBanquetDepositTask({ source_type: 'banquet_deposit' }), true);
    assert.equal(isBanquetDepositTask({ control_meta: { depositId: 4 } }), true);
    assert.equal(isBanquetDepositTask({ control_meta: '{"deposit_id":4}' }), true);
    assert.equal(isBanquetDepositTask({ source_type: 'booking' }), false);
});
