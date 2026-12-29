'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const api = read('js/api.js');
const availability = api.slice(api.indexOf('const legacyBusinessSurfaceDenials'), api.indexOf('function getCrmBusinessProfileForContext'));
const headers = api.slice(api.indexOf('function getAuthHeaders('), api.indexOf('function getTimelineAuthHeaders('));
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
const response = (status, body) => ({ ok: status === 200, status, json: async () => body });
// AC-20: the badge mirrors the server gate on /api/chat: Park membership mode,
// chat module enabled for the active business, and the /chat page capability.
function harness(mode = 'membership', prepare = () => {}) {
    const dom = new JSDOM('<span id="chatUnreadBadge"></span>', { url: 'https://fixture.local/hr', runScripts: 'outside-only' });
    const w = dom.window;
    let socket;
    w.WebSocket = class {
        static OPEN = 1; static CONNECTING = 0;
        constructor() { this.readyState = 1; socket = this; }
        send() {} close() {}
    };
    w.AppState = { currentUser: { id: 9, role: 'director', accessContext: { status: 'ready' } } };
    w.profile = { membershipMode: mode, activeBusinessId: 'event_genix', accessContext: { status: 'ready' },
        activeProfile: { modules: { source: 'business_registry', enabled: { chat: true } } } };
    w.scope = { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] };
    w.getCrmBusinessOperatingProfile = () => w.profile;
    w.getCrmBusinessScope = () => w.scope;
    w.CrmBusinessContext = { current: () => w.scope.activeContext };
    w.apiAuthAuthorizationFingerprint = user => JSON.stringify(user);
    w.CRM_BUSINESS_SCOPE_SINGLE = 'single'; w.CRM_BUSINESS_DEFAULT_CONTEXT = 'event_genix';
    w.canAccess = () => false; // AC-20: the badge must not depend on an action key.
    w.canAccessPage = page => page === '/chat';
    w.getStoredAuthToken = () => w.localStorage.getItem('pzp_token');
    w.applyCrmBusinessScopeHeaders = value => ({ ...value, 'X-Business-Context': w.scope.activeContext });
    w.localStorage.setItem('pzp_token', 'synthetic-token');
    w.localStorage.setItem('pzp_auth_session_generation', '1');
    const state = { calls: [], transport: async () => response(200, { total: 3 }) };
    w.fetch = async (url, options) => { state.calls.push({ url, options }); return state.transport(); };
    Object.defineProperty(w.navigator, 'serviceWorker', { value: new w.EventTarget(), configurable: true });
    prepare(w);
    w.eval(availability); w.eval(headers); w.eval(read('js/ws.js'));
    w.ParkWS.connect();
    const auth = () => socket.onmessage({ data: JSON.stringify({ type: 'auth:success', payload: { username: 'synthetic' } }) });
    const emit = name => w.dispatchEvent(new w.CustomEvent(name));
    const badge = w.document.getElementById('chatUnreadBadge');
    const receive = message => socket.onmessage({ data: JSON.stringify(message) });
    const drop = () => { socket.readyState = 3; socket.onclose({ code: 1006 }); };
    return { w, state, auth, emit, receive, badge, drop, close: () => { w.ParkWS.disconnect(); w.close(); } };
}

test('compatibility mode or a disabled chat module never sends a forbidden unread request', async () => {
    for (const configure of [h => { h.w.profile.membershipMode = 'compatibility'; },
        h => { h.w.profile.activeProfile.modules.enabled.chat = false; },
        h => { h.w.scope.activeContext = 'maysternya_doli'; }]) {
        const h = harness();
        try {
            configure(h); h.auth(); await settle();
            assert.equal(h.state.calls.length, 0);
            assert.match(h.badge.title, /чат/i);
            assert.equal(h.badge.dataset.loadState, 'unavailable');
        } finally { h.close(); }
    }
});

