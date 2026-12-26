const test = require('node:test');
const assert = require('node:assert/strict');

const {
    addTaskScopeFilter, addTaskSourceFilter, addTaskStatusFilter, parseTaskStatusFilter
} = require('../services/taskListFilters');
const { buildTaskTeamControlProjection } = require('../services/taskTeamControlProjection');

async function callRoute(routePath, query, role = 'creator') {
    const { pool } = require('../db');
    const router = require('../routes/tasks');
    const handler = router.stack.find(item => item.route?.path === routePath && item.route.methods.get).route.stack.at(-1).handle;
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql: String(sql), params: [...params] });
        return { rows: /COUNT\(\*\)::int AS total/i.test(sql) ? [{ total: 0 }] : [] };
    };
    const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
    try {
        await handler({
            query, body: {}, headers: {},
            user: { id: 7, userId: 7, username: 'qa-user', name: 'QA User', role, business_contexts: ['event_genix'] }
        }, response);
    } finally {
        pool.query = originalQuery;
    }
    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    return { response, calls, list: calls.find(call => /FROM tasks t/i.test(call.sql)) };
}

test('status filter splits stored statuses from workflow states', () => {
    assert.deepEqual(parseTaskStatusFilter('todo, waiting,todo,unknown'), { stored: ['todo'], workflow: ['waiting'], onlyTerminal: false });
    assert.equal(parseTaskStatusFilter('done,archived').onlyTerminal, true);
    assert.equal(parseTaskStatusFilter('done,waiting').onlyTerminal, false);
    const conditions = [];
    const params = ['before'];
    addTaskStatusFilter(conditions, params, parseTaskStatusFilter('todo,waiting'), 't');
    assert.equal(conditions.length, 1, 'several statuses are alternatives inside one condition');
    assert.match(conditions[0], /\$2::text\[\]/);
    assert.match(conditions[0], / OR /);
    assert.deepEqual(params, ['before', ['todo']]);
});

test('unknown scope and empty source leave the list alone', () => {
    const conditions = [];
    const params = [];
    addTaskScopeFilter(conditions, 'all');
    addTaskScopeFilter(conditions, undefined);
    addTaskSourceFilter(conditions, params, '  ');
    assert.deepEqual(conditions, []);
    assert.deepEqual(params, []);
});

test('source names from the page cover every stored spelling', () => {
    const conditions = [];
    const params = [];
    addTaskSourceFilter(conditions, params, 'event');
    addTaskSourceFilter(conditions, params, 'manual');
    assert.deepEqual(params, [['event', 'afisha']]);
    assert.match(conditions[0], /source_module/);
    assert.match(conditions[1], /IN \('', 'manual'\)/);
});

test('GET /api/tasks applies waiting status, scope and source in SQL', async () => {
    const { list } = await callRoute('/', { pagination: '1', view: 'board', status: 'waiting', scope: 'idea', source: 'hr' });
    assert.match(list.sql, /workflow_state, ''\) = 'waiting'/);
    assert.match(list.sql, /task_kind, 'action'\) = 'idea'/);
    assert.ok(list.params.some(value => Array.isArray(value) && value.includes('hr_onboarding')));
});

test('date range of a page view uses the day shown on the card; other callers keep the stored date', async () => {
    const range = { date_from: '2026-12-01', date_to: '2026-12-31' };
    const { list } = await callRoute('/', { pagination: '1', view: 'board', ...range });
    assert.doesNotMatch(list.sql, /\bt\.date <= \$\d/);
    assert.match(list.sql, /<= \$\d+::date/);
    const legacy = await callRoute('/', range);
    assert.match(legacy.list.sql, /\bt\.date <= \$\d/);
});

test('only personal lists add team tasks the viewer created for somebody else', async () => {
    for (const query of [{ mine: '1' }, { view: 'my' }]) {
        const { list } = await callRoute('/', query, 'animator');
        assert.match(list.sql, /AS task_standard_visibility/);
    }
    for (const query of [{}, { view: 'board', pagination: '1' }, { status: 'todo' }]) {
        const { list } = await callRoute('/', query, 'animator');
        assert.doesNotMatch(list.sql, /AS task_standard_visibility/);
    }
});

