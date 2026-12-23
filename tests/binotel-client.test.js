'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBinotelClient, BinotelCapabilityError } = require('../services/binotel-client');
const { mapCanonicalBinotelCall, BinotelCallMappingError } = require('../services/binotel-call-mapper');
const { providerDefinition } = require('../services/omni-accounts');

test('Binotel client never falls back to a default business context', async () => {
  let calls = 0;
  const client = createBinotelClient({ runtimeResolver: async () => { calls += 1; return {}; } });
  await assert.rejects(client.listCalls({}), error => {
    assert.equal(error.code, 'BINOTEL_BUSINESS_CONTEXT_REQUIRED');
    return true;
  });
  assert.equal(calls, 0);
});

test('Binotel client returns typed not-configured state without exposing credentials', async () => {
  const client = createBinotelClient({ runtimeResolver: async () => ({ apiKey: 'only-key' }) });
  await assert.rejects(client.listCalls({ businessContext: 'dar' }), error => {
    assert.ok(error instanceof BinotelCapabilityError);
    assert.equal(error.code, 'BINOTEL_NOT_CONFIGURED');
    assert.deepEqual(error.details, { businessContext: 'dar', capability: 'not_configured' });
    assert.doesNotMatch(JSON.stringify(error), /only-key/);
    return true;
  });
});

const KEY = 'fixture-api-key';
const SECRET = 'fixture-api-secret';
const NOW = Date.parse('2026-09-20T12:00:00Z');

function providerCall(id, startTime, extra = {}) {
  return {
    generalCallID: id, callType: '0', startTime: String(startTime), waitsec: '7', billsec: '60', disposition: 'ANSWER',
    externalNumber: '0670000001', internalNumber: '901', recordingStatus: 'uploaded',
    employeeData: { name: 'Олена' }, pbxNumberData: { number: '0440000000' }, customerData: { id: '9', name: 'Клієнт' }, ...extra,
  };
}

// The transport is always substituted: these tests must never reach Binotel.
function fixtureClient(answers) {
  const requests = [];
  const sleeps = [];
  const client = createBinotelClient({
    runtimeResolver: async (channel, scope) => ({ apiKey: KEY, apiSecret: SECRET, accountId: `${channel}-${scope.businessContext}` }),
    transport: async (url, body) => {
      const method = url.replace('https://api.binotel.com/api/4.0/', '');
      requests.push({ method, body });
      const answer = typeof answers === 'function' ? answers(method, body, requests.length) : answers;
      return { status: 200, text: JSON.stringify(answer) };
    },
    now: () => NOW,
    sleep: async ms => { sleeps.push(ms); },
  });
  return { client, requests, sleeps };
}

const dayQuery = extra => ({
  view: 'all', startAt: '2026-09-18T21:00:00.000Z', endAt: '2026-09-20T21:00:00.000Z', limit: 2, ...extra,
});

test('Binotel client reads the journal day by day and pages newest first', async () => {
  const today = NOW / 1000;
  const { client, requests } = fixtureClient((method, body) => ({
    status: 'success',
    callDetails: body.dayInTimestamp > today - 86400
      ? { 1: providerCall('1', today - 300), 3: providerCall('3', today - 100), 2: providerCall('2', today - 200) }
      : { 0: providerCall('10', today - 90000, { disposition: 'NOANSWER', billsec: '0' }) },
  }));
  const first = await client.listCalls({ businessContext: 'event_genix', query: dayQuery() });
  assert.deepEqual(first.calls.map(call => call.callId), ['3', '2']);
  assert.equal(first.complete, false);
  assert.equal(requests.length, 1, 'older days are not read until they are needed');
  assert.equal(requests[0].method, 'stats/list-of-calls-per-day.json');

  const second = await client.listCalls({ businessContext: 'event_genix', query: dayQuery({ cursor: first.cursor }) });
  assert.deepEqual(second.calls.map(call => call.callId), ['1', '10']);
  assert.equal(second.cursor, null);
  assert.equal(requests.length, 2, 'the first day comes from the cache');

  const call = second.calls[0];
  assert.equal(call.direction, 'incoming');
  assert.equal(call.status, 'completed');
  assert.equal(call.waitingSeconds, 7);
  assert.equal(call.customer.id, null, 'the Binotel address book id is not a CRM customer id');
  assert.equal(call.recording.callRecordId, '1');
  assert.equal(second.calls[1].status, 'missed');
});

test('Binotel missed view contains only unanswered incoming calls', async () => {
  const today = NOW / 1000;
  const { client } = fixtureClient((method, body) => ({ status: 'success', callDetails: body.dayInTimestamp > today - 86400 ? [
    providerCall('1', today - 10, { disposition: 'NOANSWER' }),
    providerCall('2', today - 20, { disposition: 'NOANSWER', callType: '1' }),
    providerCall('3', today - 30),
  ] : [] }));
  const result = await client.listLostCalls({ businessContext: 'event_genix', query: dayQuery({ view: 'missed', limit: 50 }) });
  assert.deepEqual(result.calls.map(call => call.callId), ['1']);
});

test('Binotel search by a complete customer number uses the number history', async () => {
  const today = NOW / 1000;
  const { client, requests } = fixtureClient({ status: 'success', callDetails: [providerCall('4', today - 10)] });
  const result = await client.listCallsByNumber({ businessContext: 'event_genix', query: dayQuery({ customerNumber: '+380 67 000 00 01' }) });
  assert.deepEqual(result.calls.map(call => call.callId), ['4']);
  assert.equal(requests[0].method, 'stats/history-by-external-number.json');
  assert.deepEqual(requests[0].body.externalNumbers, ['0670000001']);
});

