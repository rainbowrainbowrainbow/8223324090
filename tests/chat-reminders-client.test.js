'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const HOUR = 3600000;

function loadChat(t, answer) {
    const dom = new JSDOM('<!doctype html><html><body><div id="mainApp"><div class="chat-header"></div><div id="chatMessages"></div></div></body></html>', {
        url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    t.after(() => window.close());
    const calls = [];
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {} };
    window.Audio = function AudioStub() { return { load() {}, play: async () => {}, pause() {} }; };
    window.fetch = async (url, options = {}) => {
        const call = `${options.method || 'GET'} ${String(url).replace(/^https:\/\/[^/]+/, '')}`;
        calls.push({ call, body: options.body && JSON.parse(options.body) });
        return new Response(JSON.stringify(answer(call)), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    window.setTimeout = () => 0;
    window.setInterval = () => 0;
    window.requestAnimationFrame = () => 0;
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    window.matchMedia = (media) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} });
    for (const file of ['js/ui.js', 'js/chat-page.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), dom.getInternalVMContext(), { filename: file });
    }
    return { window, calls, reminders: window.__chatRenderSafetyHooks.reminders, bar: () => window.document.getElementById('chatRemindersBar') };
}

const reminder = (taskId, hours, extra) => ({
    taskId, messageId: 500 + taskId, seq: taskId, remindAt: new Date(Date.now() + hours * HOUR).toISOString(), available: true, text: `note ${taskId}`, ...extra
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('«За тиждень» is asked from the server, not counted as 168 hours in the browser', async (t) => {
    const { calls, reminders } = loadChat(t, (call) => (call.startsWith('POST')
        ? { success: true, taskId: 1, remindAt: '2026-12-25T10:00:00.000Z' } : []));
    await reminders.openChannel({ id: 10 });
    await reminders.remind(500, 'week');
    assert.deepEqual(calls.find((item) => item.call === 'POST /api/chat/messages/500/remind').body, { when: 'week' });
    await settle();
    assert.equal(calls.filter((item) => item.call === 'GET /api/chat/channels/10/reminders').length, 2, 'the bar is read again');
});

test('an open channel shows its reminders, and message text is never treated as HTML', async (t) => {
    const { bar, reminders } = loadChat(t, () => [reminder(1, 2, { text: '<img src=x onerror=alert(1)>' }), reminder(2, 5, { available: false, text: '' })]);
    await reminders.openChannel({ id: 10 });
    assert.match(bar().querySelector('summary').textContent, /Нагадування: 2 · найближче/);
    assert.equal(bar().open, false);
    assert.equal(bar().querySelector('img'), null);
    const rows = [...bar().querySelectorAll('.chat-reminder-jump')];
    assert.match(rows[0].textContent, /<img src=x onerror=alert\(1\)>/);
    assert.match(rows[1].textContent, /Повідомлення видалено/);
    assert.equal(rows[1].disabled, true);
});

test('a reminder whose time has come opens the bar once, and «Готово» closes its task', async (t) => {
    let open = [reminder(7, -1), reminder(8, 3)];
    const { window, bar, calls, reminders } = loadChat(t, (call) => {
        if (call === 'POST /api/tasks/7/complete') { open = []; return { success: true }; }
        return open;
    });
    await reminders.openChannel({ id: 10 });
    assert.equal(bar().open, true);
    assert.match(bar().querySelector('summary').textContent, /час настав/);
    bar().open = false;
    await reminders.openChannel({ id: 10 });
    assert.equal(bar().open, false, 'a bar the person closed stays closed');
    bar().querySelector('.chat-reminder-done[data-task-id="7"]').dispatchEvent(new window.Event('click', { bubbles: true }));
    for (let i = 0; i < 20 && bar(); i += 1) await settle();
    assert.ok(calls.some((item) => item.call === 'POST /api/tasks/7/complete'));
    assert.equal(bar(), null, 'no bar without reminders');
});
