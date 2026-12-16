'use strict';

const { createLocationConsoleBotRequest, checkLocationConsoleBot,
    runLocationConsoleBotPolling } = require('../services/locationConsoleTelegramPolling');
const { parsePostgresUrl } = require('./test-db-safety');

function readConfig(env) {
    if (env.NODE_ENV !== 'test') throw new Error('The staging Telegram worker requires test mode.');
    const { EVENT_GENIX_STAGING_TELEGRAM_SCOPE: id, EVENT_GENIX_STAGING_TELEGRAM_NAME: name,
        EVENT_GENIX_STAGING_TELEGRAM_SENDER: senderId, EVENT_GENIX_STAGING_TELEGRAM_CHAT: chatId,
        EVENT_GENIX_STAGING_TELEGRAM_BOT_TOKEN: token, EVENT_GENIX_STAGING_TELEGRAM_BOT_USERNAME: botUsername } = env;
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id ?? '') || !name?.trim() || name.length > 120
        || !/^[1-9][0-9]{0,15}$/.test(senderId ?? '') || !/^-?[1-9][0-9]{0,15}$/.test(chatId ?? '')
        || !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token ?? '')
        || !/^[A-Za-z0-9_]{5,32}$/.test(botUsername ?? '')) {
        throw new Error('Configure one staging location, Telegram account, chat, bot token and exact bot username.');
    }
    return { binding: { id, name, senderId, chatId, enabled: true, revision: 1 }, token, botUsername };
}

const blockingChecks = new Set(['unauthorized', 'bot-mismatch', 'identity-unavailable', 'webhook-active']);

async function runStagingTelegram({ pool, config, request, signal, onError = () => {} }) {
    const { createLocationConsoleAudioRouting, createPgAudioRouteStore } = require('../services/locationConsoleAudioRouting');
    const { createLocationConsolePermissions } = require('../services/locationConsolePermissions');
    const { createCrmLocationConsoleTelegram } = require('../services/locationConsoleTelegramCrmAccess');
    const { createLocationConsoleTelegramBinding } = require('../services/locationConsoleTelegramBinding');
    const { createPgAnnouncementLibrary } = require('../services/locationConsoleAnnouncementLibrary');
    const { createAnnouncementGenerator, createGeminiSynthesizer, createPgGeneratedSoundStore,
        readSlotCapacity } = require('../services/locationConsoleAnnouncementGenerator');
    const { createPgAnnouncementImportStore, createAnnouncementImportService } = require('../services/locationConsoleAnnouncementImport');
    const { normalizeRoleList } = require('../services/accountAccessPolicy');
    const routing = createLocationConsoleAudioRouting(createPgAudioRouteStore(pool));
    const permissions = createLocationConsolePermissions({ pool });
    const bindings = createLocationConsoleTelegramBinding(pool);
    // Same library services as the CRM webhook, so the staging bot shows the library buttons.
    const announcementLibrary = createPgAnnouncementLibrary(pool);
    const generator = createAnnouncementGenerator({
        library: announcementLibrary, routing, synthesizer: createGeminiSynthesizer(),
        sounds: createPgGeneratedSoundStore(pool), slotCapacity: readSlotCapacity(),
    });
    const importer = createAnnouncementImportService({
        store: createPgAnnouncementImportStore(pool, { library: announcementLibrary }), routing, library: announcementLibrary,
    });
    const lock = await pool.connect();
    const scope = config.binding.id;
    const keys = ['event-genix-staging-telegram:' + config.token.split(':')[0], 'event-genix-telegram-location:' + scope];
    const lost = new AbortController();
    const rejected = new AbortController();
    const workerSignal = AbortSignal.any([signal, lost.signal, rejected.signal]);
    const loseOwnership = () => lost.abort(new Error('Staging Telegram worker lost its database connection.'));
    lock.on('error', loseOwnership);
    const acquired = [];
    let checked, checkResult, retryCheckAt;
    async function verifyBinding(current) {
        checked = current;
        await bindings.recordStatus(scope, current.revision, 'connecting');
        checkResult = await checkLocationConsoleBot({
            request: (method, payload) => request(method, payload, workerSignal), ...current, botUsername: config.botUsername,
        });
        retryCheckAt = Date.now() + 30_000;
        const state = { unauthorized: 'access-denied', 'bot-mismatch': 'access-denied', 'chat-unavailable': 'chat-unavailable',
            'webhook-active': 'webhook-active', ready: 'connecting' }[checkResult] ?? 'retrying';
        if (!workerSignal.aborted) await bindings.recordStatus(scope, current.revision, state);
    }
    try {
        for (const key of keys) {
            const { rows: [{ available }] } = await lock.query(
                'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS available', [key]);
            if (!available) throw new Error('The staging Telegram bot or location already has a worker.');
            acquired.push(key);
        }
        await routing.status(scope);
        await bindings.seed(scope, config.binding);
        if (signal.aborted) return;
        await verifyBinding(await bindings.read(scope));
        if (lost.signal.aborted) throw lost.signal.reason;
        if (signal.aborted) return;
        if (blockingChecks.has(checkResult)) throw new Error('Staging Telegram bot check failed: ' + checkResult);
        const handleUpdate = createCrmLocationConsoleTelegram({
            pool, routing, readBindings: async () => {
                const current = await bindings.read(scope);
                return current?.revision === checked.revision && checkResult === 'ready'
                    ? [{ ...current, id: scope, name: config.binding.name }] : [];
            },
            playbackGrantRevision: permissions.playbackGrantRevision,
            telegramRequest: (method, payload) => request(method, payload, workerSignal),
            botUsername: config.botUsername,
            generator, importer,
            // Same roles as the CRM (admin, director; creator passes everywhere).
            isLibraryManager: user => normalizeRoleList(user).some(role => ['creator', 'admin', 'director'].includes(role)),
        });
        const pollRequest = async (method, payload, cancel) => {
            const current = await bindings.read(scope);
            if (current.revision !== checked.revision || checkResult !== 'ready' && Date.now() >= retryCheckAt)
                await verifyBinding(current);
            if (blockingChecks.has(checkResult)) {
                const error = new Error('Staging Telegram bot check failed: ' + checkResult);
                rejected.abort(error);
                throw error;
            }
            try {
                const updates = await request(method, payload, cancel);
                if (!workerSignal.aborted) {
                    const state = checkResult === 'ready' && Array.isArray(updates) ? 'receiving'
                        : checkResult === 'chat-unavailable' ? 'chat-unavailable' : 'retrying';
                    await bindings.recordStatus(scope, checked.revision, state);
                }
                return updates;
            } catch (error) {
                if (!workerSignal.aborted) {
                    const state = error.statusCode === 409 ? 'polling-conflict'
                        : [401, 403].includes(error.statusCode) ? 'access-denied' : 'retrying';
                    await bindings.recordStatus(scope, checked.revision, state);
                }
                throw error;
            }
        };
        await runLocationConsoleBotPolling({ request: pollRequest, handleUpdate, signal: workerSignal, onError });
        if (lost.signal.aborted) throw lost.signal.reason;
        if (rejected.signal.aborted) throw rejected.signal.reason;
    } finally {
        if (checked && signal.aborted && !lost.signal.aborted)
            await bindings.recordStatus(scope, checked.revision, 'offline').catch(() => {});
        for (const key of acquired.reverse()) {
            if (lost.signal.aborted) break;
            try { await lock.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]); }
            catch { loseOwnership(); }
        }
        lock.removeListener('error', loseOwnership);
        lock.release(lost.signal.aborted);
    }
}

