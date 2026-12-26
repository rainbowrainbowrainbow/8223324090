'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const session = { state: 'confirmed', eventDate: '2026-12-28', expiresAt: '2027-01-03T13:00:00Z' };
const moved = { ...session, eventDate: '2026-12-29' };

async function guestPage(t, initial = session) {
    const dom = new JSDOM(read('guest-chat.html'), {
        url: 'https://example.test/guest-chat#chat=42', runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    const { document } = window;
    const streams = [], calls = [], answers = [initial], timers = new Map();
    let next = 0;
    window.setInterval = (fn, delay) => {
        timers.set(++next, { fn, delay });
        return next;
    };
    window.clearInterval = id => timers.delete(id);
    window.EventSource = class extends window.EventTarget {
        constructor(url) {
            super();
            streams.push(this);
            this.url = url;
        }
        close() { this.closed = true; }
        emit(name, data = {}) { this.dispatchEvent(new window.MessageEvent(name, { data: JSON.stringify(data) })); }
    };
    window.fetch = async (url, options) => {
        calls.push({ url, ...options });
        const body = url.endsWith('/me') ? await answers.shift()
            : { messages: [{ id: 1, name: 'QA', text: 'Hi', at: '2026-12-26T14:00:00Z' }] };
        return { ok: !body.status, status: body.status || 200, json: async () => body };
    };
    t.after(() => window.close());
    vm.runInContext(read('js/guest-chat.js'), dom.getInternalVMContext());
    await tick();
    const $ = id => document.getElementById(id);
    const poll = async () => {
        assert.equal(timers.size, 1);
        const timer = [...timers.values()][0];
        assert.ok(timer.delay >= 10000 && timer.delay <= 30000);
        timer.fn();
        await tick();
    };
    const visibility = async hidden => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new window.Event('visibilitychange'));
        await tick();
    };
    return { $, streams, calls, answers, timers, poll, visibility };
}

test('TL-RARE-02: an open guest chat follows a moved event without changing expiry, draft or stream', async t => {
    const { $, streams, calls, answers, poll } = await guestPage(t);
    streams[0].emit('ready');
    await tick();
    const initial = $('guestSub').textContent;
    assert.match(initial, /^28 грудня · доступ до /);
    const message = $('guestMessages').firstElementChild;
    assert.ok(message);
    $('guestText').value = 'Чернетка';
    answers.push(moved);
    await poll();
    assert.equal($('guestSub').textContent, initial.replace('28 грудня', '29 грудня'));
    assert.equal($('guestText').value, 'Чернетка');
    assert.equal($('guestMessages').firstElementChild, message);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].closed, undefined);
    assert.deepEqual(calls.map(x => x.url), ['/api/guest-chat/42/me', '/api/guest-chat/42/messages?after=0', '/api/guest-chat/42/me']);
    assert.ok(calls.every(x => x.method === 'GET' && x.cache === 'no-store' && x.credentials === 'same-origin'));
});

test('hidden tabs do not poll, resuming checks immediately and transient failures do not erase a conversation', async t => {
    const { $, calls, answers, poll, visibility } = await guestPage(t);
    await visibility(true);
    await poll();
    assert.equal(calls.length, 1);
    answers.push({ status: 503 }, moved);
    await visibility(false);
    assert.equal(calls.length, 2);
    assert.match($('guestSub').textContent, /^28 грудня/);
    assert.equal($('guestChat').hidden, false);
    await poll();
    assert.match($('guestSub').textContent, /^29 грудня/);
});

test('access denial clears the guest view and stops checks, pending guests never poll', async t => {
    const pending = await guestPage(t, { state: 'pending' });
    await pending.visibility(false);
    assert.equal(pending.timers.size, 0);
    assert.equal(pending.calls.length, 1);
    const { $, streams, calls, answers, timers, poll, visibility } = await guestPage(t);
    streams[0].emit('ready');
    await tick();
    answers.push({ status: 401 });
    await poll();
    assert.equal(timers.size, 0);
    assert.equal(streams[0].closed, true);
    assert.equal($('guestClosed').hidden, false);
    assert.equal($('guestMessages').children.length, 0);
    assert.equal($('guestSub').textContent, '');
    await visibility(false);
    assert.equal(calls.length, 3);
});

test('a late response cannot restore an ended chat and repeated ticks never overlap', async t => {
    const { $, streams, calls, answers, timers, poll, visibility } = await guestPage(t);
    const delayed = Promise.withResolvers();
    answers.push(delayed.promise);
    await poll();
    await poll();
    await visibility(false);
    assert.equal(calls.length, 2);
    streams[0].emit('end', { reason: 'ended' });
    delayed.resolve(moved);
    await tick();
    assert.equal(timers.size, 0);
    assert.equal($('guestSub').textContent, '');
    assert.equal($('guestChat').hidden, true);
});
