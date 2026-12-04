'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocationConsoleDiagnosticIngest, exportLocationConsoleRequest } = require('../services/locationConsoleDiagnostics');

test('diagnostic payloads are projected onto allowlisted fields and attributed to the authorized device', async () => {
    let insert;
    const ingest = createLocationConsoleDiagnosticIngest({
        async query(text, parameters) {
            insert = { text, parameters };
            return { rows: JSON.parse(parameters[3]) };
        },
    });
    const identity = { scopeId: 'registered-location', deviceId: 'registered-pc' };
    const event = {
        id: 'dac48dc0-043d-4846-823a-43cfabb98e2b', occurredAt: '2026-11-22T20:33:45.123456Z',
        area: 'Telegram', result: 'Played', locationId: 'other-location', token: 'exclude-me',
    };
    assert.equal(await ingest(identity, { version: '1.0.0.0', events: [{ ...event, result: 'unexpected' }] }), null);
    assert.equal(insert, undefined);
    assert.deepEqual(await ingest(identity, { version: '1.0.0.0', events: [event], deviceId: 'another-pc' }),
        { acceptedIds: [event.id] });
    assert.match(insert.text, /ON CONFLICT \(scope_id, device_id, event_id\) DO UPDATE SET music_reason/);
    assert.deepEqual(insert.parameters.slice(0, 3), [identity.scopeId, identity.deviceId, '1.0.0.0']);
    assert.deepEqual(JSON.parse(insert.parameters[3]), [{
        event_id: event.id, occurred_at: '2026-11-22T20:33:45.123Z', area: event.area, outcome: event.result, request_id: null,
    }]);
    await ingest(identity, { version: '1.0.0.0', events: [
        { ...event, result: 'Playing', requestId: 'EB5D203BBC344B31B2EC769D828FBD3E' },
        { ...event, requestId: 'https://example.invalid/token' },
    ] });
    assert.deepEqual(JSON.parse(insert.parameters[3]).map(row => row.request_id), [
        'eb5d203bbc344b31b2ec769d828fbd3e', null,
    ]);
    const printer = { ...event, area: 'Printer', result: 'PrinterWorkOffline' };
    assert.deepEqual(await ingest(identity, { version: '1.0.0.0', events: [printer] }), { acceptedIds: [event.id] });
    assert.equal(JSON.parse(insert.parameters[3])[0].outcome, printer.result);
    assert.equal(await ingest(identity, { version: '1.0.0.0', events: [{ ...printer, area: 'Telegram' }] }), null);
    const music = { ...event, area: 'MusicPlayback', result: 'Failed', message: 'private-file-or-token' };
    assert.deepEqual(await ingest(identity, { version: '1.0.0.0', events: [music] }), { acceptedIds: [event.id] });
    assert.deepEqual(JSON.parse(insert.parameters[3]), [{
        event_id: event.id, occurred_at: '2026-11-22T20:33:45.123Z', area: 'MusicPlayback', outcome: 'Failed', request_id: null,
    }]);
    const result = await ingest(identity, { version: '1.0.0.0', events: [
        { ...music, musicReason: 'TrackDecode' },
        { ...music, id: '24842ec4-7a6d-4bb0-9285-c7d772738bc4', musicReason: 'D:/private/music.mp3' },
        { ...music, id: '34842ec4-7a6d-4bb0-9285-c7d772738bc4', result: 'Playing', musicReason: 'TrackDecode' },
        { ...event, id: '44842ec4-7a6d-4bb0-9285-c7d772738bc4', musicReason: 'TrackDecode' },
    ] });
    assert.deepEqual(JSON.parse(insert.parameters[3]).map(row => row.music_reason), ['TrackDecode', undefined, undefined, undefined]);
    assert.deepEqual(result.acceptedMusicReasonIds, [music.id]);
    assert.match(insert.text, /music_reason text/);
});

test('a diagnostic receipt confirms a reason only when persistence returns that same code', async () => {
    const id = 'dac48dc0-043d-4846-823a-43cfabb98e2b';
    const ingest = createLocationConsoleDiagnosticIngest({
        async query() { return { rows: [{ event_id: id, music_reason: 'TrackOpen' }] }; },
    });
    const result = await ingest({ scopeId: 'fixture', deviceId: 'fixture' }, {
        version: '1.0', events: [{ id, area: 'MusicPlayback', result: 'Failed',
            occurredAt: '2026-11-22T20:33:45.123Z', musicReason: 'TrackDecode' }],
    });
    assert.deepEqual(result, { acceptedIds: [id] });
});

