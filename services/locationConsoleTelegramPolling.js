'use strict';

const { setTimeout: sleep } = require('node:timers/promises');

const METHODS = new Set(['getMe', 'getUpdates', 'sendMessage', 'answerCallbackQuery', 'getWebhookInfo', 'getChat',
    'editMessageText', 'editMessageReplyMarkup']);

class LocationConsoleBotError extends Error {
    constructor(statusCode, retryAfter) {
        super('Telegram Bot API request failed.');
        this.statusCode = statusCode;
        this.retryAfter = Number.isInteger(retryAfter) ? Math.min(Math.max(retryAfter, 1), 60) * 1000 : 1500;
    }
}

function createLocationConsoleBotRequest({ token, fetchImpl = fetch }) {
    if (typeof token !== 'string' || !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token))
        throw new TypeError('Invalid pilot Telegram bot token.');
    return async function request(method, body, cancellation) {
        if (!METHODS.has(method)) throw new TypeError('Unsupported pilot Telegram method.');
        try {
            const timeout = AbortSignal.timeout(method === 'getUpdates' ? 25_000 : 8_000);
            const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
            const response = await fetchImpl('https://api.telegram.org/bot' + token + '/' + method, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body), redirect: 'error', signal,
            });
            const payload = await response.json();
            if (!response.ok || payload?.ok !== true)
                throw new LocationConsoleBotError(payload?.error_code ?? response.status, payload?.parameters?.retry_after);
            return payload.result;
        } catch (error) {
            if (error instanceof LocationConsoleBotError || cancellation?.aborted) throw error;
            // Transport errors may contain the request URL, which contains the token.
            throw new LocationConsoleBotError(null);
        }
    };
}

async function checkLocationConsoleBot({ request, senderId, chatId, botUsername }) {
    if (typeof senderId !== 'string' || !/^[1-9]\d{0,15}$/.test(senderId)
        || typeof chatId !== 'string' || !/^-?[1-9]\d{0,15}$/.test(chatId)) return 'invalid-binding';
    let method;
    try {
        if (botUsername !== undefined) {
            method = 'getMe';
            const identity = await request(method, {});
            if (typeof identity?.username !== 'string' || identity.username.toLowerCase() !== botUsername.toLowerCase())
                return 'bot-mismatch';
        }
        method = 'getWebhookInfo';
        const webhook = await request(method, {});
        if (typeof webhook?.url !== 'string') return 'unavailable';
        if (webhook.url) return 'webhook-active';
        method = 'getChat';
        const chat = await request(method, { chat_id: chatId });
        return Number.isSafeInteger(chat?.id) && String(chat.id) === chatId ? 'ready' : 'chat-unavailable';
    } catch (error) {
        if (!(error instanceof LocationConsoleBotError)) return method === 'getMe' ? 'identity-unavailable' : 'unavailable';
        if (error.statusCode === 401) return 'unauthorized';
        if (method === 'getMe') return 'identity-unavailable';
        if (method === 'getChat' && [400, 403, 404].includes(error.statusCode)) return 'chat-unavailable';
        return 'unavailable';
    }
}

async function runLocationConsoleBotPolling({ request, handleUpdate, signal, onError = () => {}, pause = sleep }) {
    let offset;
    while (!signal.aborted) {
        try {
            const updates = await request('getUpdates', {
                offset, limit: 25, timeout: 15, allowed_updates: ['message', 'callback_query'],
            }, signal);
            if (!Array.isArray(updates)) throw new LocationConsoleBotError(null);
            for (const update of updates) {
                if (signal.aborted) return;
                if (!Number.isSafeInteger(update?.update_id) || (offset !== undefined && update.update_id < offset)) continue;
                try {
                    await handleUpdate(update);
                } catch (error) {
                    if (!(error instanceof LocationConsoleBotError) || ![400, 403].includes(error.statusCode)) throw error;
                    onError(error.statusCode === 403 ? 'response-forbidden' : 'response-expired');
                }
                offset = update.update_id + 1;
            }
        } catch (error) {
            if (signal.aborted) return;
            const status = error instanceof LocationConsoleBotError ? error.statusCode : null;
            onError(status === 409 ? 'polling-conflict' : status ? 'telegram-' + status : 'request-failed');
            if ([401, 403, 409].includes(status)) return;
            try {
                await pause(error instanceof LocationConsoleBotError ? error.retryAfter : 1500, undefined, { signal });
            } catch (waitError) {
                if (!signal.aborted) throw waitError;
            }
        }
    }
}

module.exports = { createLocationConsoleBotRequest, checkLocationConsoleBot, runLocationConsoleBotPolling };