test('Binotel rate limit is retried once and then reported', async () => {
  const limited = { status: 'error', code: 106, message: 'too many requests' };
  const recovered = fixtureClient((method, body, attempt) => attempt === 1 ? limited : { status: 'success', callDetails: [] });
  const live = await recovered.client.listLiveCalls({ businessContext: 'event_genix' });
  assert.deepEqual(live.calls, []);
  assert.equal(recovered.requests.length, 2);
  assert.ok(recovered.sleeps[0] >= 5000);

  const blocked = fixtureClient(limited);
  await assert.rejects(blocked.client.listLiveCalls({ businessContext: 'event_genix' }), { code: 'BINOTEL_RATE_LIMITED' });
  assert.equal(blocked.requests.length, 2);
});

test('Binotel failures stay typed and never expose the credentials', async () => {
  const cases = [
    [async () => ({ status: 200, text: JSON.stringify({ status: 'error', code: 103, message: `bad ${SECRET}` }) }), 'BINOTEL_PROVIDER_REJECTED'],
    [async () => ({ status: 200, text: '<html>' }), 'BINOTEL_PROVIDER_RESPONSE_MALFORMED'],
    [async () => ({ status: 502, text: '' }), 'BINOTEL_PROVIDER_UNREACHABLE'],
    [async () => { throw new Error(`connect failed ${KEY}`); }, 'BINOTEL_PROVIDER_UNREACHABLE'],
  ];
  for (const [transport, code] of cases) {
    const client = createBinotelClient({
      runtimeResolver: async () => ({ apiKey: KEY, apiSecret: SECRET }), transport, sleep: async () => {},
    });
    await assert.rejects(client.listLiveCalls({ businessContext: 'event_genix' }), error => {
      assert.ok(error instanceof BinotelCapabilityError);
      assert.equal(error.code, code);
      assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /fixture-api/);
      return true;
    });
  }
});

test('Binotel recording returns an https link and names a missing recording', async () => {
  const found = fixtureClient({ status: 'success', url: 'https://records.example/7.mp3' });
  assert.deepEqual(await found.client.getRecording({ businessContext: 'event_genix', callId: '7' }), { url: 'https://records.example/7.mp3' });
  assert.equal(found.requests[0].body.generalCallID, '7');
  const missing = fixtureClient({ status: 'error', code: 104, message: 'no record' });
  await assert.rejects(missing.client.getRecording({ businessContext: 'event_genix', callId: '7' }), { code: 'BINOTEL_RECORDING_NOT_FOUND' });
  const unsafe = fixtureClient({ status: 'success', url: 'javascript:alert(1)' });
  await assert.rejects(unsafe.client.getRecording({ businessContext: 'event_genix', callId: '7' }), { code: 'BINOTEL_PROVIDER_RESPONSE_MALFORMED' });
});

test('Binotel settings check asks the provider and reports the real answer', async () => {
  const verify = (runtime, answer) => providerDefinition('binotel').verifier(runtime, {
    businessContext: 'event_genix',
    binotelTransport: async () => { if (answer instanceof Error) throw answer; return { status: 200, text: JSON.stringify(answer) }; },
  });
  const runtime = { apiKey: KEY, apiSecret: SECRET, accountName: 'Test Binotel' };
  const accepted = await verify(runtime, { status: 'success', callDetails: [] });
  assert.equal(accepted.status, 'success');
  assert.equal(accepted.details.receiveCapable, true);
  assert.equal(accepted.details.sendCapable, false);
  for (const [answer, status] of [[{ status: 'error', code: 103 }, 'failed_auth'], [new Error('offline'), 'provider_unreachable']]) {
    const result = await verify(runtime, answer);
    assert.equal(result.status, status);
    assert.equal(result.details.receiveCapable, false);
  }
  const definition = providerDefinition('binotel');
  assert.deepEqual(definition.fields.filter(field => field.required).map(field => field.name), ['apiKey', 'apiSecret']);
});

test('canonical call mapping preserves numeric zero and large string identities', () => {
  const call = mapCanonicalBinotelCall({
    callId: '9223372036854775807',
    direction: 'incoming',
    status: 'completed',
    waitingSeconds: 0,
    talkSeconds: 0,
    recording: { available: false, callRecordId: '0' },
    source: 'provider_history',
    capability: 'unverified',
  }, { businessContext: 'crm', accountId: 'account-a' });
  assert.equal(call.callId, '9223372036854775807');
  assert.equal(call.waitingSeconds, 0);
  assert.equal(call.talkSeconds, 0);
  assert.equal(call.recording.callRecordId, '0');
});

test('canonical call mapping rejects malformed provider-shaped data instead of returning an empty success', () => {
  assert.throws(
    () => mapCanonicalBinotelCall({ callId: Number.MAX_SAFE_INTEGER + 1 }, { businessContext: 'crm' }),
    error => error instanceof BinotelCallMappingError && error.code === 'BINOTEL_CALL_ID_INVALID'
  );
  assert.throws(
    () => mapCanonicalBinotelCall({ callId: 'call-1', talkSeconds: -1 }, { businessContext: 'crm' }),
    error => error instanceof BinotelCallMappingError && error.code === 'BINOTEL_CALL_MALFORMED'
  );
});
