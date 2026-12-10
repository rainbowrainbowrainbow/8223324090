'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { constants, createHash, generateKeyPairSync, randomBytes, randomUUID, verify } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer: createHttpsServer } = require('node:https');
const path = require('node:path');
const express = require('express');
const { apiAuthBoundary } = require('../middleware/apiAuthBoundary');
const { useLocationConsoleAuth } = require('../middleware/locationConsoleAuth');
const { getCertificateTestDatabase } = require('./helpers/certificate-test-database');
const sharedTestDatabase = process.env.CERTIFICATE_TEST_DATABASE_URL ? getCertificateTestDatabase() : null;

const authPath = '/api/location-console/session/authorize';
const exchangePath = '/api/location-console/session/exchange';
const certPath = '/api/certificates?status=active&limit=50&search=TEST';
const verifier = 'V'.repeat(43);
const redirect = 'http://127.0.0.1:53321/event-genix/operator/callback';
const fixture = JSON.stringify({
    deviceId: 'desk-test', locationId: 'park-test', locationName: 'ПАРК · тест', operatorIds: ['42', '43']
});

async function start(t, env = { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture },
    audioControl, certificatePrintDb, loginStateDb, tls, extra = {}) {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    let now = Date.now();
    let permitted = true;
    let revoked = false;
    let loggedOut = false;
    const log = [];
    function authenticateToken(req, res, next) {
        const token = req.get('authorization');
        const principals = {
            'Bearer crm-test': { id: 42, name: 'Тестовий оператор' },
            'Bearer second-test': { id: 43, name: 'Другий оператор' },
            'Bearer unlisted-test': { id: 41 },
            'Bearer admin-test': { id: 44, role: 'admin' },
            'Bearer impersonation-test': { id: 42, imp: true, sessionTokenId: undefined }
        };
        if (!Object.hasOwn(principals, token || '') || revoked) return res.status(401).json({ error: 'fixture_invalid' });
        req.user = { sessionTokenId: 19, exp: Math.floor(now / 1000) + 3600, ...principals[token] };
        next();
    }

    let server;
    if (tls) {
        server = createHttpsServer(tls, app);
        server.listen(tls.port ?? 0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => { server.closeAllConnections(); server.close(); });
        env = { ...env, EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN: 'https://127.0.0.1:' + server.address().port };
    }
    useLocationConsoleAuth(app, {
        env, authenticateToken, businessContext: 'event_genix',
        canReadCertificates: req => permitted && req.get('x-business-context') === 'event_genix',
        isCrmSessionActive: async (operatorId, sessionId) => [41, 42, 43, 44].includes(operatorId) && sessionId === 19 && !loggedOut,
        onLogin: operator => log.push(operator), now: () => now, audioControl, certificatePrintDb, loginStateDb, ...extra
    });
    app.get('/js/location-console-login.js', (req, res) => {
        res.sendFile(path.resolve(__dirname, '../js/location-console-login.js'));
    });
    app.get('/', (req, res) => res.send('<title>Test CRM</title>'));
    app.use('/api', apiAuthBoundary(authenticateToken));
    app.get('/api/certificates', (req, res) => res.json({ id: req.user.id, context: req.get('x-business-context') }));
    app.get('/api/certificates/qr/:code', (req, res) => res.json({ code: req.params.code }));

    if (!server) {
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => { server.closeAllConnections(); server.close(); });
    }
    const origin = (tls ? 'https' : 'http') + '://127.0.0.1:' + server.address().port;
    const call = (url, options) => fetch(origin + url, tls
        ? { ...options, headers: { ...options?.headers, connection: 'close' } }
        : options);
    function authorize(values = {}, headers) {
        const params = new URLSearchParams({
            response_type: 'code', prompt: 'select_account', code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            state: 'S'.repeat(43), redirect_uri: redirect,
            device_id: 'desk-test', location_id: 'park-test', ...values
        });
        return call(authPath + '?' + params, { headers });
    }
    function approve(ticket, values = {}, headers = {}) {
        return call(authPath, {
            method: 'POST',
            headers: { origin, authorization: 'Bearer crm-test', 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ ticket, action: 'approve', operatorId: '42', ...values })
        });
    }
    function exchange(code, values = {}) {
        return call(exchangePath, {
            method: 'POST',
            body: new URLSearchParams({
                grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect,
                device_id: 'desk-test', location_id: 'park-test', ...values
            })
        });
    }
    return {
        origin, authorize, approve, exchange, call, log,
        close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
        advance: duration => { now += duration; },
        revoke: () => { revoked = true; },
        logout: () => { loggedOut = true; },
        removeAccess: () => { permitted = false; }
    };
}

async function prepareGrant(client) {
    const loggedBefore = client.log.length;
    const authorizeResponse = await client.authorize();
    assert.equal(authorizeResponse.status, 200);
    assert.equal(authorizeResponse.headers.get('cache-control'), 'no-store');
    assert.equal(authorizeResponse.headers.get('referrer-policy'), 'no-referrer');
    const ticket = (await authorizeResponse.text()).match(/data-ticket="([^"]+)"/)[1];
    const preview = await client.approve(ticket, { action: 'inspect' });
    assert.equal((await preview.json()).operatorId, '42');
    assert.equal(client.log.length, loggedBefore);
    const approval = await client.approve(ticket);
    const callback = new URL((await approval.json()).callback);
    assert.equal(callback.origin + callback.pathname, redirect);
    assert.equal(callback.searchParams.get('state'), 'S'.repeat(43));
    assert.equal((await client.approve(ticket)).status, 410);
    return callback.searchParams.get('code');
}

