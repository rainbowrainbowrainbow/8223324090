'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { describe, it } = require('node:test');

const ROOT = path.join(__dirname, '..');
const pushClient = require('../js/push-client.js');
const installHint = require('../js/install-hint.js');

function loadServiceWorker({ clients = [], failWrite = false } = {}) {
    // Worker startup reads and reserves the click in the existing window cache.
    const stores = new Map();
    const caches = {
        async open(name) {
            if (!stores.has(name)) stores.set(name, new Map());
            const store = stores.get(name);
            return {
                match: async key => store.get(key)?.clone(),
                put: async (key, response) => {
                    if (failWrite) throw new Error('Cache write unavailable');
                    store.set(key, response.clone());
                },
                delete: async key => store.delete(key)
            };
        },
        keys: async () => [...stores.keys()],
        match: async () => null,
        delete: async name => stores.delete(name)
    };
    const listeners = {};
    const shown = [];
    const opened = [];
    const context = {
        console,
        URL,
        URLSearchParams,
        MessageChannel,
        setTimeout,
        clearTimeout,
        Promise,
        Response,
        caches,
        indexedDB: { deleteDatabase: () => ({}) },
        fetch: async () => ({ ok: true }),
        self: {
            location: { origin: 'https://crm.test' },
            addEventListener(type, handler) { listeners[type] = handler; },
            skipWaiting() {},
            registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
            clients: {
                claim: async () => {},
                matchAll: async () => clients,
                openWindow: async (url) => { opened.push(url); }
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(`${fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')}
        self.__push = { pushNotificationContent, pushClickTarget };`, context, { filename: 'sw.js' });
    return { api: context.self.__push, listeners, shown, opened };
}

async function fire(listener, event) {
    let pending = null;
    listener({ ...event, waitUntil(p) { pending = p; } });
    await pending;
}

describe('service worker push', () => {
    for (const ready of [true, false]) {
        it('keeps chat push visible with a foreground client, sound ready = ' + ready, async () => {
            const { listeners, shown } = loadServiceWorker({ clients: [{
                visibilityState: 'visible',
                postMessage(message, [port]) {
                    if (message.type === 'crm:chat-sound-ready') port.postMessage(ready);
                    port.close();
                }
            }] });
            await fire(listeners.push, { data: { json: () => ({ v: 1, kind: 'chat', channelId: 4 }) } });
            assert.equal(shown.length, 1);
            assert.equal(Boolean(shown[0].options.silent), ready);
            assert.equal('vibrate' in shown[0].options, !ready);
        });
    }

    it('shows no body for a legacy payload that carries message text', async () => {
        const { listeners, shown } = loadServiceWorker();
        await fire(listeners.push, {
            data: { json: () => ({ title: 'Олена', body: 'секретний текст', channelId: 4 }) }
        });
        assert.equal(shown[0].title, 'Нове повідомлення');
        assert.equal(shown[0].options.body, '');
        assert.equal(shown[0].options.tag, 'chat-4');
        assert.equal(shown[0].options.renotify, true);
        assert.ok(!JSON.stringify(shown[0]).includes('секретний'));
    });

    it('shows the who/where line of a versioned payload', async () => {
        const { listeners, shown } = loadServiceWorker();
        await fire(listeners.push, {
            data: { json: () => ({ v: 1, kind: 'chat', title: 'Олена в Адміни', body: 'Нове повідомлення', channelId: 4 }) }
        });
        assert.equal(shown[0].title, 'Олена в Адміни');
        assert.equal(shown[0].options.body, 'Нове повідомлення');
        assert.deepEqual({ ...shown[0].options.data }, { kind: 'chat', channelId: 4, taskId: null });
    });

    it('shows the sender photo only from our own uploads', () => {
        const { api } = loadServiceWorker();
        const icon = (value, v = 1) => api.pushNotificationContent({ v, kind: 'chat', title: 'Олена', channelId: 4, icon: value }).options.icon;
        assert.equal(icon('/uploads/profile-avatars/olena-1.jpg'), '/uploads/profile-avatars/olena-1.jpg');
        const fallback = icon(undefined);
        assert.match(fallback, /favicon/);
        for (const bad of ['https://evil.test/a.png', '//evil.test/a.png', '/uploads/profile-avatars/../chat/a.png', { a: 1 }]) {
            assert.equal(icon(bad), fallback);
        }
        assert.equal(icon('/uploads/profile-avatars/olena-1.jpg', null), fallback, 'a payload without a version is not trusted');
    });

    it('keeps a mention apart from the ordinary notice of the same chat', async () => {
        const { listeners, shown } = loadServiceWorker();
        await fire(listeners.push, {
            data: { json: () => ({ v: 1, kind: 'chat', title: 'Тебе згадали в Кухня', body: 'Олена', channelId: 4, mention: true }) }
        });
        assert.equal(shown[0].options.tag, 'mention-4');
        assert.deepEqual({ ...shown[0].options.data }, { kind: 'chat', channelId: 4, taskId: null });
    });

    it('keeps a test notification apart from chat ones and opens the chat on tap', async () => {
        const { api, listeners, shown } = loadServiceWorker();
        await fire(listeners.push, {
            data: { json: () => ({ v: 1, kind: 'test', title: 'Перевірка сповіщень', body: 'ok', tag: 'push-test' }) }
        });
        assert.equal(shown[0].title, 'Перевірка сповіщень');
        assert.equal(shown[0].options.tag, 'push-test');
        assert.equal(api.pushClickTarget(shown[0].options.data).url, '/chat.html');
    });

    it('rebuilds the tap target from ids, never from a payload url', () => {
        const { api } = loadServiceWorker();
        const chat = api.pushClickTarget({ kind: 'chat', channelId: 12, url: 'https://evil.test' });
        assert.equal(chat.url, '/chat.html?channelId=12');
        const task = api.pushClickTarget({ kind: 'task', taskId: 8, businessContext: 'park' });
        assert.equal(task.url, '/profile?tab=myday&pushTask=8&businessContext=park');
        assert.equal(api.pushClickTarget({ kind: 'chat', channelId: '1 OR 1=1' }).url, '/chat.html');
    });

    it('opens the conversation in a new window when no app window is open', async () => {
        const { listeners, opened } = loadServiceWorker();
        await fire(listeners.notificationclick, {
            notification: { close() {}, data: { kind: 'chat', channelId: 3 } }
        });
        assert.deepEqual(opened, ['/chat.html?channelId=3']);
    });

    it('does not deliver an unbound tap when the browser rejects the reservation', async () => {
        const messages = [];
        const clients = [{
            id: 'tab', url: 'https://crm.test/chat.html',
            postMessage: message => messages.push(message), focus: async () => {}
        }];
        const { listeners, opened } = loadServiceWorker({ clients, failWrite: true });
        await fire(listeners.notificationclick, {
            notification: { close() {}, data: { kind: 'chat', channelId: 3 } }
        });
        assert.deepEqual(messages, []);
        assert.deepEqual(opened, []);
    });

    it('hands the tap to an open chat page instead of reloading it', async () => {
        const messages = [];
        let focused = 0;
        const chatWindow = {
            url: 'https://crm.test/chat.html?channelId=1',
            postMessage: (m) => messages.push(m),
            focus: async () => { focused += 1; }
        };
        const { listeners, opened } = loadServiceWorker({ clients: [chatWindow] });
        await fire(listeners.notificationclick, {
            notification: { close() {}, data: { kind: 'chat', channelId: 3 } }
        });
        assert.equal(opened.length, 0);
        assert.equal(focused, 1);
        assert.equal(messages[0].type, 'crm:push-open');
        assert.equal(messages[0].target.channelId, 3);
    });

    // Until 0.86.13 this asserted the opposite: the tap navigated any CRM page to the task, and the
    // user lost what they were doing there. See tests/chat-app-notifications.test.js for the routing.
    it('opens a task in its own window and leaves another app page alone', async () => {
        const navigated = [];
        const leadsWindow = {
            url: 'https://crm.test/leads.html',
            navigate: async (url) => { navigated.push(url); return { focus: async () => {} }; },
            focus: async () => {}
        };
        const { listeners, opened } = loadServiceWorker({ clients: [leadsWindow] });
        await fire(listeners.notificationclick, {
            notification: { close() {}, data: { kind: 'task', taskId: 21 } }
        });
        assert.deepEqual(navigated, []);
        assert.deepEqual(opened, ['/profile?tab=myday&pushTask=21']);
    });
});

describe('push client helpers', () => {
    it('treats done, archived and cancelled tasks as closed', () => {
        assert.equal(pushClient.isTaskClosed({ status: 'done' }), true);
        assert.equal(pushClient.isTaskClosed({ status: 'archived' }), true);
        assert.equal(pushClient.isTaskClosed({ status: 'cancelled' }), true);
        assert.equal(pushClient.isTaskClosed({ status: 'in_progress' }), false);
        assert.equal(pushClient.isTaskClosed(null), false);
    });

    it('builds the task url when TaskLinks is not loaded', () => {
        assert.equal(pushClient.taskOpenUrl(14, 'park'), '/profile?tab=myday&open=14&businessContext=park');
    });

    it('offers the push banner only on chat/profile while permission is undecided', () => {
        const base = { supported: true, permission: 'default', dismissedAt: null, now: 1e12, pagePath: '/chat.html', signedIn: true };
        assert.equal(pushClient.shouldOfferPushBanner(base), true);
        assert.equal(pushClient.shouldOfferPushBanner({ ...base, pagePath: '/profile' }), true);
        assert.equal(pushClient.shouldOfferPushBanner({ ...base, pagePath: '/leads.html' }), false);
        assert.equal(pushClient.shouldOfferPushBanner({ ...base, permission: 'granted' }), false);
        assert.equal(pushClient.shouldOfferPushBanner({ ...base, permission: 'denied' }), false);
        assert.equal(pushClient.shouldOfferPushBanner({ ...base, dismissedAt: 1e12 - 1000 }), false);
        assert.equal(pushClient.shouldOfferPushBanner({ ...base, signedIn: false }), false);
    });

    it('never asks for permission on its own: chat page has no automatic request', () => {
        const chatPage = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');
        assert.ok(!/Notification\.requestPermission/.test(chatPage));
        const client = fs.readFileSync(path.join(ROOT, 'js/push-client.js'), 'utf8');
        const requestCalls = client.match(/Notification\.requestPermission\(/g) || [];
        assert.equal(requestCalls.length, 1);
        assert.match(client, /if \(!fromUserAction\) return false;\s*const permission = await Notification\.requestPermission\(\)/);
    });
});

describe('logout unsubscribe', () => {
    function fakeStorage(entries) {
        const map = new Map(Object.entries(entries));
        return { removeItem: (k) => map.delete(k), has: (k) => map.has(k) };
    }

    it('tells the server and drops the browser subscription with headers captured before storage clears', async () => {
        const calls = [];
        let token = 'Bearer test-token';
        let unsubscribed = 0;
        const storage = fakeStorage({ [pushClient.VAPID_STORAGE_KEY]: 'k', [pushClient.USER_STORAGE_KEY]: '5' });
        const handler = pushClient.createLogoutUnsubscriber({
            getHeaders: () => ({ Authorization: token }),
            getSubscription: async () => ({ endpoint: 'https://push.test/abc', unsubscribe: async () => { unsubscribed += 1; } }),
            fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true }; },
            storage
        });
        const pending = handler();
        token = null; // auth storage is cleared synchronously after the event
        const result = await pending;
        assert.equal(result.unsubscribed, true);
        assert.equal(unsubscribed, 1);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, '/api/chat/push/unsubscribe');
        assert.equal(calls[0].init.method, 'DELETE');
        assert.equal(calls[0].init.keepalive, true);
        assert.equal(calls[0].init.headers.Authorization, 'Bearer test-token');
        assert.deepEqual(JSON.parse(calls[0].init.body), { endpoint: 'https://push.test/abc' });
        assert.equal(storage.has(pushClient.USER_STORAGE_KEY), false);
    });

    it('still drops the browser subscription when the server call fails', async () => {
        let unsubscribed = 0;
        const handler = pushClient.createLogoutUnsubscriber({
            getHeaders: () => ({ Authorization: 'Bearer t' }),
            getSubscription: async () => ({ endpoint: 'https://push.test/x', unsubscribe: async () => { unsubscribed += 1; } }),
            fetchImpl: async () => { throw new Error('offline'); },
            storage: null
        });
        await handler();
        assert.equal(unsubscribed, 1);
    });

    it('does nothing when the device has no subscription', async () => {
        const calls = [];
        const handler = pushClient.createLogoutUnsubscriber({
            getHeaders: () => ({ Authorization: 'Bearer t' }),
            getSubscription: async () => null,
            fetchImpl: async (...args) => { calls.push(args); },
            storage: null
        });
        assert.deepEqual(await handler(), { unsubscribed: false });
        assert.equal(calls.length, 0);
    });
});

describe('install hint', () => {
    const base = { userAgent: '', platform: '', maxTouchPoints: 0, standalone: false, hasInstallPrompt: false, dismissedAt: null, now: 1e12 };
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Version/17.2 Mobile/15E148 Safari/604.1';

    it('shows the Share steps on iPhone and iPad', () => {
        assert.equal(installHint.installHintKind({ ...base, userAgent: iphone }), 'ios');
        assert.equal(installHint.installHintKind({ ...base, userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), 'ios');
    });

    it('shows the Android hint only after the browser offers install', () => {
        const android = 'Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile';
        assert.equal(installHint.installHintKind({ ...base, userAgent: android }), null);
        assert.equal(installHint.installHintKind({ ...base, userAgent: android, hasInstallPrompt: true }), 'android');
    });

    it('stays hidden inside the installed app and after dismissal', () => {
        assert.equal(installHint.installHintKind({ ...base, userAgent: iphone, standalone: true }), null);
        assert.equal(installHint.installHintKind({ ...base, userAgent: iphone, dismissedAt: 1e12 - 1000 }), null);
    });
});

describe('manifest', () => {
    it('has a stable id, start url and scope', () => {
        const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
        assert.equal(manifest.id, '/');
        assert.equal(manifest.start_url, '/?source=crm-app');
        assert.equal(manifest.scope, '/');
    });
});
