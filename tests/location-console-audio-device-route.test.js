'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createLocationConsoleAudioDeviceRouter } = require('../services/locationConsoleAudioDeviceRouter');

test('audio polling uses the server-bound location and device for all routing operations', async t => {
    const calls = [];
    const pollId = 'b'.repeat(32);
    const playback = { status: 'confirmed', executor: { deviceId: 'selected-pc' } };
    let ackStatus = 'played';
    const fixture = { scopeId: 'authorized-location', deviceId: 'selected-pc' };
    const router = createLocationConsoleAudioDeviceRouter({
        authenticateDevice(req, res, next) {
            if (req.headers.authorization !== 'Bearer fixture') return res.sendStatus(401);
            req.locationAudioDevice = fixture;
            next();
        },
        routing: {
            async playbackView(scope) { assert.equal(scope, fixture.scopeId); return playback; },
            async heartbeat(scope, device) { calls.push(['heartbeat', scope, device]); return { status: 'ok' }; },
            async acknowledgeAnnouncement(scope, device) {
                calls.push(['announcement-ack', scope, device]);
                return { status: ackStatus };
            },
            async claim(scope, device, receivedPollId) {
                assert.equal(receivedPollId, pollId);
                calls.push(['handoff', scope, device]);
                return null;
            },
            async claimMusicControl(scope, device) {
                calls.push(['music-control', scope, device]);
                return null;
            },
            async claimAnnouncement(scope, device, receivedPollId) {
                assert.equal(receivedPollId, pollId);
                calls.push(['announcement', scope, device]);
                return { commandId: 'next-command', targetId: device };
            },
        },
    });
    const app = express();
    app.use('/audio', router);
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));

    const endpoint = 'http://127.0.0.1:' + server.address().port + '/audio/poll';
    const send = (body, token = 'fixture') => fetch(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
    });
    const body = {
        deviceId: fixture.deviceId, scopeId: 'attempted-other-location', canClaim: true, pollId,
        result: {
            commandId: 'previous-command', requestId: 'test-clip', generation: 0, kind: 'announcement',
            status: 'played', active: true, playing: true,
        },
    };
    assert.equal((await send(body, 'wrong')).status, 401);
    assert.equal((await send({ ...body, deviceId: 'other-pc' })).status, 400);
    assert.equal((await send({ ...body, pollId: 'invalid' })).status, 400);
    assert.equal((await send({ ...body, result: { ...body.result, kind: 'handoff' } })).status, 400);
    assert.deepEqual(calls, []);

    const response = await send(body);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await response.json(), {
        playback,
        command: { commandId: 'next-command', targetId: fixture.deviceId, action: 'announce' },
    });
    assert.deepEqual(calls, ['heartbeat', 'announcement-ack', 'handoff', 'music-control', 'announcement'].map(action =>
        [action, fixture.scopeId, fixture.deviceId]));

    ackStatus = 'mismatch';
    calls.length = 0;
    assert.deepEqual(await (await send(body)).json(), { command: null, playback });
    assert.deepEqual(calls, ['heartbeat', 'announcement-ack'].map(action => [action, fixture.scopeId, fixture.deviceId]));

    calls.length = 0;
    assert.deepEqual(await (await send({ ...body, result: null, canClaim: false })).json(), { command: null, playback });
    assert.deepEqual(calls, [['heartbeat', fixture.scopeId, fixture.deviceId]]);

    calls.length = 0;
    playback.standDownDeviceId = fixture.deviceId;
    const visiblePlayback = { status: playback.status, executor: playback.executor };
    assert.deepEqual(await (await send({ ...body, result: null })).json(),
        { command: null, playback: visiblePlayback, standDown: true });
    assert.deepEqual(calls, [['heartbeat', fixture.scopeId, fixture.deviceId]]);

    playback.standDownDeviceId = 'previous-pc';
    assert.deepEqual(await (await send({ ...body, result: null, canClaim: false })).json(),
        { command: null, playback: visiblePlayback });
});
