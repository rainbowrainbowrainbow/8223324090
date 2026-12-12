'use strict';

// js/presence-beacon.js: at most one ping per 60 s, only while visible, only after real interactions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'js', 'presence-beacon.js'), 'utf8');

function createHarness({ visible = true, token = 'token-1', webdriver = false } = {}) {
    let now = Date.parse('2026-12-12T10:00:00Z');
    const handlers = {};
    const timers = [];
    const pings = [];
    const document = {
        visibilityState: visible ? 'visible' : 'hidden',
        addEventListener(type, handler) { (handlers[type] = handlers[type] || []).push(handler); }
    };
    const window = {
        document,
        navigator: { webdriver },
        fetch: (url, options) => { pings.push({ url, options, at: now }); return Promise.resolve({ status: 200 }); },
        getStoredAuthToken: () => token,
        setTimeout: (fn, ms) => { const timer = { fn, at: now + ms, done: false }; timers.push(timer); return timer; },
        clearTimeout: timer => { if (timer) timer.done = true; }
    };
    const context = vm.createContext({ window, Date: { now: () => now }, Promise, Math, JSON });
    vm.runInContext(SOURCE, context);
    const flush = () => new Promise(resolve => setImmediate(resolve));
    return {
        window,
        pings,
        fire: type => (handlers[type] || []).forEach(handler => handler({ type })),
        advance: async ms => {
            now += ms;
            for (const timer of timers) {
                if (!timer.done && timer.at <= now) { timer.done = true; timer.fn(); }
            }
            await flush();
        },
        setVisible: value => { document.visibilityState = value ? 'visible' : 'hidden'; },
        flush
    };
}

test('page open pings once, then interactions inside 60 s are coalesced into one trailing ping', async () => {
    const h = createHarness();
    h.window.CrmPresenceBeacon.init();
    await h.flush();
    assert.equal(h.pings.length, 1, 'opening the page is an interaction');
    assert.equal(h.pings[0].url, '/api/presence/ping');
    assert.equal(h.pings[0].options.method, 'POST');
    assert.equal(h.pings[0].options.headers.Authorization, 'Bearer token-1');

    await h.advance(10 * 1000);
    h.fire('pointerdown');
    h.fire('keydown');
    await h.flush();
    assert.equal(h.pings.length, 1, 'no second ping inside the minute');

    await h.advance(50 * 1000);
    assert.equal(h.pings.length, 2, 'one trailing ping when the minute ends');
    assert.equal(h.pings[1].at - h.pings[0].at, 60 * 1000);
});

test('no interaction means no ping: nothing polls in the background', async () => {
    const h = createHarness();
    h.window.CrmPresenceBeacon.init();
    await h.flush();
    await h.advance(10 * 60 * 1000);
    assert.equal(h.pings.length, 1);
});

test('hidden tabs never ping; becoming visible counts as an interaction', async () => {
    const h = createHarness({ visible: false });
    h.window.CrmPresenceBeacon.init();
    h.fire('pointerdown');
    await h.flush();
    assert.equal(h.pings.length, 0);
    h.setVisible(true);
    h.fire('visibilitychange');
    await h.flush();
    assert.equal(h.pings.length, 1);
});

test('a pending trailing ping is dropped when the tab is hidden', async () => {
    const h = createHarness();
    h.window.CrmPresenceBeacon.init();
    await h.flush();
    await h.advance(5 * 1000);
    h.fire('pointerdown');
    h.setVisible(false);
    h.fire('visibilitychange');
    await h.advance(60 * 1000);
    assert.equal(h.pings.length, 1);
});

test('automated browsers (navigator.webdriver) are never online and send no pings', async () => {
    const h = createHarness({ webdriver: true });
    h.window.CrmPresenceBeacon.init();
    h.fire('pointerdown');
    h.fire('keydown');
    await h.advance(2 * 60 * 1000);
    assert.equal(h.pings.length, 0);
});

test('no token, no ping; init is idempotent', async () => {
    const h = createHarness({ token: '' });
    h.window.CrmPresenceBeacon.init();
    h.window.CrmPresenceBeacon.init();
    h.fire('keydown');
    await h.flush();
    assert.equal(h.pings.length, 0);
});
