'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const express = require('express');
const https = require('node:https');
const { Pool } = require('pg');
const { createLocationConsoleStagingAudio } = require('../services/locationConsoleStagingAudio');
const { readParkRozvagPilot } = require('../services/locationConsoleParkRozvagPilot');
const { getCertificateTestDatabase } = require('./helpers/certificate-test-database');

const database = process.env.CERTIFICATE_TEST_DATABASE_URL || process.env.REQUIRE_CERTIFICATE_POSTGRES_TESTS === '1'
    ? getCertificateTestDatabase() : null;

test('registered Windows device stores audit events once and rejects a forged batch', { skip: !database }, async t => {
    const schema = 'location_audit_' + randomBytes(8).toString('hex');
    const control = new Pool({ connectionString: database.url.href });
    const pool = new Pool({ connectionString: database.url.href, options: '-c search_path=' + schema });
    await control.query('CREATE SCHEMA ' + schema);
    t.after(async () => {
        await pool.end();
        try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); }
        finally { await control.end(); }
    });
    for (const name of ['439_location_console_audio_routes.sql', '452_location_console_operator_audit_events.sql']) {
        await pool.query(readFileSync(path.join(__dirname, '../db/migrations', name), 'utf8'));
    }

    const device = 'egaudio_' + randomBytes(32).toString('base64url');
    const reserve = 'egaudio_' + randomBytes(32).toString('base64url');
    const fingerprint = token => createHash('sha256').update(token).digest('hex');
    const config = { primaryId: 'desk-test', reserveId: 'reserve-test',
        primaryTokenSha256: fingerprint(device), reserveTokenSha256: fingerprint(reserve) };
    const login = { deviceId: 'desk-test', locationId: 'park-test', operatorIds: new Set(['42']) };
    const pilotEnv = {
        NODE_ENV: 'production',
        EVENT_GENIX_PARKROZVAG_AUDIO_PILOT: JSON.stringify({
            chatId: '-123', senderId: '321', operatorId: '42', stateKey: randomBytes(32).toString('base64url'),
            primaryTokenSha256: config.primaryTokenSha256, reserveTokenSha256: config.reserveTokenSha256,
        }),
    };
    const pilotDefault = readParkRozvagPilot(pilotEnv);
    const pilotEnabled = readParkRozvagPilot({ ...pilotEnv, EVENT_GENIX_PARKROZVAG_OPERATOR_AUDIT: '1' });
    const { audio, ...enabledConfig } = pilotEnabled;
    const { audio: defaultAudio, ...defaultConfig } = pilotDefault;
    assert.deepEqual(enabledConfig, defaultConfig);
    assert.deepEqual(JSON.parse(audio), { ...JSON.parse(defaultAudio), operatorAuditEnabled: true });
    assert.equal(Object.hasOwn(JSON.parse(defaultAudio), 'operatorAuditEnabled'), false);
    assert.equal(readParkRozvagPilot({ ...pilotEnv, EVENT_GENIX_PARKROZVAG_OPERATOR_AUDIT: 'true' }).audio, defaultAudio);
    assert.equal(readParkRozvagPilot({ NODE_ENV: 'production', EVENT_GENIX_PARKROZVAG_OPERATOR_AUDIT: '1' }), null);
    const app = express();
    app.use('/enabled', createLocationConsoleStagingAudio(pool, login,
        JSON.stringify({ ...config, operatorAuditEnabled: true })).devices);
    app.use('/disabled', createLocationConsoleStagingAudio(pool, login, JSON.stringify(config)).devices);
    app.use('/park-default', createLocationConsoleStagingAudio(pool, pilotDefault.login, defaultAudio).devices);
    app.use('/park-enabled', createLocationConsoleStagingAudio(pool, pilotEnabled.login, audio).devices);
    const tls = process.env.WINDOWS_OPERATOR_AUDIT_TEST_TLS_DIRECTORY;
    const server = tls
        ? https.createServer({ key: readFileSync(path.join(tls, 'server.key')), cert: readFileSync(path.join(tls, 'server.pem')) }, app)
        : require('node:http').createServer(app);
    server.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    await once(server, 'listening');
    const origin = (tls ? 'https://' : 'http://') + '127.0.0.1:' + server.address().port;
    const post = (events, token = device, route = 'enabled') =>
        fetch(origin + '/' + route + '/operator-audit', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
            body: JSON.stringify({ events }),
        });
    const event = { id: randomUUID(), timestamp: new Date().toISOString(), operatorId: '42',
        deviceId: login.deviceId, locationId: login.locationId, action: 'sign-in', method: 'offline' };

    assert.equal((await post([event], device, 'disabled')).status, 404);
    assert.equal((await post([event], 'invalid')).status, 401);
    assert.equal((await post([event], reserve)).status, 400);
    assert.equal((await post([{ ...event, operatorId: '43' }])).status, 400);
    assert.equal((await post([{ ...event, locationId: 'other-park' }])).status, 400);
    assert.equal((await post([{ ...event, password: 'must-not-be-stored' }])).status, 400);
    const retries = await Promise.all([post([event]), post([event])]);
    for (const reply of retries) {
        assert.equal(reply.status, 200);
        assert.deepEqual(await reply.json(), { acceptedIds: [event.id] });
    }
    const other = { ...event, id: randomUUID(), action: 'revoked' };
    assert.equal((await post([{ ...event, method: 'online' }, other])).status, 409);
    const { rows } = await pool.query('SELECT event FROM location_console_operator_audit_events');
    assert.deepEqual(rows.map(row => row.event), [event]);
    const accepted = await post([other]);
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { acceptedIds: [other.id] });

    const pilotEvent = { ...event, id: randomUUID(), method: 'online',
        deviceId: pilotEnabled.login.deviceId, locationId: pilotEnabled.login.locationId };
    assert.equal((await post([pilotEvent], device, 'park-default')).status, 404);
    assert.equal((await post([pilotEvent], reserve, 'park-enabled')).status, 400);
    const pilotAccepted = await post([pilotEvent], device, 'park-enabled');
    assert.equal(pilotAccepted.status, 200);
    assert.deepEqual(await pilotAccepted.json(), { acceptedIds: [pilotEvent.id] });
});
