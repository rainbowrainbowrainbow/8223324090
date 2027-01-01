'use strict';

const express = require('express');
const { createLocationConsoleAuditPilot } = require('../services/locationConsoleAuditPilot');
const { createLocationConsoleAudioControlRouter } = require('../services/locationConsoleAudioControlRouter');
const { createLocationConsoleAudioWebRouter } = require('../services/locationConsoleAudioWebRouter');
const { createLocalOfflinePermitPilot } = require('../services/locationConsoleOfflinePermitPilot');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const printOrders = require('../services/certificatePrintOrders');
const { createMemoryLoginState, createPgLoginState } = require('../services/locationConsoleLoginState');
const { createLocationConsoleStagingAudio } = require('../services/locationConsoleStagingAudio');

const SESSION_PATH = '/location-console/session';
const CALLBACK_PATH = '/event-genix/operator/callback';
const TOKEN_PREFIX = 'egwin_';
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const NONCE = /^[a-zA-Z0-9_-]{43}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '::ffff:127.0.0.1']);
const newNonce = () => randomBytes(32).toString('base64url');
const literal = (value, pattern) => typeof value === 'string' && pattern.test(value);
const asyncRoute = handler => (req, res, next) => handler(req, res, next).catch(next);

function readPilotConfig(env) {
    if (!['development', 'test'].includes(env.NODE_ENV) || !env.EVENT_GENIX_WINDOWS_AUTH_LOCAL) return null;
    let config;
    try { config = JSON.parse(env.EVENT_GENIX_WINDOWS_AUTH_LOCAL); } catch { config = null; }
    if (!literal(config?.deviceId, ID) || !literal(config?.locationId, ID)
        || typeof config.locationName !== 'string' || !config.locationName.trim() || config.locationName.length > 120
        || !Array.isArray(config.operatorIds) || !config.operatorIds.length
        || !config.operatorIds.every(id => literal(id, /^[1-9][0-9]{0,14}$/))) {
        throw new Error('Invalid EVENT_GENIX_WINDOWS_AUTH_LOCAL pilot configuration');
    }
    return { ...config, operatorIds: new Set(config.operatorIds) };
}

function isLocalRequest(req) {
    return LOOPBACK.has(req.socket.remoteAddress) && LOOPBACK.has(req.ip) && LOOPBACK.has(req.hostname);
}

function readStagingOrigin(env) {
    if (env.NODE_ENV !== 'test' || env.EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN === undefined) return null;
    let origin;
    try { origin = new URL(env.EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN); } catch { /* Report invalid configuration below. */ }
    if (origin?.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/'
        || origin.search || origin.hash || !env.EVENT_GENIX_WINDOWS_AUTH_STATE_KEY) {
        throw new Error('Windows staging login requires one HTTPS origin and shared login state.');
    }
    return origin;
}

function validRedirect(value) {
    if (typeof value !== 'string' || value.length > 100) return false;
    try {
        const url = new URL(value);
        return url.protocol === 'http:' && url.hostname === '127.0.0.1'
            && Number(url.port) > 1023 && url.pathname === CALLBACK_PATH
            && url.href === value && value === `http://127.0.0.1:${url.port}${CALLBACK_PATH}`;
    } catch { return false; }
}

function noStore(_req, res, next) {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    next();
}

function fail(res, status, error) {
    return res.status(status).json({ error });
}