test('shared Windows login works across CRM instances, single-use exchanges and logout',
    { skip: !sharedTestDatabase }, async t => {
        const { Pool } = require('pg');
        const connectionString = sharedTestDatabase.url.href;
        const schema = 'windows_login_test_' + randomUUID().replaceAll('-', '');
        const admin = new Pool({ connectionString });
        const options = { connectionString, options: `-c search_path=${schema}` };
        const pools = [new Pool(options), new Pool(options), new Pool(options)];
        t.after(async () => {
            await Promise.all(pools.map(pool => pool.end()));
            try { await admin.query(`DROP SCHEMA ${schema} CASCADE`); }
            finally { await admin.end(); }
        });
        await admin.query(`CREATE SCHEMA ${schema}`);
        await pools[0].query(readFileSync(path.resolve(__dirname, '../db/migrations/445_location_console_login_state.sql'), 'utf8'));
        const env = { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture,
            EVENT_GENIX_WINDOWS_AUTH_STATE_KEY: randomBytes(32).toString('base64url') };
        const [first, second, restarted] = await Promise.all(pools.map(pool => start(t, env, undefined, undefined, pool)));
        const response = await first.authorize();
        assert.equal(response.status, 200);
        const ticket = (await response.text()).match(/data-ticket="([^"]+)"/)[1];
        assert.equal((await second.approve(ticket, { action: 'inspect' })).status, 200);
        const approvals = await Promise.all([second.approve(ticket), restarted.approve(ticket)]);
        assert.deepEqual(approvals.map(item => item.status).sort(), [200, 410]);
        const code = new URL((await approvals.find(item => item.ok).json()).callback).searchParams.get('code');
        assert.equal((await restarted.exchange(code, { code_verifier: 'W'.repeat(43) })).status, 400);
        const exchanges = await Promise.all([first.exchange(code), restarted.exchange(code)]);
        assert.deepEqual(exchanges.map(item => item.status).sort(), [200, 400]);
        const session = await exchanges.find(item => item.ok).json();
        const { rows } = await pools[0].query('SELECT key_hash, encrypted_record FROM location_console_login_state');
        assert.equal(rows.length, 1);
        assert.equal(rows[0].key_hash, createHash('sha256').update(session.accessToken).digest('hex'));
        assert.equal(rows[0].encrypted_record.includes(Buffer.from('Bearer crm-test')), false);
        const optionsForSession = { headers: { authorization: 'Bearer ' + session.accessToken } };
        assert.equal((await second.call(certPath, optionsForSession)).status, 200);
        restarted.logout();
        assert.equal((await restarted.call(certPath, optionsForSession)).status, 401);

        const tlsDirectory = process.env.WINDOWS_AUTH_TEST_TLS_DIRECTORY;
        await t.test('staging login requires its pinned HTTPS origin and keeps offline endpoints closed',
            { skip: !tlsDirectory }, async staging => {
                const tls = {
                    key: readFileSync(path.join(tlsDirectory, 'server.key')),
                    cert: readFileSync(path.join(tlsDirectory, 'server.pem')),
                };
                const cleartext = await start(staging, { ...env, EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN: 'https://127.0.0.1' },
                    undefined, undefined, pools[0]);
                assert.equal((await cleartext.authorize()).status, 404);
                await pools[0].query('CREATE TABLE users(id integer PRIMARY KEY, is_active boolean NOT NULL)');
                for (const migration of ['439_location_console_audio_routes.sql',
                    '440_location_console_diagnostic_events.sql', '441_location_console_diagnostic_request.sql',
                    '442_location_console_audio_permissions.sql', '443_location_console_audio_permission_management.sql',
                    '444_location_console_diagnostic_music_reason.sql', '446_location_console_telegram_binding.sql',
                    '447_location_console_telegram_status.sql']) {
                    await pools[0].query(readFileSync(path.resolve(__dirname, '../db/migrations', migration), 'utf8'));
                }
                const primary = 'egaudio_' + randomBytes(32).toString('base64url');
                const reserve = 'egaudio_' + randomBytes(32).toString('base64url');
                const fingerprint = secret => createHash('sha256').update(secret).digest('hex');
                const client = await start(staging, {
                    ...env, EVENT_GENIX_WINDOWS_AUTH_OFFLINE_PILOT_ISSUER: 'https://127.0.0.1/',
                    EVENT_GENIX_WINDOWS_AUTH_STAGING_AUDIO: JSON.stringify({
                        primaryId: 'desk-test', reserveId: 'backup-test',
                        primaryTokenSha256: fingerprint(primary), reserveTokenSha256: fingerprint(reserve),
                    }),
                }, undefined, undefined, pools[0], tls);
                const page = await client.authorize({}, { 'x-forwarded-for': '192.0.2.50' });
                assert.equal(page.status, 200);
                const ticket = (await page.text()).match(/data-ticket="([^"]+)"/)[1];
                assert.equal((await client.approve(ticket, {}, { origin: 'https://other.example.test' })).status, 403);
                const approval = await client.approve(ticket);
                const callback = new URL((await approval.json()).callback);
                assert.equal(callback.origin + callback.pathname, redirect);
                const exchange = await client.exchange(callback.searchParams.get('code'));
                assert.equal(exchange.status, 200);
                const { accessToken } = await exchange.json();
                const headers = { authorization: 'Bearer ' + accessToken };
                assert.equal((await client.call(certPath, { headers })).status, 200);
                assert.equal((await first.call(certPath, { headers })).status, 401);
                assert.equal((await client.call('/api/location-console/session/offline-permit', { method: 'POST', headers })).status, 403);

                const prefix = '/api/location-console/session/';
                const post = (endpoint, token, body) => client.call(prefix + endpoint, {
                    method: 'POST', body: JSON.stringify(body),
                    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
                });
                const poll = (token, deviceId, active, result) => post('audio-device/poll', token, {
                    deviceId, active, playing: active, ready: true, announcementActive: false,
                    canClaim: true, pollId: randomUUID().replaceAll('-', ''), result,
                });
                assert.equal((await poll(accessToken, 'desk-test', true)).status, 401);
                assert.equal((await poll(primary, 'backup-test', false)).status, 400);
                assert.equal((await poll(primary, 'desk-test', true)).status, 200);
                assert.equal((await poll(reserve, 'backup-test', false)).status, 200);
                const event = { id: randomUUID(), occurredAt: new Date().toISOString(), area: 'AudioRoute',
                    result: 'Ready', requestId: randomUUID().replaceAll('-', '') };
                const trace = await post('audio-device/diagnostics', reserve, { version: '1.0.0', events: [event] });
                assert.deepEqual(await trace.json(), { acceptedIds: [event.id] });
                const { rows: [stored] } = await pools[0].query('SELECT scope_id, device_id, request_id FROM location_console_diagnostic_events');
                assert.deepEqual(stored, { scope_id: 'park-test', device_id: 'backup-test', request_id: event.requestId });
                await pools[0].query(`INSERT INTO users VALUES (42,true);
                    INSERT INTO location_console_audio_permissions (scope_id,user_id,can_select) VALUES ('park-test',42,true)`);
                assert.deepEqual(await (await client.call(prefix + 'audio/permissions', { headers })).json(),
                    { canSelect: true, canPlay: false });
                const request = { requestId: randomUUID(), targetId: 'backup-test' };
                assert.equal((await post('audio/select', primary, request)).status, 401);
                assert.equal((await (await post('audio/select', accessToken, request)).json()).status, 'accepted');
                assert.equal((await (await poll(reserve, 'backup-test', false)).json()).command, null);
                const stop = (await (await poll(primary, 'desk-test', true)).json()).command;
                assert.equal(stop.action, 'stop');
                await poll(primary, 'desk-test', false, { ...stop, kind: 'handoff', status: 'stopped', active: false, playing: false });
                const launch = (await (await poll(reserve, 'backup-test', false)).json()).command;
                assert.equal(launch.action, 'start');
                await poll(reserve, 'backup-test', true, { ...launch, kind: 'handoff', status: 'started', active: true, playing: true });
                assert.equal((await (await pools[0].query("SELECT state FROM location_console_audio_routes WHERE scope_id='park-test'"))
                    .rows[0].state).ownerId, 'backup-test');
                await pools[0].query('UPDATE location_console_audio_permissions SET can_select=false WHERE user_id=42');
                assert.equal((await post('audio/select', accessToken, { requestId: randomUUID(), targetId: 'desk-test' })).status, 403);
                const bindingUrl = prefix + 'audio/telegram-binding';
                const currentBinding = () => client.call(bindingUrl, { headers });
                const updateBinding = value => client.call(bindingUrl, {
                    method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(value),
                });
                assert.equal((await currentBinding()).status, 403);
                const diagnosticLookup = id => client.call(prefix + 'audio/diagnostics/' + id, { headers });
                assert.equal((await diagnosticLookup(event.requestId)).status, 403);
                await pools[0].query('UPDATE location_console_audio_permissions SET can_manage=true WHERE user_id=42');
                const primaryTrace = { ...event, id: randomUUID(), result: 'Stopped' };
                assert.equal((await post('audio-device/diagnostics', primary, { version: '1.0.0', events: [primaryTrace] })).status, 200);
                await pools[0].query(`INSERT INTO location_console_diagnostic_events
                    (scope_id,device_id,event_id,occurred_at,area,outcome,app_version,request_id)
                    VALUES ('unrelated','other-pc',$1,now(),'AudioRoute','Failed','1.0.0',$2)`, [randomUUID(), event.requestId]);
                const report = await (await diagnosticLookup(event.requestId)).json();
                assert.equal(report.requestId, event.requestId);
                assert.deepEqual(report.events.map(item => item.device_id).sort(), ['backup-test', 'desk-test']);
                const suffix = event.requestId.slice(-8);
                assert.equal((await (await diagnosticLookup(suffix)).json()).requestId, event.requestId);
                const collision = { ...event, id: randomUUID(), requestId: randomUUID().replaceAll('-', '').slice(0, 24) + suffix };
                assert.equal((await post('audio-device/diagnostics', primary, { version: '1.0.0', events: [collision] })).status, 200);
                assert.equal((await diagnosticLookup(suffix)).status, 409);
                assert.equal((await diagnosticLookup(event.requestId)).status, 200);
                assert.equal((await diagnosticLookup(randomUUID().replaceAll('-', ''))).status, 404);
                assert.equal((await diagnosticLookup('bad-id')).status, 400);
                assert.deepEqual(await (await currentBinding()).json(),
                    { enabled: false, senderId: '', chatId: '', revision: 0, botStatus: 'offline' });
                const binding = { enabled: true, senderId: '701001', chatId: '-701002', revision: 0 };
                assert.deepEqual(await (await updateBinding(binding)).json(), { ...binding, revision: 1 });
                assert.equal((await updateBinding(binding)).status, 409);
                await pools[0].query(`INSERT INTO location_console_telegram_status (scope_id,binding_revision,state)
                    VALUES ('park-test',1,'receiving')`);
                assert.equal((await (await currentBinding()).json()).botStatus, 'receiving');
                await pools[0].query("UPDATE location_console_telegram_status SET observed_at = now() - interval '91 seconds'");
                assert.equal((await (await currentBinding()).json()).botStatus, 'offline');
                await pools[0].query('UPDATE location_console_audio_permissions SET can_manage=false WHERE user_id=42');
                assert.equal((await updateBinding({ ...binding, revision: 1 })).status, 403);
                client.removeAccess();
                await pools[0].query('UPDATE location_console_audio_permissions SET can_play=true WHERE user_id=42');
                const audioOnly = await client.exchange(await prepareGrant(client));
                assert.equal(audioOnly.status, 200);
                const audioSession = await audioOnly.json();
                const audioHeaders = { authorization: 'Bearer ' + audioSession.accessToken };
                assert.equal((await client.call(certPath, { headers: audioHeaders })).status, 403);
                assert.deepEqual(await (await client.call(prefix + 'audio/permissions', { headers: audioHeaders })).json(),
                    { canSelect: false, canPlay: true });
                assert.equal((await post('audio/select', audioSession.accessToken, { requestId: randomUUID(), targetId: 'desk-test' })).status, 403);
                await pools[0].query('UPDATE location_console_audio_permissions SET can_play=false WHERE user_id=42');
                const noAccessTicket = (await (await client.authorize()).text()).match(/data-ticket="([^"]+)"/)[1];
                assert.equal((await client.approve(noAccessTicket, { action: 'inspect' })).status, 403);
            });

        await t.test('an offline permit remains verifiable after a staging HTTPS server restarts',
            { skip: !tlsDirectory }, async staging => {
                const tls = {
                    key: readFileSync(path.join(tlsDirectory, 'server.key')),
                    cert: readFileSync(path.join(tlsDirectory, 'server.pem')),
                };
                const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
                const stagingEnv = {
                    ...env, EVENT_GENIX_WINDOWS_AUTH_STAGING_OFFLINE_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
                    EVENT_GENIX_WINDOWS_AUTH_STAGING_AUDIO: JSON.stringify({
                        primaryId: 'desk-test', reserveId: 'backup-test',
                        primaryTokenSha256: 'a'.repeat(64), reserveTokenSha256: 'b'.repeat(64),
                    }),
                };
                await pools[0].query('UPDATE location_console_audio_permissions SET can_select=true WHERE user_id=42');
                const first = await start(staging, stagingEnv, undefined, undefined, pools[0], tls);
                first.removeAccess();
                const { accessToken } = await (await first.exchange(await prepareGrant(first))).json();
                assert.equal((await requestPermit(first, accessToken)).status, 403);
                await pools[0].query('UPDATE location_console_audio_permissions SET can_play=true WHERE user_id=42');
                const response = await requestPermit(first, accessToken);
                assert.equal(response.status, 200);
                const { permit } = await response.json();
                assert.equal(await permitStatus(first, permit), 'active');
                const port = Number(new URL(first.origin).port);
                await first.close();
                const resumed = await start(staging, stagingEnv, undefined, undefined, pools[1], { ...tls, port });
                assert.equal(await permitStatus(resumed, permit), 'active');
                assert.equal((await resumed.call(certPath, { headers: { authorization: 'Bearer ' + permit } })).status, 401);
                await pools[0].query('UPDATE location_console_audio_permissions SET can_play=false WHERE user_id=42');
                assert.equal(await permitStatus(resumed, permit), 'inactive');
                await pools[0].query('UPDATE location_console_audio_permissions SET can_play=true WHERE user_id=42');
                assert.equal(await permitStatus(resumed, permit), 'inactive');
                const secondPermit = (await (await requestPermit(resumed, accessToken)).json()).permit;
                resumed.logout();
                assert.equal(await permitStatus(resumed, secondPermit), 'inactive');
                assert.equal((await pools[1].query("SELECT 1 FROM location_console_login_state WHERE kind='permit'")).rowCount, 0);
            });
    });

