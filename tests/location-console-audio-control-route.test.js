'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createLocationConsoleAudioControlRouter } = require('../services/locationConsoleAudioControlRouter');

test('the silent group pilot cannot raise or unmute playback remotely', async t => {
    const app = express();
    const queued = [];
    app.use(createLocationConsoleAudioControlRouter({
        silent: true,
        authenticateOperator(req, _res, next) {
            req.locationAudioOperator = { scopeId: 'parkrozvag-audio-pilot', actorId: '42', canPlay: true };
            next();
        },
        routing: {
            async queueMusicControl(_scopeId, command) {
                queued.push(command.action);
                return { status: 'accepted' };
            },
        },
    }));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const send = (action, value) => fetch('http://127.0.0.1:' + server.address().port + '/music-control', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'silent-command', executorId: 'parkrozvag-reserve', generation: 1, action, value }),
    });
    assert.equal((await send('volume-music', 0.1)).status, 403);
    assert.equal((await send('mute-music', 0)).status, 403);
    assert.equal((await send('volume-music', 0)).status, 200);
    assert.deepEqual(queued, ['volume-music']);
});

test('only an authorized operator can request a switch for the server-assigned location', async t => {
    const calls = [];
    const app = express();
    app.use(createLocationConsoleAudioControlRouter({
        clock: () => 12_000,
        authenticateOperator(req, res, next) {
            const token = req.headers.authorization;
            if (!['Bearer operator', 'Bearer observer'].includes(token)) return res.sendStatus(401);
            req.locationAudioOperator = {
                scopeId: 'location-one', actorId: 42, canSelect: token === 'Bearer operator',
            };
            next();
        },
        routing: {
            async request(scope, data) {
                calls.push([scope, data]);
                return { status: 'accepted' };
            },
        },
    }));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));

    const body = { requestId: 'switch-1', targetId: 'backup', scopeId: 'other-location', actorId: 99, expiresAt: 0 };
    const send = (token, data = body) => fetch('http://127.0.0.1:' + server.address().port + '/select', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(data),
    });
    assert.equal((await send('device')).status, 401);
    assert.equal((await send('observer')).status, 403);
    assert.equal((await send('operator', { ...body, targetId: '../other-pc' })).status, 400);
    assert.deepEqual(calls, []);
    const response = await send('operator');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'accepted' });
    assert.deepEqual(calls, [['location-one', {
        requestId: 'switch-1', targetId: 'backup', actorId: '42', expiresAt: 42_000,
    }]]);
});

test('playing announcements and controlling music need the separate playback right', async t => {
    const calls = [];
    const app = express();
    app.use(createLocationConsoleAudioControlRouter({
        clock: () => 12_000,
        authenticateOperator(req, res, next) {
            const token = req.headers.authorization;
            if (!['Bearer playback', 'Bearer switches-only'].includes(token)) return res.sendStatus(401);
            req.locationAudioOperator = {
                scopeId: 'location-one', actorId: 42, canSelect: true, canPlay: token === 'Bearer playback',
            };
            next();
        },
        routing: {
            async queueMusicControl(scope, data) {
                calls.push(['music', scope, data]);
                return { status: 'accepted', peerId: data.executorId };
            },
            async queueAnnouncement(scope, data) {
                calls.push(['announcement', scope, data]);
                return { status: 'accepted', peerId: data.executorId };
            },
            async windowsAnnouncementStatus(scope, actor, request) {
                calls.push(['announcement-status', scope, actor, request]);
                return { status: 'played', peerId: 'backup' };
            },
        },
    }));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const send = (route, token, data) => fetch('http://127.0.0.1:' + server.address().port + '/' + route, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify({ ...data, scopeId: 'ignored', actorId: 'ignored', expiresAt: 1 }),
    });

    const base = { requestId: 'request-1', executorId: 'backup', generation: 4 };
    const music = { ...base, action: 'volume-music', value: 0.4 };
    const announcement = { ...base, requestId: 'request-2', slot: 1, revision: '1'.repeat(64) };
    for (const [route, input] of [['music-control', music], ['announcements', announcement]]) {
        assert.equal((await send(route, 'unknown-device', input)).status, 401);
        assert.equal((await send(route, 'switches-only', input)).status, 403);
    }
    assert.equal((await send('music-control', 'playback', { ...music, value: 1.5 })).status, 400);
    assert.equal((await send('music-control', 'playback', { ...base, action: 'seek-track', value: 3 })).status, 400);
    assert.equal((await send('music-control', 'playback', { ...base, action: 'mute-music', value: 0.5 })).status, 400);
    assert.deepEqual(calls, []);
    assert.deepEqual(await (await send('music-control', 'playback', music)).json(), { status: 'accepted', peerId: 'backup' });
    assert.deepEqual(await (await send('announcements', 'playback', announcement)).json(), { status: 'accepted', peerId: 'backup' });
    const read = token => fetch(`http://127.0.0.1:${server.address().port}/announcements/request-2/status`, {
        headers: { authorization: 'Bearer ' + token },
    });
    assert.equal((await read('unknown-device')).status, 401);
    assert.equal((await read('switches-only')).status, 403);
    assert.deepEqual(await (await read('playback')).json(), { status: 'played', peerId: 'backup' });
    assert.deepEqual(calls, [
        ['music', 'location-one', { ...music, actorId: '42', expiresAt: 20_000, expectedInstance: undefined }],
        ['announcement', 'location-one', { requestId: 'request-2', actorId: '42', executorId: 'backup',
            origin: 'windows', expectedGeneration: 4, slot: 1, expectedRevision: announcement.revision, expiresAt: 27_000 }],
        ['announcement-status', 'location-one', '42', 'request-2'],
    ]);
});
