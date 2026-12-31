'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const digestService = require('../services/parkTaskDigest');

const today = '2026-12-26';
const task = { id: 9, title: '<Відкрити> & зал', priority: 'normal', assigned_to: '<Арт & Анна>',
    business_context: 'event_genix', visibility: 'team', task_mode: 'work', category: 'admin', status: 'todo' };
const hidden = [
    { visibility: 'private' }, { visibility: 'me_only' }, { visibility: null },
    { task_mode: 'personal' }, { task_mode: 'private' }, { task_mode: 'system' }, { task_mode: null },
    { category: ' Personal ' }, { category: 'me_only' }, { business_context: 'dar' }, { business_context: null }
].map(change => ({ ...task, ...change, title: 'hidden' }));

function taskPool(rows) {
    return { query: async (sql, params) => {
        if (sql.includes('FROM bookings')) return { rows: [] };
        assert.deepEqual(Array.from(params), [today, 'event_genix']);
        assert.match(sql, /date = \$1 AND business_context = \$2/);
        assert.match(sql, /visibility = 'team' AND task_mode = 'work'/);
        assert.match(sql, /status IN \('todo', 'in_progress', 'overdue'\)/);
        assert.match(sql, /workflow_state IN \('inbox', 'todo', 'in_progress', 'waiting', 'scheduled'\)/);
        assert.match(sql, /archived_at IS NULL AND completed_at IS NULL/);
        return { rows };
    } };
}

// Load only the target handlers, with no application boot, sockets or Telegram client.
function block(file, start, end) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return text.slice(from, to);
}
const endpoint = block('server.js', "app.get('/api/shifts/daily-digest'", '// --- Static pages');
const auto = block('services/scheduler.js', 'async function checkWorkDayTriggers()', '// v11.1: Auto-update user streaks');
const ui = block('js/center-page.js', 'async function sendReportToTelegram()', '// RENDER: OPERATIONS CENTER');

async function manual({ rows = [task, ...hidden], bookings = { success: true, count: 4 },
    chat = 'group', taskResult = { ok: true } } = {}) {
    const sent = [];
    const deps = {
        './services/booking': { getKyivDateStr: () => today },
        './services/scheduler': { buildAndSendDigest: async () => bookings },
        './services/parkTaskDigest': digestService,
        './services/telegramWork': require('../services/telegramWork'),
        './services/telegram': {
            getConfiguredChatId: async () => chat,
            sendTelegramMessage: async (id, text) => {
                sent.push({ id, text });
                if (taskResult instanceof Error) throw taskResult;
                return taskResult;
            }
        }
    };
    let route, status, body;
    vm.runInNewContext(endpoint, {
        app: { get: (_, ...handlers) => { route = handlers.at(-1); } },
        requirePageCapability: page => page, requireParkRecords: () => 'park',
        require: name => deps[name], pool: taskPool(rows), log: { error: (_, err) => { throw err; } }
    });
    await route({}, { status(code) { status = code; return this; }, json(data) { body = data; } });
    const notices = [];
    const browser = vm.createContext({
        API_BASE: '/api', getAuthHeaders: () => ({}),
        fetch: async () => ({ ok: status < 300, json: async () => body }),
        showNotification: (text, type) => notices.push({ text, type })
    });
    vm.runInContext(ui, browser);
    await browser.sendReportToTelegram();
    return { status, body, sent, notice: notices.at(-1) };
}

test('both group digests use explicit park work/team scope and escape Telegram HTML', async () => {
    const result = await manual();
    assert.equal(result.status, 200);
    assert.equal(result.notice.type, 'success');
    assert.equal(result.body.tasks, 1);
    assert.equal(result.sent.length, 1);
    assert.match(result.sent[0].text, /&lt;Відкрити&gt; &amp; зал/);
    assert.doesNotMatch(result.sent[0].text, /hidden|Арт/);

    const sent = [];
    const ctx = vm.createContext({
        pool: taskPool([task, ...hidden]), workDayTriggeredToday: null,
        getKyivDateStr: () => today, getKyivDate: () => ({ getDay: () => 6 }), getKyivTimeStr: () => '10:00',
        getLastSent: async () => null, setLastSent: async () => {},
        TRUSTED_QA_BOOKING_EXCLUSION: 'TRUE', pushDefaultTimelineBusinessContext: () => 'TRUE',
        require: name => name === './parkTaskDigest' ? digestService : {},
        getConfiguredChatId: async () => 'group',
        sendTelegramMessage: async (id, text) => { sent.push({ id, text }); return { ok: true }; },
        log: { info() {}, error: (_, err) => { throw err; } }
    });
    vm.runInContext(auto, ctx);
    await ctx.checkWorkDayTriggers();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, 'group');
    assert.match(sent[0].text, /&lt;Відкрити&gt; &amp; зал → &lt;Арт &amp; Анна&gt;/);
    assert.doesNotMatch(sent[0].text, /hidden/);
});

test('no eligible tasks require no second delivery and no group fallback', async () => {
    const result = await manual({ rows: hidden, chat: null });
    assert.equal(result.sent.length, 0);
    assert.equal(result.body.tasks, 0);
    assert.equal(result.body.delivery.tasks, 'not_required');
    assert.equal(result.body.success, true);
});

test('missing chat or two failed deliveries cannot produce a success notification', async () => {
    const absent = await manual({ bookings: { success: false, code: 'NO_CHAT_ID' }, chat: null });
    assert.equal(absent.sent.length, 0);
    assert.equal(absent.status, 502);
    assert.equal(absent.body.success, false);
    assert.equal(absent.notice.type, 'error');
    assert.match(absent.notice.text, /не налаштовано/);
    const rejected = await manual({ bookings: { success: false, count: 3 }, taskResult: null });
    assert.equal(rejected.body.partial, false);
    assert.equal(rejected.body.bookings, 0);
    assert.equal(rejected.body.tasks, 0);
    assert.equal(rejected.notice.type, 'error');
});

test('partial delivery identifies the confirmed part for either failure direction', async () => {
    for (const failure of [{ chat: null }, { taskResult: { ok: false } }, { taskResult: new Error('offline') }]) {
        const result = await manual(failure);
        assert.equal(result.status, 207);
        assert.equal(result.body.success, false);
        assert.equal(result.body.partial, true);
        assert.equal(result.body.tasks, 0);
        assert.equal(result.notice.type, 'warning');
        assert.match(result.notice.text, /частково.*Бронювання надіслано/);
    }
    const tasksOnly = await manual({ bookings: { success: false } });
    assert.equal(tasksOnly.body.success, false);
    assert.equal(tasksOnly.body.partial, true);
    assert.equal(tasksOnly.notice.type, 'warning');
    assert.match(tasksOnly.notice.text, /частково.*Задачі надіслано/);
});