test('disabled by default and in production', async t => {
    for (const env of [{ NODE_ENV: 'development' }, { NODE_ENV: 'production', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture,
        EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN: 'https://staging.example.test',
        EVENT_GENIX_WINDOWS_AUTH_STATE_KEY: randomBytes(32).toString('base64url') }]) {
        const client = await start(t, env);
        assert.equal((await client.authorize()).status, 401);
    }
});

test('staging cannot start without HTTPS origin and shared login state', () => {
    const env = { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture };
    assert.throws(() => useLocationConsoleAuth(express(), { env: {
        ...env, EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN: 'https://staging.example.test',
    } }), /one HTTPS origin and shared login state/);
    assert.throws(() => useLocationConsoleAuth(express(), { env: {
        ...env, EVENT_GENIX_WINDOWS_AUTH_STAGING_ORIGIN: 'http://staging.example.test',
        EVENT_GENIX_WINDOWS_AUTH_STATE_KEY: randomBytes(32).toString('base64url'),
    } }), /one HTTPS origin and shared login state/);
});

test('PKCE binds a single exchange to a registered device, location and loopback callback', async t => {
    const client = await start(t);
    const code = await prepareGrant(client);
    assert.equal((await client.exchange(code, { code_verifier: 'Z'.repeat(43) })).status, 400);
    assert.equal((await client.exchange(code, { redirect_uri: redirect.replace('53321', '53322') })).status, 400);
    assert.equal((await client.exchange(code, { device_id: 'other-desk' })).status, 400);
    assert.equal((await client.exchange(code, { location_id: 'other-site' })).status, 400);
    const results = await Promise.all([client.exchange(code), client.exchange(code)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200, 400]);
    const session = await results.find(response => response.ok).json();
    assert.deepEqual(client.log, [{
        operatorId: '42', operatorName: 'Тестовий оператор', deviceId: 'desk-test',
        locationId: 'park-test', locationName: 'ПАРК · тест'
    }]);
    assert.match(session.accessToken, /^egwin_[a-zA-Z0-9_-]{43}$/);
    assert.equal(session.operatorId, '42');
    assert.equal(session.deviceId, 'desk-test');
    assert.equal(session.locationId, 'park-test');

    const headers = { authorization: 'Bearer ' + session.accessToken };
    assert.deepEqual(await (await client.call(certPath, { headers })).json(), { id: 42, context: 'event_genix' });
    assert.deepEqual(await (await client.call('/api/certificates/qr/TEST-CODE', { headers })).json(), { code: 'TEST-CODE' });
    for (const path of ['/api/certificates', '/api/certificates/42', '/api/certificates/qr/TEST?businessContext=other',
        certPath + '&businessContext=other', '/api/auth/verify', '/api/bookings']) {
        assert.equal((await client.call(path, { headers })).status, 403);
    }
    assert.equal((await client.call(certPath, { headers, method: 'POST' })).status, 403);
    client.logout();
    assert.equal((await (await client.call(certPath, { headers })).json()).error, 'crm_session_inactive');
    client.revoke();
    assert.equal((await client.call(certPath, { headers })).status, 401);
});

