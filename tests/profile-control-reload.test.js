'use strict';

// «На контролі»: a reload asked for while a load is in flight (tab switch,
// task created, background signal) must not be dropped. The in-flight load
// started before the change, so its answer can be stale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function loadProfileControlContext() {
    const storage = () => {
        const state = new Map();
        return {
            getItem: key => (state.has(key) ? state.get(key) : null),
            setItem: (key, value) => state.set(key, String(value)),
            removeItem: key => state.delete(key)
        };
    };
    const sandbox = {
        console,
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        queueMicrotask,
        fetch: async () => { throw new Error('unexpected fetch'); },
        getAuthHeaders: () => ({}),
        handleAuthError: () => false,
        document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        localStorage: storage(),
        sessionStorage: storage(),
        navigator: {},
        window: null
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = () => {};
    sandbox.window.TaskModePolicy = require('../js/task-mode-policy');
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'profile-my-day.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'profile-page.js'), 'utf8'), sandbox);
    return sandbox;
}

function controlHarness() {
    const ctx = loadProfileControlContext();
    const calls = [];
    ctx.__controlRequest = url => new Promise(resolve => calls.push({ url, resolve }));
    vm.runInContext(`
        isOwnProfile = true;
        activeTab = 'control';
        profileControlView = 'control';
        apiGetScopedJson = url => __controlRequest(url);
    `, ctx);
    const page = ids => ({
        tasks: ids.map(id => ({ id, title: `Task ${id}` })),
        meta: { bucketPage: { total: ids.length, nextCursor: null } }
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const state = () => vm.runInContext("profileControlState('control')", ctx);
    return { ctx, calls, page, flush, state };
}

test('a control reload requested during an in-flight load runs after it (tab switch)', async () => {
    const { ctx, calls, page, flush, state } = controlHarness();
    void vm.runInContext('loadProfileControlTasks()', ctx);
    assert.equal(calls.length, 1);
    // The tab is opened again (or a background signal arrives) while the first load runs.
    void vm.runInContext('loadProfileControlTasks()', ctx);
    assert.equal(calls.length, 1, 'no second parallel request');
    calls[0].resolve(page([1]));
    await flush();
    assert.equal(calls.length, 2, 'the dropped request is replayed once the first load finishes');
    calls[1].resolve(page([1, 2]));
    await flush();
    assert.deepEqual(Array.from(state().tasks, task => task.id), [1, 2]);
    assert.equal(state().loading, false);
    assert.equal(calls.length, 2, 'exactly one replay');
});

test('creating a task while the control list loads marks the load for a reload', async () => {
    const { ctx, calls, page, flush, state } = controlHarness();
    void vm.runInContext('loadProfileControlTasks()', ctx);
    assert.equal(calls.length, 1);
    // What createCabinetTask does after a confirmed save on the control tab.
    vm.runInContext(`
        for (const item of Object.values(profileControlTasks)) if (item?.loading) item.reloadAfter = true;
        void loadProfileControlTasks();
    `, ctx);
    calls[0].resolve(page([1]));
    await flush();
    assert.equal(calls.length, 2);
    calls[1].resolve(page([1, 3]));
    await flush();
    assert.deepEqual(Array.from(state().tasks, task => task.id), [1, 3]);
});

test('a load that finishes after leaving the control tab does not reload in the background', async () => {
    const { ctx, calls, page, flush } = controlHarness();
    void vm.runInContext('loadProfileControlTasks()', ctx);
    void vm.runInContext('loadProfileControlTasks()', ctx);
    vm.runInContext("activeTab = 'myday'", ctx);
    calls[0].resolve(page([1]));
    await flush();
    assert.equal(calls.length, 1, 'the next visit to the tab loads fresh instead');
});

test('the creation path in profile-page.js flags in-flight control loads', () => {
    const source = fs.readFileSync(path.join(ROOT, 'js', 'profile-page.js'), 'utf8');
    const create = source.slice(source.indexOf('async function createCabinetTask('));
    assert.match(create, /if \(state\?\.loading\) state\.reloadAfter = true;/);
    assert.match(create, /if \(activeTab === 'control'\) void loadProfileControlTasks\(\);/);
});
