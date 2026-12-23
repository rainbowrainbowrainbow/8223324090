'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const accountsPath = require.resolve('../services/omni-accounts');
const accounts = require(accountsPath);

function setup(t, replies, runtime = { accessToken: 'test-token' }) {
  const original = accounts.resolveOmniRuntimeConfig;
  accounts.resolveOmniRuntimeConfig = async () => runtime;
  const modulePath = require.resolve('../services/omni-whatsapp');
  delete require.cache[modulePath];
  const { downloadWhatsAppMedia } = require(modulePath);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), auth: options.headers.Authorization, redirect: options.redirect });
    return replies[calls.length - 1]();
  });
  t.after(() => { accounts.resolveOmniRuntimeConfig = original; delete require.cache[modulePath]; });
  return { downloadWhatsAppMedia, calls };
}
const info = data => () => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });

test('an inbound WhatsApp media ID becomes a file through Graph', async t => {
  const h = setup(t, [
    info({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'image/jpeg; x=1', file_size: 3 }),
    () => new Response(Buffer.from([1, 2, 3])),
  ]);
  const file = await h.downloadWhatsAppMedia('123456');
  assert.deepEqual([...file.buffer], [1, 2, 3]);
  assert.equal(file.mimetype, 'image/jpeg');
  assert.match(h.calls[0].url, /^https:\/\/graph\.facebook\.com\/v[\d.]+\/123456$/);
  assert.deepEqual(h.calls.map(call => [call.auth, call.redirect]), [['Bearer test-token', 'error'], ['Bearer test-token', 'error']]);
});

test('the WhatsApp token is never sent outside Meta hosts', async t => {
  for (const url of ['https://example.com/a', 'http://lookaside.fbsbx.com/a', 'https://evilfbsbx.com/a', 'https://lookaside.fbsbx.com.example.com/a']) {
    await t.test(url, async t => {
      const h = setup(t, [info({ url })]);
      await assert.rejects(h.downloadWhatsAppMedia('1'), /Недозволена адреса/);
      assert.equal(h.calls.length, 1);
    });
  }
});

test('oversized files, bad IDs and a missing token are refused', async t => {
  await t.test('declared size', async t => {
    const h = setup(t, [info({ url: 'https://lookaside.fbsbx.com/a', file_size: 99 })]);
    await assert.rejects(h.downloadWhatsAppMedia('1', { maxBytes: 10 }), /завелике/);
  });
  await t.test('actual size', async t => {
    const h = setup(t, [info({ url: 'https://lookaside.fbsbx.com/a' }), () => new Response(Buffer.alloc(11))]);
    await assert.rejects(h.downloadWhatsAppMedia('1', { maxBytes: 10 }), /завелике/);
  });
  await t.test('path in ID', async t => {
    const h = setup(t, []);
    await assert.rejects(h.downloadWhatsAppMedia('../me'), /Невалідний ID/);
    assert.equal(h.calls.length, 0);
  });
  await t.test('no token', async t => {
    const h = setup(t, [], {});
    await assert.rejects(h.downloadWhatsAppMedia('1'), /активне підключення/);
    assert.equal(h.calls.length, 0);
  });
});
