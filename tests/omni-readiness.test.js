'use strict';

const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { normalizeBinotel } = require('../services/omni-normalizer');
const { verifySmsRuntime } = require('../services/omni-sms-providers');
const { getOmniAccountStatuses, providerDefinition } = require('../services/omni-accounts');

const originalRequest = https.request;
afterEach(() => { https.request = originalRequest; });

function fakeGraph(answers) {
  const paths = [];
  https.request = (options, callback) => {
    paths.push(options.path);
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.write = () => {};
    request.destroy = () => {};
    request.end = () => setImmediate(() => {
      const response = new EventEmitter();
      response.statusCode = 200;
      response.headers = {};
      response.setEncoding = () => {};
      callback(response);
      const body = answers(options.path);
      response.emit('data', Buffer.from(JSON.stringify(body)));
      response.emit('end');
    });
    return request;
  };
  return paths;
}

test('Binotel form payload creates one entry for a completed incoming call only', () => {
  const call = {
    generalCallID: '555', callType: '0', externalNumber: '0670000001', internalNumber: '901',
    disposition: 'NOANSWER', billsec: '0', waitsec: '12', startTime: '1789900000',
  };
  const missed = normalizeBinotel({ requestType: 'apiCallCompleted', callDetails: call });
  assert.equal(missed.externalMessageId, '555');
  assert.equal(missed.contentType, 'text');
  assert.match(missed.text, /[Пп]ропущен/);
  const answered = normalizeBinotel({ requestType: 'apiCallCompleted', callDetails: { 555: { ...call, disposition: 'ANSWER', billsec: '65' } } });
  assert.doesNotMatch(answered.text, /[Пп]ропущен/);
  assert.equal(normalizeBinotel({ requestType: 'apiCallCompleted', callDetails: { ...call, callType: '1' } }), null);
  assert.equal(normalizeBinotel({ requestType: 'receivedTheCall', externalNumber: '0670000001' }), null);
  assert.equal(normalizeBinotel({ requestType: 'apiCallSettings', externalNumber: '0670000001' }), null);
});

test('FlySMS key check reads the balance and never sends a message', async () => {
  const bodies = [];
  const verify = answer => verifySmsRuntime({ provider: 'flysms', apiKey: 'fixture-flysms-key', sender: 'Fixture' }, {
    smsTransport: async (url, body) => { bodies.push(body); if (answer instanceof Error) throw answer; return answer; },
  });
  const accepted = await verify({ success: 1, data: { balance: '10' } });
  assert.equal(accepted.status, 'success');
  assert.equal(accepted.details.receiveCapable, false);
  assert.equal((await verify({ success: 0, error: { code: 'INVAUTH' } })).status, 'failed_auth');
  assert.equal((await verify({ success: 0, error: { code: 'OTHER' } })).status, 'partial');
  assert.equal((await verify(new Error('offline'))).status, 'provider_unreachable');
  assert.ok(bodies.every(body => body.action === 'GETBALANCE' && !body.data));
});

test('Meta check names a page that is not subscribed to messages', async () => {
  const runtime = { pageToken: 'fixture-token', appSecret: 'fixture-secret', verifyToken: 'fixture-verify', pageId: '10' };
  const facebook = providerDefinition('facebook').verifier;
  let subscriptions = [];
  const paths = fakeGraph(path => path.includes('/subscribed_apps') ? { data: subscriptions } : { id: '10', name: 'Page' });
  const missing = await facebook(runtime, { mode: 'recheck' });
  assert.equal(missing.status, 'webhook_missing');
  assert.ok(paths.every(path => !path.includes('fixture-token') || path.includes('/me')));
  subscriptions = [{ id: 'app', subscribed_fields: ['feed'] }];
  assert.equal((await facebook(runtime, { mode: 'recheck' })).status, 'webhook_missing');
  subscriptions = [{ id: 'app', subscribed_fields: ['messages'] }];
  assert.equal((await facebook(runtime, { mode: 'recheck' })).status, 'partial');
});

test('an unconfigured channel lists what is missing by name, without values', () => {
  const names = ['FB_PAGE_TOKEN', 'FB_PAGE_ID', 'META_APP_SECRET', 'META_VERIFY_TOKEN', 'BINOTEL_API_KEY', 'BINOTEL_KEY'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  names.forEach(name => { delete process.env[name]; });
  try {
    process.env.FB_PAGE_TOKEN = 'fixture-page-token-value';
    const accounts = getOmniAccountStatuses({ now: new Date('2099-01-01T00:00:00Z') });
    const missing = channel => accounts.find(account => account.channel === channel).missingFields;
    assert.deepEqual(missing('facebook').map(field => [field.env, field.blocks]), [
      ['FB_PAGE_ID', 'channel'], ['META_APP_SECRET', 'receive'], ['META_VERIFY_TOKEN', 'receive'],
    ]);
    assert.deepEqual(missing('binotel').map(field => field.env), ['BINOTEL_API_KEY', 'BINOTEL_KEY']);
    assert.ok(missing('sms').length > 0);
    assert.doesNotMatch(JSON.stringify(accounts), /fixture-page-token-value/);
  } finally {
    names.forEach(name => { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; });
  }
});