function useLocationConsoleAuth(app, {
    env = process.env, authenticateToken, canReadCertificates, isCrmSessionActive, businessContext, onLogin, now = Date.now,
    audioControl, certificatePrintDb, loginStateDb, parkRozvagPilot, isAudioAnnouncer, isAudioLibraryManager, audioWebAudit
}) {
    const config = parkRozvagPilot?.login ?? readPilotConfig(env);
    if (!config) return;
    const stagingOrigin = parkRozvagPilot?.origin ?? readStagingOrigin(env);
    const acceptedHosts = new Set(parkRozvagPilot?.acceptedHosts ?? [stagingOrigin?.host]);
    const acceptsRequest = stagingOrigin
        ? req => req.secure && acceptedHosts.has(req.get('host')?.toLowerCase())
        : isLocalRequest;

    const audit = !stagingOrigin && env.NODE_ENV === 'test' && env.EVENT_GENIX_WINDOWS_AUTH_AUDIT_DIRECTORY
        ? createLocationConsoleAuditPilot({
            directory: env.EVENT_GENIX_WINDOWS_AUTH_AUDIT_DIRECTORY,
            deviceToken: env.EVENT_GENIX_WINDOWS_AUTH_AUDIT_TOKEN || '',
            config, now,
        })
        : null;
    const stateKey = parkRozvagPilot?.stateKey ?? (env.NODE_ENV === 'test' ? env.EVENT_GENIX_WINDOWS_AUTH_STATE_KEY : undefined);
    const scope = [config.deviceId, config.locationId];
    if (stagingOrigin) scope.push(parkRozvagPilot?.loginScopeOrigin ?? stagingOrigin.origin);
    const loginState = stateKey === undefined ? createMemoryLoginState()
        : createPgLoginState(loginStateDb, JSON.stringify(scope), stateKey);
    const telegramWebhookChatId = parkRozvagPilot?.chatId ?? env.EVENT_GENIX_WINDOWS_TELEGRAM_WEBHOOK_CHAT_ID;
    const audioConfiguration = parkRozvagPilot?.audio ?? env.EVENT_GENIX_WINDOWS_AUTH_STAGING_AUDIO;
    const stagingAudio = stagingOrigin && audioConfiguration !== undefined
        ? createLocationConsoleStagingAudio(loginStateDb, config, audioConfiguration, { telegramWebhookChatId })
        : null;
    if (stagingAudio && telegramWebhookChatId !== undefined) {
        const { createLocationConsoleTelegramWebhook } = require('../services/locationConsoleTelegramWebhook');
        app.locals.locationConsoleTelegramWebhook = createLocationConsoleTelegramWebhook({
            env, parkRozvagPilot, pool: loginStateDb, location: config, stagingAudio,
            telegramRequest: require('../services/telegram').telegramRequest, clock: now,
            sendTelegramAudio: require('../services/telegram').sendTelegramAudio,
            // Same role decision as the web pult: only library managers generate and clear.
            isLibraryManager: user => typeof isAudioLibraryManager === 'function' && isAudioLibraryManager(user) === true,
        });
    }
    const canUseOfflineAudio = operatorId => !stagingAudio || stagingAudio.canPlay({ id: operatorId }, config.locationId);
    const stagingSigningKey = parkRozvagPilot ? undefined : env.EVENT_GENIX_WINDOWS_AUTH_STAGING_OFFLINE_SIGNING_KEY;
    const offline = stagingOrigin && stagingSigningKey !== undefined
        ? createLocalOfflinePermitPilot({ issuer: stagingOrigin.href, now, signingKeyPem: stagingSigningKey, loginState,
            isCrmSessionActive: async (operator, session) => config.operatorIds.has(String(operator))
                && await isCrmSessionActive(operator, session) && await canUseOfflineAudio(operator) })
        : !stagingOrigin && env.NODE_ENV === 'test' && env.EVENT_GENIX_WINDOWS_AUTH_OFFLINE_PILOT_ISSUER
            ? createLocalOfflinePermitPilot({ issuer: env.EVENT_GENIX_WINDOWS_AUTH_OFFLINE_PILOT_ISSUER, now, isCrmSessionActive })
            : null;
    const operatorAudio = stagingOrigin ? stagingAudio : audioControl;
    const pilot = express.Router({ caseSensitive: true, strict: true });

    const matchesDevice = params => params.device_id === config.deviceId && params.location_id === config.locationId;

    async function requirePilotOperator(req, res, next) {
        const user = req.user;
        try {
            if (!user?.sessionTokenId || user.imp || user.impBy || user.isDemo || user.qaCreatorLeaseId
                || !config.operatorIds.has(String(user.id)) || !(user.exp * 1000 > now())
                || (!stagingAudio && !canReadCertificates(req))) {
                return fail(res, 403, 'operator_not_allowed');
            }
            if (!await isCrmSessionActive(user.id, user.sessionTokenId)) return fail(res, 401, 'crm_session_inactive');
        } catch (error) {
            return next(error);
        }
        return next();
    }

    const requireConsoleAccess = asyncRoute(async (req, res, next) => {
        if (!stagingAudio || canReadCertificates(req)
            || await stagingAudio.hasAudioAccess(req.user, { locationId: config.locationId })) return next();
        return fail(res, 403, 'operator_not_allowed');
    });

    function requireCertificateAccess(req, res, next) {
        return canReadCertificates(req) ? next() : fail(res, 403, 'certificate_access_denied');
    }

    function applyBusinessContext(req, res, next) {
        if (req.query.businessContext !== undefined || req.query.business_context !== undefined
            || req.body?.businessContext !== undefined || req.body?.business_context !== undefined) {
            return fail(res, 400, 'invalid_business_context');
        }
        req.headers['x-business-context'] = businessContext;
        next();
    }

    const requireWindowsSession = asyncRoute(async (req, res, next) => {
        const match = /^Bearer (egwin_[a-zA-Z0-9_-]{43})$/i.exec(req.get('authorization') || '');
        const session = match && await loginState.get('session', match[1], now());
        if (!session) return fail(res, 401, 'device_session_expired');
        req.locationConsoleSession = session;
        req.headers.authorization = session.authorization;
        next();
    });

    pilot.use(noStore, (req, res, next) => acceptsRequest(req) ? next() : fail(res, 404, 'not_found'));

    pilot.head('/authorize', (_req, res) => res.set('Allow', 'GET, POST').status(405).end());
    pilot.get('/authorize', asyncRoute(async (req, res) => {
        const query = req.query;
        if (query.response_type !== 'code' || query.prompt !== 'select_account' || query.code_challenge_method !== 'S256'
            || !literal(query.code_challenge, NONCE) || !literal(query.state, NONCE) || !validRedirect(query.redirect_uri)) {
            return fail(res, 400, 'invalid_request');
        }
        if (!matchesDevice(query)) return fail(res, 403, 'unregistered_device_or_location');

        const ticket = newNonce();
        if (!await loginState.save('request', ticket, {
            challenge: query.code_challenge, state: query.state, redirect: query.redirect_uri, expiresAt: now() + 5 * 60_000
        }, now())) return fail(res, 503, 'pilot_busy');
        res.set('Content-Security-Policy', [
            "default-src 'none'", "script-src 'self'", "style-src 'unsafe-inline'", "connect-src 'self'",
            "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'"
        ].join('; '));
        return res.type('html').send(`<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Вхід у Event Genix для Windows</title>
<style>
    html { color-scheme: light dark; font: 100%/1.5 system-ui, sans-serif; }
    main { box-sizing: border-box; max-width: 36rem; margin-inline: auto; padding: 1.5rem; }
    h1 { font-size: 1.65rem; }
    button, a { font: inherit; padding: .5rem; display: inline-block; }
    [hidden] { display: none; }
</style>
<script defer src="/js/location-console-login.js"></script>
</head>
<body>
<main data-ticket="${ticket}">
    <h1>Вхід у Event Genix для Windows</h1>
    <p id="login-status" role="status">Перевіряємо сеанс CRM…</p>
    <a href="/" target="_blank" rel="noopener noreferrer">Відкрити CRM у новій вкладці</a>
    <button type="button" id="check-session">Перевірити сеанс CRM</button>
    <button type="button" id="confirm-login" hidden>Підтвердити вхід</button>
    <noscript><p>Увімкніть JavaScript, щоб підтвердити вхід.</p></noscript>
</main>
</body>
</html>`);
    }));

    pilot.post('/authorize', (req, res, next) => {
        const origin = req.get('origin');
        // acceptsRequest already limited staging requests to HTTPS on an accepted host.
        const expectedOrigin = stagingOrigin ? `https://${req.get('host').toLowerCase()}` : `${req.protocol}://${req.get('host')}`;
        if (origin !== expectedOrigin || !req.is('application/json')) return fail(res, 403, 'invalid_origin');
        next();
    }, applyBusinessContext, authenticateToken, requirePilotOperator, requireConsoleAccess, asyncRoute(async (req, res) => {
        const { ticket, action, operatorId } = req.body || {};
        if (!literal(ticket, NONCE) || !['inspect', 'approve'].includes(action)) return fail(res, 400, 'invalid_request');
        const request = await loginState.get('request', ticket, now());
        if (!request) return fail(res, 410, 'login_request_expired');

        const operator = {
            operatorId: String(req.user.id),
            operatorName: req.user.name || req.user.username,
            deviceId: config.deviceId, locationId: config.locationId, locationName: config.locationName
        };
        if (action === 'inspect') return res.json(operator);
        if (operatorId !== operator.operatorId) return fail(res, 409, 'operator_changed');

        const code = newNonce();
        const outcome = await loginState.approve(ticket, code, {
            ...request, operator, authorization: req.get('authorization'), expiresAt: now() + 60_000
        }, now());
        if (outcome === 'expired') return fail(res, 410, 'login_request_expired');
        if (outcome === 'busy') return fail(res, 503, 'pilot_busy');

        const callback = new URL(request.redirect);
        callback.search = new URLSearchParams({ code, state: request.state });
        return res.json({ callback: callback.href });
    }));

    pilot.post('/exchange', express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 6 }), asyncRoute(async (req, res, next) => {
        if (!req.is('application/x-www-form-urlencoded')) return fail(res, 415, 'unsupported_content_type');
        const params = req.body || {};
        if (params.grant_type !== 'authorization_code' || !literal(params.code, NONCE)
            || !literal(params.code_verifier, /^[a-zA-Z0-9._~-]{43,128}$/)) return fail(res, 400, 'invalid_grant');

        const record = await loginState.get('code', params.code, now());
        const challenge = createHash('sha256').update(params.code_verifier).digest('base64url');
        if (!record || !matchesDevice(params) || params.redirect_uri !== record.redirect
            || !timingSafeEqual(Buffer.from(challenge), Buffer.from(record.challenge))) return fail(res, 400, 'invalid_grant');

        if (!await loginState.consume('code', params.code, now())) return fail(res, 400, 'invalid_grant');
        req.locationConsoleGrant = record;
        req.headers.authorization = record.authorization;
        next();
    }), applyBusinessContext, authenticateToken, requirePilotOperator, requireConsoleAccess, asyncRoute(async (req, res) => {
        const { operator, authorization } = req.locationConsoleGrant;
        if (String(req.user.id) !== operator.operatorId) return fail(res, 403, 'operator_not_allowed');

        const accessToken = TOKEN_PREFIX + newNonce();
        const expiresAt = Math.min(req.user.exp * 1000, now() + 15 * 60_000);
        if (!await loginState.save('session', accessToken, { authorization, operatorId: operator.operatorId, expiresAt }, now())) {
            return fail(res, 503, 'pilot_busy');
        }
        onLogin?.(operator);
        return res.json({ ...operator, accessToken, expiresAt: new Date(expiresAt).toISOString() });
    }));

    if (stagingAudio) pilot.use('/audio-device', stagingAudio.devices);
    if ((parkRozvagPilot || env.NODE_ENV === 'test') && operatorAudio) {
        if (typeof operatorAudio.resolvePermissions !== 'function') throw new TypeError('Audio permissions resolver is required.');
        const authenticateAudioOperator = express.Router();
        authenticateAudioOperator.use(
            requireWindowsSession,
            applyBusinessContext,
            authenticateToken,
            requirePilotOperator,
            async (req, res, next) => {
                const actorId = String(req.user.id);
                if (actorId !== req.locationConsoleSession.operatorId) return fail(res, 403, 'operator_not_allowed');
                try {
                    if (stagingAudio) await stagingAudio.initialize();
                    const rights = await operatorAudio.resolvePermissions(req.user, {
                        locationId: config.locationId, deviceId: config.deviceId,
                    });
                    req.locationAudioOperator = {
                        scopeId: config.locationId, actorId,
                        canSelect: rights?.canSelect === true, canPlay: rights?.canPlay === true,
                    };
                    return next();
                } catch (error) {
                    return next(error);
                }
            },
        );
        // CRM web pult on a normal CRM session. PC switching and music stay with the pilot
        // operator and their location grants; announcements are also open to CRM announcers.
        async function resolveWebAudioRights(req) {
            const user = req.user;
            if (!user?.sessionTokenId || user.imp || user.impBy || user.isDemo || user.qaCreatorLeaseId
                || !(user.exp * 1000 > now())) return null;
            if (!await isCrmSessionActive(user.id, user.sessionTokenId)) return 'inactive';
            if (stagingAudio) await stagingAudio.initialize();
            const pilotOperator = config.operatorIds.has(String(user.id));
            const grants = pilotOperator ? await operatorAudio.resolvePermissions(user, {
                locationId: config.locationId, deviceId: config.deviceId,
            }) : null;
            const canSelect = grants?.canSelect === true;
            const canMusic = grants?.canPlay === true;
            const canAnnounce = canMusic || (typeof isAudioAnnouncer === 'function' && isAudioAnnouncer(user) === true);
            // Pinning the location's announcement library is a role decision, not a pilot grant.
            const canManageLibrary = typeof isAudioLibraryManager === 'function' && isAudioLibraryManager(user) === true;
            return { canSelect, canMusic, canAnnounce, canManageLibrary };
        }
        pilot.use('/web-audio', applyBusinessContext, authenticateToken, createLocationConsoleAudioWebRouter({
            routing: operatorAudio.routing, library: operatorAudio.announcementLibrary,
            generator: operatorAudio.announcementGenerator, importer: operatorAudio.announcementImporter,
            scopeId: config.locationId, locationName: config.locationName,
            resolveRights: resolveWebAudioRights, audit: audioWebAudit, clock: now, silent: Boolean(parkRozvagPilot),
        }));
        pilot.use('/audio', createLocationConsoleAudioControlRouter({
            routing: operatorAudio.routing, authenticateOperator: authenticateAudioOperator,
            clock: now, managePermissions: parkRozvagPilot ? undefined : operatorAudio.managePermissions,
            silent: Boolean(parkRozvagPilot),
        }));
        if (stagingAudio) {
            const binding = stagingAudio.telegramBinding;
            pilot.get('/audio/diagnostics/:requestId', authenticateAudioOperator, asyncRoute(async (req, res) => {
                const result = await stagingAudio.lookupDiagnostics(req.locationAudioOperator, req.params.requestId);
                if (result.status === 'invalid') return fail(res, 400, 'invalid_diagnostic_request_id');
                if (result.status === 'forbidden') return fail(res, 403, 'diagnostics_forbidden');
                if (result.status === 'missing') return fail(res, 404, 'diagnostics_not_found');
                if (result.status === 'ambiguous') return fail(res, 409, 'diagnostic_suffix_ambiguous');
                return res.json(result.report);
            }));
            pilot.get('/audio/telegram-binding', authenticateAudioOperator, asyncRoute(async (req, res) => {
                const { scopeId, actorId } = req.locationAudioOperator;
                const current = await binding.readForManager(scopeId, actorId);
                return current ? res.json(current) : fail(res, 403, 'telegram_binding_forbidden');
            }));
            if (!parkRozvagPilot) pilot.put('/audio/telegram-binding', authenticateAudioOperator, express.json({ limit: '1kb' }),
                asyncRoute(async (req, res) => {
                    const { scopeId, actorId } = req.locationAudioOperator;
                    const result = await binding.replace(scopeId, actorId, req.body);
                    if (result.status === 'invalid') return fail(res, 400, 'telegram_binding_invalid');
                    if (result.status === 'forbidden') return fail(res, 403, 'telegram_binding_forbidden');
                    if (result.status === 'conflict') return fail(res, 409, 'telegram_binding_conflict');
                    return res.json(result.binding);
                }));
        }
    }

    if (offline) {
        pilot.post('/offline-permit', requireWindowsSession, applyBusinessContext, authenticateToken, requirePilotOperator, asyncRoute(async (req, res) => {
            if (String(req.user.id) !== req.locationConsoleSession.operatorId) return fail(res, 403, 'operator_not_allowed');
            if (!await canUseOfflineAudio(req.user.id)) return fail(res, 403, 'offline_audio_forbidden');
            const result = await offline.issue({ user: req.user, deviceId: config.deviceId, locationId: config.locationId });
            return result ? res.json(result) : fail(res, 503, 'pilot_busy');
        }));
        pilot.post('/offline-permit/status', express.json({ limit: '10kb' }), async (req, res, next) => {
            try {
                const permit = req.body?.permit;
                if (!literal(permit, /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/) || permit.length > 8192)
                    return fail(res, 400, 'invalid_permit');
                return res.json({ status: await offline.status(permit) });
            } catch (error) {
                return next(error);
            }
        });
    }

    if (audit) {
        pilot.post('/operator-audit', express.json({ limit: '24kb' }), async (req, res, next) => {
            if (!audit.authenticated(req.get('authorization'))) return fail(res, 401, 'device_audit_required');
            try {
                const result = await audit.receive(req.body);
                if (!result) return fail(res, 400, 'invalid_operator_audit');
                if (result.conflict) return fail(res, 409, 'audit_id_conflict');
                return res.json(result);
            } catch (error) {
                return next(error);
            }
        });
    }

    const printTarget = !stagingOrigin && env.EVENT_GENIX_WINDOWS_CERTIFICATE_PRINT === '1'
        ? { locationId: config.locationId, deviceId: config.deviceId }
        : null;
    if (printTarget && certificatePrintDb) {
        const authenticatePrinter = [
            requireWindowsSession,
            applyBusinessContext,
            authenticateToken,
            requirePilotOperator,
            (req, res, next) => String(req.user.id) === req.locationConsoleSession.operatorId
                ? next() : fail(res, 403, 'operator_not_allowed'),
        ];
        pilot.post('/certificate-print/claim', ...authenticatePrinter, async (_req, res, next) => {
            try { return res.json({ job: await printOrders.claim(certificatePrintDb, printTarget) }); }
            catch (error) { return next(error); }
        });
        pilot.post('/certificate-print/:id/result', express.json({ limit: '1kb' }), ...authenticatePrinter, async (req, res, next) => {
            const { id } = req.params;
            const outcome = req.body?.outcome;
            if (!printOrders.UUID.test(id) || !['submitted', 'failed', 'unknown'].includes(outcome))
                return fail(res, 400, 'invalid_print_result');
            try {
                return await printOrders.finish(certificatePrintDb, printTarget, id, outcome)
                    ? res.json({ status: outcome }) : fail(res, 409, 'print_result_conflict');
            } catch (error) { return next(error); }
        });
    }

    app.use(`/api${SESSION_PATH}`, pilot);
    if (parkRozvagPilot) return;
    app.use('/api', asyncRoute(async (req, res, next) => {
        const match = /^Bearer (egwin_[a-zA-Z0-9_-]{43})$/i.exec(req.get('authorization') || '');
        if (!match) return next();
        res.set('Cache-Control', 'no-store');
        const list = req.path === '/certificates' && req.query.status === 'active'
            && req.query.limit === '50' && typeof req.query.search === 'string'
            && Object.keys(req.query).length === 3;
        const qr = /^\/certificates\/qr\/[a-zA-Z0-9_-]{1,128}$/.test(req.path) && !Object.keys(req.query).length;
        if (!acceptsRequest(req) || req.method !== 'GET' || (!list && !qr)) return fail(res, 403, 'device_scope_denied');
        const session = await loginState.get('session', match[1], now());
        if (!session) return fail(res, 401, 'device_session_expired');
        req.headers.authorization = session.authorization;
        return applyBusinessContext(req, res, () => authenticateToken(req, res, () => {
            if (String(req.user.id) !== session.operatorId) return fail(res, 403, 'operator_not_allowed');
            return requirePilotOperator(req, res, () => requireCertificateAccess(req, res, next));
        }));
    }));
}

module.exports = { useLocationConsoleAuth };