test('certificate print endpoints are opt-in and require the bound Windows session', async t => {
    const path = '/api/location-console/session/certificate-print';
    const id = '10f4e3ca-219b-4c35-a21b-e4a196f0d9e2';
    const sql = [];
    const certificatePrintDb = {
        async query(query, values) {
            sql.push(values);
            return query.includes('WITH next_job')
                ? { rows: [{ id, certCode: 'FIXTURE', validUntil: '2030-01-01', status: 'active' }] }
                : { rows: [{ id }] };
        }
    };
    const client = await start(t, { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture,
        EVENT_GENIX_WINDOWS_CERTIFICATE_PRINT: '1' }, undefined, certificatePrintDb);
    async function post(route, token, body = {}) {
        return client.call(path + route, {
            method: 'POST', headers: { authorization: token, 'content-type': 'application/json' },
            body: JSON.stringify(body)
        });
    }
    assert.equal((await post('/claim', 'Bearer crm-test')).status, 401);
    const session = await (await client.exchange(await prepareGrant(client))).json();
    const token = 'Bearer ' + session.accessToken;
    assert.equal((await post('/claim', token, { locationId: 'other', businessContext: 'other' })).status, 400);
    const response = await post('/claim', token, { locationId: 'other', deviceId: 'reserve' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job.id, id);
    assert.deepEqual(sql[0], ['park-test', 'desk-test']);
    assert.equal((await post('/' + id + '/result', token, { outcome: 'queued' })).status, 400);
    assert.equal((await post('/' + id + '/result', token, { outcome: 'submitted' })).status, 200);
    assert.deepEqual(sql[1], [id, 'park-test', 'desk-test', 'submitted']);
    client.logout();
    assert.equal((await post('/claim', token)).status, 401);
    assert.equal(sql.length, 2);
});

test('rejects unsafe callbacks, forwarded remote clients, cross-origin confirmations and unlisted or switched accounts', async t => {
    const client = await start(t);
    for (const redirect_uri of [
        redirect.replace('127.0.0.1', 'localhost'), redirect.replace('127.0.0.1', '127.0.0.2'),
        redirect.replace('http:', 'https:'), redirect + '#', redirect + '?code=old',
        redirect.replace('127.0.0.1', 'other@127.0.0.1'), redirect.replace('53321', '65536')
    ]) {
        assert.equal((await client.authorize({ redirect_uri })).status, 400);
    }
    assert.equal((await client.authorize({ location_id: 'wrong' })).status, 403);
    assert.equal((await client.authorize({}, { 'x-forwarded-for': '192.0.2.1' })).status, 404);
    const ticket = (await (await client.authorize()).text()).match(/data-ticket="([^"]+)"/)[1];
    assert.equal((await client.approve(ticket, {}, { origin: 'https://other.test' })).status, 403);
    assert.equal((await client.approve(ticket, {}, { authorization: '' })).status, 401);
    assert.equal((await client.approve(ticket, {}, { authorization: 'Bearer unlisted-test' })).status, 403);
    assert.equal((await client.approve(ticket, {}, { authorization: 'Bearer impersonation-test' })).status, 403);
    assert.equal((await client.approve(ticket, {}, { authorization: 'Bearer second-test' })).status, 409);
    client.removeAccess();
    assert.equal((await client.approve(ticket)).status, 403);
});

