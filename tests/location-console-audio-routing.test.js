const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocationConsoleAudioRouting } = require('../services/locationConsoleAudioRouting');

const scope = 'test-location';
const playing = { ready: true, active: true, playing: true, announcementActive: false };
const idle = { ...playing, active: false, playing: false };

async function fixture() {
    let now = 1_000;
    let serial = 0;
    let saved;
    const store = {
        async initialize(_scope, state) { saved ??= structuredClone(state); },
        async transact(_scope, change) {
            const state = structuredClone(saved);
            const result = change(state);
            saved = state;
            return result;
        },
    };
    const reopen = () => createLocationConsoleAudioRouting(store, {
        clock: () => now, nonce: () => 'command-' + (++serial),
    });
    const route = reopen();
    await route.initialize(scope, { primaryId: 'A', reserveId: 'B', ownerId: 'A' });
    await route.heartbeat(scope, 'A', playing);
    await route.heartbeat(scope, 'B', idle);
    const request = {
        requestId: 'request-1', targetId: 'B', actorId: 'operator', expiresAt: 30_000,
    };
    return { route, reopen, request, clock: () => now, advance: ms => { now += ms; } };
}

function stopped(command) {
    return { ...command, status: 'stopped', active: false, playing: false };
}

test('reports the latest validated build by device, including idle and offline devices', async () => {
    const { route, reopen, advance } = await fixture();
    await route.heartbeat(scope, 'A', { ...playing, appVersion: '1.2.0', buildId: 'aaaa0000' });
    await route.heartbeat(scope, 'B', { ...idle, appVersion: '1.1.0', buildId: 'bbbb1111' });
    let view = await reopen().playbackView(scope);
    assert.deepEqual(view.devices.map(device => [device.deviceId, device.appVersion, device.buildId, device.online]),
        [['A', '1.2.0', 'aaaa0000', true], ['B', '1.1.0', 'bbbb1111', true]]);

    advance(15_001);
    await route.heartbeat(scope, 'A', { ...playing, appVersion: 'private/path', buildId: 'cccc2222' });
    view = await route.playbackView(scope);
    assert.equal(view.devices[0].online, true);
    assert.equal(view.devices[0].buildId, undefined);
    assert.equal(view.devices[0].appVersion, undefined);
    assert.equal(view.devices[1].online, false);
    assert.equal(view.devices[1].buildId, 'bbbb1111');

    await route.heartbeat(scope, 'B', { ...idle, appVersion: '1.2.0', buildId: 'cccc2222' });
    assert.equal((await route.playbackView(scope)).devices[1].buildId, 'cccc2222');
    await route.heartbeat(scope, 'B', idle);
    assert.equal((await route.playbackView(scope)).devices[1].buildId, undefined);
});

test('confirms stop before start across coordinator restart and issues each action once', async () => {
    const { route, reopen, request } = await fixture();
    assert.equal((await route.request(scope, request)).status, 'accepted');
    assert.equal(await route.claim(scope, 'B'), null);
    assert.equal((await route.playbackView(scope)).awaitingTarget, true);
    assert.equal((await route.playbackView(scope, { includeShiftReceipt: true })).handoffReceipt, undefined);
    await route.heartbeat(scope, 'A', playing);
    assert.equal(await reopen().claim(scope, 'A'), null);
    await route.heartbeat(scope, 'B', idle);
    assert.equal((await route.playbackView(scope)).awaitingTarget, undefined);
    const stop = await route.claim(scope, 'A');
    assert.equal(stop.action, 'stop');
    assert.equal(await route.claim(scope, 'A'), null);
    assert.equal((await route.acknowledge(scope, 'B', stopped(stop))).status, 'mismatch');
    assert.equal((await route.acknowledge(scope, 'A', stopped(stop))).status, 'start_pending');
    const resumed = reopen();
    const start = await resumed.claim(scope, 'B');
    assert.equal(start.action, 'start');
    assert.equal(await resumed.claim(scope, 'B'), null);
    assert.equal((await resumed.status(scope)).ownerId, 'A');
    assert.equal((await resumed.acknowledge(scope, 'B', {
        ...start, status: 'started', active: true, playing: true,
    })).status, 'completed');
    assert.equal((await resumed.status(scope)).ownerId, 'B');
    assert.equal((await resumed.playbackView(scope)).handoffReceipt, undefined);
    assert.deepEqual((await reopen().playbackView(scope, { includeShiftReceipt: true })).handoffReceipt,
        { requestId: request.requestId, targetId: 'B', phase: 'completed', finishedAt: 1000 });
    assert.equal((await resumed.request(scope, request)).status, 'duplicate');
});