test('unread waits for profile readiness and uses current scoped headers once ready', async () => {
    const h = harness();
    try {
        h.w.profile.accessContext.status = 'loading'; h.auth(); await settle();
        assert.equal(h.state.calls.length, 0);
        h.w.profile.accessContext.status = 'ready'; h.emit('crmBusinessProfileChanged'); await settle();
        assert.equal(h.state.calls.length, 1);
        assert.equal(h.state.calls[0].options.headers['X-Business-Context'], 'event_genix');
        assert.equal(h.badge.textContent, '3');
        h.emit('crmBusinessProfileChanged'); await settle();
        assert.equal(h.state.calls.length, 1);
    } finally { h.close(); }
});

test('read permission absence and missing availability helper fail closed', async () => {
    for (const configure of [h => { h.w.canAccessPage = () => false; }, h => { delete h.w.canAccessPage; }, h => { delete h.w.getLegacyBusinessSurfaceContextKey; }]) {
        const h = harness();
        try { configure(h); h.auth(); await settle(); assert.equal(h.state.calls.length, 0); }
        finally { h.close(); }
    }
});

test('a late unread response cannot repaint after a business switch', async () => {
    const h = harness();
    try {
        let resolve; h.state.transport = () => new Promise(done => { resolve = done; });
        h.auth();
        h.w.profile.membershipMode = 'compatibility'; h.emit('crmBusinessContextChanged');
        resolve(response(200, { total: 91 })); await settle();
        assert.notEqual(h.badge.textContent, '91');
        assert.equal(h.badge.dataset.loadState, 'unavailable');
    } finally { h.close(); }
});

test('same-business session change discards an older response', async () => {
    const h = harness();
    try {
        let resolve; h.state.transport = () => new Promise(done => { resolve = done; }); h.auth();
        h.w.localStorage.setItem('pzp_auth_session_generation', '2');
        h.state.transport = async () => response(200, { total: 7 });
        h.emit('crmBusinessProfileChanged'); await settle();
        resolve(response(200, { total: 91 })); await settle();
        assert.equal(h.badge.textContent, '7');
    } finally { h.close(); }
});

test('server namespace denial is remembered without repeated forbidden requests', async () => {
    const h = harness();
    try {
        h.state.transport = async () => response(403, { code: 'chat_park_access_required', message: 'Чат недоступний для цього бізнесу' });
        h.auth(); await settle(); h.emit('crmBusinessProfileChanged'); h.auth(); await settle();
        assert.equal(h.state.calls.length, 1);
        assert.equal(h.badge.dataset.loadState, 'unavailable');
        assert.match(h.badge.title, /Чат недоступний/);
    } finally { h.close(); }
});

test('business ABA switch and auth clearing cannot revive a stale counter', async () => {
    const h = harness();
    try {
        let resolve; h.state.transport = () => new Promise(done => { resolve = done; }); h.auth();
        h.w.profile.membershipMode = 'compatibility'; h.emit('crmBusinessContextChanged');
        h.w.profile.membershipMode = 'membership';
        h.state.transport = async () => response(200, { total: 7 });
        h.emit('crmBusinessContextChanged'); await settle();
        resolve(response(200, { total: 91 })); await settle();
        assert.equal(h.badge.textContent, '7');
        h.w.localStorage.removeItem('pzp_token'); h.emit('crm:auth-cleared');
        assert.notEqual(h.badge.textContent, '7');
        assert.equal(h.badge.dataset.loadState, 'unavailable');
    } finally { h.close(); }
});

test('a message during the initial count fetch refreshes the count instead of incrementing an unknown value', async () => {
    const h = harness();
    try {
        let resolve; h.state.transport = () => new Promise(done => { resolve = done; }); h.auth();
        h.state.transport = async () => response(200, { total: 4 });
        h.receive({ type: 'chat:message', payload: {} }); await settle();
        resolve(response(200, { total: 3 })); await settle();
        assert.equal(h.state.calls.length, 2);
        assert.equal(h.badge.dataset.loadState, 'ready');
        assert.equal(h.badge.textContent, '4');
    } finally { h.close(); }
});

