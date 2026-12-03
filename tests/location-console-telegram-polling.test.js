'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createLocationConsoleBotRequest, checkLocationConsoleBot, runLocationConsoleBotPolling } =
    require('../services/locationConsoleTelegramPolling');
const { createLocationConsoleTelegram, createLocationConsoleTelegramUpdateHandler } = require('../services/locationConsoleTelegram');

const { main: runStagingCommand } = require('../scripts/run-location-console-staging-telegram');

const fakeToken = '123456:synthetic_fixture_value_abcd';

test('Telegram preflight checks only webhook and chat access without consuming updates', async () => {
    const requests = [];
    const request = createLocationConsoleBotRequest({
        token: fakeToken,
        fetchImpl: async (url, options) => {
            const method = url.split('/').at(-1);
            requests.push([method, JSON.parse(options.body)]);
            return Response.json({ ok: true, result: method === 'getWebhookInfo' ? { url: '' } : {
                id: -100123456789, title: 'Synthetic private test chat',
            } });
        },
    });
    const configured = { request, senderId: '701001', chatId: '-100123456789' };
    assert.equal(await checkLocationConsoleBot({ ...configured, senderId: '@not-a-numeric-id' }), 'invalid-binding');
    assert.deepEqual(requests, []);
    assert.equal(await checkLocationConsoleBot(configured), 'ready');
    assert.deepEqual(requests, [['getWebhookInfo', {}], ['getChat', { chat_id: configured.chatId }]]);
});

test('staging --check verifies the exact bot before chat access without a database or update polling', async () => {
    const env = {
        NODE_ENV: 'test',
        EVENT_GENIX_STAGING_TELEGRAM_SCOPE: 'isolated-scope',
        EVENT_GENIX_STAGING_TELEGRAM_NAME: 'Synthetic location',
        EVENT_GENIX_STAGING_TELEGRAM_SENDER: '701001',
        EVENT_GENIX_STAGING_TELEGRAM_CHAT: '-100123456789',
        EVENT_GENIX_STAGING_TELEGRAM_BOT_TOKEN: fakeToken,
        EVENT_GENIX_STAGING_TELEGRAM_BOT_USERNAME: 'isolated_test_bot',
    };
    const calls = [];
    function transport(username) {
        return ({ token }) => createLocationConsoleBotRequest({ token, fetchImpl: async (url, options) => {
            const method = url.split('/').at(-1);
            calls.push([method, JSON.parse(options.body)]);
            const results = {
                getMe: { id: 123456, username },
                getWebhookInfo: { url: '' },
                getChat: { id: -100123456789 },
            };
            assert(Object.hasOwn(results, method), 'Preflight must never poll or send messages');
            return Response.json({ ok: true, result: results[method] });
        } });
    }
    assert.equal(await runStagingCommand(env, ['--check'], transport('Isolated_Test_Bot')), 'ready');
    assert.deepEqual(calls, [['getMe', {}], ['getWebhookInfo', {}], ['getChat', { chat_id: '-100123456789' }]]);
    calls.length = 0;
    await assert.rejects(runStagingCommand(env, ['--check'], transport('different_test_bot')), /bot-mismatch/);
    assert.deepEqual(calls, [['getMe', {}]]);
    calls.length = 0;
    await assert.rejects(runStagingCommand(env, ['--check'], ({ token }) => createLocationConsoleBotRequest({
        token, fetchImpl: async url => {
            calls.push(url.split('/').at(-1));
            throw new Error('Request failed: ' + url);
        },
    })), error => error.message.endsWith('identity-unavailable') && !error.message.includes(fakeToken));
    assert.deepEqual(calls, ['getMe']);
    calls.length = 0;
    await assert.rejects(runStagingCommand({ ...env, EVENT_GENIX_STAGING_TELEGRAM_BOT_USERNAME: undefined }, ['--check'],
        transport('isolated_test_bot')), /exact bot username/);
    assert.deepEqual(calls, []);
});

test('Telegram preflight identifies an active webhook, revoked token or inaccessible chat', async () => {
    const cases = [
        ['webhook-active', { ok: true, result: { url: 'https://private.example.invalid/do-not-display' } }],
        ['unauthorized', { ok: false, error_code: 401, description: fakeToken }],
        ['chat-unavailable', { ok: true, result: { url: '' } }, { ok: false, error_code: 400 }],
        ['chat-unavailable', { ok: true, result: { url: '' } }, { ok: true, result: { id: 2 } }],
        ['unavailable', null],
    ];
    for (const [expected, webhook, chat] of cases) {
        const methods = [];
        const request = createLocationConsoleBotRequest({
            token: fakeToken,
            fetchImpl: async url => {
                const method = url.split('/').at(-1);
                methods.push(method);
                const payload = method === 'getWebhookInfo' ? webhook : chat;
                if (!payload) throw Error('Network failed: ' + url);
                return Response.json(payload);
            },
        });
        assert.equal(await checkLocationConsoleBot({ request, senderId: '42', chatId: '-1' }), expected);
        assert.deepEqual(methods, chat ? ['getWebhookInfo', 'getChat'] : ['getWebhookInfo']);
    }
});