test('publishes read-only media fingerprints for fresh idle devices without changing the playable catalog', async () => {
    const { route, advance } = await fixture();
    const digest = 'a'.repeat(64);
    await route.heartbeat(scope, 'A', { ...playing, slots: [{ number: 1, name: 'Birthday', revision: 'b'.repeat(64) }],
        mediaSlots: [{ number: 1, name: 'Birthday', contentSha256: digest, path: 'private-location' }] });
    await route.heartbeat(scope, 'B', { ...idle, mediaSlots: [
        { number: 1, name: 'Birthday', contentSha256: 'not-a-hash' },
        { number: 100, name: 'Invalid' },
        { number: 103, name: 'Red', contentSha256: digest },
    ] });
    const { devices, executor } = await route.playbackView(scope);
    assert.deepEqual(devices[0].mediaSlots, [{ number: 1, name: 'Birthday', contentSha256: digest }]);
    assert.deepEqual(devices[1].mediaSlots, [
        { number: 1, name: 'Birthday', contentSha256: null },
        { number: 103, name: 'Red', contentSha256: digest },
    ]);
    assert.equal(executor.slots[0].revision, 'b'.repeat(64));
    assert.equal(executor.slots[0].contentSha256, undefined);
    advance(15_001);
    await route.heartbeat(scope, 'A', playing);
    const updated = await route.playbackView(scope);
    assert.equal(updated.devices[0].mediaSlots, undefined);
    assert.equal(updated.devices[1].mediaSlots, undefined);
});

test('redelivers a lost handoff response only for the same poll before acknowledgement and deadline', async () => {
    const { route, reopen, request, advance } = await fixture();
    const stopPoll = 'a'.repeat(32);
    const startPoll = 'b'.repeat(32);
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    const stop = await route.claim(scope, 'A', stopPoll);
    assert.equal(stop.action, 'stop');
    assert.equal(await route.claim(scope, 'A', startPoll), null);
    assert.equal(await route.claim(scope, 'B', stopPoll), null);
    assert.deepEqual(await reopen().claim(scope, 'A', stopPoll), stop);
    await route.acknowledge(scope, 'A', stopped(stop));
    assert.equal(await route.claim(scope, 'A', stopPoll), null);

    const start = await route.claim(scope, 'B', startPoll);
    assert.equal(start.action, 'start');
    assert.deepEqual(await reopen().claim(scope, 'B', startPoll), start);
    assert.equal(await route.claim(scope, 'B', stopPoll), null);
    advance(30_000);
    assert.equal(await route.claim(scope, 'B', startPoll), null);
    assert.equal((await route.status(scope)).handoff.phase, 'unknown');
});

test('blocks the reserve when the primary reports itself active after confirming a stop', async () => {
    const { route, request } = await fixture();
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    const stop = await route.claim(scope, 'A');
    await route.acknowledge(scope, 'A', stopped(stop));
    await route.heartbeat(scope, 'A', playing);
    assert.equal(await route.claim(scope, 'B'), null);
    assert.equal((await route.status(scope)).handoff.reason, 'previous_device_active');
});

test('leaves the handoff unresolved when a dispatched stop receives no acknowledgement', async () => {
    const { route, request, advance } = await fixture();
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    const stop = await route.claim(scope, 'A');
    advance(30_000);
    assert.equal(await route.claim(scope, 'B'), null);
    assert.equal((await route.acknowledge(scope, 'A', stopped(stop))).status, 'mismatch');
    assert.equal((await route.status(scope)).handoff.phase, 'unknown');
});

test('holds a scheduled stop while an announcement is playing', async () => {
    const { route, request } = await fixture();
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    await route.heartbeat(scope, 'A', { ...playing, announcementActive: true });
    assert.equal(await route.claim(scope, 'A'), null);
    await route.heartbeat(scope, 'A', playing);
    assert.equal((await route.claim(scope, 'A')).action, 'stop');
});

