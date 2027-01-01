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
function startWorker({ caches = createCacheStorage(), windows = [], now = Date.now(), probe = false } = {}) {
    const listeners = {};
    const opened = [];
    const shown = [];
    class FakeDate extends Date { static now() { return typeof now === 'function' ? now() : now; } }
    const context = {
        console: { log() {}, warn() {}, error() {} },
        URL, URLSearchParams, Response, Request, Promise, setTimeout, clearTimeout, caches,
        Date: FakeDate,
        ...(probe ? { MessageChannel, performance: { timeOrigin: 1000 } } : {}),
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
        message: (data, source) => fire('message', { data, source }),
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

    for (const outcome of ['resolved', 'rejected']) {
        it(`keeps the second chat when the first focus is ${outcome} late`, async () => {
            const started = Promise.withResolvers();
            const pending = Promise.withResolvers();
            let first = true;
            const app = createWindow('app', '/chat?channelId=1', {
                async focus() {
                    if (!first) return;
                    first = false;
                    started.resolve();
                    await pending.promise;
                    if (outcome === 'rejected') throw new Error('focus unavailable');
                }
            });
            const tab = createWindow('crm', '/chat');
            const worker = startWorker({ windows: [tab, app] });
            await worker.announce(app);
            const earlier = worker.tap({ kind: 'chat', channelId: 1 });
            await started.promise;
            await worker.tap({ kind: 'chat', channelId: 2 });
            pending.resolve();
            await earlier;
            assert.deepEqual(app.log.messages.map(message => message.target.channelId), [2]);
            assert.deepEqual(tab.log.messages, []);
            assert.deepEqual(worker.opened, []);
        });
    }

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
function openPage({ url = '/profile', reply, chatListens = false, activeContext = 'event_genix' } = {}) {
    const target = new EventTarget();
    const assigned = [];
    const notices = [];
    const requested = [];
    const replaced = [];
    const current = new URL(url, ORIGIN);
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };
    const window = Object.assign(target, {
        location: {
            href: current.href, origin: ORIGIN, pathname: current.pathname, search: current.search, hash: '',
            assign: (next) => assigned.push(next)
        },
        CrmBusinessContext: { scope: () => ({ activeContext }) },
        history: { state: null, replaceState(state, title, next) { replaced.push(next); } },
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
    return { client: window.CrmPush, assigned, notices, requested, replaced };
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

describe('chat push delivery during a document change', () => {
    const receiver = 'abb175ce-a25c-4c09-acd2-109c8da77921';
    const other = '54545af2-302d-42b2-bc71-a498a163ee2e';
    const ready = (worker, page, id = receiver) => worker.message({ type: 'crm:chat-push-ready', receiver: id }, page);

    function take(worker, page, channelId) {
        let notify;
        const sent = new Promise(resolve => { notify = resolve; });
        const send = page.postMessage;
        page.postMessage = message => { send(message); page.postMessage = send; notify(message); };
        const done = worker.tap({ kind: 'chat', channelId });
        return { sent, done };
    }

    it('transfers only the latest click to the replacement, until the destination acknowledges it', async () => {
        const old = createWindow('old', '/chat');
        const worker = startWorker({ windows: [old] });
        await ready(worker, old);
        const one = take(worker, old, 1);
        const previous = await one.sent;
        const two = take(worker, old, 2);
        const current = await two.sent;
        await one.done;
        assert.ok(current.delivery.order > previous.delivery.order);
        const unrelated = createWindow('other', '/chat');
        await ready(worker, unrelated, other);
        assert.deepEqual(unrelated.log.messages, []);
        const page = createWindow('new', '/chat.html');
        await ready(worker, page);
        await ready(worker, page);
        assert.deepEqual(page.log.messages.map(m => m.target.channelId), [2]);
        const ack = { type: 'crm:chat-push-opened', receiver, order: current.delivery.order, channelId: 2 };
        await worker.message(ack, old);
        await worker.message({ ...ack, channelId: 1 }, page);
        await worker.message({ ...ack, order: previous.delivery.order }, page);
        const last = createWindow('last', '/chat');
        await ready(worker, last);
        assert.deepEqual(last.log.messages.map(m => m.target.channelId), [2]);
        await worker.message(ack, last);
        await two.done;
        const after = createWindow('after', '/chat');
        await ready(worker, after);
        assert.deepEqual(after.log.messages, []);
    });

    for (const reason of ['crm:chat-push-cancel', 'crm:chat-push-leave', 'CLEAR_PRIVATE_CACHES']) {
        it('does not redeliver after ' + reason, async () => {
            const app = createWindow('app', '/chat');
            const worker = startWorker({ windows: [app] });
            await ready(worker, app);
            const tap = take(worker, app, 2);
            const { delivery } = await tap.sent;
            await worker.message({ type: reason, receiver, order: delivery.order }, app);
            await tap.done;
            const replacement = createWindow('replacement', '/chat');
            await ready(worker, replacement);
            assert.deepEqual(replacement.log.messages, []);
            assert.deepEqual(worker.opened, []);
        });
    }

    it('updates the address of a still-loading conversation without unloading its document', () => {
        const page = openPage({ url: '/chat?channelId=1&messageId=101&seq=1&threadRootId=10&source=chat-app' });
        for (const id of [1, 3, 2]) page.client.handlePushTarget({ kind: 'chat', channelId: id });
        assert.deepEqual(page.assigned, []);
        assert.deepEqual(page.replaced, [1, 3, 2].map(id => '/chat?channelId=' + id + '&source=chat-app'));
    });

    it('does not reuse a scoped delivery on another page or in another business', () => {
        const elsewhere = openPage({ url: '/profile' });
        elsewhere.client.handlePushTarget(CHAT_TAP, { receiver, order: 5 });
        assert.deepEqual(elsewhere.assigned, []);
        const page = openPage({ url: '/chat', activeContext: 'park' });
        page.client.handlePushTarget(CHAT_TAP);
        assert.deepEqual(page.assigned, []);
        assert.deepEqual(page.replaced, []);
    });

    it('retires an unseen delivery on manual selection but accepts a new click at the same instant', async () => {
        const app = createWindow('old', '/chat');
        const windows = [app];
        const worker = startWorker({ windows, now: 1700000000000 });
        await ready(worker, app);
        const tap = take(worker, app, 2);
        const old = await tap.sent;
        await ready(worker, app, other);
        await tap.done;
        const reloaded = createWindow('new', '/chat');
        windows[0] = reloaded;
        await ready(worker, reloaded, other);
        assert.deepEqual(reloaded.log.messages, []);
        const next = take(worker, reloaded, 3);
        const { delivery, target } = await next.sent;
        assert.equal(target.channelId, 3);
        assert.equal(delivery.receiver, other);
        assert.ok(delivery.order > old.delivery.order);
        await worker.message({ type: 'crm:chat-push-opened', ...delivery, channelId: 3 }, reloaded);
        await next.done;
        assert.equal(reloaded.log.messages.length, 1);
        assert.deepEqual(worker.opened, []);
    });

    for (const fails of [false, true]) {
        it('discards a superseded click even when delayed focus ' + (fails ? 'rejects' : 'resolves'), async () => {
            let worker;
            const app = createWindow('app', '/chat', {
                async focus() {
                    await ready(worker, app, other);
                    if (fails) throw new Error('focus failed after selection');
                }
            });
            worker = startWorker({ windows: [app] });
            await ready(worker, app);
            await worker.tap({ kind: 'chat', channelId: 2 });
            assert.deepEqual(app.log.messages, []);
            assert.deepEqual(worker.opened, []);
        });
    }

    for (const elapsed of [14999, 15000, 15600]) {
        it('counts ' + elapsed + 'ms of focus time against the original click deadline', async () => {
            const start = 1700000000000;
            let clock = start;
            const app = createWindow('app', '/chat', { async focus() { clock += elapsed; } });
            const worker = startWorker({ windows: [app], now: () => clock });
            await worker.message({ type: 'crm:chat-push-ready', receiver, consumed: 9 }, app);
            if (elapsed < 15000) {
                const tap = take(worker, app, 2);
                const { delivery } = await tap.sent;
                assert.equal(delivery.order, 10);
                assert.equal(delivery.expires, start + 15000);
                await worker.message({ type: 'crm:chat-push-opened', ...delivery, channelId: 2 }, app);
                await tap.done;
            } else {
                await worker.tap({ kind: 'chat', channelId: 2 });
                assert.deepEqual(app.log.messages, []);
            }
            assert.deepEqual(worker.opened, []);
        });
    }

    for (const rejects of [false, true]) {
        it('hands off to the same receiver after reload while focus is pending, rejection=' + rejects, async () => {
            const replacement = createWindow('replacement', '/chat');
            const windows = [];
            const worker = startWorker({ windows });
            const app = createWindow('old', '/chat', {
                async focus() {
                    windows[0] = replacement;
                    await ready(worker, replacement);
                    if (rejects) throw new Error('document replaced');
                }
            });
            windows.push(app);
            await ready(worker, app);
            const tap = take(worker, replacement, 2);
            const { delivery, target } = await tap.sent;
            assert.equal(delivery.receiver, receiver);
            assert.equal(target.channelId, 2);
            assert.equal(replacement.log.focused, 1);
            assert.deepEqual(app.log.messages, []);
            assert.deepEqual(worker.opened, []);
            await worker.message({ type: 'crm:chat-push-opened', ...delivery, channelId: 2 }, replacement);
            await tap.done;
            assert.equal(replacement.log.messages.length, 1);
        });
    }

    for (const rejects of [false, true]) {
        it('keeps manual selection during cold focus, rejection=' + rejects, async () => {
            let worker;
            const app = createWindow('app', '/chat', {
                async focus() {
                    await ready(worker, app, other);
                    if (rejects) throw new Error('manual selection');
                }
            });
            const first = startWorker({ windows: [app] });
            await ready(first, app);
            worker = startWorker({ windows: [app], caches: first.caches });
            await worker.tap({ kind: 'chat', channelId: 2 });
            assert.deepEqual(app.log.messages, []);
            assert.deepEqual(worker.opened, []);
            const next = take(worker, app, 3);
            // The rejection branch still belongs to a separate, intentional click.
            const sent = await Promise.race([next.sent, next.done.then(() => null)]);
            if (rejects) {
                assert.equal(sent, null);
                assert.equal(worker.opened.length, 1);
            } else {
                assert.equal(sent.delivery.receiver, other);
                assert.equal(sent.target.channelId, 3);
                await worker.message({ type: 'crm:chat-push-opened', ...sent.delivery, channelId: 3 }, app);
            }
            await next.done;
        });
    }

    it('reserves order and identity before a following ready, even on a cold cache', async () => {
        const app = createWindow('app', '/chat');
        const first = startWorker({ windows: [app] });
        await ready(first, app);
        const cold = startWorker({ caches: first.caches, windows: [app] });
        const click = cold.tap({ kind: 'chat', channelId: 2 });
        await ready(cold, app, other);
        await click;
        assert.deepEqual(app.log.messages, []);
        assert.deepEqual(cold.opened, []);
    });

    for (const mode of ['repair', 'cancel', 'malformed', 'duplicate', 'expiry', 'newer', 'busy']) {
        it('checks the restored document before addressing the click: ' + mode, async () => {
            const app = createWindow('app', '/chat');
            const crm = createWindow('crm', '/profile');
            const first = startWorker({ windows: [crm, app] });
            await first.message({ type: 'crm:chat-push-ready', receiver, consumed: 27 }, app);
            if (mode === 'duplicate') await ready(first, createWindow('unrelated', '/chat'), other);
            let now = 1700000000000;
            const worker = startWorker({ caches: first.caches, windows: [crm, app], now: () => now, probe: true });
            const queries = [];
            const sent = [];
            let rotation, newer;
            app.postMessage = (message, ports) => {
                if (message.type === 'crm:verify-chat-window') {
                    queries.push({ ...message });
                    if (mode === 'cancel') rotation = ready(worker, app, other);
                    if (mode === 'expiry') now += 15001;
                    if (mode === 'newer' && !newer) newer = worker.tap({ kind: 'chat', channelId: 4 });
                    if (mode === 'busy') {
                        setTimeout(() => {
                            ports[0].postMessage({ receiver: other, consumed: 27 });
                            ports[0].close();
                        }, 1050);
                        return;
                    }
                    ports[0].postMessage(mode === 'malformed' ? { receiver: other, consumed: -1 }
                        : mode === 'cancel' ? null : { receiver: other, consumed: 27 });
                    ports[0].close();
                    return;
                }
                sent.push(message);
                worker.message({ type: 'crm:chat-push-opened', ...message.delivery, channelId: message.target.channelId }, app);
            };
            await worker.tap(CHAT_TAP);
            await Promise.all([rotation, newer]);
            assert.deepEqual(queries, Array(mode === 'newer' ? 2 : 1).fill({ type: 'crm:verify-chat-window', started: 1000 }));
            assert.deepEqual(crm.log.messages, []);
            assert.deepEqual(worker.opened, []);
            if (mode === 'cancel' || mode === 'expiry') return assert.deepEqual(sent, []);
            const rejected = mode === 'malformed' || mode === 'duplicate';
            assert.equal(sent.length, 1);
            assert.equal(sent[0].target.channelId, mode === 'newer' ? 4 : 3);
            assert.equal(sent[0].delivery.receiver, rejected ? receiver : other);
            assert.equal(sent[0].delivery.order, mode === 'newer' ? 29 : 28);
            assert.equal(sent[0].delivery.expires, 1700000015000);
            const cache = await first.caches.open('genix-chat-app-windows');
            const state = await (await cache.match('/__chat-app/routing')).json();
            assert.equal(state.order, sent[0].delivery.order);
            assert.equal(new Map(state.windows).get('app'), sent[0].delivery.receiver);
        });
    }

    it('keeps order across restarts without persisting the notification or destination', async () => {
        const app = createWindow('app', '/chat');
        const first = startWorker({ windows: [app], now: 1700000000000 });
        await ready(first, app);
        const old = take(first, app, 739);
        const previous = await old.sent;
        await first.message({ type: 'crm:chat-push-opened', ...previous.delivery, channelId: 739 }, app);
        await old.done;
        const cache = await first.caches.open('genix-chat-app-windows');
        const saved = await (await cache.match('/__chat-app/routing')).json();
        assert.deepEqual(saved, { order: previous.delivery.order, windows: [['app', receiver]] });
        const cold = startWorker({ caches: first.caches, windows: [app], now: 1700000000000 });
        const next = take(cold, app, 740);
        const current = await next.sent;
        assert.equal(current.delivery.receiver, receiver);
        assert.ok(current.delivery.order > previous.delivery.order);
        await cold.message({ type: 'crm:chat-push-opened', ...current.delivery, channelId: 740 }, app);
        await next.done;
        await cold.message({ type: 'CLEAR_PRIVATE_CACHES' }, app);
        assert.equal(await cache.match('/__chat-app/routing'), undefined);
    });

    it('does not send an unscoped click if the routing snapshot cannot be read', async () => {
        const app = createWindow('app', '/chat');
        const caches = createCacheStorage();
        const cache = await caches.open('genix-chat-app-windows');
        await cache.put('/__chat-app/routing', new Response('invalid'));
        const worker = startWorker({ caches, windows: [app] });
        await worker.tap({ kind: 'chat', channelId: 2 });
        assert.deepEqual(app.log.messages, []);
        assert.deepEqual(worker.opened, []);
    });

    it('binds a first verified registration during focus once, without renewing the click', async () => {
        let now = 1700000000000;
        let worker;
        const app = createWindow('app', '/chat?source=chat-app', {
            async focus() {
                now += 14000;
                await worker.message({ type: 'crm:chat-push-ready', receiver, initial: true }, app);
                await ready(worker, app);
            }
        });
        worker = startWorker({ windows: [app], now: () => now });
        const tap = take(worker, app, 2);
        const message = await Promise.race([tap.sent, tap.done.then(() => null)]);
        assert.ok(message);
        assert.equal(message.target.channelId, 2);
        assert.equal(message.delivery.receiver, receiver);
        assert.equal(message.delivery.order, 1);
        assert.equal(message.delivery.expires, 1700000015000);
        await ready(worker, app);
        await worker.message({ type: 'crm:chat-push-opened', ...message.delivery, channelId: 2 }, app);
        await tap.done;
        await ready(worker, app);
        assert.equal(app.log.messages.length, 1);
        assert.deepEqual(worker.opened, []);
    });

    for (const reason of ['manual', 'rotation without initial ready', 'session', 'expired']) {
        it('does not reassign a first click during focus after ' + reason, async () => {
            let worker;
            let now = 1700000000000;
            let first = true;
            const app = createWindow('app', '/chat?source=chat-app', {
                async focus() {
                    if (!first) return;
                    first = false;
                    if (reason !== 'rotation without initial ready') {
                        await worker.message({ type: 'crm:chat-push-ready', receiver, initial: true }, app);
                    }
                    if (reason === 'expired') {
                        now += 15000;
                        return;
                    }
                    if (reason === 'session') await worker.message({ type: 'crm:chat-push-leave', receiver }, app);
                    await worker.message({ type: 'crm:chat-push-ready', receiver: other, initial: reason === 'session' }, app);
                }
            });
            worker = startWorker({ windows: [app], now: () => now });
            await worker.tap({ kind: 'chat', channelId: 2 });
            assert.deepEqual(app.log.messages, []);
            assert.deepEqual(worker.opened, []);
            const next = take(worker, app, 3);
            const sent = await Promise.race([next.sent, next.done.then(() => null)]);
            assert.ok(sent);
            assert.equal(sent.delivery.order, 2);
            assert.equal(sent.delivery.receiver, reason === 'expired' ? receiver : other);
            assert.equal(sent.target.channelId, 3);
            await worker.message({ type: 'crm:chat-push-opened', ...sent.delivery, channelId: 3 }, app);
            await next.done;
            assert.equal(app.log.messages.length, 1);
        });
    }

    it('allows first enrollment even when the previous 64 slots are occupied', async () => {
        const app = createWindow('new', '/chat?source=chat-app', {
            async focus() {
                await worker.message({ type: 'crm:chat-push-ready', receiver, initial: true }, app);
            }
        });
        const worker = startWorker({ windows: [app] });
        for (let i = 0; i < 64; i++) {
            await ready(worker, createWindow('old-' + i, '/chat'), String(i).padStart(36, '0'));
        }
        const tap = take(worker, app, 2);
        const sent = await Promise.race([tap.sent, tap.done.then(() => null)]);
        assert.ok(sent);
        assert.equal(sent.delivery.receiver, receiver);
        assert.equal(sent.delivery.order, 1);
        await worker.message({ type: 'crm:chat-push-opened', ...sent.delivery, channelId: 2 }, app);
        await tap.done;
        assert.equal(app.log.messages.length, 1);
        const cache = await worker.caches.open('genix-chat-app-windows');
        const saved = await (await cache.match('/__chat-app/routing')).json();
        assert.equal(saved.windows.length, 64);
        assert.deepEqual(saved.windows.at(-1), ['new', receiver]);
    });

    for (const phase of ['before', 'after']) {
        for (const action of ['manual', 'session', 'reload', 'clear']) {
            it('keeps the click owner across ' + action + ' ' + phase + ' routing persistence', async () => {
                const original = createWindow('original', '/chat?channelId=1&source=chat-app');
                const successor = createWindow('new', '/chat?source=chat-app');
                const windows = [original];
                const caches = createCacheStorage();
                const cache = await caches.open('genix-chat-app-windows');
                const worker = startWorker({ windows, caches });
                await worker.announce(original);
                await ready(worker, original);
                const paused = Promise.withResolvers();
                const resume = Promise.withResolvers();
                const open = caches.open;
                let intercepted = false;
                caches.open = async name => {
                    const store = await open(name);
                    return { ...store, async put(key, value) {
                        if (key !== '/__chat-app/routing' || intercepted) return store.put(key, value);
                        intercepted = true;
                        if (phase === 'after') await store.put(key, value);
                        paused.resolve();
                        await resume.promise;
                        if (phase === 'before') await store.put(key, value);
                    } };
                };
                const click = take(worker, successor, 2);
                await paused.promise;
                const queued = [];
                if (action === 'manual') queued.push(ready(worker, original, other));
                if (action === 'clear') queued.push(worker.message({ type: 'CLEAR_PRIVATE_CACHES' }, original));
                windows[0] = successor;
                await worker.announce(successor);
                const id = action === 'reload' ? receiver : other;
                queued.push(worker.message({ type: 'crm:chat-push-ready', initial: true, receiver: id }, successor));
                assert.deepEqual(successor.log.messages, []);
                resume.resolve();
                await Promise.all(queued);
                const sent = await Promise.race([click.sent, click.done.then(() => null)]);
                if (action === 'reload') {
                    assert.equal(sent.delivery.receiver, receiver);
                    assert.equal(sent.delivery.order, 1);
                    assert.equal(sent.target.channelId, 2);
                    await worker.message({ type: 'crm:chat-push-opened', ...sent.delivery, channelId: 2 }, successor);
                } else {
                    assert.equal(sent, null);
                    assert.equal(successor.log.focused, 0);
                }
                await click.done;
                assert.equal(successor.log.messages.length, Number(action === 'reload'));
                assert.deepEqual(original.log.messages, []);
                assert.deepEqual(worker.opened, []);
                const saved = await (await cache.match('/__chat-app/routing')).json();
                assert.equal(saved.order, 1);
                assert.deepEqual(saved.windows.find(([client]) => client === 'new'), ['new', id]);
                const cold = startWorker({ windows, caches });
                const fresh = take(cold, successor, 3);
                const next = await Promise.race([fresh.sent, fresh.done.then(() => null)]);
                assert.equal(next.delivery.order, 2);
                assert.equal(next.delivery.receiver, id);
                assert.equal(next.target.channelId, 3);
                await cold.message({ type: 'crm:chat-push-opened', ...next.delivery, channelId: 3 }, successor);
                await fresh.done;
            });
        }
    }

    it('does not post to an obsolete document when focus resolves after a session reload', async () => {
        const windows = [];
        const next = createWindow('next', '/chat?source=chat-app');
        const old = createWindow('old', '/chat?source=chat-app', {
            async focus() {
                windows[0] = next;
                await worker.message({ type: 'crm:chat-push-ready', initial: true, receiver: other }, next);
            }
        });
        windows.push(old);
        const worker = startWorker({ windows });
        await ready(worker, old);
        await worker.tap({ kind: 'chat', channelId: 2 });
        assert.deepEqual(old.log.messages, []);
        assert.deepEqual(next.log.messages, []);
        assert.deepEqual(worker.opened, []);
    });
});