async function main(env, args, makeRequest = createLocationConsoleBotRequest) {
    const checkOnly = args.length === 1 && args[0] === '--check';
    if (args.length && !checkOnly) throw new Error('Use --check or launch the staging Telegram worker without arguments.');
    const config = readConfig(env);
    const request = makeRequest({ token: config.token });
    if (checkOnly) {
        const state = await checkLocationConsoleBot({ request, ...config.binding, botUsername: config.botUsername });
        if (state !== 'ready') throw new Error('Staging Telegram bot check failed: ' + state);
        return state;
    }
    const database = parsePostgresUrl(env.EVENT_GENIX_STAGING_TELEGRAM_DATABASE_URL);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname)
        || !/(?:^|[_-])(?:test|staging|disposable)(?:[_-]|$)/i.test(decodeURIComponent(database.pathname.slice(1)))) {
        throw new Error('Use a dedicated local staging Telegram database.');
    }
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: database.href, connectionTimeoutMillis: 3000, statement_timeout: 3000 });
    pool.on('error', () => console.error('Staging Telegram database connection lost.'));
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        await runStagingTelegram({ pool, config, request,
            signal: controller.signal, onError: code => console.error('Staging Telegram:', code) });
    } finally {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        await pool.end();
    }
}

if (require.main === module) main(process.env, process.argv.slice(2)).then(state => {
    if (state === 'ready') console.log('Staging Telegram bot and chat are ready.');
}).catch(error => {
    console.error('Staging Telegram worker stopped:', error.message);
    process.exitCode = 1;
});

module.exports = { main, readConfig, runStagingTelegram };