test('an unready or disconnected target cannot stop the current audio PC', async () => {
    for (const reason of ['target_unavailable', 'target_offline']) {
        const { route, request, advance } = await fixture();
        if (reason === 'target_unavailable') {
            await route.heartbeat(scope, 'B', { ...idle, ready: false });
            const refused = await route.request(scope, request);
            assert.equal(refused.status, 'unavailable');
            assert.equal(refused.reason, 'target_unavailable');
            await route.heartbeat(scope, 'B', idle);
        }
        assert.equal((await route.request(scope, request)).status, 'accepted');
        if (reason === 'target_offline') {
            advance(15_001);
            await route.heartbeat(scope, 'A', playing);
        } else {
            await route.heartbeat(scope, 'B', { ...idle, ready: false });
        }

        assert.equal(await route.claim(scope, 'A'), null);
        const status = await route.status(scope);
        assert.equal(status.handoff.phase, 'cancelled');
        assert.equal(status.confirmedExecutorId, 'A');
        assert.deepEqual((await route.playbackView(scope)).cancelledHandoff, { requestId: request.requestId, reason });
        await route.heartbeat(scope, 'B', idle);
        assert.equal(await route.claim(scope, 'A'), null);
        assert.equal((await route.request(scope, request)).status, 'duplicate');
        assert.equal((await route.request(scope, { ...request, requestId: 'manual-retry' })).status, 'accepted');
    }
});

test('exposes an executor only while the selected PC has a fresh, exclusive route', async () => {
    const { route, request, advance } = await fixture();
    assert.equal((await route.status(scope)).confirmedExecutorId, 'A');
    await route.heartbeat(scope, 'B', playing);
    assert.equal((await route.status(scope)).confirmedExecutorId, null);
    advance(15_001);
    await route.heartbeat(scope, 'A', playing);
    assert.equal((await route.status(scope)).confirmedExecutorId, null);
    await route.heartbeat(scope, 'B', idle);
    advance(15_001);
    assert.equal((await route.status(scope)).confirmedExecutorId, null);
    await route.heartbeat(scope, 'A', playing);
    assert.equal((await route.status(scope)).confirmedExecutorId, 'A');
    await route.heartbeat(scope, 'B', idle);
    request.expiresAt = 55_000;

    assert.equal((await route.request(scope, request)).confirmedExecutorId, null);
    await route.heartbeat(scope, 'B', idle);
    const stop = await route.claim(scope, 'A');
    await route.acknowledge(scope, 'A', stopped(stop));
    assert.equal((await route.status(scope)).confirmedExecutorId, null);
    const start = await route.claim(scope, 'B');
    assert.equal((await route.status(scope)).confirmedExecutorId, null);
    const settled = await route.acknowledge(scope, 'B', {
        ...start, status: 'started', active: true, playing: true,
    });
    assert.equal(settled.confirmedExecutorId, 'B');
    assert.equal(settled.generation, 1);
});

