'use strict';

// Where a tapped notification lands: the "Genix Чат" window, never a CRM window the user works in.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { describe, it } = require('node:test');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'https://crm.test';
const SW_SOURCE = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const PUSH_CLIENT_SOURCE = fs.readFileSync(path.join(ROOT, 'js/push-client.js'), 'utf8');
const DAY = 24 * 60 * 60 * 1000;

/** Cache Storage that outlives a worker, as in the browser. */
function createCacheStorage() {
    const stores = new Map();
    const keyOf = (request) => new URL(typeof request === 'string' ? request : request.url, ORIGIN).href;
    return {
        async open(name) {
            if (!stores.has(name)) stores.set(name, new Map());
            const store = stores.get(name);
            return {
                put: async (request, response) => { store.set(keyOf(request), response); },
                match: async (request) => store.get(keyOf(request))?.clone(),
                delete: async (request) => store.delete(keyOf(request)),
                keys: async () => [...store.keys()].map((url) => ({ url })),
                addAll: async () => {}
            };
        },
        keys: async () => [...stores.keys()],
        has: async (name) => stores.has(name),
        match: async () => undefined,
        delete: async (name) => stores.delete(name)
    };
}

function createWindow(id, pathAndQuery, overrides = {}) {
    const log = { messages: [], focused: 0, navigated: [] };
    return {
        id,
        type: 'window',
        url: ORIGIN + pathAndQuery,
        visibilityState: 'hidden',
        postMessage: (message) => log.messages.push(message),
        focus: async () => { log.focused += 1; },
        navigate: async (url) => { log.navigated.push(url); return { focus: async () => {} }; },
        log,
        ...overrides
    };
}

