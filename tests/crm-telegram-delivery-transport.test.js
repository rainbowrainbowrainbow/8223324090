'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTelegramDeliveryTransport } = require('../services/crmTelegramDeliveryTransport');
const token = '123456:synthetic_bot_token_not_a_real_secret';
const input = () => ({ event: { event_id: 'synthetic:1:owner:11', owner_user_id: 11 },
    recipient: { ownerUserId: 11, chatId: '123456789' } });
const reply = (data, status = 200, headers) => new Response(JSON.stringify(data), { status, headers });
const accepted = () => reply({ ok: true, result: { message_id: 12, chat: { id: 123456789, type: 'private' } } });
function fixture(options = {}) {
    const calls = [];
    const response = options.response || accepted;
    const transport = createTelegramDeliveryTransport({ token, renderMessage: () => ({ text: 'Synthetic task <literal>' }),
        fetch: async (...args) => { calls.push(args); return response(...args); }, ...options });
    return { transport, calls };
}

test('Telegram transport makes one fixed-host plain-text request and validates the private receipt', async () => {
    const f = fixture({ renderMessage: () => ({ text: 'Synthetic <literal>',
        replyMarkup: { inline_keyboard: [[{ text: 'Read', callback_data: 'task_ack:1:todo' }]] } }) });
    const result = await f.transport(input());
    assert.deepEqual(result, { accepted: true, providerReceipt: { provider: 'telegram', messageId: 12 } });
    assert.equal(f.calls.length, 1);
    const [url, options] = f.calls[0];
    assert.equal(url, 'https://api.telegram.org/bot' + token + '/sendMessage');
    assert.equal(options.redirect, 'error');
    assert.equal(options.method, 'POST');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), { chat_id: '123456789', text: 'Synthetic <literal>',
        allow_paid_broadcast: false, link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: 'Read', callback_data: 'task_ack:1:todo' }]] } });
});

test('Telegram transport requires an explicit bot, renderer and bounded configuration', () => {
    for (const change of [{ token: undefined }, { token: '123:bad/path' }, { renderMessage: undefined },
        { timeoutMs: 0 }, { timeoutMs: 15001 }, { fetch: null }]) {
        assert.throws(() => fixture(change), /CRM_TELEGRAM_TRANSPORT_CONFIG_INVALID/);
    }
});

test('Telegram transport refuses wrong owner, groups and malformed IDs before any request', async () => {
    for (const recipient of [{ ownerUserId: 12, chatId: '123456789' }, { ownerUserId: 11, chatId: '-10001' },
        { ownerUserId: 11, chatId: '@channel' }, { ownerUserId: 11, chatId: '0' },
        { ownerUserId: 11, chatId: '9007199254740992' }, { ownerUserId: 11, chatId: {} }]) {
        const f = fixture();
        assert.equal((await f.transport({ ...input(), recipient })).definitelyNotSent, true);
        assert.equal(f.calls.length, 0);
    }
});

test('Telegram renderer cannot override recipient, markup mode or paid options', async () => {
    for (const extra of [{ chat_id: '-1001' }, { parse_mode: 'HTML' }, { allow_paid_broadcast: true },
        { replyMarkup: { inline_keyboard: [[{ text: 'Open', url: 'https://example.invalid' }]] } },
        { replyMarkup: { inline_keyboard: [[{ text: 'Read', callback_data: 'x'.repeat(65) }]] } }]) {
        const f = fixture({ renderMessage: () => ({ text: 'Synthetic', ...extra }) });
        const result = await f.transport(input());
        assert.equal(result.definitelyNotSent, true);
        assert.equal(f.calls.length, 0);
    }
});

test('blank, oversized or failed rendering is held without exposing source content', async () => {
    for (const renderMessage of [() => ({ text: '' }), () => ({ text: 'x'.repeat(4097) }),
        () => { throw new Error(token + ' private task'); }]) {
        const f = fixture({ renderMessage });
        const result = await f.transport(input());
        assert.equal(result.definitelyNotSent, true); assert.equal(f.calls.length, 0);
        assert.equal(JSON.stringify(result).includes(token), false);
        assert.equal(JSON.stringify(result).includes('private task'), false);
    }
});

test('text limits count Unicode characters and reject oversized input before sending', async () => {
    const exact = fixture({ renderMessage: () => ({ text: '😀'.repeat(4096) }) });
    assert.equal((await exact.transport(input())).accepted, true);
    assert.equal(exact.calls.length, 1);
    const over = fixture({ renderMessage: () => ({ text: '😀'.repeat(4097) }) });
    assert.equal((await over.transport(input())).definitelyNotSent, true);
    assert.equal(over.calls.length, 0);
});