test('queues Telegram playback on the newly selected PC and reports its actual result', async () => {
    const { createRoutedLocationConsoleTelegram } = require('../services/locationConsoleTelegram');
    const { route, request, reopen } = await fixture();
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    const stop = await route.claim(scope, 'A');
    const telegram = createRoutedLocationConsoleTelegram({
        routing: route,
        clock: () => 1_000,
        lookupBinding: async () => ({ canPlay: true, operatorId: 41 }),
        getSlots: async () => [{ number: 2, name: 'Слот', ready: true }],
    });
    const nextCallback = async () => {
        const data = (await telegram.openPanel({ senderId: '1', chatId: '2' }, scope)).inline_keyboard[0][0].callback_data;
        return { callback_query: { data, from: { id: 1 }, message: { chat: { id: 2 } } } };
    };
    assert.equal((await telegram.handleCallback(await nextCallback())).status, 'rejected');
    await route.acknowledge(scope, 'A', stopped(stop));
    const start = await route.claim(scope, 'B');
    await route.acknowledge(scope, 'B', { ...start, status: 'started', active: true, playing: true });

    const callback = await nextCallback();
    assert.equal((await telegram.handleCallback(callback)).status, 'accepted');
    const freshCoordinator = reopen();
    assert.equal(await freshCoordinator.claimAnnouncement(scope, 'A'), null);
    const claims = await Promise.all([
        route.claimAnnouncement(scope, 'B'), freshCoordinator.claimAnnouncement(scope, 'B'),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const command = claims.find(Boolean);
    assert.equal(command.targetId, 'B');
    assert.equal(command.slot, 2);
    assert.equal(command.origin, 'telegram');
    assert.equal(command.actorId, '41');
    const reverse = { ...request, targetId: 'A', requestId: 'reverse' };
    assert.equal((await route.request(scope, reverse)).status, 'unavailable');
    assert.equal((await route.acknowledgeAnnouncement(scope, 'A', { ...command, status: 'played' })).status, 'mismatch');
    assert.equal((await route.acknowledgeAnnouncement(scope, 'B', { ...command, status: 'playing' })).status, 'playing');
    assert.equal((await telegram.handleCallback(callback)).status, 'playing');
    assert.equal((await route.acknowledgeAnnouncement(scope, 'B', { ...command, status: 'played' })).status, 'played');
    assert.equal((await telegram.handleCallback(callback)).status, 'played');
    assert.equal(await route.claimAnnouncement(scope, 'B'), null);
    assert.equal((await route.request(scope, reverse)).status, 'accepted');
});

test('retries a lost announcement response only for the unchanged poll and before the start deadline', async () => {
    const { route, reopen, advance } = await fixture();
    const firstPoll = 'a'.repeat(32);
    const nextPoll = 'b'.repeat(32);
    const request = { requestId: 'audio-retry', actorId: 'operator', slot: 1, expiresAt: 2_000, origin: 'windows' };
    assert.equal((await route.queueAnnouncement(scope, request)).status, 'accepted');
    assert.equal((await route.windowsAnnouncementStatus(scope, 'operator', request.requestId)).status, 'accepted');
    assert.equal((await route.windowsAnnouncementStatus(scope, 'another-operator', request.requestId)).status, 'unknown');
    const first = await route.claimAnnouncement(scope, 'A', firstPoll);
    assert.equal(first.requestId, request.requestId);
    assert.equal(await reopen().claimAnnouncement(scope, 'B', firstPoll), null);
    assert.equal(await reopen().claimAnnouncement(scope, 'A', nextPoll), null);
    assert.equal(await reopen().claimAnnouncement(scope, 'A'), null);
    assert.deepEqual(await reopen().claimAnnouncement(scope, 'A', firstPoll), first);
    assert.equal((await route.acknowledgeAnnouncement(scope, 'A', { ...first, status: 'playing' })).status, 'playing');
    assert.equal((await route.windowsAnnouncementStatus(scope, 'operator', request.requestId)).status, 'playing');
    assert.equal(await reopen().claimAnnouncement(scope, 'A', firstPoll), null);
    assert.equal((await route.acknowledgeAnnouncement(scope, 'A', { ...first, status: 'played' })).status, 'played');
    assert.deepEqual(await route.windowsAnnouncementStatus(scope, 'operator', request.requestId), { status: 'played', peerId: 'A' });

    const next = { ...request, requestId: 'audio-expired', origin: 'telegram' };
    assert.equal((await route.queueAnnouncement(scope, next)).status, 'accepted');
    assert.equal((await route.windowsAnnouncementStatus(scope, 'operator', next.requestId)).status, 'unknown');
    assert.equal((await route.claimAnnouncement(scope, 'A', nextPoll)).requestId, next.requestId);
    advance(1_000);
    assert.equal(await reopen().claimAnnouncement(scope, 'A', nextPoll), null);
    assert.equal((await route.announcementStatus(scope, 'A', next.requestId)).status, 'unknown');
});

test('never reissues announcements after their start deadline', async () => {
    const { route, advance, request } = await fixture();
    const command = { requestId: 'audio-1', actorId: 'operator', slot: 1, expiresAt: 2_000, origin: 'windows' };
    await route.queueAnnouncement(scope, command);
    advance(1_000);
    assert.equal(await route.claimAnnouncement(scope, 'A'), null);
    assert.equal((await route.announcementStatus(scope, 'A', command.requestId)).status, 'expired');
    assert.equal((await route.queueAnnouncement(scope, command)).status, 'expired');

    const issued = { ...command, requestId: 'audio-2', expiresAt: 3_000 };
    await route.queueAnnouncement(scope, issued);
    const claimed = await route.claimAnnouncement(scope, 'A');
    advance(1_000);
    assert.equal((await route.announcementStatus(scope, 'A', issued.requestId)).status, 'unknown');
    assert.equal(await route.claimAnnouncement(scope, 'A'), null);
    assert.equal((await route.request(scope, request)).status, 'unavailable');
    assert.equal((await route.acknowledgeAnnouncement(scope, 'A', { ...claimed, status: 'played' })).status, 'played');
    assert.equal((await route.request(scope, request)).status, 'accepted');
});

test('Telegram checks an uncertain submission and distinguishes an undelivered command from an expired button', async () => {
    const { createRoutedLocationConsoleTelegram } = require('../services/locationConsoleTelegram');
    const { route, clock, advance } = await fixture();
    const audio = { ...playing, slots: [{ number: 1, name: 'Тестовий запис' }] };
    await route.heartbeat(scope, 'A', audio);
    let submissions = 0;
    const telegram = createRoutedLocationConsoleTelegram({
        routing: {
            ...route,
            async queueAnnouncement(...args) {
                assert.equal((await route.queueAnnouncement(...args)).status, 'accepted');
                submissions += 1;
                throw new Error('Fixture dropped the submission response');
            },
        },
        clock,
        lookupBinding: async () => ({ canPlay: true, operatorId: 'operator' }),
    });
    const open = async () => (await telegram.openPanel({ senderId: '1', chatId: '2' }, scope)).inline_keyboard[0];
    const press = ({ callback_data: data }) => telegram.handleCallback({
        callback_query: { data, from: { id: 1 }, message: { chat: { id: 2 } } },
    });
    const [launch, status] = await open();
    assert.equal((await press(launch)).status, 'unknown');
    assert.equal((await press(status)).status, 'accepted');
    const command = await route.claimAnnouncement(scope, 'A');
    await route.acknowledgeAnnouncement(scope, 'A', { ...command, status: 'playing' });
    assert.equal((await press(status)).status, 'playing');
    advance(15_001);
    const disconnected = await press(status);
    assert.equal(disconnected.status, 'unknown');
    assert.match(disconnected.text, /історію оголошень/);
    assert.equal((await press(launch)).status, 'unknown');
    assert.equal(await route.claimAnnouncement(scope, 'A'), null);
    await route.acknowledgeAnnouncement(scope, 'A', { ...command, status: 'played' });
    assert.equal((await press(status)).status, 'played');
    assert.equal(submissions, 1);

    await route.heartbeat(scope, 'A', audio);
    const [nextLaunch, nextStatus] = await open();
    const [untouched] = await open();
    assert.equal((await press(nextLaunch)).status, 'unknown');
    advance(45_001);
    const undelivered = await press(nextStatus);
    assert.equal(undelivered.status, 'expired');
    assert.match(undelivered.text, /Аудіо-ПК не отримав команду/);
    const staleButton = await press(untouched);
    assert.equal(staleButton.status, 'expired');
    assert.match(staleButton.text, /Кнопка прострочена/);
    assert.equal(submissions, 2);
});

test('releases playback with unknown result after a later idle report and keeps priority announcements local', async () => {
    const { route, advance, request } = await fixture();
    const command = { requestId: 'audio-1', actorId: 'operator', slot: 1, expiresAt: 1_500, origin: 'telegram' };
    await route.heartbeat(scope, 'A', { ...playing, announcementActive: true });
    assert.equal((await route.queueAnnouncement(scope, command)).status, 'rejected');
    await route.heartbeat(scope, 'A', playing);
    assert.equal((await route.queueAnnouncement(scope, command)).status, 'accepted');
    const claimed = await route.claimAnnouncement(scope, 'A');
    await route.acknowledgeAnnouncement(scope, 'A', { ...claimed, status: 'playing' });
    advance(15_001);
    await route.heartbeat(scope, 'A', playing);
    await route.heartbeat(scope, 'B', idle);
    assert.equal((await route.announcementStatus(scope, 'A', command.requestId)).status, 'unknown');
    assert.equal((await route.request(scope, request)).status, 'accepted');
});

test('playback view reports only the live, confirmed executor and clears stale telemetry', async () => {
    const { route, advance, request } = await fixture();
    const withoutDevices = ({ devices, ...rest }) => rest;
    const fields = {
        machineName: 'Desk A', track: 'Fixture music', libraryPath: 'D:\\fixture\\music',
        activePath: 'D:\\fixture\\music\\track.wav', error: 'Audio output disconnected', audioOutput: 'Fixture speakers',
        musicNextTrack: 'Next on A',
    };
    await route.heartbeat(scope, 'A', { ...playing, ...fields });
    assert.deepEqual(withoutDevices(await route.playbackView(scope)), {
        status: 'confirmed', resumeExecutorId: null, error: null,
        executor: { deviceId: 'A', playing: true, ...fields, generation: 0, musicState: null, musicInstance: null,
            musicDuration: null, musicPosition: null, musicVolume: null, musicMuted: null, musicControlPending: false, slots: [] },
    });
    assert.deepEqual((await route.playbackView(scope)).devices, [
        { deviceId: 'A', machineName: 'Desk A', online: true, lastSeenAt: 1_000, ready: true, error: fields.error },
        { deviceId: 'B', machineName: null, online: true, lastSeenAt: 1_000, ready: true, error: null },
    ]);
    await route.heartbeat(scope, 'B', { ...idle, musicNextTrack: 'Unconfirmed reserve' });
    assert.equal((await route.playbackView(scope)).executor.musicNextTrack, fields.musicNextTrack);
    await route.heartbeat(scope, 'A', { ...playing, ...fields, musicNextTrack: '' });
    assert.equal((await route.playbackView(scope)).executor.musicNextTrack, '');
    await route.heartbeat(scope, 'A', { ...playing, ...fields, musicNextTrack: 'x'.repeat(300) });
    assert.equal((await route.playbackView(scope)).executor.musicNextTrack, 'x'.repeat(240));
    await route.heartbeat(scope, 'A', { ...playing, ...fields, announcementActive: true });
    assert.equal((await route.playbackView(scope)).executor.musicNextTrack, undefined);
    await route.heartbeat(scope, 'A', { ...playing, ...fields, musicNextTrack: undefined });
    assert.equal((await route.playbackView(scope)).executor.musicNextTrack, undefined);
    await route.request(scope, request);
    assert.deepEqual(withoutDevices(await route.playbackView(scope)), {
        status: 'switching', handoffPhase: 'stop_pending', awaitingTarget: true, resumeExecutorId: null, executor: null,
        error: fields.error,
    });
    advance(31_000);
    assert((await route.playbackView(scope)).devices.every(device =>
        !device.online && !device.ready && device.lastSeenAt === 1_000 && device.error === null));
    assert.deepEqual(withoutDevices(await route.playbackView(scope)), { status: 'offline', resumeExecutorId: null, executor: null, error: null });
});

test('Telegram lists the confirmed PC slots and rejects a button from the previous PC', async () => {
    const { createRoutedLocationConsoleTelegram } = require('../services/locationConsoleTelegram');
    const { route, request, advance } = await fixture();
    await route.heartbeat(scope, 'A', { ...playing, machineName: 'PC MAIN', slots: [{ number: 1, name: 'Основний запис' }] });
    await route.heartbeat(scope, 'B', { ...idle, machineName: 'PC RESERVE', slots: [{ number: 1, name: 'Резервний запис' }] });
    const telegram = createRoutedLocationConsoleTelegram({
        routing: route, clock: () => 1_000,
        lookupBinding: async () => ({ canPlay: true, operatorId: 'operator' }),
    });
    const panel = () => telegram.openPanel({ senderId: '1', chatId: '2' }, scope);
    const press = data => telegram.handleCallback({
        callback_query: { data, from: { id: 1 }, message: { chat: { id: 2 } } },
    });
    const mainPanel = await panel();
    assert.match(mainPanel.text, /PC MAIN \(A\)/);
    const previous = mainPanel.inline_keyboard[0][0];
    assert.equal(previous.text, 'Основний запис');

    await route.request(scope, request);
    const switching = await panel();
    assert.match(switching.text, /Триває перемикання/);
    assert.equal(switching.inline_keyboard, undefined);
    await route.heartbeat(scope, 'B', { ...idle, machineName: 'PC RESERVE', slots: [{ number: 1, name: 'Резервний запис' }] });
    const stop = await route.claim(scope, 'A');
    await route.acknowledge(scope, 'A', stopped(stop));
    const start = await route.claim(scope, 'B');
    await route.acknowledge(scope, 'B', { ...start, status: 'started', active: true, playing: true });
    const rejected = await press(previous.callback_data);
    assert.equal(rejected.status, 'rejected');
    assert.match(rejected.text, /Аудіо-ПК змінився/);
    assert.equal(await route.claimAnnouncement(scope, 'A'), null);
    assert.equal(await route.claimAnnouncement(scope, 'B'), null);

    const reservePanel = await panel();
    assert.match(reservePanel.text, /PC RESERVE \(B\)/);
    const current = reservePanel.inline_keyboard[0][0];
    assert.equal(current.text, 'Резервний запис');
    const buttonBeforeDisconnect = (await panel()).inline_keyboard[0][0].callback_data;
    assert.equal((await press(current.callback_data)).status, 'accepted');
    await route.heartbeat(scope, 'B', { ...playing, slots: [] });
    assert.equal(await route.claimAnnouncement(scope, 'B'), null);
    assert.equal((await press(current.callback_data)).status, 'rejected');
    assert.deepEqual((await panel()).inline_keyboard, []);
    advance(15_001);
    const offline = await panel();
    assert.match(offline.text, /поза мережею/);
    assert.equal(offline.inline_keyboard, undefined);
    assert.match((await press(buttonBeforeDisconnect)).text, /поза мережею/);
});

test('manual recovery waits for both post-deadline reports before starting a stopped PC', async () => {
    const { route, request, advance } = await fixture();
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    const lostStop = await route.claim(scope, 'A');
    const recovery = { ...request, requestId: 'recover-1', expiresAt: 42_000 };
    assert.equal((await route.recover(scope, recovery)).status, 'blocked');
    advance(29_001);
    assert.equal((await route.recover(scope, recovery)).status, 'awaiting_reports');
    await route.heartbeat(scope, 'A', idle);
    assert.equal((await route.recover(scope, recovery)).status, 'awaiting_reports');
    await route.heartbeat(scope, 'B', idle);
    assert.equal((await route.recover(scope, recovery)).status, 'accepted');
    assert.equal((await route.recover(scope, recovery)).status, 'duplicate');
    assert.equal((await route.request(scope, recovery)).status, 'conflict');
    assert.equal(await route.claim(scope, 'A'), null);
    const start = await route.claim(scope, 'B');
    assert.equal(start.action, 'start');
    assert.notEqual(start.generation, lostStop.generation);
    assert.equal((await route.acknowledge(scope, 'A', stopped(lostStop))).status, 'mismatch');
    assert.equal((await route.acknowledge(scope, 'B', { ...start, status: 'started', active: true, playing: true })).status,
        'completed');
});

test('manual offline recovery requires fresh confirmation and fences the former executor on reconnection', async () => {
    const { route, advance } = await fixture();
    await route.heartbeat(scope, 'A', { ...playing, canStandDown: true });
    await route.heartbeat(scope, 'B', { ...idle, canStandDown: true });
    assert.equal((await route.playbackView(scope)).offlineRecovery, undefined);
    advance(15_001);
    await route.heartbeat(scope, 'B', { ...idle, canStandDown: true });
    const start = { requestId: 'operator-recovered', targetId: 'B', actorId: 'operator', expiresAt: 42_000 };
    assert.equal((await route.playbackView(scope)).offlineRecovery.previousId, 'A');
    assert.equal((await route.recover(scope, start)).status, 'blocked');
    const confirmed = { ...start, confirmedOfflineStop: { deviceId: 'A', generation: 0 } };
    assert.equal((await route.recover(scope, { ...confirmed, confirmedOfflineStop: { deviceId: 'B', generation: 0 } })).status, 'blocked');
    assert.equal((await route.recover(scope, { ...confirmed, confirmedOfflineStop: { deviceId: 'A', generation: 1 } })).status, 'blocked');
    assert.equal((await route.recover(scope, confirmed)).status, 'accepted');
    assert.equal((await route.recover(scope, confirmed)).status, 'duplicate');
    assert.equal(await route.claim(scope, 'A'), null);
    const command = await route.claim(scope, 'B');
    assert.equal(command.action, 'start');
    assert.equal((await route.acknowledge(scope, 'B', { ...command, status: 'started', active: true, playing: true })).status, 'completed');
    let playback = await route.playbackView(scope);
    assert.equal(playback.executor.deviceId, 'B');
    assert.equal(playback.standDownDeviceId, 'A');
    await route.heartbeat(scope, 'A', { ...playing, canStandDown: true });
    playback = await route.playbackView(scope);
    assert.equal(playback.executor, null);
    assert.equal(playback.standDownDeviceId, 'A');
    await route.heartbeat(scope, 'A', { ...idle, canStandDown: true });
    playback = await route.playbackView(scope);
    assert.equal(playback.executor.deviceId, 'B');
    assert.equal(playback.standDownDeviceId, undefined);
});

test('manual recovery confirms the only running PC without issuing another start', async () => {
    const { route, request, advance } = await fixture();
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    await route.claim(scope, 'A');
    advance(29_001);
    await route.heartbeat(scope, 'A', playing);
    await route.heartbeat(scope, 'B', playing);
    const recovery = { ...request, requestId: 'recover-2', expiresAt: 42_000 };
    assert.equal((await route.recover(scope, recovery)).status, 'other_active');
    await route.heartbeat(scope, 'A', idle);
    const result = await route.recover(scope, recovery);
    assert.equal(result.status, 'recovered');
    assert.equal(result.confirmedExecutorId, 'B');
    assert.equal(await route.claim(scope, 'B'), null);
});

test('cold start is available only to the settled, ready owner and never during an unresolved handoff', async () => {
    const { route, request, advance } = await fixture();
    await route.heartbeat(scope, 'A', idle);
    assert.equal((await route.playbackView(scope)).resumeExecutorId, 'A');
    await route.heartbeat(scope, 'B', playing);
    assert.equal((await route.playbackView(scope)).resumeExecutorId, null);
    await route.heartbeat(scope, 'A', playing);
    await route.heartbeat(scope, 'B', idle);
    await route.request(scope, request);
    await route.heartbeat(scope, 'B', idle);
    const stop = await route.claim(scope, 'A');
    await route.acknowledge(scope, 'A', stopped(stop));
    const start = await route.claim(scope, 'B');
    assert.equal((await route.playbackView(scope)).resumeExecutorId, null);
    await route.acknowledge(scope, 'B', { ...start, status: 'started', active: true, playing: true });
    await route.heartbeat(scope, 'B', idle);
    assert.equal((await route.playbackView(scope)).resumeExecutorId, 'B');
    advance(15_001);
    assert.equal((await route.playbackView(scope)).resumeExecutorId, null);
});

test('a Telegram button and pending command remain bound to the reported file revision', async () => {
    const { createRoutedLocationConsoleTelegram } = require('../services/locationConsoleTelegram');
    const { route } = await fixture();
    const revision = '1'.repeat(64);
    const replacement = '2'.repeat(64);
    const report = expected => route.heartbeat(scope, 'A', {
        ...playing, slots: [{ number: 1, name: 'Оголошення', revision: expected }],
    });
    await report(revision);
    const panel = createRoutedLocationConsoleTelegram({
        routing: route, clock: () => 1_000,
        lookupBinding: async () => ({ canPlay: true, operatorId: 'operator' }),
    });
    const button = async () => (await panel.openPanel({ senderId: '1', chatId: '2' }, scope)).inline_keyboard[0][0].callback_data;
    const click = data => panel.handleCallback({
        callback_query: { data, from: { id: 1 }, message: { chat: { id: 2 } } },
    });

    const stale = await button();
    await report(replacement);
    const refused = await click(stale);
    assert.equal(refused.status, 'slot_changed');
    assert.match(refused.text, /Відкрийте \/pult/);
    assert.equal(await route.claimAnnouncement(scope, 'A'), null);

    const pending = await button();
    assert.equal((await click(pending)).status, 'accepted');
    await report(revision);
    assert.equal(await route.claimAnnouncement(scope, 'A'), null);
    assert.equal((await click(pending)).status, 'slot_changed');

    const ready = await button();
    assert.equal((await click(ready)).status, 'accepted');
    const issued = await route.claimAnnouncement(scope, 'A');
    assert.equal(issued.expectedRevision, revision);
    assert.equal((await route.acknowledgeAnnouncement(scope, 'A', { ...issued, status: 'slot_changed' })).status,
        'slot_changed');
    assert.equal((await click(ready)).status, 'slot_changed');
});


test('music receipts roll through a busy shift and an expired command ID cannot be reused', async () => {
    const { route, advance, clock, request } = await fixture();
    const make = n => ({
        requestId: String(clock()).padStart(13, '0') + '-' + n.toString(16).padStart(32, '0'),
        actorId: 'operator', executorId: 'A', generation: 0,
        action: 'volume-music', value: 0.4, expiresAt: clock() + 8_000,
    });
    const level = { ...playing, musicState: 'playing', musicVolume: 0.5, musicMuted: false };
    let first;
    for (let n = 1; n <= 650; n++) {
        await route.heartbeat(scope, 'A', level);
        await route.heartbeat(scope, 'B', idle);
        const input = make(n);
        first ??= input;
        assert.equal((await route.queueMusicControl(scope, input)).status, 'accepted');
        if (n === 1) {
            assert.equal((await route.request(scope, request)).reason, 'music_control_pending');
            assert.deepEqual(await route.queueMusicControl(scope, input), { status: 'accepted', peerId: 'A' });
        }
        const command = await route.claimMusicControl(scope, 'A');
        assert(command);
        assert.equal((await route.acknowledgeMusicControl(scope, 'A', { ...command, status: 'applied' })).status, 'applied');
        assert.deepEqual(await route.queueMusicControl(scope, input), { status: 'applied', peerId: 'A' });
        advance(600);
    }
    await route.heartbeat(scope, 'A', level);
    assert.equal((await route.queueMusicControl(scope, { ...first, expiresAt: clock() + 8_000 })).status, 'rejected');
    const future = { ...make(900), requestId: String(clock() + 61_000).padStart(13, '0') + '-' + 'b'.repeat(32) };
    assert.equal((await route.queueMusicControl(scope, future)).status, 'rejected');
});
