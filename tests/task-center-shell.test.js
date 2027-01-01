const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const tasksSource = fs.readFileSync(path.join(ROOT, 'js', 'tasks-page.js'), 'utf8');

function resolveRoute(query = '') {
    const start = tasksSource.indexOf('const TASK_CENTER_MODE_CONFIG');
    const end = tasksSource.indexOf('let currentCategory', start);
    assert.ok(start >= 0 && end > start, 'Task Center route helpers are present');
    const sandbox = { URL, URLSearchParams, window: { location: { href: 'https://crm.test/tasks' } } };
    vm.createContext(sandbox);
    vm.runInContext(tasksSource.slice(start, end), sandbox);
    return JSON.parse(vm.runInContext(`JSON.stringify(resolveTaskCenterRoute(new URLSearchParams(${JSON.stringify(query)})))`, sandbox));
}

test('Task Center maps every legacy task view to a compatible new mode', () => {
    const expected = {
        inbox: ['overview', 'inbox'],
        today: ['team', 'today'],
        focus: ['team', 'focus'],
        my: ['team', 'my'],
        done_today: ['team', 'done_today'],
        waiting: ['team', 'waiting'],
        week: ['planning', 'week'],
        team: ['team', 'team'],
        board: ['planning', 'board'],
        templates: ['library', 'templates'],
        archive: ['library', 'archive']
    };

    for (const [view, [mode, resolvedView]] of Object.entries(expected)) {
        const route = resolveRoute(`view=${view}&open=42`);
        assert.equal(route.mode, mode, view);
        assert.equal(route.view, resolvedView, view);
        assert.equal(route.legacy, true, view);
    }
});

test('Task Center mode URLs receive a stable default view and mode takes priority over conflicting legacy view', () => {
    assert.deepEqual(resolveRoute(''), { mode: 'team', view: 'team', legacy: false });
    assert.deepEqual(resolveRoute('mode=team'), { mode: 'team', view: 'team', legacy: false });
    assert.deepEqual(resolveRoute('mode=planning'), { mode: 'planning', view: 'next', legacy: false });
    assert.deepEqual(resolveRoute('mode=library&view=today'), { mode: 'library', view: 'templates', legacy: false });
});

