'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { pool } = require('../db');
const templates = require('../routes/task-templates');
const tasks = require('../routes/tasks');

const ROW = {
    id: 5, title: 'Ранковий обхід', priority: 'normal', category: 'admin', recurrence_pattern: 'daily',
    is_active: true, business_context: 'event_genix', created_by: 'qa-author'
};
const person = (username, role) => ({
    id: 7, userId: 7, username, name: username, role, business_contexts: ['event_genix']
});

async function call(router, method, path, { user, rows = [ROW], params = {}, body = {} }) {
    const handler = router.stack.find(item => item.route?.path === path && item.route.methods[method]).route.stack.at(-1).handle;
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, values = []) => {
        calls.push({ sql: String(sql), params: [...values] });
        return { rows, rowCount: rows.length };
    };
    const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
    try {
        await handler({ query: {}, headers: {}, params, body, user }, response);
    } finally {
        pool.query = originalQuery;
    }
    return { response, calls, writes: calls.filter(item => /^\s*(UPDATE|DELETE)/i.test(item.sql)) };
}

const change = { params: { id: '5' }, body: { title: 'Нова назва', recurrencePattern: 'daily' } };

for (const method of ['put', 'delete']) {
    test(`${method.toUpperCase()} template: author and management may, others get 403 without a write`, async () => {
        for (const user of [person('qa-author', 'instructor'), person('qa-boss', 'director'), person('qa-boss', 'senior_manager')]) {
            const { response, writes } = await call(templates, method, '/:id', { ...change, user });
            assert.equal(response.statusCode, 200, `${user.username}/${user.role}`);
            assert.equal(writes.length, 1);
        }
        for (const role of ['instructor', 'admin', 'waiter']) {
            const { response, writes } = await call(templates, method, '/:id', { ...change, user: person('qa-other', role) });
            assert.equal(response.statusCode, 403, role);
            assert.equal(response.body.code, 'TASK_TEMPLATE_FORBIDDEN');
            assert.equal(writes.length, 0, 'nothing is written after a refusal');
        }
    });

    test(`${method.toUpperCase()} template: a missing or other-business template is 404`, async () => {
        const { response, calls, writes } = await call(templates, method, '/:id', { ...change, rows: [], user: person('qa-boss', 'director') });
        assert.equal(response.statusCode, 404);
        assert.match(calls[0].sql, /business_context/);
        assert.equal(writes.length, 0);
    });
}

test('template list tells the page which templates the user may manage', async () => {
    const rows = [ROW, { ...ROW, id: 6, created_by: 'someone-else' }, { ...ROW, id: 7, created_by: null }];
    const own = await call(templates, 'get', '/', { rows, user: person('qa-author', 'instructor') });
    assert.deepEqual(own.response.body.map(item => item.canManage), [true, false, false]);
    const boss = await call(templates, 'get', '/', { rows, user: person('qa-boss', 'director') });
    assert.deepEqual(boss.response.body.map(item => item.canManage), [true, true, true]);
});

test('duplicate report uses the same visibility as the task list', async () => {
    for (const role of ['instructor', 'senior_instructor', 'director']) {
        const { response, calls } = await call(tasks, 'get', '/dedup-report', { rows: [], user: person('qa-other', role) });
        assert.equal(response.statusCode, 200, role);
        const { sql, params } = calls.find(item => /WITH active/.test(item.sql));
        assert.match(sql.split('ranked AS')[0], /t\.owner_user_id = \$\d+/, role);
        const used = new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])));
        assert.deepEqual([...used].sort((a, b) => a - b), params.map((_, index) => index + 1), role);
    }
});

test('pilot scope opens the menu task counters for reading only', () => {
    const { restrictPilotRoutes } = require('../middleware/frontlinePilot');
    const passes = (method, path) => {
        let passed = false;
        const res = { set() {}, status() { return this; }, json() { return this; } };
        restrictPilotRoutes({ method, path }, res, () => { passed = true; });
        return passed;
    };
    assert.equal(passes('GET', '/api/tasks/my-counters'), true);
    assert.equal(passes('POST', '/api/tasks/my-counters'), false);
    assert.equal(passes('GET', '/api/tasks/dedup-report'), false);
});
