'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const {
    createLocationConsoleDiagnosticIngest, createLocationConsoleDiagnosticLookup
} = require('../../services/locationConsoleDiagnostics');
const { getCertificateTestDatabase } = require('../helpers/certificate-test-database');

const fixture = getCertificateTestDatabase();
const migration = name => readFileSync(path.resolve(__dirname, '../../db/migrations', name), 'utf8');

test('application faults are stored and found by request ID on the migrated schema', { skip: !fixture }, async () => {
    const connection = fixture.connection;
    const database = 'eventgenix_console_test_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ ...connection, database: decodeURIComponent(fixture.url.pathname.slice(1)), max: 1 });
    let pool, created = false;
    try {
        await admin.query(`CREATE DATABASE "${database}"`);
        created = true;
        pool = new Pool({ ...connection, database, max: 2 });
        await pool.query('CREATE TABLE users (id integer PRIMARY KEY, is_active boolean NOT NULL)');
        for (const name of [
            '439_location_console_audio_routes.sql',
            '440_location_console_diagnostic_events.sql',
            '441_location_console_diagnostic_request.sql',
            '442_location_console_audio_permissions.sql',
            '443_location_console_audio_permission_management.sql',
            '444_location_console_diagnostic_music_reason.sql'
        ]) await pool.query(migration(name));
        await pool.query(`INSERT INTO users VALUES (42, true);
            INSERT INTO location_console_audio_routes (scope_id, state) VALUES ('park-test', '{}');
            INSERT INTO location_console_audio_permissions (scope_id, user_id, can_manage) VALUES ('park-test', 42, true)`);

        const ingest = createLocationConsoleDiagnosticIngest(pool);
        const lookup = createLocationConsoleDiagnosticLookup(pool);
        const identity = { scopeId: 'park-test', deviceId: 'desk-test' };
        const actor = { scopeId: 'park-test', actorId: 42 };
        const send = event => ingest(identity, { version: '1.0.0', events: [event] });
        const route = { id: randomUUID(), occurredAt: '2026-12-04T02:00:00.000Z', area: 'AudioRoute',
            result: 'Ready', requestId: randomUUID().replaceAll('-', '') };
        const fault = { id: randomUUID(), occurredAt: '2026-12-04T02:13:43.000Z', area: 'Application',
            result: 'Failed', faultSource: 'Startup', faultCode: -2146233088, buildId: 'decab987' };
        const faultRequest = fault.id.replaceAll('-', '');

        assert.deepEqual(await send(route), { acceptedIds: [route.id] });
        // 42703 = undefined_column: the production failure this migration repairs.
        await assert.rejects(send(fault), { code: '42703' });
        await assert.rejects(lookup(actor, route.requestId), { code: '42703' });

        const before = (await pool.query('SELECT * FROM location_console_diagnostic_events')).rows;
        const added = migration('498_location_console_application_faults.sql');
        await pool.query(added);
        await pool.query(added);
        const after = (await pool.query('SELECT * FROM location_console_diagnostic_events')).rows;
        assert.deepEqual(after, before.map(row => ({ ...row, fault_source: null, fault_code: null, build_id: null })));

        const accepted = { acceptedIds: [fault.id], acceptedApplicationFaultIds: [fault.id] };
        assert.deepEqual(await send(fault), accepted);
        assert.deepEqual(await send(fault), accepted);
        assert.deepEqual(await send({ ...fault, buildId: '00000000' }), { acceptedIds: [], acceptedApplicationFaultIds: [] });
        const { rows } = await pool.query(`SELECT fault_source, fault_code, build_id
            FROM location_console_diagnostic_events WHERE area = 'Application'`);
        assert.deepEqual(rows, [{ fault_source: 'Startup', fault_code: fault.faultCode, build_id: 'decab987' }]);

        const crash = await lookup(actor, faultRequest);
        assert.equal(crash.status, 'ok');
        assert.equal(crash.report.events[0].fault_code, fault.faultCode);
        assert.equal(crash.report.events[0].build_id, fault.buildId);
        const ordinary = await lookup(actor, route.requestId);
        assert.equal(ordinary.status, 'ok');
        assert.equal(ordinary.report.events[0].event_id, route.id);
    } finally {
        if (pool) await pool.end();
        try { if (created) await admin.query(`DROP DATABASE "${database}"`); }
        finally { await admin.end(); }
    }
});
