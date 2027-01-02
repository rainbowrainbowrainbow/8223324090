'use strict';

// The working side of the Telegram bot switched off (services/telegramWork.js): work notices,
// commands and buttons are silent, customers are served as before, waiting deliveries stay on hold.
require('./helpers/forbid-real-db');
delete process.env.TELEGRAM_WORK;
process.env.TELEGRAM_BOT_TOKEN = '1:synthetic';
process.env.TELEGRAM_DEFAULT_CHAT_ID = '-100500';
process.env.WEBHOOK_SECRET = 'synthetic-secret';
process.env.HERMES_API_KEY = 'synthetic-key';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { after, beforeEach, test } = require('node:test');
const express = require('express');

const { pool } = require('../db');
const sql = [];
let answer = () => null;
pool.query = async (text, params = []) => {
    const query = String(text?.text || text).replace(/\s+/g, ' ').trim();
    sql.push({ query, params });
    return answer(query, params) || { rows: [], rowCount: 0 };
};

const telegramCalls = [];
const realRequest = https.request;
https.request = (options, callback) => {
    assert.equal(options.hostname, 'api.telegram.org');
    const req = new EventEmitter();
    const body = [];
    Object.assign(req, { setTimeout: () => req, destroy() {}, write: chunk => body.push(chunk), end(chunk) {
        if (chunk) body.push(chunk);
        const text = Buffer.concat(body.map(part => Buffer.from(part))).toString();
        telegramCalls.push({ method: options.path.split('/').pop(), body: text });
        queueMicrotask(() => {
            const res = Object.assign(new EventEmitter(), { statusCode: 200, setTimeout() {} });
            callback(res);
            res.emit('data', JSON.stringify({ ok: true, result: { message_id: 7 } }));
            res.emit('end');
        });
    } });
    return req;
};
const realFetch = global.fetch;
const guardedFetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) assert.fail('A work notice left for Telegram');
    return realFetch(url, init);
};
global.fetch = guardedFetch;

const work = require('../services/telegramWork');
const telegram = require('../services/telegram');
const servers = [];
after(async () => {
    https.request = realRequest;
    global.fetch = realFetch;
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
});
beforeEach(() => { sql.length = 0; telegramCalls.length = 0; answer = () => null; });

async function listen(app) {
    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
}
const writes = () => sql.filter(({ query }) => /^(INSERT|UPDATE|DELETE)/i.test(query) && !/telegram_known_/.test(query));
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('one switch: the browser and the server agree', () => {
    const browser = read('js/config.js').match(/const TELEGRAM_WORK_ON = (true|false);/);
    assert.equal(browser?.[1], String(work.TELEGRAM_WORK_ENABLED));
    assert.equal(work.isTelegramWorkOn(), work.TELEGRAM_WORK_ENABLED);
});

test('work notices do not leave, every way of sending included', async () => {
    const company = { company: 'event_genix' };
    const answers = [
        await telegram.sendTelegramMessage('-100500', 'work', company),
        await telegram.telegramRequest('sendMessage', { chat_id: '-100500', text: 'work' }, company),
        await telegram.sendTelegramPhoto('-100500', Buffer.from('x'), 'work', company),
        await telegram.sendTelegramAudio({ chat_id: '-100500' }, { buffer: Buffer.from('x') }, company),
        await telegram.sendTelegramMessage('-100500', 'work', { ...company, purpose: 'anything else' })
    ];
    for (const result of answers) {
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'telegram_off');
        assert.notEqual(result.retryable, true);
    }
    assert.equal(telegramCalls.length, 0);
});

test('correspondence with a customer still leaves', async () => {
    for (const purpose of ['customer', 'credentials', 'santa']) {
        const result = await telegram.sendTelegramMessage('4242', 'hello', { company: 'event_genix', purpose });
        assert.equal(result.ok, true, purpose);
    }
    assert.deepEqual(telegramCalls.map(call => call.method), Array(3).fill('sendMessage'));
});