/** Starts a worker. Calling it again with the same caches is a worker restart. */
function startWorker({ caches = createCacheStorage(), windows = [], now = Date.now() } = {}) {
    const listeners = {};
    const opened = [];
    const shown = [];
    class FakeDate extends Date { static now() { return now; } }
    const context = {
        console: { log() {}, warn() {}, error() {} },
        URL, URLSearchParams, Response, Request, Promise, setTimeout, clearTimeout, caches,
        Date: FakeDate,
        indexedDB: {
            deleteDatabase: () => {
                const request = {};
                setImmediate(() => request.onsuccess());
                return request;
            }
        },
        fetch: async () => new Response('ok'),
        self: {
            location: { origin: ORIGIN },
            addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
            skipWaiting() {},
            registration: { showNotification: async (title, options) => { shown.push({ title, ...options }); } },
            clients: {
                claim: async () => {},
                matchAll: async () => windows,
                openWindow: async (url) => { opened.push(url); return null; }
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(SW_SOURCE, context, { filename: 'sw.js' });
    const fire = async (type, event) => {
        const pending = [];
        for (const listener of listeners[type] || []) listener({ ...event, waitUntil: (p) => pending.push(p) });
        await Promise.all(pending);
    };
    return {
        caches,
        opened,
        shown,
        push: (payload) => fire('push', { data: { json: () => payload } }),
        announce: (client) => fire('message', { data: { type: 'crm:chat-app-window' }, source: client }),
        message: (data) => fire('message', { data }),
        activate: () => fire('activate', {}),
        tap: (data) => fire('notificationclick', { notification: { close() {}, data } })
    };
}

const CHAT_TAP = { kind: 'chat', channelId: 3 };
const TASK_TAP = { kind: 'task', taskId: 21, businessContext: 'park' };

describe('a tapped notification and full CRM windows', () => {
    for (const tap of [CHAT_TAP, TASK_TAP]) {
        it(`never navigates a CRM window away from its page (${tap.kind})`, async () => {
            const leads = createWindow('crm', '/leads');
            const worker = startWorker({ windows: [leads] });
            await worker.tap(tap);
            assert.deepEqual(leads.log.navigated, []);
            assert.deepEqual(leads.log.messages, []);
            assert.equal(worker.opened.length, 1);
        });
    }

    it('does not open a task over a CRM profile that may hold an unsaved form', async () => {
        const profile = createWindow('crm', '/profile?tab=settings');
        const worker = startWorker({ windows: [profile] });
        await worker.tap(TASK_TAP);
        assert.deepEqual(profile.log.messages, []);
        assert.deepEqual(worker.opened, ['/profile?tab=myday&pushTask=21&businessContext=park']);
    });

    it('still works for a user who has only the CRM: its chat page takes the tap in place', async () => {
        const chat = createWindow('crm', '/chat');
        const worker = startWorker({ windows: [chat] });
        await worker.tap(CHAT_TAP);
        assert.equal(chat.log.messages[0].target.channelId, 3);
        assert.equal(chat.log.focused, 1);
        assert.deepEqual(worker.opened, []);
    });
});

describe('a tapped notification and the chat app window', () => {
    it('prefers the chat app to a CRM window that also shows the chat', async () => {
        const crm = createWindow('crm', '/chat');
        const app = createWindow('app', '/chat?source=chat-app');
        const worker = startWorker({ windows: [crm, app] });
        await worker.announce(app);
        await worker.tap(CHAT_TAP);
        assert.deepEqual(crm.log.messages, []);
        assert.equal(app.log.messages[0].target.channelId, 3);
        assert.equal(app.log.focused, 1);
        assert.deepEqual(worker.opened, []);
    });

    it('remembers the chat app window after the browser stopped the worker', async () => {
        const crm = createWindow('crm', '/chat');
        const app = createWindow('app', '/profile?tab=myday');
        const first = startWorker({ windows: [crm, app] });
        await first.announce(app);

        const restarted = startWorker({ caches: first.caches, windows: [crm, app] });
        await restarted.tap(CHAT_TAP);
        assert.equal(app.log.messages.length, 1);
        assert.deepEqual(crm.log.messages, []);
    });

    it('keeps the registry across a worker update and a sign-out cleanup', async () => {
        const app = createWindow('app', '/chat');
        const crm = createWindow('crm', '/chat');
        const worker = startWorker({ windows: [crm, app] });
        await worker.announce(app);
        await worker.activate();
        await worker.message({ type: 'CLEAR_PRIVATE_CACHES' });
        await startWorker({ caches: worker.caches, windows: [crm, app] }).tap(CHAT_TAP);
        assert.equal(app.log.messages.length, 1);
    });

    it('hands a task over with its business, so the page asks for the right one', async () => {
        const app = createWindow('app', '/chat');
        const worker = startWorker({ windows: [app] });
        await worker.announce(app);
        await worker.tap(TASK_TAP);
        assert.equal(app.log.messages[0].target.taskId, 21);
        assert.equal(app.log.messages[0].target.businessContext, 'park');
        assert.deepEqual(app.log.navigated, []);
    });

    it('registers two windows that announce themselves at the same moment', async () => {
        const one = createWindow('one', '/chat');
        const two = createWindow('two', '/profile?tab=myday');
        const worker = startWorker({ windows: [one, two] });
        await Promise.all([worker.announce(one), worker.announce(two)]);
        await worker.tap(TASK_TAP);
        assert.equal(two.log.messages.length, 1, 'the window already on My Day takes the task');
        await worker.tap(CHAT_TAP);
        assert.equal(one.log.messages.length, 1, 'the window already in the chat takes the conversation');
    });

    it('opens a window when the remembered one cannot be focused', async () => {
        const app = createWindow('app', '/chat', { focus: async () => { throw new Error('not allowed'); } });
        const worker = startWorker({ windows: [app] });
        await worker.announce(app);
        await worker.tap(CHAT_TAP);
        assert.deepEqual(worker.opened, ['/chat.html?channelId=3&source=chat-app']);
    });

    it('cold start: opens the exact conversation and task in chat app mode on a device that has the app', async () => {
        const app = createWindow('app', '/chat');
        const first = startWorker({ windows: [app] });
        await first.announce(app);

        const crm = createWindow('crm', '/chat');
        const cold = startWorker({ caches: first.caches, windows: [crm] });
        await cold.tap(CHAT_TAP);
        await cold.tap(TASK_TAP);
        assert.deepEqual(cold.opened, [
            '/chat.html?channelId=3&source=chat-app',
            '/profile?tab=myday&pushTask=21&businessContext=park&source=chat-app'
        ]);
        assert.deepEqual(crm.log.messages, [], 'the CRM window is left alone');
    });

    it('does not force chat app mode where the app was never used, or not for a long time', async () => {
        const never = startWorker();
        await never.tap(CHAT_TAP);
        assert.deepEqual(never.opened, ['/chat.html?channelId=3']);

        const app = createWindow('app', '/chat');
        const first = startWorker({ windows: [app] });
        await first.announce(app);
        const later = startWorker({ caches: first.caches, now: Date.now() + 31 * DAY });
        await later.tap(CHAT_TAP);
        assert.deepEqual(later.opened, ['/chat.html?channelId=3']);
    });
});

/** Runs js/push-client.js as a page would, with a fake server and address bar. */
function openPage({ url = '/profile', reply, chatListens = false } = {}) {
    const target = new EventTarget();
    const assigned = [];
    const notices = [];
    const requested = [];
    const current = new URL(url, ORIGIN);
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };
    const window = Object.assign(target, {
        location: {
            origin: ORIGIN, pathname: current.pathname, search: current.search, hash: '',
            assign: (next) => assigned.push(next)
        },
        history: { state: null, replaceState() {} },
        localStorage: storage,
        sessionStorage: storage,
        showNotification: (message, type) => notices.push({ message, type })
    });
    if (chatListens) {
        window.addEventListener('crm:push-open-chat', (event) => event.preventDefault());
    }
    const context = {
        window, document: { addEventListener() {}, getElementById: () => null, body: {} },
        navigator: {}, console, URL, URLSearchParams, CustomEvent, setTimeout: () => 0, clearTimeout,
        localStorage: storage, sessionStorage: storage,
        fetch: async (requestUrl) => { requested.push(String(requestUrl)); return reply(); }
    };
    vm.createContext(context);
    vm.runInContext(PUSH_CLIENT_SOURCE, context, { filename: 'js/push-client.js' });
    return { client: window.CrmPush, assigned, notices, requested };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const jsonReply = (status, body) => () => new Response(JSON.stringify(body), { status });

describe('opening a tapped task on the page', () => {
    for (const status of [403, 404]) {
        it(`says plainly that the task is not available on ${status} and stays where it is`, async () => {
            const page = openPage({ reply: jsonReply(status, { error: 'Task 21 "Секретна назва" forbidden' }) });
            page.client.handlePushTarget(TASK_TAP);
            await settle();
            assert.deepEqual(page.assigned, []);
            assert.equal(page.notices.length, 1);
            assert.match(page.notices[0].message, /недоступна/);
            assert.ok(!page.notices[0].message.includes('Секретна'));
        });
    }

    it('asks for the task in the business the notification came from', async () => {
        const page = openPage({ reply: jsonReply(200, { status: 'in_progress' }) });
        page.client.handlePushTarget(TASK_TAP);
        await settle();
        assert.match(page.requested[0], /\/tasks\/21\?businessContext=park$/);
        assert.equal(page.assigned.length, 1);
        assert.match(page.assigned[0], /open=21/);
    });

    it('still opens the task page when the check itself failed', async () => {
        for (const reply of [jsonReply(500, {}), () => { throw new Error('offline'); }]) {
            const page = openPage({ reply });
            page.client.handlePushTarget(TASK_TAP);
            await settle();
            assert.equal(page.assigned.length, 1);
            assert.deepEqual(page.notices, []);
        }
    });
});

describe('opening a tapped conversation on the page', () => {
    it('leaves it to the chat page when that is listening', () => {
        const page = openPage({ url: '/chat', chatListens: true });
        page.client.handlePushTarget(CHAT_TAP);
        assert.deepEqual(page.assigned, []);
    });

    it('goes to the conversation from My Day, where nobody can show it in place', () => {
        const page = openPage({ url: '/profile?tab=myday' });
        page.client.handlePushTarget(CHAT_TAP);
        assert.deepEqual(page.assigned, ['/chat?channelId=3']);
    });
});

describe('a message sent without a sound', () => {
    const payload = { v: 1, kind: 'chat', channelId: 3, title: 'Кухня', body: 'Тихо' };
    it('is shown quietly, an ordinary one keeps the sound', async () => {
        const worker = startWorker();
        await worker.push({ ...payload, silent: true });
        await worker.push(payload);
        await worker.push({ ...payload, silent: 'yes' });
        assert.deepEqual(worker.shown.map(({ title, silent }) => [title, silent === true]), [['Кухня', true], ['Кухня', false], ['Кухня', false]]);
        // Browsers refuse a silent notification that also asks to vibrate.
        assert.equal('vibrate' in worker.shown[0], false);
    });
});
