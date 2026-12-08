'use strict';

// The standalone fixture uses local state unless given an isolated CRM test store.
const { createHash, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs/promises');
const { createServer: createIpcServer } = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const { createPilotDiagnosticIngest } = require('./location-console-pilot-diagnostics');
const { createFixtureTelegramBinding } = require('./location-console-telegram-binding');
const { createLocationConsoleAudioRouting } = require('../../services/locationConsoleAudioRouting');
const { createLocationConsoleAudioControlRouter } = require('../../services/locationConsoleAudioControlRouter');
const { createLocationConsoleAudioDeviceRouter } = require('../../services/locationConsoleAudioDeviceRouter');
const {
    createRoutedLocationConsoleTelegram, createLocationConsoleTelegramUpdateHandler,
} = require('../../services/locationConsoleTelegram');

const requestOperations = new Map([
    ['/poll', 'audio-poll'],
    ['/diagnostics', 'diagnostics'],
    ['/music-control', 'music-control'],
    ['/announcements', 'announcement'],
    ['/announcements/:requestId/status', 'announcement-status'],
    ['/audio/telegram-binding', 'telegram-binding'],
    ['/fixture/telegram', 'telegram-fixture'],
]);
const stateCodes = new Set(['EACCES', 'EBUSY', 'EEXIST', 'EIO', 'EISDIR', 'EMFILE', 'ENOENT', 'ENOSPC', 'EPERM', 'EROFS']);
const stateOperations = new Set(['open', 'read', 'write', 'fsync', 'close', 'rename']);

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

async function replaceRouteState(temp, stateFile) {
    const retryDelays = [25, 75, 200];
    for (const wait of retryDelays) {
        try {
            await fs.rename(temp, stateFile);
            return;
        } catch (error) {
            if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
            await delay(wait);
        }
    }
    await fs.rename(temp, stateFile);
}

function createFixtureStore(stateFile) {
    let previous = Promise.resolve();
    let current;
    function transact(change) {
        const work = previous.then(async () => {
            if (current === undefined) {
                try {
                    current = JSON.parse(await fs.readFile(stateFile, 'utf8'));
                } catch (error) {
                    if (error.code !== 'ENOENT') throw error;
                    current = null;
                }
            }
            const { result, nextState } = change(structuredClone(current));
            if (nextState && JSON.stringify(nextState) !== JSON.stringify(current)) {
                const temp = stateFile + '.tmp';
                const durable = state => {
                    if (!state) return null;
                    const { peers, ...route } = state.route;
                    return JSON.stringify(route);
                };
                const file = await fs.open(temp, 'w');
                try {
                    await file.writeFile(JSON.stringify(nextState));
                    if (durable(nextState) !== durable(current)) await file.sync();
                } finally {
                    await file.close();
                }
                await replaceRouteState(temp, stateFile);
                current = nextState;
            }
            return result;
        });
        previous = work.catch(() => {});
        return work;
    }
    return {
        initialize(scopeId, initial) {
            return transact(state => {
                if (state) {
                    if (state.scopeId !== scopeId || state.route.peers.some((peer, index) => peer.id !== initial.peers[index].id))
                        throw new Error('The fixture state belongs to a different location or device pair.');
                    return { result: false };
                }
                return { result: true, nextState: { scopeId, route: initial } };
            });
        },
        transact(scopeId, change) {
            return transact(state => {
                if (state?.scopeId !== scopeId) throw new Error('Unknown test location.');
                return { result: change(state.route), nextState: state };
            });
        },
    };
}

function matches(header, secret) {
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
    const digest = value => createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(header.slice(7)), digest(secret));
}