test('HTTP and malformed unread failures are explicit, while successful zero stays empty', async () => {
    for (const result of [response(500, {}), response(200, { error: 'not a count' }), response(200, { total: -1 })]) {
        const h = harness();
        try {
            h.state.transport = async () => result; h.auth(); await settle();
            assert.equal(h.badge.dataset.loadState, 'unavailable');
            assert.match(h.badge.title, /Не вдалося/);
        } finally { h.close(); }
    }
    const h = harness();
    try {
        h.state.transport = async () => response(200, { total: 0 }); h.auth(); await settle();
        assert.equal(h.badge.dataset.loadState, 'ready'); assert.equal(h.badge.style.display, 'none');
    } finally { h.close(); }
});

test('a private read refreshes the badge and closes only older, confirmed-read chat pushes', async () => {
    const h = harness();
    try {
        const closed = [];
        const notice = (tag, id, timestamp = 1) => ({
            tag, data: { kind: 'chat', channelId: id }, timestamp, close: () => closed.push(tag)
        });
        const notices = [notice('chat-2', 2), notice('mention-2', 2), notice('chat-3', 3),
            notice('chat-4', 4), notice('push-test', 2), notice('chat-2', 2, Date.now() + 60000)];
        Object.defineProperty(h.w.navigator, 'serviceWorker', { value: {
            getRegistration: async () => ({ getNotifications: async () => notices })
        } });
        h.auth();
        await settle();
        h.state.transport = async () => response(200, { total: 1, channels: { 2: 0, 3: 1 } });
        h.receive({ type: 'chat:read', payload: { userId: 9, channelId: 2, seq: 7 } });
        await new Promise(resolve => setTimeout(resolve, 800));
        await settle();
        assert.equal(h.badge.textContent, '1');
        assert.deepEqual(closed, ['chat-2', 'mention-2']);
        h.state.transport = async () => response(200, { total: 0, channels: {} });
        h.receive({ type: 'chat:channel-archived', payload: { channelId: 3 } });
        await new Promise(resolve => setTimeout(resolve, 800));
        await settle();
        assert.equal(h.badge.textContent, '');
    } finally { h.close(); }
});

test('a suspended visible tab leaves sound to push until audio is ready', async () => {
    const h = harness();
    try {
        const answers = [];
        const ask = () => {
            const event = new h.w.Event('message');
            event.data = { type: 'crm:chat-sound-ready' };
            event.ports = [{ postMessage: value => answers.push(value) }];
            h.w.navigator.serviceWorker.dispatchEvent(event);
        };
        Object.defineProperty(h.w.document, 'visibilityState', { value: 'visible', configurable: true });
        h.auth();
        await settle();
        h.w.SoundEngine = { ctx: { state: 'suspended' }, prefs: { enabled: true }, incomingMessage() {} };
        ask();
        h.w.SoundEngine.ctx.state = 'running';
        ask();
        h.w.SoundEngine.ctx.state = 'suspended';
        h.w.SoundEngine.prefs.dnd = true;
        ask();
        Object.defineProperty(h.w.document, 'visibilityState', { value: 'hidden' });
        ask();
        assert.deepEqual(answers, [false, true, true, false]);
    } finally { h.close(); }
});

