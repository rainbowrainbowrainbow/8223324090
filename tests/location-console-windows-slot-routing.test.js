'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createLocationConsolePilot } = require('./fixtures/location-console-pilot');

test('a Windows announcement binds to the selected executor, generation and reported audio revision', async t => {
    const primary = { id: 'primary', token: 'primary-fixture-credential' };
    const reserve = { id: 'reserve', token: 'reserve-fixture-credential' };
    const operator = 'operator-fixture-credential';
    const app = await createLocationConsolePilot({
        stateDirectory: await mkdtemp(path.join(tmpdir(), 'eventgenix-windows-slot-')),
        scopeId: 'windows-slot-test', primary, reserve, operatorToken: operator,
        telegramFixtureToken: 'telegram-fixture-credential', telegramActor: { senderId: '121', chatId: '-131' },
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/audio/';
    async function post(route, token, body) {
        return fetch(base + route, {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
    }
    const revisionMain = 'a'.repeat(64);
    const revisionReserve = 'b'.repeat(64);
    async function poll(device, active, result) {
        const response = await post('poll', device.token, {
            deviceId: device.id, ready: true, active, playing: active, announcementActive: false,
            canClaim: true, result,
            slots: [{ number: 1, name: device === primary ? 'Primary WAV' : 'Reserve WAV',
                revision: device === primary ? revisionMain : revisionReserve }],
        });
        assert.equal(response.status, 200);
        return response.json();
    }
    function ack(command, kind, status, active) {
        return { commandId: command.commandId, requestId: command.requestId, generation: command.generation,
            kind, status, active, playing: active };
    }
    async function queue(token, update, status = 200) {
        const response = await post('announcements', token, update);
        assert.equal(response.status, status);
        return status === 200 ? response.json() : null;
    }

    await poll(reserve, false);
    const initial = (await poll(primary, true)).playback.executor;
    assert.equal(initial.slots[0].revision, revisionMain);
    const oldRequest = { requestId: 'old-slot', executorId: initial.deviceId,
        generation: initial.generation, slot: 1, revision: revisionMain };
    await queue(primary.token, oldRequest, 401);
    await queue(operator, { ...oldRequest, generation: undefined }, 400);

    const select = await post('select', operator, { requestId: 'switch-to-reserve', targetId: reserve.id });
    assert.equal((await select.json()).status, 'accepted');
    await new Promise(resolve => setTimeout(resolve, 10));
    await poll(reserve, false);
    assert.equal((await queue(operator, oldRequest)).status, 'rejected');
    const stop = (await poll(primary, true)).command;
    assert.equal(stop.action, 'stop');
    await poll(primary, false, ack(stop, 'handoff', 'stopped', false));
    const start = (await poll(reserve, false)).command;
    assert.equal(start.action, 'start');
    const selected = (await poll(reserve, true, ack(start, 'handoff', 'started', true))).playback.executor;
    assert.equal(selected.deviceId, reserve.id);
    assert.equal(selected.slots[0].name, 'Reserve WAV');

    const request = { requestId: 'reserve-slot', executorId: selected.deviceId,
        generation: selected.generation, slot: selected.slots[0].number, revision: selected.slots[0].revision };
    assert.equal((await queue(operator, oldRequest)).status, 'rejected');
    assert.equal((await queue(operator, { ...request, requestId: 'edited-slot', revision: revisionMain })).status, 'slot_changed');
    assert.deepEqual(await queue(operator, request), { status: 'accepted', peerId: reserve.id });
    assert.deepEqual(await queue(operator, request), { status: 'accepted', peerId: reserve.id });
    assert.equal((await queue(operator, { ...request, executorId: primary.id })).status, 'rejected');
    assert.equal((await poll(primary, false)).command, null);

    const announced = (await poll(reserve, true)).command;
    assert.equal(announced.action, 'announce');
    assert.equal(announced.origin, 'windows');
    assert.equal(announced.targetId, reserve.id);
    assert.equal(announced.expectedRevision, revisionReserve);
    assert.equal((await poll(reserve, true)).command, null);
    await poll(reserve, true, ack(announced, 'announcement', 'played', true));
    assert.deepEqual(await queue(operator, request), { status: 'played', peerId: reserve.id });
});