test('definite Telegram rejection never retries inside the transport', async () => {
    for (const status of [400, 401, 403, 404]) {
        const f = fixture({ response: () => reply({ ok: false, error_code: status, description: token }, status) });
        const result = await f.transport(input());
        assert.deepEqual(result, { accepted: false, definitelyNotSent: true, retryable: false, code: 'CRM_TELEGRAM_REJECTED' });
        assert.equal(f.calls.length, 1);
    }
});

test('flood control returns the provider delay without sleeping or repeating the request', async () => {
    const f = fixture({ response: () => reply({ ok: false, error_code: 429, parameters: { retry_after: 900 } }, 429) });
    assert.deepEqual(await f.transport(input()), { accepted: false, definitelyNotSent: true,
        retryable: true, retryAfterSeconds: 900, code: 'CRM_TELEGRAM_RATE_LIMITED' });
    assert.equal(f.calls.length, 1);
});

test('invalid flood-control delays remain unknown rather than enabling premature retry', async () => {
    for (const retry_after of [undefined, 0, -1, 86401, '900']) {
        const f = fixture({ response: () => reply({ ok: false, error_code: 429, parameters: { retry_after } }, 429) });
        assert.equal((await f.transport(input())).definitelyNotSent, false);
        assert.equal(f.calls.length, 1);
    }
});

test('network failure, 5xx, redirects and malformed replies are ambiguous with no retries or raw errors', async () => {
    for (const response of [() => { throw new Error(token + ' https://private.invalid'); },
        () => reply({ ok: false, error_code: 500 }, 500), () => reply({ ok: false }, 302),
        () => new Response('not JSON'), () => reply(null),
        () => reply({ ok: true, result: { message_id: 12, chat: { id: 999, type: 'private' } } }),
        () => reply({ ok: true, result: { message_id: 12, chat: { id: 123456789, type: 'group' } } }),
        () => reply({ ok: true, result: { chat: { id: 123456789, type: 'private' } } })]) {
        const f = fixture({ response }); const result = await f.transport(input());
        assert.deepEqual(result, { accepted: false, definitelyNotSent: false, retryable: false, code: 'CRM_TELEGRAM_OUTCOME_UNKNOWN' });
        assert.equal(f.calls.length, 1); assert.equal(JSON.stringify(result).includes(token), false);
    }
});

test('response bodies are bounded even when Content-Length is absent', async () => {
    for (const response of [() => new Response('x'.repeat(65537)),
        () => acceptedWithLargeLength()]) {
        const f = fixture({ response });
        assert.equal((await f.transport(input())).definitelyNotSent, false);
        assert.equal(f.calls.length, 1);
    }
    function acceptedWithLargeLength() { return reply({ ok: true }, 200, { 'Content-Length': '1000000' }); }
});

test('pre-aborted calls do not send, while in-flight timeout remains unknown and aborts the request', async () => {
    const before = new AbortController(); before.abort(); const f = fixture();
    assert.equal((await f.transport({ ...input(), signal: before.signal })).definitelyNotSent, true);
    assert.equal(f.calls.length, 0);
    let calls = 0, aborted = false;
    const transport = createTelegramDeliveryTransport({ token, timeoutMs: 10, renderMessage: () => ({ text: 'Synthetic' }),
        fetch: async (_url, { signal }) => {
            calls++;
            return new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new Error(token)); }, { once: true }));
        } });
    assert.equal((await transport(input())).definitelyNotSent, false);
    assert.equal(calls, 1); assert.equal(aborted, true);
});

test('timeout while rendering never starts a request', async () => {
    const f = fixture({ timeoutMs: 10, renderMessage: () => new Promise(() => {}) });
    assert.equal((await f.transport(input())).definitelyNotSent, true);
    assert.equal(f.calls.length, 0);
});

test('a stalled response body is cancelled at the deadline and remains an unknown result', async () => {
    let cancelled = false;
    const f = fixture({ timeoutMs: 10, response: () => new Response(new ReadableStream({
        cancel() { cancelled = true; }
    })) });
    assert.equal((await f.transport(input())).definitelyNotSent, false);
    assert.equal(f.calls.length, 1);
    assert.equal(cancelled, true);
});

test('caller cancellation aborts one in-flight request without scheduling a second', async () => {
    const caller = new AbortController(); let calls = 0, aborted = false;
    const transport = createTelegramDeliveryTransport({ token, renderMessage: () => ({ text: 'Synthetic' }),
        fetch: async (_url, { signal }) => { calls++; return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => { aborted = true; reject(new Error('synthetic abort')); }, { once: true });
        }); } });
    const timer = setTimeout(() => caller.abort(), 10);
    try {
        assert.equal((await transport({ ...input(), signal: caller.signal })).definitelyNotSent, false);
        assert.equal(calls, 1); assert.equal(aborted, true);
    } finally { clearTimeout(timer); }
});
