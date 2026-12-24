'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const {
    addTaskDependency,
    emptyDependencyState,
    loadTaskDependencyStates,
    removeTaskDependency
} = require('../services/taskDependencies');

test('dependency projection computes blocked state from canonical task_dependencies only', async () => {
    const states = await loadTaskDependencyStates({
        async query(sql, params) {
            assert.match(sql, /FROM task_dependencies/);
            assert.deepEqual(params, [[10, 11]]);
            return { rows: [
                { task_id: 10, depends_on_task_id: 4, title: 'Find charger', status: 'todo', is_open: true },
                { task_id: 10, depends_on_task_id: 5, title: 'Old prerequisite', status: 'done', is_open: false }
            ] };
        }
    }, [10, 11]);
    assert.equal(states.get(10).dependencyCount, 2);
    assert.equal(states.get(10).openDependencyCount, 1);
    assert.equal(states.get(10).isBlocked, true);
    assert.deepEqual(states.get(11), emptyDependencyState());
});

test('link and unlink synchronize canonical rows with the legacy array in the same service path', async () => {
    const calls = [];
    const queryable = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.includes('SELECT source.id')) return { rows: [{ task_id: 10, depends_on_task_id: 4 }] };
            if (sql.includes('WITH RECURSIVE')) return { rows: [] };
            if (sql.includes('SELECT d.depends_on_task_id')) return { rows: [] };
            return { rows: [] };
        }
    };
    await addTaskDependency(queryable, { taskId: 10, dependsOnTaskId: 4 });
    await removeTaskDependency(queryable, { taskId: 10, dependsOnTaskId: 4 });
    assert.equal(calls.filter(call => call.sql.includes('INSERT INTO task_dependencies')).length, 1);
    assert.equal(calls.filter(call => call.sql.includes('DELETE FROM task_dependencies')).length, 1);
    assert.equal(calls.filter(call => call.sql.includes('SET dependency_ids')).length, 2);
});

test('self links and cycles are rejected before a canonical insert', async () => {
    await assert.rejects(() => addTaskDependency({ query: async () => ({ rows: [] }) }, { taskId: 10, dependsOnTaskId: 10 }), { code: 'TASK_DEPENDENCY_SELF_REFERENCE' });
    const calls = [];
    await assert.rejects(() => addTaskDependency({
        async query(sql) {
            calls.push(sql);
            if (sql.includes('SELECT source.id')) return { rows: [{ task_id: 10, depends_on_task_id: 4 }] };
            if (sql.includes('WITH RECURSIVE')) return { rows: [{ task_id: 10 }] };
            return { rows: [] };
        }
    }, { taskId: 10, dependsOnTaskId: 4 }), { code: 'TASK_DEPENDENCY_CYCLE' });
    assert.equal(calls.some(sql => sql.includes('INSERT INTO task_dependencies')), false);
});

test('Task 3 route, projection, profile, and compatibility migration retain the blocker contract', () => {
    const root = path.resolve(__dirname, '..');
    const routes = fs.readFileSync(path.join(root, 'routes', 'tasks.js'), 'utf8');
    const projection = fs.readFileSync(path.join(root, 'services', 'taskCabinetProjection.js'), 'utf8');
    const completionHistory = fs.readFileSync(path.join(root, 'services', 'taskCompletionHistory.js'), 'utf8');
    const profile = fs.readFileSync(path.join(root, 'js', 'profile-page.js'), 'utf8');
    assert.match(routes, /router\.get\('\/:id\/dependencies'/);
    assert.match(routes, /router\.post\('\/:id\/dependencies\/quick-create'/);
    assert.match(routes, /router\.delete\('\/:id\/dependencies\/:dependsOnTaskId'/);
    assert.match(routes, /BEGIN/);
    assert.match(routes, /my_day_task_metadata/);
    assert.match(projection, /normalizeTaskCabinetRows/);
    assert.match(completionHistory, /loadTaskDependencyStates/);
    assert.doesNotMatch(profile, /data-cabinet-task-action': 'dependencies'/);
    assert.doesNotMatch(profile, /complete-despite-blocker/);
    assert.match(profile, /Спочатку виконайте задачу, від якої залежить ця/);
});

test('TaskUI reanchors submenu surfaces to stable task controls instead of detached menu buttons', async () => {
    const root = path.resolve(__dirname, '..');
    const dom = new JSDOM('<!doctype html><body><button id="stable">More</button></body>', {
        pretendToBeVisual: true,
        url: 'https://crm.test/profile.html'
    });
    const context = vm.createContext(dom.window);
    context.console = console;
    context.requestAnimationFrame = callback => {
        callback();
        return 1;
    };
    context.cancelAnimationFrame = () => {};
    dom.window.innerWidth = 1024;
    dom.window.innerHeight = 768;
    const stable = dom.window.document.getElementById('stable');
    stable.getBoundingClientRect = () => ({ top: 100, bottom: 124, left: 200, right: 240, width: 40, height: 24 });

    vm.runInContext(fs.readFileSync(path.join(root, 'js', 'task-ui.js'), 'utf8'), context);
    const firstRoot = context.window.TaskUI.openActionMenu(stable, '<button id="menuAction" type="button">Impacts</button>', { title: 'Menu' });
    const detachedAction = firstRoot.querySelector('#menuAction');
    context.window.TaskUI.openActionMenu(detachedAction, '<button type="button">Save</button>', { title: 'Impacts' });

    const panel = dom.window.document.querySelector('.task-ui-action-panel');
    assert.notEqual(panel.style.left, '50%');
    assert.equal(stable.getAttribute('aria-controls'), 'taskUiActionSurface');
    context.window.TaskUI.closeActionMenu();
    assert.equal(dom.window.document.activeElement, stable);
});