// A hand-driven clock: the message about a lost connection waits for half a minute.
function connectionHarness() {
    const clock = { now: 0, next: 1, timers: new Map(), online: true };
    clock.advance = ms => {
        const end = clock.now + ms;
        for (;;) {
            const due = [...clock.timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            clock.timers.delete(due[0]);
            clock.now = due[1].at;
            due[1].run();
        }
        clock.now = end;
    };
    const h = harness('membership', w => {
        w.requestAnimationFrame = () => 0;
        w.eval(read('js/ui.js'));
        w.setTimeout = (run, delay = 0) => { clock.timers.set(clock.next, { run, at: clock.now + delay }); return clock.next++; };
        w.clearTimeout = id => clock.timers.delete(id);
        Object.defineProperty(w.navigator, 'onLine', { get: () => clock.online, configurable: true });
        const Socket = w.WebSocket;
        w.sockets = 0;
        w.WebSocket = class extends Socket { constructor(...args) { super(...args); w.sockets += 1; this.readyState = clock.refuse ? 3 : 1; if (clock.refuse) w.setTimeout(() => this.onclose({ code: 1006 }), 1); } };
    });
    return { h, clock, bar: () => h.w.document.getElementById('crmConnectionLost') };
}

test('a lost network is shown at once with a retry button and goes away by itself', async () => {
    const { h, clock, bar } = connectionHarness();
    try {
        h.auth(); await settle();
        assert.equal(bar(), null);
        clock.online = false;
        h.emit('offline');
        assert.match(bar().textContent, /Ви офлайн/);
        assert.match(bar().textContent, /не збережуться/);
        const retry = bar().querySelector('[data-crm-ui-retry]');
        retry.click();
        assert.equal(retry.getAttribute('aria-disabled'), 'true', 'a second press waits for the first one');
        clock.advance(3000);
        assert.equal(retry.getAttribute('aria-disabled'), null);
        assert.ok(bar(), 'an unsuccessful retry keeps the message');
        clock.online = true;
        h.emit('online');
        clock.advance(2000);
        h.auth(); await settle();
        assert.equal(bar(), null);
        assert.equal(h.w.document.querySelectorAll('.crm-connection-lost').length, 0);
    } finally { h.close(); }
});

test('a silent server is reported only after half a minute and one more failed try', async () => {
    const { h, clock, bar } = connectionHarness();
    try {
        h.auth(); await settle();
        clock.refuse = true;
        h.drop();
        clock.advance(29000);
        assert.equal(bar(), null, 'short breaks stay silent');
        const tries = h.w.sockets;
        clock.advance(1500);
        assert.ok(h.w.sockets > tries, 'one more try goes first');
        assert.equal(bar(), null);
        clock.advance(6000);
        assert.match(bar().textContent, /Немає зв’язку з сервером/);
        clock.refuse = false;
        bar().querySelector('[data-crm-ui-retry]').click();
        h.auth(); await settle();
        assert.equal(bar(), null);
    } finally { h.close(); }
});

test('a server that answers the last try never shows the message', async () => {
    const { h, clock, bar } = connectionHarness();
    try {
        h.auth(); await settle();
        clock.refuse = true;
        h.drop();
        clock.advance(29900);
        clock.refuse = false;
        clock.advance(200);
        h.auth(); await settle();
        clock.advance(20000);
        assert.equal(bar(), null);
    } finally { h.close(); }
});

test('automatic messages of shared chats leave the badge alone, a personal chat counts everything', async () => {
    const h = harness();
    try {
        h.state.transport = async () => response(200, { total: 3, channels: { 1: 2, 2: 1 }, dmChannelIds: [2], mutedChannelIds: [] });
        h.auth(); await settle();
        const told = [];
        h.w.showNotification = text => told.push(text);
        const message = (id, channelId, extra) => ({ id, channelId, userId: 4, username: 'system', content: 'Synthetic', ...extra });
        h.receive({ type: 'chat:message', payload: { channelId: 1, message: message(1, 1, { automatic: true }) } });
        h.receive({ type: 'chat:message', payload: message(2, 1, { automatic: true }) });
        assert.deepEqual([h.badge.textContent, told.length], ['3', 0]);
        h.receive({ type: 'chat:message', payload: { channelId: 2, message: message(3, 2, { automatic: true }) } });
        h.receive({ type: 'chat:message', payload: { channelId: 1, message: message(4, 1, {}) } });
        assert.deepEqual([h.badge.textContent, told.length], ['5', 2]);
    } finally { h.close(); }
});