test('MD-REG-01 the paginated personal list admits completed delegations but limits author access to team work', async () => {
    const query = { mine: '1', pagination: '1' };
    const active = await callRoute('/', query, 'animator');
    const done = await callRoute('/', { ...query, status: 'done' }, 'animator');
    const activeOnly = /COALESCE\(t\.status,'todo'\) NOT IN \('done','cancelled','archived'\)/;
    assert.match(active.list.sql, activeOnly);
    assert.doesNotMatch(done.list.sql, activeOnly);
    assert.ok(done.list.params.some(value => Array.isArray(value) && value.length === 1 && value[0] === 'done'));
    for (const result of [active, done]) {
        const queries = result.calls.filter(call => /FROM tasks t\b/.test(call.sql));
        assert.equal(queries.length, 2, 'the count and the page use the same scope');
        for (const { sql } of queries) {
            assert.match(sql, /COALESCE\(t\.visibility, 'team'\) = 'team'\s+AND COALESCE\(t\.task_mode, 'work'\) NOT IN \('personal', 'private'\) AND \(\(t\.created_by_user_id = \$\d+/);
        }
    }
});

test('every placeholder of a fully filtered list has its own value', async () => {
    const { calls } = await callRoute('/', {
        pagination: '1', view: 'board', status: 'todo,waiting', scope: 'private', source: 'booking', priority: 'high',
        category: 'event', search: 'торт', owner_user_id: '9', date_from: '2026-12-01', date_to: '2026-12-31'
    });
    for (const { sql, params } of calls) {
        const used = new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])));
        assert.deepEqual([...used].sort((a, b) => a - b), params.map((_, index) => index + 1));
    }
});

test('team control opens the main owner tasks only and understands waiting', async () => {
    const { list, response } = await callRoute('/team-control', { from: '2026-12-01', to: '2026-12-07', owner_user_id: '9', ownerUserId: '9', status: 'waiting' });
    assert.match(list.sql, /t\.owner_user_id = \$\d+/);
    assert.doesNotMatch(list.sql, /task_co_assignees ca WHERE ca\.task_id = t\.id/);
    assert.match(list.sql, /workflow_state, ''\) = 'waiting'/);
    assert.match(list.sql, /AS workload_date/);
    assert.equal(response.body.meta.filters.status, 'waiting');
});

test('team control counts overdue by the same day the list uses', () => {
    const projection = buildTaskTeamControlProjection([{
        id: 1, title: 'x', status: 'todo', owner_user_id: 9, owner_name: 'QA', workload_date: '2020-01-01', deadline: '2099-01-01T10:00:00Z'
    }], { from: '2026-12-01', to: '2026-12-02', dates: ['2026-12-01', '2026-12-02'], capacityRows: [], capacityAvailable: false });
    assert.match(JSON.stringify(projection.owners[0].metrics), /"overdue\w*":1/);
});

test('GET /api/tasks/my-counters counts the same tasks as the cabinet in one query', async () => {
    const { response, calls } = await callRoute('/my-counters', {});
    assert.deepEqual(response.body, { success: true, counters: { open: 0, overdue: 0 } });
    const counters = calls.filter(call => /FROM tasks t/i.test(call.sql));
    assert.equal(counters.length, 1, 'a menu badge must not run the whole cabinet');
    assert.equal(calls.some(call => /\b(INSERT|UPDATE)\b/i.test(call.sql)), false);

    const { calls: cabinetCalls } = await callRoute('/my-cabinet', {});
    const where = sql => sql.slice(sql.indexOf('WHERE', sql.indexOf('FROM tasks t'))).replace(/\s+/g, ' ').trim();
    const cabinetOpen = cabinetCalls.find(call => /AS open_count/.test(call.sql));
    assert.equal(where(counters[0].sql), where(cabinetOpen.sql), 'open total uses the cabinet rule');
    assert.match(counters[0].sql, /snoozed_until <= CURRENT_TIMESTAMP/, 'snoozed tasks are not overdue');
});

test('the team list shows finished tasks for the done filter, newest first', async () => {
    const done = await callRoute('/', { pagination: '1', view: 'team', status: 'done' });
    const active = await callRoute('/', { pagination: '1', view: 'team' });
    const activeRule = /t\.archived_at IS NULL\s+AND LOWER\(COALESCE\(t\.status, 'todo'\)\) NOT IN \('done'/;
    const where = sql => sql.slice(0, sql.indexOf('ORDER BY'));
    assert.match(where(active.list.sql), activeRule);
    assert.doesNotMatch(where(done.list.sql), activeRule);
    // The page query, unlike the count, carries the «newest completed first» switch.
    const newestFirst = result => result.calls.some(call => /ORDER BY/.test(call.sql) && call.params.includes(true));
    assert.equal(newestFirst(done), true);
    assert.equal(newestFirst(active), false);
});

test('only the viewer sees own personal tasks in the team list', async () => {
    const teamOnly = /COALESCE\(t\.visibility, 'team'\) = 'team'\s+AND COALESCE\(t\.task_mode, 'work'\) = 'work'/;
    const own = await callRoute('/', { pagination: '1', view: 'team', owner_user_id: '7' });
    const other = await callRoute('/', { pagination: '1', view: 'team', owner_user_id: '9' });
    assert.doesNotMatch(own.list.sql, teamOnly);
    assert.match(other.list.sql, teamOnly);
});