async function createLocationConsolePilot({ stateDirectory, scopeId, primary, reserve, operatorToken,
    telegramFixtureToken, telegramActor, adminToken, readTelegramBotStatus, telegramCrmAccess, routeStore, onError = () => {} }) {
    const credentials = [primary.token, reserve.token, operatorToken, telegramFixtureToken];
    if (adminToken !== undefined) credentials.push(adminToken);
    if (credentials.some(value => typeof value !== 'string' || !/^[A-Za-z0-9_-]{24,160}$/.test(value))
        || new Set(credentials).size !== credentials.length) throw new Error('Provide distinct fixture credentials.');
    if (!telegramActor || !/^\d+$/.test(telegramActor.senderId) || !/^-?\d+$/.test(telegramActor.chatId))
        throw new Error('Use a configured synthetic Telegram actor and chat.');

    await fs.mkdir(stateDirectory, { recursive: true });
    const routing = createLocationConsoleAudioRouting(routeStore ?? createFixtureStore(path.join(stateDirectory, 'route-state.json')));
    await routing.initialize(scopeId, { primaryId: primary.id, reserveId: reserve.id, ownerId: primary.id });

    const bindings = await createFixtureTelegramBinding(path.join(stateDirectory, 'telegram-binding.json'), telegramActor);
    const ingestDiagnostics = await createPilotDiagnosticIngest(path.join(stateDirectory, 'diagnostics.json'));
    const app = express();
    app.disable('x-powered-by');
    app.use('/audio', createLocationConsoleAudioDeviceRouter({
        routing, ingestDiagnostics,
        authenticateDevice(req, res, next) {
            const device = [primary, reserve].find(item => matches(req.headers.authorization, item.token));
            if (!device) return res.sendStatus(401);
            req.locationAudioDevice = { scopeId, deviceId: device.id };
            next();
        },
    }));
    app.use('/audio', createLocationConsoleAudioControlRouter({
        routing,
        authenticateOperator(req, res, next) {
            if (!matches(req.headers.authorization, operatorToken)) return res.sendStatus(401);
            req.locationAudioOperator = { scopeId, actorId: 'fixture-operator', canSelect: true, canPlay: true };
            next();
        },
    }));

    if (adminToken) {
        const authenticateAdmin = (req, res, next) => {
            if (!matches(req.headers.authorization, adminToken)) return res.sendStatus(401);
            res.set('Cache-Control', 'private, no-store');
            next();
        };
        const bindingResponse = binding => readTelegramBotStatus
            ? { ...binding, botStatus: readTelegramBotStatus() } : binding;
        app.get('/audio/telegram-binding', authenticateAdmin, (_req, res) => res.json(bindingResponse(bindings.read())));
        app.put('/audio/telegram-binding', authenticateAdmin, express.json({ limit: '1kb' }), async (req, res, next) => {
            try {
                const result = await bindings.replace(req.body);
                if (result.status === 'invalid') return res.sendStatus(400);
                if (result.status === 'conflict') return res.sendStatus(409);
                return res.json(bindingResponse(result.binding));
            } catch (error) { return next(error); }
        });
    }

    const matchedBinding = actor => {
        const binding = bindings.read();
        return binding.enabled && actor.senderId === binding.senderId && actor.chatId === binding.chatId ? binding : null;
    };
    function createTelegramHandler(telegramRequest) {
        if (telegramCrmAccess) {
            const { createCrmLocationConsoleTelegram } = require('../../services/locationConsoleTelegramCrmAccess');
            return createCrmLocationConsoleTelegram({
                ...telegramCrmAccess, routing, telegramRequest,
                readBindings: async () => [{ ...bindings.read(), id: scopeId, name: 'Тестова локація Event Genix' }],
            });
        }
        const panel = createRoutedLocationConsoleTelegram({
            routing,
            lookupBinding: async (actor, location) => {
                const binding = matchedBinding(actor);
                return binding && location === scopeId
                    ? { operatorId: 'fixture-operator', canPlay: true, revision: binding.revision } : null;
            },
        });
        return createLocationConsoleTelegramUpdateHandler({
            panel,
            listLocations: async actor => matchedBinding(actor) ? [{ id: scopeId, name: 'Тестова локація Event Genix' }] : [],
            telegramRequest,
        });
    }

    const { AsyncLocalStorage } = require('node:async_hooks');
    const outgoing = new AsyncLocalStorage();
    const handleUpdate = createTelegramHandler(async (method, payload) => outgoing.getStore().push({ method, payload }));
    app.locals.createTelegramHandler = createTelegramHandler;
    app.post('/fixture/telegram', (req, res, next) => {
        if (!matches(req.headers.authorization, telegramFixtureToken)) return res.sendStatus(401);
        next();
    }, express.json({ limit: '16kb' }), async (req, res, next) => {
        try {
            const replies = [];
            const handled = await outgoing.run(replies, () => handleUpdate(req.body));
            res.set('Cache-Control', 'private, no-store').json({ handled, replies });
        } catch (error) {
            next(error);
        }
    });
    app.use((error, req, res, _next) => {
        const status = error.status === 400 || error.status === 413 ? error.status : 500;
        const route = req.route?.path;
        const operation = Array.isArray(route) && route.includes('/select')
            ? 'audio-route' : requestOperations.get(route) ?? 'unknown';
        const code = stateCodes.has(error.code) ? error.code : status === 400 ? 'invalid-body'
            : status === 413 ? 'body-limit' : 'unexpected';
        const fileOperation = stateOperations.has(error.syscall) ? error.syscall : undefined;
        onError({ operation, status, code, ...(fileOperation && { fileOperation }) });
        res.sendStatus(status);
    });
    return app;
}

module.exports = { createLocationConsolePilot, createPilotErrorJournal, lockPilotStateDirectory };