test('pilot diagnostic export selects one command across both PCs and excludes other fields', () => {
    const id = 'fedcba9876543210fedcba9876543210';
    const row = {
        event_id: 'dac48dc0-043d-4846-823a-43cfabb98e2b',
        occurred_at: '2026-12-01T17:03:00.000Z', received_at: '2026-12-01T17:03:02.000Z',
        area: 'AudioRoute', outcome: 'Started', request_id: id, scope_id: 'pilot-location',
        device_id: 'reserve', app_version: '1.0.0.0', source_path: 'PRIVATE', token: 'SECRET',
    };
    const first = { ...row, event_id: '14842ec4-7a6d-4bb0-9285-c7d772738bc4',
        received_at: '2026-12-01T17:03:01.000Z', device_id: 'main', outcome: 'Stopped' };
    const stored = [row, first, { ...row, request_id: 'a'.repeat(32) }, { ...row, received_at: 'wrong' }];
    const result = exportLocationConsoleRequest(stored, id.slice(-8).toUpperCase());
    assert.deepEqual(exportLocationConsoleRequest(stored, id), result);
    assert.equal(result.scopeId, row.scope_id);
    assert.deepEqual(result.events.map(event => [event.device_id, event.outcome]), [
        ['main', 'Stopped'], ['reserve', 'Started'],
    ]);
    assert(!/PRIVATE|SECRET/.test(JSON.stringify(result)));
    assert.throws(() => exportLocationConsoleRequest(stored, 'bob'), /full request ID/);
    assert.throws(() => exportLocationConsoleRequest(stored, '12345678'), /No retained events/);
    assert.throws(() => exportLocationConsoleRequest([...stored, { ...row, scope_id: 'another-location' }], id), /multiple requests/);
    assert.throws(() => exportLocationConsoleRequest(
        [...stored, { ...row, request_id: 'f'.repeat(24) + id.slice(-8) }], id.slice(-8)
    ), /multiple requests/);
});

test('application faults retain only the code, stage and original build and require a matching acknowledgement', async () => {
    const id = 'd2c18394-fa24-4f46-a8f9-af7747283eab';
    const event = { id, area: 'Application', result: 'Failed', occurredAt: '2026-12-04T02:13:43.000Z',
        faultSource: 'Startup', faultCode: -2146233088, buildId: 'decab987',
        requestId: '1'.repeat(32), token: 'PRIVATE-KEY', detail: 'D:/private/path' };
    const identity = { scopeId: 'stage-location', deviceId: 'reserve' };
    let rows, query, conflicting = false;
    const ingest = createLocationConsoleDiagnosticIngest({
        async query(sql, args) {
            query = sql;
            rows = JSON.parse(args[3]);
            assert.deepEqual(args.slice(0, 2), ['stage-location', 'reserve']);
            return { rows: conflicting ? [{ ...rows[0], build_id: '00000000' }] : rows };
        },
    });
    const send = events => ingest(identity, { version: '1.0.0', events });
    assert.equal(await send([{ ...event, faultSource: 'raw exception' }]), null);
    assert.equal(await send([{ ...event, faultCode: 2147483648 }]), null);
    assert.equal(await send([{ ...event, buildId: 'private path' }]), null);
    assert.equal(await send([event, { ...event, area: 'Telegram', result: 'Played' }]), null);
    assert.equal(rows, undefined);
    assert.deepEqual(await send([event]), { acceptedIds: [id], acceptedApplicationFaultIds: [id] });
    assert.match(query, /previous.fault_code = EXCLUDED.fault_code/);
    assert.deepEqual(rows[0], {
        event_id: id, occurred_at: event.occurredAt, area: 'Application', outcome: 'Failed',
        request_id: id.replace(/-/g, ''), fault_source: 'Startup', fault_code: event.faultCode, build_id: 'decab987',
    });
    assert(!/PRIVATE|private/.test(JSON.stringify(rows)));
    const exported = exportLocationConsoleRequest([{
        ...rows[0], scope_id: identity.scopeId, device_id: identity.deviceId, app_version: '1.0.0',
        received_at: event.occurredAt,
    }], id.slice(-8));
    assert.equal(exported.events[0].build_id, event.buildId);
    assert.equal(exported.events[0].fault_code, event.faultCode);
    conflicting = true;
    assert.deepEqual(await send([event]), { acceptedIds: [], acceptedApplicationFaultIds: [] });
});