test('Telegram polling retries one unconfirmed update and confirms it after handling', async () => {
    const controller = new AbortController();
    const pollOffsets = [];
    const log = [];
    let attempts = 0;
    let dispatches = 0;
    let update;
    const request = createLocationConsoleBotRequest({
        token: fakeToken,
        fetchImpl: async (url, options) => {
            assert.match(url, /^https:\/\/api\.telegram\.org\/bot/);
            assert.equal(options.redirect, 'error');
            const payload = JSON.parse(options.body);
            if (url.endsWith('/getUpdates')) {
                pollOffsets.push(payload.offset);
                assert.deepEqual(payload.allowed_updates, ['message', 'callback_query']);
                if (payload.offset === 42) controller.abort();
                return Response.json({ ok: true, result: [update] });
            }
            attempts += 1;
            if (attempts === 1) throw new Error('Request failed: ' + url);
            return Response.json({ ok: true, result: true });
        },
    });
    const panel = createLocationConsoleTelegram({
        lookupBinding: async () => ({ canPlay: true, operatorId: 'fixture-operator' }),
        getSlots: async () => [{ number: 1, name: 'Тестове оголошення', ready: true }],
        dispatch: async () => { dispatches += 1; return { status: 'accepted', peerId: 'fixture-pc' }; },
        playbackStatus: async () => ({ status: 'played' }),
    });
    const menu = await panel.openPanel({ senderId: '1', chatId: '2' }, 'fixture-location');
    update = { update_id: 41, callback_query: {
        id: 'fixture', data: menu.inline_keyboard[0][0].callback_data, from: { id: 1 }, message: { chat: { id: 2 } },
    } };
    const handleUpdate = createLocationConsoleTelegramUpdateHandler({
        panel, listLocations: async () => [], telegramRequest: request,
    });
    await runLocationConsoleBotPolling({
        request, handleUpdate,
        signal: controller.signal,
        onError: code => log.push(code),
        pause: async () => {},
    });
    assert.deepEqual(pollOffsets, [undefined, undefined, 42]);
    assert.deepEqual(log, ['request-failed']);
    assert.equal(dispatches, 1);
    assert.equal(attempts, 2);
    assert(!log.join(' ').includes(fakeToken));
});

test('a forbidden Telegram reply does not stop updates for other chats', async () => {
    const controller = new AbortController();
    const offsets = [];
    const chatIds = [];
    const log = [];
    const request = createLocationConsoleBotRequest({
        token: fakeToken,
        fetchImpl: async (url, options) => {
            const payload = JSON.parse(options.body);
            if (url.endsWith('/getUpdates')) {
                offsets.push(payload.offset);
                if (offsets.length > 1) {
                    controller.abort();
                    return Response.json({ ok: true, result: [] });
                }
                return Response.json({ ok: true, result: [{ update_id: 42, chatId: 1 }, { update_id: 43, chatId: 2 }] });
            }
            chatIds.push(payload.chat_id);
            return payload.chat_id === 1
                ? Response.json({ ok: false, error_code: 403 }, { status: 403 })
                : Response.json({ ok: true, result: true });
        },
    });
    await runLocationConsoleBotPolling({
        request,
        handleUpdate: update => request('sendMessage', { chat_id: update.chatId, text: 'Тест' }),
        signal: controller.signal,
        onError: code => log.push(code),
    });
    assert.deepEqual(chatIds, [1, 2]);
    assert.deepEqual(offsets, [undefined, 44]);
    assert.deepEqual(log, ['response-forbidden']);
});

test('a polling conflict stops the worker without changing webhook configuration', async () => {
    const calls = [];
    const request = createLocationConsoleBotRequest({
        token: fakeToken,
        fetchImpl: async url => {
            calls.push(url.split('/').at(-1));
            return Response.json({ ok: false, error_code: 409 }, { status: 409 });
        },
    });
    const errors = [];
    await runLocationConsoleBotPolling({
        request, handleUpdate: () => assert.fail('Unexpected callback'),
        signal: new AbortController().signal, onError: code => errors.push(code),
    });
    assert.deepEqual(calls, ['getUpdates']);
    assert.deepEqual(errors, ['polling-conflict']);
});