test('expires authorizations and the bounded desktop session', async t => {
    const client = await start(t);
    const stale = await prepareGrant(client);
    client.advance(60_000);
    assert.equal((await client.exchange(stale)).status, 400);
    const current = await prepareGrant(client);
    const session = await (await client.exchange(current)).json();
    client.advance(15 * 60_000);
    const headers = { authorization: 'Bearer ' + session.accessToken };
    assert.equal((await client.call(certPath, { headers })).status, 401);
});

test('browser confirms the current CRM account and reaches the loopback listener', {
    skip: process.env.WINDOWS_AUTH_BROWSER_TEST !== '1', timeout: 45_000
}, async t => {
    const client = await start(t);
    const { chromium } = require('playwright');
    const callbackApp = express();
    callbackApp.get('/event-genix/operator/callback', (req, res) => res.send('<title>Windows callback</title>'));
    const callbackListener = callbackApp.listen(0, '127.0.0.1');
    await once(callbackListener, 'listening');
    t.after(() => { callbackListener.closeAllConnections(); callbackListener.close(); });
    const callback = 'http://127.0.0.1:' + callbackListener.address().port + '/event-genix/operator/callback';
    const args = process.env.WINDOWS_AUTH_CHROMIUM_SINGLE_PROCESS === '1'
        ? ['--single-process', '--no-zygote', '--disable-gpu'] : [];
    const browser = await chromium.launch({ args, timeout: 15_000 });
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true });
        page.setDefaultTimeout(7_000);
        const authorizeResponse = await client.authorize({ redirect_uri: callback });
        await page.goto(authorizeResponse.url, { timeout: 7_000 });
        const status = page.getByRole('status');
        await page.waitForFunction(() => document.querySelector('#login-status').textContent.includes('Увійдіть у CRM'));
        assert.equal(await status.count(), 1);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        const login = page.getByRole('link', { name: 'Відкрити CRM у новій вкладці' });
        const [crm] = await Promise.all([page.waitForEvent('popup'), login.click()]);
        await crm.waitForLoadState('load', { timeout: 7_000 });
        await crm.evaluate(() => localStorage.setItem('pzp_access_token', 'crm-test'));

        await page.getByRole('button', { name: 'Перевірити сеанс CRM' }).click();
        await page.waitForFunction(() => document.querySelector('#login-status').textContent.includes('Тестовий оператор'));
        const confirm = page.getByRole('button', { name: 'Підтвердити вхід' });
        await confirm.focus();
        await Promise.all([page.waitForURL(callback + '?*', { timeout: 7_000 }), page.keyboard.press('Enter')]);
        const code = new URL(page.url()).searchParams.get('code');
        assert.match(code, /^[a-zA-Z0-9_-]{43}$/);
        assert.equal(new URL(page.url()).searchParams.get('state'), 'S'.repeat(43));
    } finally {
        await browser.close();
    }
});

