const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'js', 'tasks-page.js'), 'utf8').replace(/\r\n/g, '\n');
const filters = require('../services/taskListFilters');

function functionSource(name) {
    const start = page.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
    assert.ok(start >= 0, `${name} exists`);
    return page.slice(start, page.indexOf('\n}\n', start) + 2);
}

function runPage(names, sandbox) {
    const context = vm.createContext({ console: { error() {}, warn() {}, log() {} }, URLSearchParams, window: {}, ...sandbox });
    vm.runInContext(names.map(functionSource).join('\n'), context, { filename: 'js/tasks-page.js' });
    return context;
}

function frozenList(name) {
    const match = page.match(new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`));
    assert.ok(match, `${name} is declared`);
    return [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
}

test('every filter value the page offers is understood by the server', () => {
    const known = [...filters.STORED_STATUSES, ...filters.WORKFLOW_STATUSES];
    assert.deepEqual(frozenList('TASK_CENTER_URL_STATUSES').filter(value => !known.includes(value)), []);
    assert.deepEqual([...frozenList('TASK_CENTER_URL_SOURCES')].sort(), [...filters.LIST_SOURCES].sort());
    assert.deepEqual(
        frozenList('TASK_CENTER_SCOPES').filter(value => !['all', 'work', 'personal'].includes(value)).sort(),
        [...filters.LIST_SCOPES].sort()
    );
});

function listRequest(scope) {
    const urls = [];
    const context = runPage(['apiGetTasksPage'], {
        currentView: 'inbox',
        taskArchiveSystemMode: 'hide',
        API_BASE: '/api',
        taskCenterQueryState: { status: [], priority: [], scope },
        getAuthHeaders: () => ({}),
        handleAuthError: () => false,
        taskApiFetch: async url => {
            urls.push(url);
            return { ok: true, json: async () => ({ success: true, tasks: [], pagination: {} }) };
        }
    });
    return context.apiGetTasksPage().then(() => new URL(urls[0], 'https://crm.test').searchParams);
}

test('private, waiting and idea chips are filtered by the server, not only inside the loaded page', async () => {
    for (const scope of ['private', 'waiting', 'idea']) {
        assert.equal((await listRequest(scope)).get('scope'), scope);
    }
    const work = await listRequest('work');
    assert.equal(work.get('task_class'), 'work');
    assert.equal(work.get('scope'), null);
    assert.equal((await listRequest('all')).get('scope'), null);
});

async function restore(result) {
    const calls = [];
    const notices = [];
    let reloads = 0;
    const context = runPage(['restoreTask'], {
        apiBulkTasks: async (...args) => { calls.push(args); return result; },
        // The status route refuses archived tasks, which is what the old button ran into.
        apiPatchTaskStatus: async () => ({ success: false, error: 'archived' }),
        normalizeTaskMutationResult: value => value,
        taskApiFetchWithAuth: async () => ({}),
        showNotification: (...args) => notices.push(args),
        loadAllTasks: async () => { reloads += 1; }
    });
    await context.restoreTask('41');
    return { calls, notices, reloads };
}

test('restore uses the bulk action that may reopen an archived task', async () => {
    const done = await restore({ success: true, results: [{ id: 41, ok: true }] });
    assert.equal(JSON.stringify(done.calls), JSON.stringify([[[41], 'restore']]));
    assert.equal(done.notices[0][1], 'success');
    assert.equal(done.reloads, 1);
});

test('restore shows the reason when the server refuses one task', async () => {
    const refused = await restore({ success: true, results: [{ id: 41, ok: false, error: 'Задача не в архіві' }] });
    assert.deepEqual(refused.notices, [['Задача не в архіві', 'error']]);
    assert.equal(refused.reloads, 0);
});

test('reloading the same list keeps the pages already opened', async () => {
    const limits = [];
    const context = runPage(['loadAllTasks', 'taskListRequestKey', 'taskReloadLimit'], {
        currentView: 'inbox',
        allTasks: Array.from({ length: 230 }, (_, id) => ({ id })),
        taskLoadSeq: 0,
        taskCenterQueryState: { scope: 'all' },
        taskArchiveSystemMode: 'hide',
        taskPagination: { page: 3, limit: 100 },
        taskOverviewModeActive: () => false,
        taskTeamControlModeActive: () => false,
        taskTeamDrilldownActive: () => false,
        showNotification() {},
        renderBoard() {},
        document: { getElementById: () => null, querySelectorAll: () => [] },
        apiGetTasksPage: async ({ limit }) => {
            limits.push(limit);
            return { tasks: Array.from({ length: limit }, (_, id) => ({ id })), pagination: { page: 1, limit, total: 900, hasMore: true } };
        }
    });
    context.taskPagination.requestKey = context.taskListRequestKey();
    await context.loadAllTasks();
    assert.equal(limits[0], 300);
    context.taskCenterQueryState = { scope: 'work' };
    await context.loadAllTasks();
    assert.equal(limits[1], 100, 'a different filter starts from the first page');
});

test('a failed owners request is reported and retried on the next reload', async () => {
    const notices = [];
    let attempts = 0;
    let rendered = 0;
    const context = runPage(['_loadAssigneeDropdown', 'retryAssigneeDropdown'], {
        _assigneeList: [],
        _assigneeLoadFailed: false,
        apiGetTaskOwners: async () => {
            attempts += 1;
            if (attempts < 3) throw new Error('offline');
            return [{ label: 'Б' }, { label: 'А' }];
        },
        showNotification: (...args) => notices.push(args),
        renderTaskCenterQueryControls: () => { rendered += 1; }
    });
    await context._loadAssigneeDropdown();
    await context.retryAssigneeDropdown();
    assert.equal(notices.length, 1, 'the person is told once, not on every reload');
    await context.retryAssigneeDropdown();
    assert.deepEqual(Array.from(context._assigneeList, item => item.label), ['А', 'Б']);
    assert.equal(rendered, 1);
});

test('rejected saves return the server reason instead of a silent null', async () => {
    const context = runPage(['taskMutationFailure', 'readTaskMutation'], { handleAuthError: () => false });
    const failed = await context.readTaskMutation(
        { ok: false, status: 409, json: async () => ({ success: false, error: 'Вже змінено' }) }, 'Не вдалося'
    );
    assert.equal(failed.success, false);
    assert.equal(failed.error, 'Вже змінено');
});

test('lists never cut rows without saying so', () => {
    assert.doesNotMatch(page, /archived\.slice\(0, 50\)/);
    assert.match(page, /показано \$\{unscheduledShown\} з \$\{unscheduledItems\.length\}/);
    assert.match(page, /data-task-unscheduled-more/);
});

test('a collapsed phone filter block still says how many filters narrow the list', () => {
    const start = page.indexOf('function countTaskCenterFilters(state)');
    assert.ok(start > 0, 'the counter exists');
    const count = vm.runInNewContext(`(${page.slice(start, page.indexOf('\n}\n', start) + 2)})`);
    const empty = { scope: 'all', status: [], priority: [] };
    assert.equal(count(empty), 0);
    assert.equal(count({ ...empty, overdue: true, priority: ['high'], scope: 'work', ownerUserId: '7' }), 4);
    assert.match(page, /data-task-phone-filters aria-expanded="false"/);
});

test('category and scope are offered once, in the extra filters', () => {
    const start = page.indexOf('function syncTaskSurfaceVisibility(');
    const source = page.slice(start, page.indexOf('\n}\n', start));
    assert.match(source, /catFilters\.hidden = true/);
    assert.match(source, /scopeFilters\.hidden = true/);
    const css = fs.readFileSync(path.join(__dirname, '../css/pages-tasks.css'), 'utf8');
    assert.match(css, /#tasksFilterShell\[hidden\] \{ display: none; \}/, 'the hidden block does not come back through display: grid');
});

test('an overdue link narrows the list even when it already names a view', () => {
    const start = page.indexOf("if (assistantTaskFilter === 'overdue') {\n");
    assert.ok(start > 0, 'the link is not limited to addresses without a view');
    const source = page.slice(start, page.indexOf('\n        }\n', start) + 11);
    const applied = [];
    vm.runInNewContext(source, {
        assistantTaskFilter: 'overdue', requestedView: 'team', requestedMode: '',
        taskCenterQueryState: { mode: 'team', queue: 'team', overdue: false },
        applyTaskCenterQueryState: state => applied.push(state)
    });
    assert.equal(applied.length, 1);
    assert.equal(applied[0].overdue, true);
    assert.equal(applied[0].queue, 'team');
});

test('groups of the schedule task dialog follow the theme background', () => {
    const css = fs.readFileSync(path.join(root, 'css', 'pages-tasks.css'), 'utf8');
    const rule = css.match(/\.park-schedule-rule-group \{([^}]*)\}/);
    assert.ok(rule);
    assert.match(rule[1], /background: var\(--bg-card/);
});

function loadTaskUi() {
    const context = vm.createContext({ console, setTimeout, clearTimeout, window: {} });
    vm.runInContext(fs.readFileSync(path.join(root, 'js', 'task-ui-shared.js'), 'utf8'), context);
    return context.window.TaskUiShared;
}

test('moving a task to a day keeps its own hour, in Kyiv time', () => {
    const { taskReschedulePayload } = loadTaskUi();
    const now = new Date('2026-12-24T14:00:00+02:00');
    const move = (task, date) => ({ ...taskReschedulePayload(task, date, now) });
    // The offset must be in the text: the server reads a bare time as UTC.
    assert.deepEqual(move({ deadline: '2026-12-24T10:00:00Z' }, '2026-12-25'), { deadline: '2026-12-25T12:00:00+02:00' });
    assert.deepEqual(move({ deadline: '2026-12-24T10:00:00Z' }, '2027-07-23'), { deadline: '2027-07-23T12:00:00+03:00' });
    assert.deepEqual(move({ scheduledStartAt: '2026-12-24T07:30:00Z' }, '2026-12-25'), { deadline: '2026-12-25T09:30:00+02:00' });
    assert.deepEqual(move({ date: '2026-12-24' }, '2026-12-25'), { dateOnly: '2026-12-25' }, 'a task without a time stays «на дату»');
    assert.deepEqual(move(null, '2026-12-25'), { deadline: '2026-12-25T18:00:00+02:00' }, 'an unknown task falls back to the evening');
    assert.deepEqual(move({ deadline: '2026-12-23T10:00:00Z' }, '2026-12-24'), { deadline: '2026-12-24T18:00:00+02:00' },
        'an hour that has already passed today would be overdue at once');
    assert.match(page, /TaskUiShared\.taskReschedulePayload\(/);
});