test('the database copy stays home: no schedule, no button, no mark of a saved day', async () => {
    const env = { key: process.env.BACKUP_ENCRYPTION_KEY };
    process.env.BACKUP_ENCRYPTION_KEY = 'synthetic-passphrase-32-characters';
    try {
        const { sendBackupToTelegram } = require('../services/backup');
        assert.deepEqual(await sendBackupToTelegram(), { success: false, reason: 'telegram_off' });
        const { skipSchedulerTracking } = require('../services/schedulerGuard');
        assert.equal(await require('../services/scheduler').checkAutoBackup(), skipSchedulerTracking());
        assert.equal((await telegram.sendTelegramMessage('-100500', 'copy failed', { company: 'event_genix', purpose: 'backup' })).reason, 'telegram_off');
    } finally {
        if (env.key === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
        else process.env.BACKUP_ENCRYPTION_KEY = env.key;
    }
    assert.equal(sql.length, 0);
    assert.equal(telegramCalls.length, 0);
    const routes = read('routes/backup.js');
    assert.ok(routes.includes("'/create', requireDataExport, requireRevenueView, requireTelegramWork"));
    for (const kept of ['/download', '/download-encrypted']) assert.ok(routes.includes(`router.get('${kept}', requireDataExport, requireRevenueView, async`), kept);
});

test('a booking notice reaches neither the retry queue nor the digest queue', async () => {
    await telegram.notifyTelegram('create', { id: 'BK-1', date: '2099-01-01', time: '12:00', business_context: 'event_genix' });
    assert.deepEqual(telegram.__retryQueueTestHooks.getSnapshot(), []);
    assert.equal(writes().length, 0);
    assert.equal(telegramCalls.length, 0);
});

test('the webhook is silent for commands, buttons, photos and groups', async () => {
    const app = express();
    app.use(express.json());
    app.locals.locationConsoleTelegramWebhook = async () => assert.fail('The location console must not answer');
    app.use('/api/telegram', require('../routes/telegram'));
    const base = await listen(app);
    const from = { id: 4242, username: 'synthetic', first_name: 'Synthetic' };
    const chat = { id: 4242, type: 'private' };
    const button = data => ({ callback_query: { id: 'cb', data, from, message: { message_id: 1, chat } } });
    const updates = [
        { message: { message_id: 1, from, chat, text: '/today' } },
        { message: { message_id: 1, from, chat, text: '/start ctr_synthetic' } },
        { message: { message_id: 1, from, chat, photo: [{ file_id: 'x' }] } },
        { message: { message_id: 1, from, chat: { id: -100500, type: 'supergroup' }, text: 'group talk' } },
        ...['add_anim:1', 'no_anim:1', 'task_done:1', 'task_ack:1', 'order_approve:1', 'ctr_accept:1:1', 'pulse:5', 'wh_intake_confirm:1'].map(button)
    ];
    for (const update of updates) {
        const response = await realFetch(`${base}/api/telegram/webhook`, {
            method: 'POST', body: JSON.stringify(update),
            headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': telegram.WEBHOOK_SECRET }
        });
        assert.equal(response.status, 200);
    }
    assert.deepEqual(writes(), []);
    assert.equal(telegramCalls.length, 0);

    // The rating of an event belongs to the customer who gave it.
    answer = query => (/event_reviews/i.test(query) ? { rows: [{ id: 1 }], rowCount: 1 } : null);
    await realFetch(`${base}/api/telegram/webhook`, {
        method: 'POST', body: JSON.stringify(button('review:BK-1:5')),
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': telegram.WEBHOOK_SECRET }
    });
    assert.ok(writes().some(({ query }) => /event_reviews/i.test(query)));
    assert.ok(telegramCalls.some(call => call.method === 'answerCallbackQuery'));
});

test('a private text of a customer goes on, everything else does not', () => {
    const chat = { type: 'private' };
    assert.equal(work.isCustomerUpdate({ message: { chat, text: 'Вітаю, цікавить свято' } }), true);
    assert.equal(work.isCustomerUpdate({ callback_query: { data: 'nps:BK-1:9' } }), true);
    for (const update of [{}, { message: { chat, text: '/today' } }, { message: { chat } }, { my_chat_member: { chat } },
        { message: { chat: { type: 'group' }, text: 'x' } }, { callback_query: { data: 'npsx' } }]) {
        assert.equal(work.isCustomerUpdate(update), false);
    }
});

test('the approval button that comes through the inbox webhook is swallowed', async () => {
    const { handleAnimatorApprovalCallback } = require('../services/animator-telegram-approval');
    assert.equal(await handleAnimatorApprovalCallback({ callback_query: { id: 'cb', data: 'add_anim:1' } }), true);
    assert.equal(await handleAnimatorApprovalCallback({ callback_query: { id: 'cb', data: 'other:1' } }), false);
    assert.equal(sql.length, 0);
    assert.equal(telegramCalls.length, 0);
});

test('buttons of CRM refuse instead of a false success', async () => {
    const app = express();
    app.post('/send', work.requireTelegramWork, (_req, res) => res.json({ success: true }));
    const response = await realFetch(`${await listen(app)}/send`, { method: 'POST' });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).reason, 'telegram_off');
    for (const [file, route] of [
        ['routes/designs.js', "'/:id/telegram', requireTelegramWork"],
        ['routes/catalogs.js', "'/items/:id/telegram', requireAction('catalogs.manage'), requireTelegramWork"],
        ['routes/contractors.js', "'/:id/test-message', requireTelegramWork"],
        ['routes/certificates.js', "'/:id/send-image', requireCertificateManage, requireTelegramWork"],
        ['routes/telegram.js', "'/ask-animator', authenticateToken, requireTelegramWork"]
    ]) assert.ok(read(file).includes(route), file);
});

