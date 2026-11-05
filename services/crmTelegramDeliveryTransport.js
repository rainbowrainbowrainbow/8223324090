'use strict';

const MAX_RESPONSE_BYTES = 64 * 1024;
const rejectBeforeSend = () => ({ accepted: false, definitelyNotSent: true, retryable: false,
    code: 'CRM_TELEGRAM_PRE_SEND_REJECTED' });
const unknownOutcome = () => ({ accepted: false, definitelyNotSent: false, retryable: false,
    code: 'CRM_TELEGRAM_OUTCOME_UNKNOWN' });

function positiveId(value) {
    if (!['number', 'string'].includes(typeof value)) return null;
    const text = String(value ?? '');
    return /^[1-9][0-9]{0,15}$/.test(text) && BigInt(text) <= BigInt(Number.MAX_SAFE_INTEGER) ? text : null;
}

function withinCharacterLimit(text, maximum) {
    if (text.length > maximum * 2) return false;
    let count = 0;
    for (const character of text) {
        if (++count > maximum) return false;
    }
    return true;
}

function messageBody(rendered, chatId) {
    if (!rendered || typeof rendered !== 'object'
        || Object.keys(rendered).some(key => !['text', 'replyMarkup'].includes(key))
        || typeof rendered.text !== 'string' || !rendered.text.trim()
        || !withinCharacterLimit(rendered.text, 4096) || rendered.text.includes('\0')) throw new Error('INVALID_MESSAGE');
    // Plain text only. The renderer cannot override routing, enable paid
    // broadcasts, add links/entities or select another Bot API method.
    const body = { chat_id: chatId, text: rendered.text, allow_paid_broadcast: false,
        link_preview_options: { is_disabled: true } };
    if (rendered.replyMarkup !== undefined) {
        const markup = rendered.replyMarkup;
        if (!markup || Object.keys(markup).length !== 1 || !Array.isArray(markup.inline_keyboard)
            || !markup.inline_keyboard.length || markup.inline_keyboard.length > 8) throw new Error('INVALID_KEYBOARD');
        body.reply_markup = { inline_keyboard: markup.inline_keyboard.map(row => {
            if (!Array.isArray(row) || !row.length || row.length > 8) throw new Error('INVALID_KEYBOARD');
            return row.map(button => {
                if (!button || Object.keys(button).some(key => !['text', 'callback_data'].includes(key))
                    || typeof button.text !== 'string' || !button.text.trim() || !withinCharacterLimit(button.text, 128)
                    || typeof button.callback_data !== 'string' || !button.callback_data || button.callback_data.length > 64
                    || Buffer.byteLength(button.callback_data, 'utf8') > 64) throw new Error('INVALID_KEYBOARD');
                return { text: button.text, callback_data: button.callback_data };
            });
        }) };
    }
    return body;
}

function bounded(action, signal) {
    return new Promise((resolve, reject) => {
        const abort = () => reject(new Error('TRANSPORT_ABORTED'));
        if (signal.aborted) { abort(); return; }
        signal.addEventListener('abort', abort, { once: true });
        Promise.resolve().then(action).then(resolve, reject)
            .finally(() => signal.removeEventListener('abort', abort));
    });
}

async function readResponse(response, signal, controller) {
    if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES) throw new Error('RESPONSE_TOO_LARGE');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('RESPONSE_MISSING');
    const chunks = [];
    let total = 0;
    let complete = false;
    try {
        while (true) {
            const part = await bounded(() => reader.read(), signal);
            if (part.done) { complete = true; break; }
            total += part.value.byteLength;
            if (total > MAX_RESPONSE_BYTES) { controller.abort(); throw new Error('RESPONSE_TOO_LARGE'); }
            chunks.push(part.value);
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } finally {
        if (!complete) reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

// No environment-key discovery, scheduling, recipient lookup or activation.
// The cutover operator must supply an approved bot, renderer and owner route.
function createTelegramDeliveryTransport({ token, renderMessage, fetch: fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
    if (typeof token !== 'string' || token.length > 256 || !/^[1-9][0-9]{0,19}:[A-Za-z0-9_-]{20,}$/.test(token)
        || typeof renderMessage !== 'function' || typeof fetchImpl !== 'function'
        || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000) {
        throw new Error('CRM_TELEGRAM_TRANSPORT_CONFIG_INVALID');
    }
    return async function transport({ event, recipient, signal: callerSignal } = {}) {
        if (typeof event?.event_id !== 'string' || !event.event_id.trim() || event.event_id.length > 256
            || !positiveId(event.owner_user_id)
            || positiveId(recipient?.ownerUserId) !== positiveId(event.owner_user_id)
            || !positiveId(recipient?.chatId)
            || (callerSignal !== undefined && !(callerSignal instanceof AbortSignal))
            || callerSignal?.aborted) return rejectBeforeSend();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
        let requestStarted = false;
        try {
            const rendered = await bounded(() => renderMessage(event), signal);
            const body = messageBody(rendered, positiveId(recipient.chatId));
            if (signal.aborted) return rejectBeforeSend();
            requestStarted = true;
            // Exactly one request. Bot API sendMessage has no deduplication
            // guarantee for our event ID; timeout/5xx/malformed replies must
            // therefore remain unknown and must never be automatically resent.
            const response = await bounded(() => fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body), signal, redirect: 'error'
            }), signal);
            const data = await readResponse(response, signal, controller);
            if (response.status >= 200 && response.status < 300 && data.ok === true
                && Number.isSafeInteger(data.result?.message_id) && data.result.message_id > 0
                && data.result.chat?.type === 'private'
                && positiveId(data.result.chat.id) === positiveId(recipient.chatId)) {
                return { accepted: true, providerReceipt: { provider: 'telegram', messageId: data.result.message_id } };
            }
            if (data.ok === false && response.status === data.error_code
                && [400, 401, 403, 404, 429].includes(data.error_code)) {
                if (data.error_code === 429) {
                    const delay = data.parameters?.retry_after;
                    if (!Number.isSafeInteger(delay) || delay < 1 || delay > 86400) return unknownOutcome();
                    return { accepted: false, definitelyNotSent: true, retryable: true,
                        retryAfterSeconds: delay, code: 'CRM_TELEGRAM_RATE_LIMITED' };
                }
                return { accepted: false, definitelyNotSent: true, retryable: false, code: 'CRM_TELEGRAM_REJECTED' };
            }
            return unknownOutcome();
        } catch {
            // Never expose an exception, URL/token, rendered task or raw API
            // description through the delivery result or logs.
            return requestStarted ? unknownOutcome() : rejectBeforeSend();
        } finally {
            clearTimeout(timer);
            controller.abort();
        }
    };
}

module.exports = { createTelegramDeliveryTransport };
