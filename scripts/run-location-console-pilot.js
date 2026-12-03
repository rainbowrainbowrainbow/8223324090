'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createServer } = require('node:https');
const { createServer: createIpcServer } = require('node:net');
const { createLocationConsolePilot } = require('../tests/fixtures/location-console-pilot');
const { createPgAudioRouteStore } = require('../services/locationConsoleAudioRouting');
const { createLocationConsoleBotRequest, checkLocationConsoleBot,
    runLocationConsoleBotPolling } = require('../services/locationConsoleTelegramPolling');

function createPilotErrorJournal(directory, maxBytes = 256 * 1024) {
    const current = path.join(directory, 'coordinator-errors.jsonl');
    const previous = path.join(directory, 'coordinator-errors.previous.jsonl');
    let pending = 0;
    let sequence = Promise.resolve();
    return function record(event) {
        if (pending >= 64) return sequence;
        const line = JSON.stringify({ time: new Date().toISOString(), ...event }) + '\n';
        const bytes = Buffer.byteLength(line);
        if (bytes > maxBytes) return sequence;
        pending++;
        sequence = sequence.then(async () => {
            const size = await fs.stat(current).then(stat => stat.size, error => {
                if (error.code === 'ENOENT') return 0;
                throw error;
            });
            if (size + bytes > maxBytes) await fs.rename(current, previous);
            await fs.appendFile(current, line, { encoding: 'utf8', mode: 0o600 });
        }).catch(() => {
            console.error('Pilot error journal unavailable.');
        }).finally(() => pending--);
        return sequence;
    };
}

async function lockPilotStateDirectory(directory) {
    if (!['win32', 'linux'].includes(process.platform)) return null;
    await fs.mkdir(directory, { recursive: true });
    const canonical = await fs.realpath(directory);
    const identity = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    const key = 'event-genix-pilot-' + createHash('sha256').update(identity).digest('hex');
    const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + key : '\0' + key;
    const lock = createIpcServer(socket => socket.destroy());
    try {
        await new Promise((resolve, reject) => {
            lock.once('error', reject);
            lock.listen(address, resolve);
        });
    } catch (error) {
        if (error.code === 'EADDRINUSE') throw new Error('Another pilot coordinator is using this state directory.');
        throw error;
    }
    return lock;
}

async function createPilotCrmAccess(env, onDatabaseError) {
    const configuredPort = env.EVENT_GENIX_PILOT_CRM_TEST_DB_PORT;
    const password = env.EVENT_GENIX_PILOT_CRM_TEST_DB_PASSWORD;
    if (configuredPort === undefined && password === undefined) return undefined;
    if (env.NODE_ENV !== 'test' || (env.EVENT_GENIX_PILOT_HOST ?? '127.0.0.1') !== '127.0.0.1')
        throw new Error('CRM permissions require test mode and a loopback-only coordinator.');
    const port = Number(configuredPort);
    if (!/^[1-9]\d{0,4}$/.test(configuredPort ?? '') || port > 65535 || !password)
        throw new Error('Configure both the test CRM database port and password.');
    const { Pool } = require('pg');
    const { createLocationConsolePermissions } = require('../services/locationConsolePermissions');
    const pool = new Pool({
        host: '127.0.0.1', port, user: 'eg_tg_fixture', database: 'postgres', password,
        connectionTimeoutMillis: 3000, statement_timeout: 3000, allowExitOnIdle: true,
    });
    pool.on('error', onDatabaseError);
    try {
        await pool.query('SELECT 1 FROM telegram_crm_bindings LIMIT 0');
        await pool.query('SELECT 1 FROM location_console_audio_permissions LIMIT 0');
    } catch {
        await pool.end();
        throw new Error('The isolated CRM database is unavailable or not initialized.');
    }
    return { pool, playbackGrantRevision: createLocationConsolePermissions({ pool }).playbackGrantRevision };
}

