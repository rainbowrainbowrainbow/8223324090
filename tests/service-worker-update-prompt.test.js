'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const AUTH_CODE = fs.readFileSync(path.join(__dirname, '..', 'js', 'auth.js'), 'utf8');

function sourceBetween(startMarker, endMarker) {
    const start = AUTH_CODE.indexOf(startMarker);
    const end = AUTH_CODE.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `${startMarker} is missing in js/auth.js`);
    return AUTH_CODE.slice(start, end);
}

const PROMPT_SOURCE = [
    'let authServiceWorkerUpdatePromptVisible = false;',
    "let authServiceWorkerUpdateDismissedForController = '';",
    sourceBetween('function installRedirectDiagnosticsRuntime', "if (typeof window !== 'undefined')"),
    'installRedirectDiagnosticsRuntime(window);',
    sourceBetween('function recordRedirectDiagnostic', 'function getActiveAuthTransitionMarker'),
    sourceBetween('function hasAuthenticatedRuntimeSession', 'function isAuthenticatedRuntimeReady'),
    sourceBetween('function authenticatedServiceWorkerUpdateControllerKey', 'function clearAuthSessionBootstrapError')
].join('\n');

function eventTarget(fields = {}) {
    const listeners = {};
    return {
        ...fields,
        addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
        emit: type => (listeners[type] || []).forEach(fn => fn({ type }))
    };
}

// version: null is a worker that never answers.
function createWorker(version, state) {
    return eventTarget({
        state,
        scriptURL: 'http://localhost/sw.js',
        postMessage(message, [port]) {
            if (version === null || message.type !== 'redirect-diagnostics:get-version') return;
            port.postMessage({ type: 'redirect-diagnostics:version', swVersion: version });
        }
    });
}

class FakeMessageChannel {
    constructor() {
        this.port1 = { onmessage: null };
        this.port2 = { postMessage: data => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
}

async function settle() {
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function openPage({ pageVersion, controlled = true, waiting = null }) {
    const store = new Map([['pzp_token', 'access-token']]);
    const storage = {
        getItem: key => store.get(key) || null,
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
    };
    const timers = new Map();
    let timerId = 0;
    const surface = { innerHTML: '', style: {}, setAttribute() {}, querySelector: () => null };
    const serviceWorker = eventTarget({
        controller: controlled ? createWorker('event-genix-v0.86.43', 'activated') : null
    });
    const registration = eventTarget({
        installing: null,
        waiting: waiting && createWorker(waiting, 'installed')
    });
    const src = `js/auth.js?v=${pageVersion}`;
    const context = {
        URL,
        AppState: { currentUser: { id: 14 } },
        localStorage: storage,
        sessionStorage: storage,
        setTimeout: fn => { timers.set(++timerId, fn); return timerId; },
        clearTimeout: id => timers.delete(id),
        MessageChannel: FakeMessageChannel,
        location: { origin: 'http://localhost', href: 'http://localhost/tasks', pathname: '/tasks' },
        navigator: { serviceWorker },
        document: {
            scripts: pageVersion ? [{ src: `http://localhost/${src}`, getAttribute: () => src }] : [],
            getElementById: () => surface
        }
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(PROMPT_SOURCE, context, { filename: 'js/auth.js' });
    context.bindAuthenticatedServiceWorkerUpdatePrompt(registration);

    return {
        promptShown: () => surface.innerHTML.includes('data-auth-sw-update-prompt'),
        async settleWithTimeouts() {
            await settle();
            for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
            await settle();
        },
        // The browser order: updatefound -> installed -> controllerchange -> activated.
        async release(version) {
            const worker = createWorker(version, 'installing');
            registration.installing = worker;
            registration.emit('updatefound');
            registration.installing = null;
            worker.state = 'installed';
            worker.emit('statechange');
            await settle();
            serviceWorker.controller = worker;
            serviceWorker.emit('controllerchange');
            worker.state = 'activated';
            worker.emit('statechange');
            await settle();
        }
    };
}

test('a page already loaded at the new version gets no prompt when its worker catches up', async () => {
    const page = openPage({ pageVersion: '0.86.44' });
    await page.release('event-genix-v0.86.44');
    await page.settleWithTimeouts();
    assert.equal(page.promptShown(), false);

    // The same tab becomes the old one at the next release.
    await page.release('event-genix-v0.86.45');
    assert.equal(page.promptShown(), true);
});

test('a tab opened before the release still gets the prompt', async () => {
    const page = openPage({ pageVersion: '0.86.43' });
    await page.settleWithTimeouts();
    assert.equal(page.promptShown(), false, 'nothing to offer before the release');
    await page.release('event-genix-v0.86.44');
    assert.equal(page.promptShown(), true);
});

test('a waiting worker prompts only when its version differs from the page', async () => {
    for (const [pageVersion, expected] of [['0.86.44', false], ['0.86.43', true]]) {
        const page = openPage({ pageVersion, waiting: 'event-genix-v0.86.44' });
        await page.settleWithTimeouts();
        assert.equal(page.promptShown(), expected, `page ${pageVersion}`);
    }
});

test('an unreadable page or worker version keeps the prompt', async () => {
    const cases = [
        ['0.86.44', null],
        ['0.86.44', 'garbage'],
        ['', 'event-genix-v0.86.44']
    ];
    for (const [pageVersion, workerVersion] of cases) {
        const page = openPage({ pageVersion });
        await page.release(workerVersion);
        await page.settleWithTimeouts();
        assert.equal(page.promptShown(), true, `page "${pageVersion}", worker "${workerVersion}"`);
    }
});

test('the first worker of a browser never shows the prompt', async () => {
    const page = openPage({ pageVersion: '0.86.43', controlled: false });
    await page.release('event-genix-v0.86.44');
    await page.settleWithTimeouts();
    assert.equal(page.promptShown(), false);
});
