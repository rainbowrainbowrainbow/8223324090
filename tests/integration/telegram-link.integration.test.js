'use strict';

// Real app and database, the real webhook with a stubbed Telegram: an employee connects the own Telegram
// in the profile. Rule: docs/access-decisions/ACCESS-2026-12-29-telegram-bot.md

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

let f, server, origin, telegram, original, director, animator, manager, waiter, closed;
const sent = [];
const LINK = '/api/auth/telegram-crm';

async function write(senderId, text, { username = null, chat = { id: senderId, type: 'private' } } = {}) {
    sent.length = 0;
    const response = await fetch(`${origin}/api/telegram/webhook`, { method: 'POST',
        body: JSON.stringify({ update_id: 1, message: { message_id: 1, text, from: { id: senderId, username, first_name: 'Synthetic' }, chat } }),
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': telegram.WEBHOOK_SECRET } });
    assert.equal(response.status, 200);
    return sent.join('\n');
}
const begin = (actor, password = actor.password) => f.api(actor, 'POST', `${LINK}/link`, { password });
const startOf = answer => `/start ${new URL(answer.data.url).searchParams.get('start')}`;
const confirm = (actor, answer) => f.api(actor, 'POST', `${LINK}/link/confirm`,
    { requestId: answer.data.requestId, browserProof: answer.data.browserProof });
async function connect(actor, senderId) {
    const answer = await begin(actor);
    assert.equal(answer.status, 201, JSON.stringify(answer.data));
    assert.match(await write(senderId, startOf(answer)), /підтвердьте/);
    return confirm(actor, answer);
}
const refused = async senderId => /^🔒/.test(await write(senderId, '/alltasks'));

test.before(async () => {
    f = await createParkWorkFixture(['director', 'animator', 'manager', 'waiter', 'instructor']);
    [director, animator, manager, waiter, closed] = f.actors;
    await f.db.query("INSERT INTO settings (key, value) VALUES ('bot_username', 'SyntheticParkBot') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
    telegram = require('../../services/telegram');
    original = { ...telegram };
    Object.assign(telegram, {
        sendTelegramMessage: async (_chat, text) => { sent.push(text); return { ok: true }; },
        telegramRequest: async (_method, body) => { sent.push(body.text || ''); return { ok: true, result: {} }; }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/telegram', require('../../routes/telegram'));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (original) Object.assign(telegram, original);
    await require('../../db').pool.end();
    await f?.db.end();
});

test('an employee outside the pilot connects the own Telegram and gets the rights of the account', async () => {
    assert.equal((await f.api(animator, 'GET', LINK)).data.status, 'disconnected');
    assert.equal(await refused(660001), true);
    assert.equal((await f.api(animator, 'POST', `${LINK}/link`, {})).status, 401, 'the current password is required');
    assert.equal((await begin(animator, 'wrong')).status, 401);
    const answer = await begin(animator);
    assert.equal(answer.status, 201, JSON.stringify(answer.data));
    assert.match(answer.data.url, /^https:\/\/t\.me\/SyntheticParkBot\?start=crm_/);
    assert.ok(new Date(answer.data.expiresAt) - Date.now() <= 10 * 60 * 1000 + 5000);
    assert.equal((await confirm(animator, answer)).status, 409, 'Telegram has not answered yet');
    assert.match(await write(660001, startOf(answer), { chat: { id: -100660, type: 'supergroup' } }), /особистому чаті/);
    assert.match(await write(660001, startOf(answer)), /підтвердьте/);
    assert.equal(await refused(660001), true, 'the CRM has not confirmed yet');
    assert.match(await write(660002, startOf(answer)), /вже використане/);
    assert.equal((await confirm(manager, answer)).status, 404, 'another account cannot confirm');
    assert.equal((await confirm(animator, answer)).data.status, 'connected');
    assert.equal(await refused(660001), false);
    assert.match(await write(660001, '/stats'), /^🔒/, 'only the rights of the account');
    assert.notEqual((await confirm(animator, answer)).status, 200, 'the link works once');
    const { rows: [binding] } = await f.db.query('SELECT pilot_enabled FROM telegram_crm_bindings WHERE user_id = $1', [animator.id]);
    assert.equal(binding.pilot_enabled, false, 'the task pilot is not extended');
    const { rows: [account] } = await f.db.query('SELECT telegram_chat_id FROM users WHERE id = $1', [animator.id]);
    assert.equal(account.telegram_chat_id, null, 'notifications are not turned on');
});

test('a connected employee does not get another account by its Telegram name', async () => {
    await f.db.query("UPDATE users SET telegram_username = 'synthetic_free' WHERE id = $1", [director.id]);
    await write(660001, '/start', { username: 'synthetic_free' });
    assert.match(await write(660001, '/stats', { username: 'synthetic_free' }), /^🔒/);
    assert.equal((await f.db.query('SELECT telegram_chat_id FROM users WHERE id = $1', [director.id])).rows[0].telegram_chat_id, null);
});

test('a number entered in advance does not replace the password', async () => {
    await f.db.query('INSERT INTO telegram_crm_bindings (user_id, pilot_enabled, proposed_telegram_id) VALUES ($1, true, 660008)', [director.id]);
    assert.equal((await f.api(director, 'POST', `${LINK}/link`, {})).status, 401);
    assert.equal((await f.db.query('SELECT 1 FROM telegram_crm_link_requests WHERE user_id = $1', [director.id])).rowCount, 0);
    assert.equal(await refused(660008), true, 'the number entered in advance opens nothing');
    assert.equal((await connect(director, 660008)).status, 200);
    assert.doesNotMatch(await write(660008, '/stats'), /^🔒/);
});

test('an expired link does not connect', async () => {
    const answer = await begin(manager);
    await f.db.query("UPDATE telegram_crm_link_requests SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", [answer.data.requestId]);
    assert.match(await write(660003, startOf(answer)), /застаріло/);
    assert.equal(await refused(660003), true);
});

test('one Telegram belongs to one account', async () => {
    assert.equal((await connect(manager, 660001)).status, 409);
    await f.db.query('UPDATE users SET telegram_chat_id = 660004 WHERE id = $1', [waiter.id]);
    const taken = await connect(manager, 660004);
    assert.equal(taken.status, 409, 'the number recorded for an older notification counts too');
    assert.equal(taken.data.code, 'TELEGRAM_ALREADY_LINKED');
});

test('disconnecting closes the bot at once, also for a link recorded before', async () => {
    await f.db.query("UPDATE users SET telegram_username = 'synthetic_waiter' WHERE id = $1", [waiter.id]);
    assert.equal((await f.api(waiter, 'GET', LINK)).data.linked, true);
    assert.equal(await refused(660004), false);
    assert.equal((await f.api(waiter, 'POST', `${LINK}/disconnect`, { password: 'wrong' })).status, 401);
    assert.equal((await f.api(waiter, 'POST', `${LINK}/disconnect`, { password: waiter.password })).status, 200);
    assert.equal((await f.api(waiter, 'GET', LINK)).data.linked, false);
    for (const command of ['/start', '/alltasks', '/tasks']) {
        const answer = await write(660004, command, { username: 'synthetic_waiter' });
        if (command !== '/start') assert.match(answer, /^🔒/, command);
    }
    assert.equal((await f.db.query('SELECT telegram_chat_id FROM users WHERE id = $1', [waiter.id])).rows[0].telegram_chat_id, null);

    assert.equal((await connect(animator, 660005)).status, 200);
    assert.equal(await refused(660001), true, 'the previous Telegram lost the access');
    assert.equal((await f.api(animator, 'POST', `${LINK}/disconnect`, { password: animator.password })).status, 200);
    assert.equal(await refused(660005), true);
    assert.equal((await connect(manager, 660005)).status, 200, 'a released Telegram can be connected again');
});

test('a closed account cannot connect and does not hold a Telegram', async () => {
    const answer = await begin(closed);
    assert.equal(answer.status, 201);
    await f.db.query('UPDATE users SET is_active = false WHERE id = $1', [closed.id]);
    assert.doesNotMatch(await write(660006, startOf(answer)), /підтвердьте/);
    assert.notEqual((await confirm(closed, answer)).status, 200);
    assert.notEqual((await begin(closed)).status, 201);

    await f.db.query('INSERT INTO telegram_crm_bindings (user_id, telegram_user_id, verified_at) VALUES ($1, 660007, NOW()) ON CONFLICT (user_id) DO UPDATE SET telegram_user_id = 660007, verified_at = NOW()', [closed.id]);
    assert.equal(await refused(660007), true);
    assert.equal((await connect(animator, 660007)).status, 200);
    assert.equal(await refused(660007), false);
});

test('a manager of accounts sees only whether Telegram is connected', async () => {
    const { status, data } = await f.api(director, 'GET', '/api/users');
    assert.equal(status, 200);
    const row = id => data.find(user => user.id === id);
    assert.equal(row(manager.id).telegram_connected, true);
    assert.equal(row(waiter.id).telegram_connected, false);
    const keys = Object.keys(row(manager.id)).filter(key => /telegram/i.test(key));
    assert.deepEqual(keys, ['telegram_connected']);
    assert.doesNotMatch(JSON.stringify(data), /66000|synthetic_waiter/);
    assert.equal((await f.api(animator, 'GET', '/api/users')).status, 403);
});
