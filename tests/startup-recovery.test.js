'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const INDEX_HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const RECOVERY = INDEX_HTML.match(/<script id="startupRecovery">([\s\S]*?)<\/script>/)[1];

function openPage({ session = {}, onLine = true, brokenStorage = false, globals = {} } = {}) {
    const { document } = new JSDOM(
        '<body><div id="loginScreen" class="hidden"></div><div id="mainApp" class="hidden"></div></body>'
    ).window;
    const state = { reloads: 0, deleted: [], tick: null, stopped: false, session };
    const sessionStorage = brokenStorage
        ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } }
        : {
            getItem: key => (key in session ? session[key] : null),
            setItem: (key, value) => { session[key] = String(value); },
            removeItem: key => { delete session[key]; }
        };
    const caches = {
        keys: async () => ['event-genix-v0.86.48', 'event-genix-api-v0.86.48', 'genix-chat-app-windows'],
        delete: async name => { state.deleted.push(name); return true; }
    };
    const window = { caches, location: { reload() { state.reloads += 1; } } };
    vm.runInNewContext(RECOVERY, {
        window, document, caches, sessionStorage, navigator: { onLine },
        setInterval: fn => { state.tick = fn; return 1; },
        clearInterval: () => { state.stopped = true; },
        setTimeout: () => 1,
        ...globals
    });
    return {
        document,
        state,
        wait(seconds) { for (let i = 0; i < seconds && !state.stopped; i += 1) state.tick(); },
        panel: () => document.getElementById('startupRecoveryPanel')
    };
}

test('an empty page restarts once after 15 seconds, then offers the button', () => {
    const session = {};
    const first = openPage({ session });
    first.wait(14);
    assert.equal(first.state.reloads, 0);
    first.wait(1);
    assert.equal(first.state.reloads, 1);
    assert.equal(first.panel(), null);

    const second = openPage({ session });
    second.wait(60);
    assert.equal(second.state.reloads, 0);
    assert.equal(second.panel().querySelector('button').textContent, 'Відновити застосунок');
});

for (const [name, start] of [
    ['login screen', document => document.body.classList.add('auth-screen')],
    ['CRM', document => document.body.classList.add('authenticated-shell')],
    ['session error with its own retry', document => {
        document.body.insertAdjacentHTML('beforeend', '<div class="auth-session-bootstrap-error"></div>');
    }]
]) {
    test(`a visible ${name} stops the watch and allows a restart next time`, () => {
        const page = openPage({ session: { eg_startup_restarted: '1' } });
        start(page.document);
        page.wait(60);
        assert.equal(page.state.reloads, 0);
        assert.equal(page.panel(), null);
        assert.equal(page.state.stopped, true);
        assert.deepEqual(page.state.session, {});
    });
}

test('a late start removes the button by itself', () => {
    const page = openPage({ session: { eg_startup_restarted: '1' } });
    page.wait(20);
    assert.ok(page.panel());
    page.document.body.classList.add('authenticated-shell');
    page.wait(1);
    assert.equal(page.panel(), null);
});

test('offline or blocked storage never causes an automatic restart', () => {
    for (const options of [{ onLine: false }, { brokenStorage: true }]) {
        const page = openPage(options);
        page.wait(60);
        assert.equal(page.state.reloads, 0);
        assert.ok(page.panel());
    }
});

test('a running token refresh is not interrupted', () => {
    const page = openPage({ globals: { apiAuthRefreshOperation: {} } });
    page.wait(29);
    assert.equal(page.state.reloads, 0);
    assert.equal(page.panel(), null);
    page.wait(1);
    assert.equal(page.state.reloads, 0);
    assert.ok(page.panel());
});

test('the button drops only downloaded page files and keeps session and drafts', async () => {
    const page = openPage({ session: { eg_startup_restarted: '1' } });
    page.wait(15);
    page.panel().querySelector('button').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(page.state.deleted, ['event-genix-v0.86.48']);
    assert.equal(page.state.reloads, 1);
    assert.doesNotMatch(RECOVERY, /localStorage|indexedDB|\.clear\(|unregister/);
});