const offlinePath = '/api/location-console/session/offline-permit';
const offlineIssuer = 'https://127.0.0.1:8443/';
const offlineEnv = {
    NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture,
    EVENT_GENIX_WINDOWS_AUTH_OFFLINE_PILOT_ISSUER: offlineIssuer
};

function requestPermit(client, accessToken) {
    return client.call(offlinePath, {
        method: 'POST', headers: { authorization: 'Bearer ' + accessToken }
    });
}

async function permitStatus(client, permit) {
    const response = await client.call(offlinePath + '/status', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ permit })
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).status;
}

test('offline issuance is opt-in and limited to the isolated test environment', async t => {
    for (const env of [
        { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture },
        { ...offlineEnv, NODE_ENV: 'development' },
    ]) {
        const client = await start(t, env);
        const session = await (await client.exchange(await prepareGrant(client))).json();
        assert.equal((await requestPermit(client, session.accessToken)).status, 403);
    }
});

test('offline permit signs a short local-audio grant and checks CRM logout on reconnection', async t => {
    const client = await start(t, offlineEnv);
    assert.equal((await requestPermit(client, 'crm-test')).status, 401);
    const session = await (await client.exchange(await prepareGrant(client))).json();
    const response = await requestPermit(client, session.accessToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const bundle = await response.json();
    const [head, body, signature] = bundle.permit.split('.');
    const parse = value => JSON.parse(Buffer.from(value, 'base64url').toString());
    assert.deepEqual(parse(head), { typ: 'event-genix-offline+jwt', alg: 'PS256', kid: bundle.keyId });
    const claims = parse(body);
    assert.deepEqual([claims.iss, claims.aud, claims.scope, claims.sub, claims.device_id, claims.location_id],
        [offlineIssuer, 'event-genix-location-console', 'local-audio', '42', 'desk-test', 'park-test']);
    assert.match(claims.jti, /^[a-f0-9-]{36}$/);
    assert.equal(claims.iat, claims.nbf);
    assert.equal(claims.exp - claims.iat, 900);
    assert.equal(Date.parse(bundle.expiresAt), claims.exp * 1000);
    assert(verify('sha256', Buffer.from(head + '.' + body), {
        key: bundle.publicKeyPem, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    }, Buffer.from(signature, 'base64url')));

    const changed = Buffer.from(JSON.stringify({ ...claims, sub: '43' })).toString('base64url');
    assert.equal(await permitStatus(client, [head, changed, signature].join('.')), 'inactive');
    assert.equal(await permitStatus(client, bundle.permit), 'active');
    assert.equal((await client.call(certPath, { headers: { authorization: 'Bearer ' + bundle.permit } })).status, 401);
    client.logout();
    assert.equal(await permitStatus(client, bundle.permit), 'inactive');
    assert.equal((await requestPermit(client, session.accessToken)).status, 401);
});

test('offline permit status expires even for an active CRM parent session', async t => {
    const client = await start(t, offlineEnv);
    const session = await (await client.exchange(await prepareGrant(client))).json();
    const bundle = await (await requestPermit(client, session.accessToken)).json();
    assert.equal(await permitStatus(client, bundle.permit), 'active');
    client.advance(900_000);
    assert.equal(await permitStatus(client, bundle.permit), 'inactive');
});

test('personal Windows sessions identify the CRM actor for audio actions and recheck independent permissions', async t => {
    let canSelect = true;
    const calls = [];
    const route = name => async (scopeId, command) => {
        calls.push({ name, scopeId, command });
        return { status: 'accepted' };
    };
    const audioControl = {
        resolvePermissions(user, device) {
            assert.deepEqual(device, { locationId: 'park-test', deviceId: 'desk-test' });
            return user.id === 42 ? { canSelect, canPlay: false } : { canSelect: false, canPlay: true };
        },
        routing: {
            request: route('select'), recover: route('recover'),
            queueAnnouncement: route('announcements'), queueMusicControl: route('music-control'),
        },
    };
    const client = await start(t, undefined, audioControl);
    const first = await (await client.exchange(await prepareGrant(client))).json();
    const secondPage = await client.authorize();
    const ticket = (await secondPage.text()).match(/data-ticket="([^"]+)"/)[1];
    const approveSecond = await client.approve(ticket, { operatorId: '43' }, { authorization: 'Bearer second-test' });
    assert.equal(approveSecond.status, 200);
    const secondCode = new URL((await approveSecond.json()).callback).searchParams.get('code');
    const second = await (await client.exchange(secondCode)).json();
    assert.equal(second.operatorId, '43');

    const readPermissions = token => client.call('/api/location-console/session/audio/permissions',
        { headers: { authorization: 'Bearer ' + token } });
    assert.equal((await readPermissions('unbound-device-token')).status, 401);
    const permissions = await readPermissions(first.accessToken);
    assert.equal(permissions.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await permissions.json(), { canSelect: true, canPlay: false });
    assert.deepEqual(await (await readPermissions(second.accessToken)).json(), { canSelect: false, canPlay: true });

    const select = { requestId: 'select-1', targetId: 'reserve', actorId: 'spoofed', scopeId: 'spoofed' };
    const slot = { requestId: 'slot-1', executorId: 'reserve', generation: 2, slot: 1, revision: '1'.repeat(64) };
    const music = { requestId: 'music-1', executorId: 'reserve', generation: 2, action: 'pause-music' };
    function send(command, token, body, endpoint = client) {
        return endpoint.call('/api/location-console/session/audio/' + command, {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
    }
    for (const token of ['crm-test', 'unbound-device-token']) {
        assert.equal((await send('select', token, select)).status, 401);
    }
    assert.equal((await send('select', second.accessToken, select)).status, 403);
    assert.equal((await send('music-control', first.accessToken, music)).status, 403);
    assert.equal((await send('announcements', first.accessToken, slot)).status, 403);
    assert.equal((await send('select', first.accessToken, select)).status, 200);
    assert.equal((await send('recover', first.accessToken, { ...select, requestId: 'recover-1' })).status, 200);
    assert.equal((await send('announcements', second.accessToken, slot)).status, 200);
    assert.equal((await send('music-control', second.accessToken, music)).status, 200);
    assert.deepEqual(calls.map(({ name, scopeId, command }) => [name, scopeId, command.actorId]), [
        ['select', 'park-test', '42'], ['recover', 'park-test', '42'],
        ['announcements', 'park-test', '43'], ['music-control', 'park-test', '43'],
    ]);
    canSelect = false;
    assert.deepEqual(await (await readPermissions(first.accessToken)).json(), { canSelect: false, canPlay: false });
    assert.equal((await send('select', first.accessToken, select)).status, 403);
    client.advance(15 * 60_000 + 1);
    assert.equal((await send('announcements', second.accessToken, slot)).status, 401);
    client.advance(-(15 * 60_000 + 1));
    client.logout();
    assert.equal((await send('announcements', second.accessToken, slot)).status, 401);
    assert.equal(calls.length, 4);

    const development = await start(t, { NODE_ENV: 'development', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture }, audioControl);
    const developmentSession = await (await development.exchange(await prepareGrant(development))).json();
    assert.equal((await send('select', developmentSession.accessToken, select, development)).status, 403);
    assert.equal(calls.length, 4);
});

test('CRM web pult: owner switches PCs and music, announcers only start announcements', async t => {
    const grants = { 42: { canSelect: true, canPlay: true }, 43: { canSelect: false, canPlay: false } };
    const calls = [];
    const audits = [];
    const executor = {
        deviceId: 'reserve', machineName: 'LAPTOP', playing: true, track: 'Пісня.mp3',
        libraryPath: 'C:\\Music', activePath: 'C:\\Music\\Пісня.mp3', error: null, generation: 7,
        musicState: 'playing', musicInstance: 'a'.repeat(32) + '-music-1', musicPosition: 12.5,
        musicDuration: 180, musicVolume: 0.4, musicMuted: false, musicControlPending: false,
        slots: [{ number: 1, name: 'Відкриття', revision: 'f'.repeat(64), ready: true, executorId: 'reserve', generation: 7 }],
    };
    let current = executor;
    const audioControl = {
        resolvePermissions(user, device) {
            assert.deepEqual(device, { locationId: 'park-test', deviceId: 'desk-test' });
            return grants[user.id];
        },
        routing: {
            async playbackView(scopeId) {
                assert.equal(scopeId, 'park-test');
                return {
                    status: current ? 'confirmed' : 'offline', resumeExecutorId: 'console', executor: current, error: null,
                    devices: [
                        { deviceId: 'console', machineName: 'WORCPC', appVersion: '0.31', buildId: 'x', online: true, lastSeenAt: 1_000, ready: true, error: null },
                        { deviceId: 'reserve', machineName: 'LAPTOP', online: true, lastSeenAt: 2_000, ready: true, error: null },
                    ],
                };
            },
            async request(scopeId, command) { calls.push(['select', command]); return { status: 'accepted' }; },
            async queueMusicControl(scopeId, command) { calls.push(['music', command]); return { status: 'accepted', peerId: command.executorId }; },
            async queueAnnouncement(scopeId, command) { calls.push(['announce', command]); return { status: 'accepted' }; },
            async windowsAnnouncementStatus(scopeId, actorId, requestId) { return { status: actorId === '44' ? 'played' : 'unknown' }; },
        },
    };
    const client = await start(t, undefined, audioControl, undefined, undefined, undefined, {
        isAudioAnnouncer: user => user.role === 'admin',
        audioWebAudit: { async record(entry) { audits.push(entry); } },
    });
    const base = '/api/location-console/session/web-audio/';
    const get = (path, who) => client.call(base + path, { headers: who ? { authorization: 'Bearer ' + who } : {} });
    const post = (path, who, body, type = 'application/json') => client.call(base + path, {
        method: 'POST', headers: { authorization: 'Bearer ' + who, 'content-type': type }, body: JSON.stringify(body),
    });

    assert.equal((await get('state')).status, 401);
    assert.equal((await get('state', 'unlisted-test')).status, 403);
    assert.equal((await get('state', 'impersonation-test')).status, 403);
    assert.equal((await get('state', 'second-test')).status, 403, 'listed operator without grants sees nothing');

    const owner = await get('state', 'crm-test');
    assert.equal(owner.status, 200);
    assert.equal(owner.headers.get('cache-control'), 'private, no-store');
    const state = await owner.json();
    assert.deepEqual(state.permissions, { canSelect: true, canMusic: true, canAnnounce: true });
    assert.equal(state.executor.volume, 0.4);
    assert.deepEqual(state.executor.slots, [{ number: 1, name: 'Відкриття' }]);
    const text = JSON.stringify(state);
    for (const hidden of ['resumeExecutorId', 'libraryPath', 'activePath', 'C:\\\\Music', 'musicInstance', 'revision', 'buildId'])
        assert.equal(text.includes(hidden), false, hidden);

    const admin = await (await get('state', 'admin-test')).json();
    assert.deepEqual(admin.permissions, { canSelect: false, canMusic: false, canAnnounce: true });

    assert.equal((await post('select', 'admin-test', { requestId: 'sel-1', targetId: 'console' })).status, 403);
    assert.equal((await post('music', 'admin-test', { requestId: 'mus-1', action: 'pause-music' })).status, 403);
    assert.equal((await post('select', 'crm-test', { requestId: 'sel-1', targetId: 'console' }, 'text/plain')).status, 415);
    assert.equal((await post('music', 'crm-test', { requestId: 'mus-0', action: 'stop-music' })).status, 400);
    assert.equal((await post('music', 'crm-test', { requestId: 'mus-0', action: 'volume-music', value: 2 })).status, 400);
    assert.equal((await post('announce', 'admin-test', { requestId: 'ann-0', slot: 5 })).status, 409);

    assert.deepEqual(await (await post('select', 'crm-test', { requestId: 'sel-1', targetId: 'console', actorId: '99' })).json(),
        { status: 'accepted', reason: null });
    assert.equal((await post('music', 'crm-test', { requestId: 'mus-1', action: 'next-track' })).status, 200);
    assert.equal((await post('music', 'crm-test', { requestId: 'mus-2', action: 'volume-music', value: 0.25 })).status, 200);
    assert.equal((await post('announce', 'admin-test', { requestId: 'ann-1', slot: 1 })).status, 200);
    assert.deepEqual(await (await get('announce/ann-1', 'admin-test')).json(), { status: 'played', reason: null });

    const [select, next, volume, announce] = calls;
    assert.deepEqual([select[0], select[1].actorId, select[1].targetId], ['select', '42', 'console']);
    assert.deepEqual([next[1].executorId, next[1].generation, next[1].expectedInstance], ['reserve', 7, 'a'.repeat(32) + '-music-1']);
    assert.deepEqual([volume[1].value, volume[1].expectedInstance], [0.25, undefined]);
    assert.deepEqual([announce[1].actorId, announce[1].origin, announce[1].executorId, announce[1].expectedGeneration,
        announce[1].expectedRevision, announce[1].slot], ['44', 'windows', 'reserve', 7, 'f'.repeat(64), 1]);
    assert.deepEqual(audits.map(entry => [entry.actorId, entry.action, entry.target, entry.status]), [
        ['42', 'select', 'console', 'accepted'], ['42', 'next-track', 'reserve', 'accepted'],
        ['42', 'volume-music', 'reserve', 'accepted'], ['44', 'announce', 'reserve', 'accepted'],
    ]);

    current = null;
    assert.equal((await post('announce', 'admin-test', { requestId: 'ann-2', slot: 1 })).status, 409);
    client.logout();
    assert.equal((await get('state', 'crm-test')).status, 401);
});