test('Task Center shell keeps legacy controls available but hidden by default, with mobile-safe CSS', () => {
    const html = fs.readFileSync(path.join(ROOT, 'tasks.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'css', 'pages-tasks.css'), 'utf8');
    const sidebar = fs.readFileSync(path.join(ROOT, 'js', 'components', 'sidebar.js'), 'utf8');

    assert.match(html, /data-task-mode="team" aria-label="Центр задач"/);
    assert.match(html, /id="taskCenterCreateLink" href="\/profile\?tab=myday&amp;create=1"/);
    assert.doesNotMatch(html, /id="quickAdd"|id="operationPackBar"/);
    assert.match(html, /<summary>Інші перегляди<\/summary>/);
    for (const view of ['board', 'routines', 'archive']) {
        assert.match(html, new RegExp(`data-view="${view}"`));
    }
    for (const view of ['today', 'my', 'done_today', 'waiting', 'week']) {
        assert.doesNotMatch(html, new RegExp(`data-(?:view|task-governance-view)="${view}"`));
    }
    assert.match(html, /id="taskCenterLegacyControls" hidden/);
    assert.match(css, /@media \(max-width: 900px\)[\s\S]*repeat\(2, minmax\(0, 1fr\)\)/);
    assert.match(sidebar, /href: '\/tasks'.*label: 'Центр задач'.*access: 'tasks'/);
});

function slice(start, end) {
    const from = tasksSource.indexOf(start);
    const to = tasksSource.indexOf(end, from);
    assert.ok(from >= 0 && to > from, start);
    return tasksSource.slice(from, to);
}

function queryState(expression) {
    const sandbox = {
        URL, URLSearchParams, window: { location: { href: 'https://crm.test/tasks', search: '' } },
        getTodayStr: () => '2026-12-23', currentUserId: () => 7
    };
    vm.createContext(sandbox);
    vm.runInContext(slice('const TASK_CENTER_MODE_CONFIG', 'function applyTaskCenterQueryState'), sandbox);
    return JSON.parse(vm.runInContext(`JSON.stringify(${expression})`, sandbox));
}

const fromUrl = query => queryState(`taskCenterQueryStateFromUrl(new URLSearchParams(${JSON.stringify(query)}))`);
const pick = ({ mode, queue, mine, ownerUserId, status, dateFrom, dateTo }) => ({ mode, queue, mine, ownerUserId, status, dateFrom, dateTo });
const base = { mode: 'team', queue: 'team', mine: false, ownerUserId: '', status: [], dateFrom: '', dateTo: '' };

test('links to the five retired views open the main view with the matching filter', () => {
    const today = { ...base, dateFrom: '2026-12-23', dateTo: '2026-12-23' };
    const expected = {
        'view=my': { ...base, mine: true },
        'mode=overview&queue=my': { ...base, mine: true },
        'mode=overview&view=my': { ...base, mine: true },
        'view=done_today': { ...base, status: ['done'] },
        'view=waiting': { ...base, status: ['waiting'] },
        'mode=team&queue=waiting': { ...base, status: ['waiting'] },
        'view=week': { ...base, mode: 'planning', queue: 'next' },
        'view=today&priority=high': today,
        'view=focus&priority=high': today
    };
    for (const [query, state] of Object.entries(expected)) assert.deepEqual(pick(fromUrl(query)), state, query);
});

test('a retired view keeps the filters its link or saved view already had', () => {
    assert.equal(fromUrl('view=my&owner=9').ownerUserId, '9');
    assert.deepEqual(pick(fromUrl('view=today&from=2026-12-01')), { ...base, dateFrom: '2026-12-01' });
    const saved = queryState("normalizeTaskCenterQueryState({ mode: 'overview', queue: 'my', priority: ['high'], search: 'торт' })");
    assert.deepEqual(pick(saved), { ...base, mine: true });
    assert.deepEqual(saved.priority, ['high']);
    assert.equal(saved.search, 'торт');
});

test('clearing the filter of a retired view does not bring it back', () => {
    const cleared = queryState("normalizeTaskCenterQueryState({ ...normalizeTaskCenterQueryState({ queue: 'my' }), mine: false })");
    assert.deepEqual(pick(cleared), base);
});

test('personal filtering survives links and saved views without inventing an owner', () => {
    const { normalizeSavedTaskViews } = require('../services/taskSavedViews');
    const state = fromUrl('view=my&status=done');
    const url = queryState(`taskCenterUrlForState(${JSON.stringify(state)}).search`);
    assert.deepEqual(fromUrl(url), state);
    const stored = queryState(`taskCenterStoredState(${JSON.stringify(state)})`);
    const [saved] = normalizeSavedTaskViews([{ id: '80f7dfc2-e1e0-4c44-ad21-545d96a715c5', name: 'Доручення', state: stored }]);
    assert.deepEqual(queryState(`normalizeTaskCenterQueryState(${JSON.stringify(saved.state)})`), state);
    assert.equal(queryState("normalizeTaskCenterQueryState({ mine: true, queue: 'archive' }).mine"), false);
    assert.equal(fromUrl('view=my&dashboardFilter=my-overdue').mine, false);
});

test('MD-REG-01 personal API includes delegated work and its completion without an implicit executor filter', async () => {
    const requests = [];
    const sandbox = {
        URLSearchParams, API_BASE: '/api', getAuthHeaders: () => ({}), handleAuthError: () => false,
        taskApiFetch: async url => {
            requests.push(Object.fromEntries(new URL(url, 'https://crm.test').searchParams));
            return { ok: true, json: async () => ({ success: true, tasks: [], pagination: {} }) };
        }
    };
    vm.runInNewContext(slice('async function apiGetTasksPage', 'async function apiGetTaskOverview'), sandbox);
    for (const query of ['view=my', 'view=my&status=done', 'view=my&owner=9', 'view=team']) {
        sandbox.taskCenterQueryState = fromUrl(query);
        await sandbox.apiGetTasksPage({ view: sandbox.taskCenterQueryState.queue, page: 2 });
    }
    const paging = { pagination: '1', page: '2', limit: '100' };
    assert.deepEqual(requests, [
        { ...paging, mine: '1' }, { ...paging, mine: '1', status: 'done' },
        { ...paging, mine: '1', owner_user_id: '9' }, { ...paging, view: 'team' }
    ]);
});

test('MD-REG-01 an author sees the assignee and completion without receiving controls or unrelated private access', () => {
    const { canViewTask, canChangeTaskStatus, canMutateTask } = require('../services/taskPolicy');
    const { taskViewerRoles } = require('../services/taskPersonalScope');
    const viewer = { id: 7, username: 'author', role: 'animator' };
    const task = { id: 1, title: 'Доручення', created_by_user_id: 7, owner_user_id: 9, owner_label: 'Виконавець',
        visibility: 'team', status: 'todo', viewer_is_co_assignee: false };
    assert.deepEqual(taskViewerRoles(viewer, task), ['author']);
    assert.equal(canViewTask(viewer, { ...task, created_by_user_id: 8, visibility: 'private' }), false);
    task.actionPermissions = { canChangeStatus: canChangeTaskStatus(viewer, task), canMutate: canMutateTask(viewer, task) };
    const sandbox = {
        pageCurrentUser: viewer, escapeHtml: String, getTodayStr: () => '2026-12-23',
        window: { TaskUiShared: { daysBetweenTaskDates: () => 0, taskExplicitTime: () => '', repairFacts: () => '' } },
        STATUS_LABELS: { todo: 'До виконання', done: 'Виконано' }, WORKFLOW_LABELS: {},
        taskDueDate: () => '', taskWorkflow: t => t.status, taskCompletedAt: t => t.completed_at,
        isActiveTask: t => t.status !== 'done', taskCenterQueryState: fromUrl('view=my'),
        allTasks: [task], taskPagination: { total: 1 }
    };
    vm.runInNewContext(slice('function getTasksCurrentUser', 'function getTaskAssignmentView') +
        slice('function renderCompactTeamList', 'function renderTaskOverview('), sandbox);
    const container = {};
    sandbox.renderCompactTeamList(container);
    assert.match(container.innerHTML, /Виконавець\s*<small>Я доручив/);
    assert.doesNotMatch(container.innerHTML, /data-task-action="status"|Співвиконавець/);
    Object.assign(task, { status: 'done', completed_at: '2026-12-23T13:15:00Z' });
    sandbox.taskCenterQueryState = fromUrl('view=my&status=done');
    sandbox.renderCompactTeamList(container);
    assert.match(container.innerHTML, /Виконано <small>[^<]*15:15/);
});
