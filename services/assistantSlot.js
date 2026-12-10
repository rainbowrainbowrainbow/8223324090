'use strict';

/**
 * services/assistantSlot.js — the single plug-in point for a CRM AI agent.
 *
 * Business code (chat bot, task engine, webhooks) talks to an agent only
 * through this module. With no provider registered the assistant is
 * disabled and every call is a safe no-op, so business flows never depend
 * on an agent being present.
 *
 * A future agent is one adapter file (for example services/assistants/<name>.js)
 * that calls register(provider) once at startup. Provider shape:
 *   {
 *     name: string,
 *     reply({ text, username, history, channelId }) -> Promise<{ message, suggestions? } | null>,
 *     onTaskEvent?(event) -> void                 // fire-and-forget, after commit
 *   }
 */

const { createLogger } = require('../utils/logger');

const log = createLogger('AssistantSlot');

const DISABLED_MESSAGE = '🤖 Помічник тимчасово вимкнений.';

let provider = null;

function register(nextProvider) {
    if (!nextProvider || typeof nextProvider.reply !== 'function') {
        throw new TypeError('Assistant provider must implement reply()');
    }
    provider = nextProvider;
    log.info(`Assistant provider registered: ${nextProvider.name || 'unnamed'}`);
}

function unregister() {
    provider = null;
}

function isEnabled() {
    return provider !== null;
}

function providerName() {
    return provider ? (provider.name || 'unnamed') : null;
}

async function reply(input = {}) {
    if (!provider) return null;
    return provider.reply(input);
}

function onTaskEvent(event) {
    if (!provider || typeof provider.onTaskEvent !== 'function') return;
    try {
        Promise.resolve(provider.onTaskEvent(event)).catch(err => {
            log.error(`Assistant task event error: ${err.message}`);
        });
    } catch (err) {
        log.error(`Assistant task event error: ${err.message}`);
    }
}

module.exports = {
    register,
    unregister,
    isEnabled,
    providerName,
    reply,
    onTaskEvent,
    DISABLED_MESSAGE
};