test('queues: a Guardian alert is closed at once, an external worker gets nothing', async () => {
    const guardian = require('../services/guardianDelivery');
    const result = await guardian.processGuardianDeliveryEvent({
        event_type: guardian.GUARDIAN_TELEGRAM_ALERT_REQUESTED, idempotency_key: 'k', payload: { content: 'alert' }
    });
    assert.equal(result.handled, true);
    assert.equal(result.delivered, false);
    const { claimNotificationOutboxEvent } = require('../services/notificationOutbox');
    await assert.rejects(claimNotificationOutboxEvent('event-1', { workerId: 'worker' }), { code: 'OUTBOX_DELIVERY_OFF' });
    assert.equal(writes().length, 0);
});

test('queues: a new task leaves nothing waiting, old rows are not offered', async () => {
    const outbox = require('../services/notificationOutbox');
    const task = { id: 5, owner_user_id: 7, title: 'Synthetic', status: 'todo' };
    assert.deepEqual(await outbox.emitTaskCreatedNotificationOutboxEvent(task, { hermesOutboxEnabled: true }),
        { created: false, reason: 'telegram_off' });
    for (const status of [undefined, 'pending', 'failed']) {
        assert.deepEqual((await outbox.listNotificationOutboxEvents({ status })).events, []);
    }
    assert.equal(sql.length, 0);
    assert.doesNotMatch(read('server.js'), /closeWaitingDeliveries/);
    assert.doesNotMatch(read('services/telegramCrmNotifications.js'), /reason\s*=\s*'telegram_off'/);
});

test('a bot restart cannot release old or newly queued work, including a repeated lease', async () => {
    const leaseId = '12345678-1234-4123-8123-123456789012';
    const outbox = require('../services/notificationOutbox');
    const { createTelegramCrmNotifications } = require('../services/telegramCrmNotifications');
    const before = process.env.TELEGRAM_WORK;
    try {
        for (const enabled of [false, false, true, false, true]) {
            if (enabled) process.env.TELEGRAM_WORK = 'on';
            else delete process.env.TELEGRAM_WORK;
            assert.equal(work.isTelegramWorkOn(), enabled);
            const notifications = createTelegramCrmNotifications({ pool, identity: {} });
            assert.deepEqual(await notifications.recipients(), { recipients: [] });
            assert.deepEqual(await notifications.claim(leaseId, true, true), { event: null });
            for (const status of ['pending', 'failed', 'claimed']) {
                assert.deepEqual((await outbox.listNotificationOutboxEvents({ status })).events, []);
            }
            await assert.rejects(outbox.claimNotificationOutboxEvent('event-1', { workerId: 'worker' }), { code: 'OUTBOX_DELIVERY_OFF' });
        }
        assert.deepEqual(sql, []);
        assert.deepEqual(telegramCalls, []);
    } finally {
        if (before === undefined) delete process.env.TELEGRAM_WORK;
        else process.env.TELEGRAM_WORK = before;
    }
});

test('schedule: nothing is stored as sent when it was not', async () => {
    assert.equal(await require('../services/training').sendWeeklyTrainingPrompts(), 0);
    assert.deepEqual(await require('../services/graduationOpsAutomation').dispatchDuePrintReminders(), { sent: 0, blocked: 0 });
    assert.equal(sql.length, 0);
});

test('reminders chosen for Telegram arrive in CRM', () => {
    const { channelsFor } = require('../services/taskKpiReminder');
    for (const mode of ['crm', 'telegram', 'both']) assert.deepEqual(channelsFor(mode), ['crm']);
});

test('the menu of commands is taken away from the bot', async () => {
    await require('../services/bot').registerBotCommands();
    assert.deepEqual(telegramCalls.map(call => call.method), ['deleteMyCommands']);
});

test('connecting an account and the actions of the bot answer that they are off', async () => {
    const identity = { status: async () => ({ status: 'connected', mode: 'on' }), begin: async () => assert.fail('off'), disconnect: async () => ({ done: true }) };
    const { createTelegramCrmRouters } = require('../routes/telegram-crm');
    const { account, bot } = createTelegramCrmRouters({
        pool, identity, tasks: {}, env: { HERMES_API_KEY: 'synthetic-key' }, authenticate: (req, _res, next) => { req.user = { id: 1 }; next(); }
    });
    const app = express();
    app.use(express.json());
    app.use('/account', account);
    app.use('/bot', bot);
    const base = await listen(app);
    const call = async (url, body) => {
        const response = await realFetch(base + url, {
            method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
            headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-key' }
        });
        return { status: response.status, ...await response.json() };
    };
    assert.equal((await call('/account')).mode, 'off');
    assert.equal((await call('/account/link', {})).code, 'TELEGRAM_CRM_DISABLED');
    assert.equal((await call('/account/disconnect', { password: 'x' })).success, true);
    assert.deepEqual((await call('/bot/notifications/recipients')).recipients, []);
    assert.equal((await call('/bot/notifications/claim', { leaseId: 'x' })).event, null);
    assert.equal((await call('/bot/tasks')).code, 'TELEGRAM_CRM_DISABLED');
    assert.equal(sql.length, 0);
});