async function main() {
    if (process.env.NODE_ENV === 'production') throw new Error('This coordinator only supports test data.');
    const env = process.env;
    const botToken = env.EVENT_GENIX_PILOT_BOT_TOKEN;
    if (process.argv[2] === '--check-telegram' && process.argv.length === 3) {
        if (!botToken) throw new Error('The dedicated pilot Telegram bot token is not configured.');
        const status = await checkLocationConsoleBot({
            request: createLocationConsoleBotRequest({ token: botToken }),
            senderId: env.EVENT_GENIX_PILOT_TELEGRAM_SENDER, chatId: env.EVENT_GENIX_PILOT_TELEGRAM_CHAT,
        });
        const errors = {
            'invalid-binding': 'Configure valid numeric sender and chat IDs for the pilot.',
            'webhook-active': 'The test bot has an active webhook. Select a dedicated bot that is available for polling.',
            'unauthorized': 'Telegram rejected the pilot bot token.',
            'chat-unavailable': 'The test bot cannot access the configured test chat.',
            'unavailable': 'Telegram could not verify the pilot bot. Check the connection and try again.',
        };
        if (status !== 'ready') throw new Error(errors[status]);
        console.log('Pilot Telegram: no active webhook and the configured test chat is accessible.');
        return;
    }
    if (process.argv.length > 2) throw new Error('Supported option: --check-telegram.');
    if (botToken && (!env.EVENT_GENIX_PILOT_TELEGRAM_SENDER || !env.EVENT_GENIX_PILOT_TELEGRAM_CHAT))
        throw new Error('Configure the pilot Telegram sender and chat before starting the bot.');
    const botRequest = botToken ? createLocationConsoleBotRequest({ token: botToken }) : null;
    let botStatus = botRequest ? 'connecting' : 'simulation';
    const port = Number(env.EVENT_GENIX_PILOT_PORT ?? 8443);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid test listener port.');
    const destination = env.EVENT_GENIX_PILOT_STATE;
    if (!destination || !path.isAbsolute(destination)) throw new Error('A dedicated absolute fixture state path is required.');
    const [cert, key] = await Promise.all([
        fs.readFile(env.EVENT_GENIX_PILOT_TLS_CERT), fs.readFile(env.EVENT_GENIX_PILOT_TLS_KEY),
    ]);
    // Keep the lock for the lifetime of this process, including any in-flight state writes during shutdown.
    const lock = await lockPilotStateDirectory(destination);
    lock?.unref();
    const recordError = createPilotErrorJournal(destination);
    const telegramCrmAccess = await createPilotCrmAccess(env, () => {
        console.error('Pilot CRM database connection lost.');
        return recordError({ source: 'crm', code: 'database-connection-lost' });
    });
    const app = await createLocationConsolePilot({
        stateDirectory: destination,
        scopeId: env.EVENT_GENIX_PILOT_LOCATION ?? 'fixture-location',
        primary: { id: env.EVENT_GENIX_PILOT_PRIMARY_ID, token: env.EVENT_GENIX_PILOT_PRIMARY_TOKEN },
        reserve: { id: env.EVENT_GENIX_PILOT_RESERVE_ID, token: env.EVENT_GENIX_PILOT_RESERVE_TOKEN },
        operatorToken: env.EVENT_GENIX_PILOT_OPERATOR_TOKEN,
        telegramFixtureToken: env.EVENT_GENIX_PILOT_TELEGRAM_TOKEN,
        adminToken: env.EVENT_GENIX_PILOT_ADMIN_TOKEN,
        readTelegramBotStatus: () => botStatus,
        telegramCrmAccess,
        routeStore: telegramCrmAccess ? createPgAudioRouteStore(telegramCrmAccess.pool) : undefined,
        telegramActor: { senderId: env.EVENT_GENIX_PILOT_TELEGRAM_SENDER ?? '701001', chatId: env.EVENT_GENIX_PILOT_TELEGRAM_CHAT ?? '701001' },
        onError: details => {
            console.error('Pilot request:', JSON.stringify(details));
            return recordError({ source: 'request', ...details });
        },
    });
    const server = createServer({ cert, key }, app);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, env.EVENT_GENIX_PILOT_HOST ?? '127.0.0.1', resolve);
    });
    console.log('Pilot listening on port ' + server.address().port);
    if (botRequest) {
        const controller = new AbortController();
        const stop = () => { controller.abort(); server.close(); };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        const request = async (method, payload) => {
            try {
                const result = await botRequest(method, payload, controller.signal);
                if (method === 'getUpdates') botStatus = Array.isArray(result) ? 'receiving' : 'retrying';
                return result;
            } catch (error) {
                if (method === 'getUpdates' && !controller.signal.aborted) {
                    const reason = error.statusCode;
                    botStatus = reason === 409 ? 'polling-conflict'
                        : [401, 403].includes(reason) ? 'access-denied' : 'retrying';
                }
                throw error;
            }
        };
        await runLocationConsoleBotPolling({
            request,
            handleUpdate: app.locals.createTelegramHandler(request),
            signal: controller.signal,
            onError: code => {
                console.error('Pilot Telegram:', code);
                return recordError({ source: 'telegram', code });
            },
        });
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error('Pilot startup failed:', error.message);
        process.exitCode = 1;
    });
}

module.exports = { createPilotErrorJournal, lockPilotStateDirectory };
