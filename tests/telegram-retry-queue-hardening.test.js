// Covers the bot switched on; tests/telegram-work-off.test.js covers it switched off.
process.env.TELEGRAM_WORK = 'on';
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const epoch = require('../services/telegramWork').telegramQueueEpoch();
const originalEnv = { ...process.env };
const originalDateNow = Date.now;
let state;

function webhookFixture({ owned = true, lookupFailure = false, operationalToken = 'legacy-fixture-token' } = {}) {
    const requests = [];
    const ownershipChecks = [];
    const sandbox = { module: { exports: {} }, Buffer, setTimeout, clearTimeout,
        process: { env: { TELEGRAM_BOT_TOKEN: operationalToken } },
        require(name) {
            if (name === './omni-accounts') return {
                resolveOmniRuntimeConfig: async () => ({ botToken: 'inbox-fixture-token' }),
                withTelegramOwnership: async (token, owner, action) => action(),
                isTelegramInboxConnectionUsingToken: async (token, options) => {
                    ownershipChecks.push({ token, options });
                    if (lookupFailure) throw new Error('fixture DB unavailable');
                    return typeof owned === 'function' ? owned(token) : owned;
                }
            };
            if (name === '../db') return { pool: { query: async () => ({ rows: [{ chat_id: 'fixture-chat', title: 'Fixture', type: 'private' }] }) } };
            if (name === './templates') return {};
            if (name === './outgoingCompany') return { DEFAULT_BUSINESS_CONTEXT: 'event_genix', refuseOtherCompany: async () => null, sendsStandardNotices: () => true };
            if (name === './timelineBusinessScope') return {};
            if (name === './telegramWork') return require('../services/telegramWork');
            if (name === '../utils/logger') return { createLogger: () => ({ info() {}, warn() {}, error() {} }) };
            if (name === 'https') return { request(options, callback) {
                requests.push(options.path.split('/').pop());
                const req = new EventEmitter();
                req.setTimeout = () => req;
                req.write = () => {};
                req.end = () => queueMicrotask(() => {
                    const response = new EventEmitter();
                    response.statusCode = 200;
                    response.setTimeout = () => response;
                    callback(response);
                    response.emit('data', JSON.stringify({ ok: true, result: [] }));
                    response.emit('end');
                });
                return req;
            } };
            return require(name);
        }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/telegram.js'), 'utf8'), sandbox);
    return { telegram: sandbox.module.exports, requests, ownershipChecks };
}

describe('Telegram inbox webhook ownership', () => {
    for (const method of ['setWebhook', 'deleteWebhook', 'getUpdates']) {
        it(`blocks legacy ${method} against the resolved inbox token`, async () => {
            const fixture = webhookFixture();
            const result = await fixture.telegram.telegramRequest(method, {}, { businessContext: 'dar' });
            assert.equal(result.reason, 'omni_inbox_owns_webhook');
            assert.equal(fixture.requests.length, 0);
            assert.equal(fixture.ownershipChecks[0].token, 'inbox-fixture-token');
            assert.equal(fixture.ownershipChecks[0].options.businessContext, 'dar');
            assert.equal(fixture.ownershipChecks[0].options.strict, true);
        });
    }
    for (const webhookSet of [false, true]) {
        it(`lists known chats without replacing the inbox webhook when flag=${webhookSet}`, async () => {
            const fixture = webhookFixture();
            fixture.telegram.setWebhookFlag(webhookSet);
            const chats = await fixture.telegram.getTelegramChatId();
            assert.equal(chats[0].id, 'fixture-chat');
            assert.equal(fixture.requests.length, 0);
        });
    }
    it('sets up the operational bot even when the separate inbox bot owns its webhook', async () => {
        const fixture = webhookFixture({ owned: token => token === 'inbox-fixture-token' });
        const result = await fixture.telegram.ensureWebhook('https://crm.test');
        assert.equal(result.ok, true);
        assert.equal(fixture.ownershipChecks[0].token, 'legacy-fixture-token');
        assert.equal(fixture.ownershipChecks[0].options.strict, true);
        assert.deepEqual(fixture.requests, ['setWebhook']);
    });
    it('never replaces a shared inbox webhook or falls back to the inbox without an operational bot', async () => {
        for (const operationalToken of ['inbox-fixture-token', '']) {
            const fixture = webhookFixture({ operationalToken, owned: Boolean(operationalToken) });
            assert.equal((await fixture.telegram.ensureWebhook('https://crm.test')).ok, false);
            assert.deepEqual(fixture.requests, []);
        }
    });
    it('blocks webhook setup when ownership cannot be established', async () => {
        const fixture = webhookFixture({ lookupFailure: true });
        assert.equal((await fixture.telegram.ensureWebhook('https://crm.test')).ok, false);
        assert.equal((await fixture.telegram.getTelegramChatId()).length, 1);
        assert.equal(fixture.requests.length, 0);
    });
    it('keeps legacy webhook setup available for a bot without inbox ownership', async () => {
        const fixture = webhookFixture({ owned: false });
        assert.equal((await fixture.telegram.ensureWebhook('https://crm.test')).ok, true);
        assert.deepEqual(fixture.requests, ['setWebhook']);
    });
});

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../services/telegram',
        '../utils/logger'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function resetState() {
    state = {
        logs: [],
        dbQueries: [],
        retries: new Map(),
        sends: [],
        updates: []
    };
}

function loadTelegram() {
    clearModules();
    installMock('../db', {
        pool: {
            query: async (sql, params = []) => {
                const q = String(sql).trim().replace(/\s+/g,' ');
                const [id] = params;
                if (q.startsWith('INSERT INTO telegram_booking_retries')) {
                    assert.equal(params[1], 'event_genix');
                    state.retries.set(id,{ epoch, attempt: 0, claimed: false });
                    return { rows: [{ queue_epoch: epoch }] };
                }
                if (q.startsWith('UPDATE telegram_booking_retries SET claimed_at=')) {
                    assert.match(q, /telegram_queue_open/);
                    const row = state.retries.get(id);
                    if (!row || row.epoch !== params[2] || row.attempt !== params[3] || row.claimed || row.outcome) return { rows: [] };
                    row.claimed = true;
                    return { rows: [{ id }] };
                }
                if (q.startsWith('UPDATE telegram_booking_retries SET outcome=')) {
                    const row = state.retries.get(id);
                    assert.ok(row.claimed && !row.outcome && row.epoch === params[5]);
                    Object.assign(row,{ claimed: false, outcome: params[1], attempt: params[2], messageId: params[4] });
                    return { rows: [{ id }] };
                }
                state.dbQueries.push({ sql: String(sql), params });
                throw new Error('Unexpected real DB query in telegram retry queue test');
            }
        }
    });
    installMock('../utils/logger', {
        createLogger: name => ({
            debug: (...args) => state.logs.push({ level: 'debug', name, args }),
            info: (...args) => state.logs.push({ level: 'info', name, args }),
            warn: (...args) => state.logs.push({ level: 'warn', name, args }),
            error: (...args) => state.logs.push({ level: 'error', name, args })
        })
    });
    process.env.TELEGRAM_BOT_TOKEN = 'unit-secret-token';
    return require('../services/telegram');
}

function makeReadyItem(overrides = {}) {
    const id = require('node:crypto').randomUUID();
    state.retries.set(id,{ epoch, attempt: overrides.attempt || 0, claimed: false });
    return {
        id, epoch,
        chatId: overrides.chatId || '12345',
        text: overrides.text || 'Retry message',
        bookingId: overrides.bookingId || 42,
        businessContext: overrides.businessContext || 'park',
        attempt: overrides.attempt || 0,
        nextRetry: overrides.nextRetry ?? 1000
    };
}

function createGate() {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    return { promise, release };
}

function allLoggedText() {
    return state.logs.flatMap(entry => entry.args.map(arg => {
        if (typeof arg === 'string') return arg;
        try { return JSON.stringify(arg); } catch { return String(arg); }
    })).join('\n');
}

describe('Telegram retry queue runtime contract', () => {
    beforeEach(() => {
        process.env = { ...originalEnv };
        Date.now = originalDateNow;
        resetState();
    });

    afterEach(() => {
        Date.now = originalDateNow;
        process.env = { ...originalEnv };
        clearModules();
    });

    it('exits cleanly with an empty retry queue', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset();
        let sends = 0;
        let updates = 0;

        const summary = await telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async () => { sends++; },
            updateBookingMessageId: async () => { updates++; }
        });

        assert.deepEqual(summary, { skipped: false, processed: 0, succeeded: 0, failed: 0, dropped: 0 });
        assert.equal(sends, 0);
        assert.equal(updates, 0);
        assert.equal(state.dbQueries.length, 0);
        assert.deepEqual(telegram.__retryQueueTestHooks.getSnapshot(), []);
    });

    it('enqueues failed notifications with retry metadata without logging secrets', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset();
        Date.now = () => 5000;

        await telegram.__retryQueueTestHooks.enqueue('12345', 'Retry text', 77, 'park');

        const snapshot = telegram.__retryQueueTestHooks.getSnapshot();
        assert.equal(snapshot.length, 1);
        assert.equal(state.retries.get(snapshot[0].id).epoch,epoch);
        assert.equal(snapshot[0].chatId, '12345');
        assert.equal(snapshot[0].text, 'Retry text');
        assert.equal(snapshot[0].bookingId, 77);
        assert.equal(snapshot[0].attempt, 0);
        assert.equal(snapshot[0].nextRetry, 35000);
        assert.doesNotMatch(allLoggedText(), /unit-secret-token/);
    });

    it('removes a queued item and updates booking message id after retry success', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem({ bookingId: 77 })]);

        const summary = await telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async (chatId, text, options) => {
                state.sends.push({ chatId, text, options });
                return { ok: true, result: { message_id: 9001 } };
            },
            updateBookingMessageId: async (messageId, bookingId, businessContext) => {
                state.updates.push({ messageId, bookingId, businessContext });
            }
        });

        assert.deepEqual(summary, { skipped: false, processed: 1, succeeded: 1, failed: 0, dropped: 0 });
        assert.deepEqual(state.sends, [{ chatId: '12345', text: 'Retry message', options: { company: 'event_genix', standardNotice: true, retries: 1, queueEpoch: epoch } }]);
        assert.equal(state.updates.length, 1);
        assert.equal(state.updates[0].messageId, 9001);
        assert.equal(state.updates[0].bookingId, 77);
        assert.deepEqual(telegram.__retryQueueTestHooks.getSnapshot(), []);
    });

    it('retries the booking link after a DB failure without sending the message twice', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem({ bookingId: 77, attempt: 2 })]);
        let sends = 0;
        const sendTelegramMessage = async () => {
            sends++;
            return { ok: true, result: { message_id: 9001 } };
        };
        const first = await telegram.processRetryQueue({ now: 1000, sendTelegramMessage });
        assert.deepEqual(first, { skipped: false, processed: 1, succeeded: 0, failed: 1, dropped: 0 });
        assert.equal(state.dbQueries.length, 1);
        const [pending] = telegram.__retryQueueTestHooks.getSnapshot();
        assert.equal(pending.messageId, 9001);
        assert.equal(pending.nextRetry, 31000);
        const retry = await telegram.processRetryQueue({
            now: pending.nextRetry, sendTelegramMessage,
            updateBookingMessageId: async (...args) => state.updates.push(args)
        });
        assert.deepEqual(state.updates, [[9001, 77, pending.businessContext, true]]);
        assert.equal(sends, 1);
        assert.equal(retry.succeeded, 1);
        assert.equal(telegram.__retryQueueTestHooks.getSnapshot().length, 0);
    });

    it('bounds link failures without retrying a successful provider call', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem()]);
        let sends = 0;
        const sendTelegramMessage = async () => {
            sends++;
            return { ok: true, result: { message_id: 11 } };
        };
        for (const now of [1000, 31000, 91000, 211000]) {
            const result = await telegram.processRetryQueue({ now, sendTelegramMessage });
            assert.equal(result.failed, 1);
            assert.equal(result.dropped, Number(now === 211000));
        }
        assert.equal(state.dbQueries.length, 4);
        assert.doesNotMatch(state.dbQueries[0].sql, /telegram_message_id </);
        for (const retry of state.dbQueries.slice(1)) assert.match(retry.sql, /telegram_message_id < \$1/);
        assert.equal(sends, 1);
        assert.equal(telegram.__retryQueueTestHooks.getSnapshot().length, 0);
    });

    it('keeps a failed retry queued with incremented attempt and next backoff', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem({ attempt: 0, nextRetry: 1000 })]);

        const summary = await telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async () => ({ ok: false, description: 'temporary failure' }),
            updateBookingMessageId: async () => state.updates.push({ unexpected: true })
        });

        const snapshot = telegram.__retryQueueTestHooks.getSnapshot();
        assert.deepEqual(summary, { skipped: false, processed: 1, succeeded: 0, failed: 1, dropped: 0 });
        assert.equal(snapshot.length, 1);
        assert.equal(snapshot[0].attempt, 1);
        assert.equal(snapshot[0].nextRetry, 61000);
        assert.equal(state.updates.length, 0);
    });

    it('drops an item when the retry limit is exhausted', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem({ attempt: 2, nextRetry: 1000 })]);

        const summary = await telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async () => ({ ok: false, description: 'still failing' })
        });

        assert.deepEqual(summary, { skipped: false, processed: 1, succeeded: 0, failed: 1, dropped: 1 });
        assert.deepEqual(telegram.__retryQueueTestHooks.getSnapshot(), []);
    });

    it('does not send the same in-memory item twice during overlapping queue processors', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem({ nextRetry: 1000 })]);
        const gate = createGate();
        let firstSendStarted;
        const firstSendStartedPromise = new Promise(resolve => { firstSendStarted = resolve; });

        const first = telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async () => {
                state.sends.push({ call: state.sends.length + 1 });
                firstSendStarted();
                await gate.promise;
                return { ok: true, result: { message_id: 11 } };
            },
            updateBookingMessageId: async () => {}
        });
        await firstSendStartedPromise;

        const secondSummary = await telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async () => {
                state.sends.push({ call: 'duplicate' });
                return { ok: true };
            }
        });

        assert.deepEqual(secondSummary, { skipped: true, processed: 0, succeeded: 0, failed: 0, dropped: 0 });
        assert.deepEqual(state.sends, [{ call: 1 }]);

        gate.release();
        const firstSummary = await first;
        assert.deepEqual(firstSummary, { skipped: false, processed: 1, succeeded: 1, failed: 0, dropped: 0 });
        assert.deepEqual(telegram.__retryQueueTestHooks.getSnapshot(), []);
    });

    it('resets the overlap guard after an unexpected processor error', async () => {
        const telegram = loadTelegram();
        telegram.__retryQueueTestHooks.reset([makeReadyItem({ nextRetry: 1000 })]);
        Date.now = () => { throw new Error('clock failed'); };

        await assert.rejects(() => telegram.processRetryQueue(), /clock failed/);

        Date.now = originalDateNow;
        const summary = await telegram.processRetryQueue({
            now: 1000,
            sendTelegramMessage: async () => ({ ok: true, result: { message_id: 12 } }),
            updateBookingMessageId: async () => {}
        });

        assert.equal(summary.succeeded, 1);
        assert.deepEqual(telegram.__retryQueueTestHooks.getSnapshot(), []);
    });

    it('documents durable receipts and in-memory timers held across restarts', () => {
        const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'SCHEDULER_SURFACE.md'), 'utf8');

        assert.match(doc, /`telegramRetryQueue`/);
        assert.match(doc, /in-memory/i);
        assert.match(doc, /durable retry\s+receipts/i);
        assert.match(doc, /restart holds earlier rows/i);
        assert.match(doc, /restart/i);
        assert.match(doc, /multi-instance/i);
    });
});
