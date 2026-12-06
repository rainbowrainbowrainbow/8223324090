'use strict';

const { randomUUID } = require('node:crypto');

const MAX_HANDOFF_MS = 45_000;
const musicActions = new Set(['pause-music', 'resume-music', 'stop-music', 'next-track', 'previous-track', 'seek-track', 'skip-track', 'volume-music', 'mute-music']);
const MAX_ANNOUNCEMENT_START_MS = 45_000;
const ANNOUNCEMENT_RECEIPT_LIMIT = 512;
const ANNOUNCEMENT_DEVICE_FINAL = new Set(['played', 'rejected', 'interrupted', 'slot_changed']);
const ANNOUNCEMENT_FINAL = new Set([...ANNOUNCEMENT_DEVICE_FINAL, 'expired', 'unknown']);
const PEER_FRESH_MS = 15_000;
const RECEIPT_MS = 24 * 60 * 60 * 1000;
const RECEIPT_LIMIT = 512;
const MUSIC_RECEIPT_MS = 3 * 60_000;
const MUSIC_RECEIPT_LIMIT = 1024;
const TIME_BOUND_MUSIC_ID = /^([0-9]{13})-[a-f0-9]{32}$/;
const APP_VERSION = /^\d{1,5}(\.\d{1,5}){1,3}$/;
const BUILD_ID = /^[a-f0-9]{8}$/;
const SETTLED = new Set(['completed', 'expired', 'cancelled']);
const TERMINAL = new Set([...SETTLED, 'unknown']);

function createPgAudioRouteStore(pool) {
    return {
        async initialize(scopeId, state) {
            const result = await pool.query(
                `INSERT INTO location_console_audio_routes (scope_id, state) VALUES ($1, $2)
                 ON CONFLICT (scope_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()
                 WHERE location_console_audio_routes.state = '{}'::jsonb`,
                [scopeId, JSON.stringify(state)],
            );
            if (result.rowCount === 1) return true;
            const { rows: [existing] } = await pool.query(
                'SELECT state FROM location_console_audio_routes WHERE scope_id = $1', [scopeId]);
            const peers = existing?.state?.peers;
            if (!Array.isArray(peers) || peers.length !== state.peers.length
                || state.peers.some((peer, index) => peer.id !== peers[index]?.id)) {
                throw new Error('The stored audio route belongs to a different device pair.');
            }
            return false;
        },
        async transact(scopeId, change) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const { rows } = await client.query(
                    'SELECT state FROM location_console_audio_routes WHERE scope_id = $1 FOR UPDATE', [scopeId],
                );
                if (!rows[0]) throw new Error('Location audio route is not initialized.');
                const state = rows[0].state;
                const result = change(state);
                await client.query(
                    'UPDATE location_console_audio_routes SET state = $2, updated_at = now() WHERE scope_id = $1',
                    [scopeId, JSON.stringify(state)],
                );
                await client.query('COMMIT');
                return result;
            } catch (error) {
                try { await client.query('ROLLBACK'); } catch { /* Preserve the original error. */ }
                throw error;
            } finally {
                client.release();
            }
        },
    };
}

function createLocationConsoleAudioRouting(store, { clock = Date.now, nonce = randomUUID } = {}) {
    // Scope and device identifiers must be resolved by the authenticated caller.
    function mutate(scopeId, change) {
        return store.transact(scopeId, state => {
            const now = clock();
            if (state.handoff && !TERMINAL.has(state.handoff.phase) && state.handoff.expiresAt <= now) {
                state.handoff.phase = state.handoff.phase === 'stop_pending' ? 'expired' : 'unknown';
                state.handoff.finishedAt = state.handoff.expiresAt;
                state.handoff.reason = 'deadline';
            }
            state.musicControls = (state.musicControls ?? []).filter(item =>
                item.expiresAt + (TIME_BOUND_MUSIC_ID.test(item.requestId) ? MUSIC_RECEIPT_MS : RECEIPT_MS) > now);
            for (const item of state.musicControls)
                if (item.status === 'accepted' && item.expiresAt <= now) item.status = item.commandId ? 'unknown' : 'expired';
            state.announcements ??= [];
            for (const item of state.announcements) {
                if (item.status === 'accepted' && item.expiresAt <= now) {
                    item.status = item.commandId ? 'unknown' : 'expired';
                }
                if (item.status === 'playing' && item.playingAt + PEER_FRESH_MS <= now) {
                    const peer = state.peers.find(record => record.id === item.peerId);
                    if (!fresh(peer, now) || !peer.announcementActive) item.status = 'unknown';
                }
            }
            return change(state, now);
        });
    }

    function view(state, now) {
        const handoff = state.handoff ? { ...state.handoff } : null;
        const settled = !handoff || SETTLED.has(handoff.phase);
        const owner = state.peers.find(peer => peer.id === state.ownerId);
        const other = state.peers.find(peer => peer.id !== state.ownerId);
        const confirmed = settled && fresh(owner, now) && owner.active
            && (other.active !== true || previousOfflineAndConfirmed(state, other, now));
        return {
            ownerId: state.ownerId,
            confirmedExecutorId: confirmed ? state.ownerId : null,
            generation: state.generation,
            handoff,
        };
    }

    function audioStatus(route, owner, peer, now) {
        const phase = route.handoff?.phase;
        if (peer) return 'confirmed';
        if (phase === 'unknown') return 'unknown';
        if (phase && !TERMINAL.has(phase)) return 'switching';
        return fresh(owner, now) ? 'unknown' : 'offline';
    }

    function slotsForExecutor(peer, generation) {
        if (!peer) return null;
        if (peer.announcementActive) return [];
        return (peer.slots ?? []).map(slot => ({ ...slot, ready: true, executorId: peer.id, generation }));
    }

    function offlineRecovery(state, next, previous, now) {
        const handoff = state.handoff;
        const allowedPhase = !handoff || SETTLED.has(handoff.phase)
            || (handoff.phase === 'unknown' && now > handoff.expiresAt);
        return allowedPhase && next?.canStandDown === true && fresh(next, now) && next.ready && !next.active
            && previous?.canStandDown === true && !fresh(previous, now)
            ? { targetId: next.id, previousId: previous.id, generation: state.generation } : null;
    }

    function previousOfflineAndConfirmed(state, previous, now) {
        return !!previous && state.offlineStoppedDeviceId === previous.id && !fresh(previous, now);
    }

    function changeRoute(scopeId, { requestId, targetId, actorId, expiresAt, confirmedOfflineStop }, recovering) {
        return mutate(scopeId, (state, now) => {
            const prior = state.receipts.find(item => item.id === requestId);
            if (prior) {
                if (prior.targetId !== targetId || prior.actorId !== actorId || Boolean(prior.recovering) !== recovering
                    || prior.confirmedOfflineStop?.deviceId !== confirmedOfflineStop?.deviceId
                    || prior.confirmedOfflineStop?.generation !== confirmedOfflineStop?.generation)
                    return { status: 'conflict' };
                return { status: 'duplicate', ...view(state, now) };
            }
            if (!validId(requestId) || !validId(targetId) || !validId(actorId)
                || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + MAX_HANDOFF_MS)
                return { status: 'invalid' };

            const next = state.peers.find(peer => peer.id === targetId);
            if (!next) return { status: 'unavailable', reason: 'target_unregistered', ...view(state, now) };
            const previous = state.peers.find(peer => peer.id !== targetId);
            const handoff = state.handoff;
            let phase;
            if (recovering && confirmedOfflineStop) {
                const eligible = offlineRecovery(state, next, previous, now);
                if (!eligible || eligible.previousId !== confirmedOfflineStop.deviceId || eligible.generation !== confirmedOfflineStop.generation)
                    return { status: 'blocked', reason: 'offline_confirmation_stale', ...view(state, now) };
                phase = 'start_pending';
            } else if (recovering) {
                if (handoff?.phase !== 'unknown') return { status: 'blocked', ...view(state, now) };
                if (now <= handoff.expiresAt) return { status: 'awaiting_reports', ...view(state, now) };
                if (!fresh(previous, now) || !fresh(next, now)
                    || previous.receivedAt <= handoff.expiresAt || next.receivedAt <= handoff.expiresAt)
                    return { status: 'awaiting_reports', ...view(state, now) };
                if (previous.active) return { status: 'other_active', ...view(state, now) };
                if (!next.active && !next.ready) return { status: 'unavailable', reason: 'target_unavailable', ...view(state, now) };
                phase = next.active ? 'completed' : 'start_pending';
            } else {
                if (handoff && !SETTLED.has(handoff.phase))
                    return { status: 'blocked', ...view(state, now) };
                if (state.ownerId === targetId) return { status: 'already_selected', ...view(state, now) };
                if (!fresh(previous, now) || !fresh(next, now)) {
                    const reason = !fresh(next, now) ? 'target_offline' : 'previous_offline';
                    return { status: 'offline', reason, ...view(state, now) };
                }
                if (!previous.active) return { status: 'unavailable', reason: 'previous_inactive', ...view(state, now) };
                if (next.active) return { status: 'unavailable', reason: 'target_active', ...view(state, now) };
                if (!next.ready) return { status: 'unavailable', reason: 'target_unavailable', ...view(state, now) };
                if (currentAnnouncementState(state, previous))
                    return { status: 'unavailable', reason: 'previous_busy', ...view(state, now) };
                if (activeMusicControl(state, previous.id))
                    return { status: 'unavailable', reason: 'music_control_pending', ...view(state, now) };
                phase = 'stop_pending';
            }

            state.receipts = state.receipts.filter(item => item.recordedAt + RECEIPT_MS > now);
            if (state.receipts.length >= RECEIPT_LIMIT) return { status: 'busy' };
            state.receipts.push({ id: requestId, targetId, actorId, recordedAt: now, recovering,
                ...(confirmedOfflineStop && { confirmedOfflineStop }) });
            if (recovering && confirmedOfflineStop) state.offlineStoppedDeviceId = previous.id;
            state.generation += 1;
            if (phase === 'completed') state.ownerId = targetId;
            state.handoff = {
                requestId, previousId: previous.id, targetId, actorId, expiresAt,
                generation: state.generation, phase, commandId: null, targetReadyConfirmed: false,
                ...(phase === 'completed' && { finishedAt: now }),
            };
            return { status: phase === 'completed' ? 'recovered' : 'accepted', ...view(state, now) };
        });
    }

    return {
        async initialize(scopeId, { primaryId, reserveId, ownerId }) {
            if (!validId(primaryId) || !validId(reserveId) || primaryId === reserveId
                || ![primaryId, reserveId].includes(ownerId)) throw new TypeError('Invalid registered audio devices.');
            return store.initialize(scopeId, {
                peers: [{ id: primaryId }, { id: reserveId }],
                ownerId, generation: 0, handoff: null, receipts: [],
            });
        },
        heartbeat(scopeId, deviceId, status) {
            return mutate(scopeId, (state, now) => {
                const peer = state.peers.find(item => item.id === deviceId);
                if (!peer) return { status: 'unregistered' };
                if (!status || ![status.ready, status.active, status.playing, status.announcementActive].every(x => typeof x === 'boolean')
                    || (status.playing && !status.active)) return { status: 'invalid' };
                peer.receivedAt = now;
                peer.ready = status.ready;
                peer.active = status.active;
                peer.playing = status.playing;
                peer.canStandDown = status.canStandDown === true;
                if (!status.active && state.offlineStoppedDeviceId === deviceId)
                    delete state.offlineStoppedDeviceId;
                peer.announcementActive = status.announcementActive;
                peer.machineName = optionalText(status.machineName, 120);
                const versionReported = typeof status.appVersion === 'string' && APP_VERSION.test(status.appVersion)
                    && typeof status.buildId === 'string' && BUILD_ID.test(status.buildId);
                peer.appVersion = versionReported ? status.appVersion : null;
                peer.buildId = versionReported ? status.buildId : null;
                peer.track = optionalText(status.track, 240);
                peer.libraryPath = optionalText(status.libraryPath, 600);
                peer.activePath = status.active ? optionalText(status.activePath, 600) : null;
                peer.audioOutput = status.active ? optionalText(status.audioOutput, 160) : null;
                peer.musicNextTrack = status.active && !status.announcementActive
                    ? status.musicNextTrack === '' ? '' : optionalText(status.musicNextTrack, 240)
                    : null;
                peer.musicState = status.active && ['playing', 'paused'].includes(status.musicState) ? status.musicState : null;
                peer.musicStopped = peer.musicState === 'paused' && status.musicStopped === true;
                peer.musicVolume = peer.musicState && Number.isFinite(status.musicVolume)
                    && status.musicVolume >= 0 && status.musicVolume <= 1 ? status.musicVolume : null;
                peer.musicMuted = peer.musicVolume !== null && typeof status.musicMuted === 'boolean' ? status.musicMuted : null;
                peer.musicInstance = peer.musicState && validMusicInstance(status.musicInstance) ? status.musicInstance : null;
                peer.musicDuration = peer.musicInstance && Number.isFinite(status.musicDuration)
                    && status.musicDuration > 0 && status.musicDuration <= 604800 ? status.musicDuration : null;
                peer.musicPosition = peer.musicDuration && Number.isFinite(status.musicPosition)
                    && status.musicPosition >= 0 ? Math.min(status.musicPosition, peer.musicDuration) : null;
                peer.error = optionalText(status.error, 240);
                peer.slots = readySlots(status.slots);
                peer.mediaSlots = mediaSlots(status.mediaSlots);
                if (state.handoff?.phase === 'stop_pending' && state.handoff.targetId === deviceId)
                    state.handoff.targetReadyConfirmed = peer.ready && !peer.active;
                return { status: 'ok' };
            });
        },
        request(scopeId, input) {
            return changeRoute(scopeId, input, false);
        },
        recover(scopeId, input) {
            return changeRoute(scopeId, input, true);
        },
        claim(scopeId, deviceId, pollId) {
            return mutate(scopeId, (state, now) => {
                const op = state.handoff;
                if (!op) return null;
                // Only a retry of the same unreceived poll may retrieve an issued handoff command.
                const replay = typeof pollId === 'string' && op.pollId === pollId;
                const stopping = op.previousId === deviceId && (op.phase === 'stop_pending'
                    || (replay && op.phase === 'stop_issued'));
                const starting = op.targetId === deviceId && (op.phase === 'start_pending'
                    || (replay && op.phase === 'start_issued'));
                if (!stopping && !starting) return null;
                const issued = op.phase.endsWith('_issued');
                const peer = state.peers.find(item => item.id === deviceId);
                if (!fresh(peer, now)) return null;
                if (stopping) {
                    const target = state.peers.find(item => item.id === op.targetId);
                    const reason = !fresh(target, now) ? 'target_offline'
                        : target.active ? 'target_active' : !target.ready ? 'target_unavailable' : null;
                    if (reason && !issued) {
                        op.phase = 'cancelled';
                    op.finishedAt = now;
                        op.reason = reason;
                        return null;
                    }
                    if (reason) return null;
                    if (op.targetReadyConfirmed !== true || !peer.active || peer.announcementActive) return null;
                }
                if (starting) {
                    const previous = state.peers.find(item => item.id === op.previousId);
                    const previousConfirmedOffline = previousOfflineAndConfirmed(state, previous, now);
                    if (previous.active && !previousConfirmedOffline) {
                        if (state.offlineStoppedDeviceId === previous.id) return null;
                        op.phase = 'unknown';
                        op.finishedAt = now;
                        op.reason = 'previous_device_active';
                        return null;
                    }
                    if ((!fresh(previous, now) && !previousConfirmedOffline) || !peer.ready || peer.active) return null;
                }
                const action = stopping ? 'stop' : 'start';
                if (!issued) {
                    op.phase = action + '_issued';
                    op.commandId = nonce();
                    op.pollId = pollId ?? null;
                }
                return {
                    commandId: op.commandId, requestId: op.requestId, generation: op.generation,
                    action, expiresAt: op.expiresAt, targetId: deviceId,
                };
            });
        },
        acknowledge(scopeId, deviceId, ack) {
            return mutate(scopeId, (state, now) => {
                const op = state.handoff;
                if (!op || !ack || typeof ack.commandId !== 'string' || op.commandId !== ack.commandId
                    || op.generation !== ack.generation || op.requestId !== ack.requestId)
                    return { status: 'mismatch', ...view(state, now) };
                const isStop = op.phase === 'stop_issued' && op.previousId === deviceId;
                const isStart = op.phase === 'start_issued' && op.targetId === deviceId;
                if (!isStop && !isStart) return { status: 'mismatch', ...view(state, now) };

                const previous = state.peers.find(item => item.id === op.previousId);
                const target = state.peers.find(item => item.id === op.targetId);
                if (isStop && ack.status === 'stopped' && ack.active === false && ack.playing === false) {
                    Object.assign(previous, { active: false, playing: false, receivedAt: now });
                    op.phase = 'start_pending';
                    op.commandId = null;
                } else if (isStart && ((fresh(previous, now) && previous.active === false)
                    || previousOfflineAndConfirmed(state, previous, now))
                    && ack.status === 'started' && ack.active === true && ack.playing === true) {
                    Object.assign(target, { active: true, playing: true, receivedAt: now });
                    state.ownerId = op.targetId;
                    op.phase = 'completed';
                    op.finishedAt = now;
                } else {
                    op.phase = 'unknown';
                    op.finishedAt = now;
                    op.reason = 'unconfirmed';
                }
                return { status: op.phase, ...view(state, now) };
            });
        },
        announcementSlots(scopeId) {
            return mutate(scopeId, (state, now) => {
                const { confirmedExecutorId, generation } = view(state, now);
                const peer = state.peers.find(item => item.id === confirmedExecutorId);
                return slotsForExecutor(peer, generation);
            });
        },
        announcementPanel(scopeId) {
            return mutate(scopeId, (state, now) => {
                const route = view(state, now);
                const peer = state.peers.find(item => item.id === route.confirmedExecutorId);
                const owner = state.peers.find(item => item.id === route.ownerId);
                const announcementState = peer ? currentAnnouncementState(state, peer) : null;
                return {
                    audioStatus: audioStatus(route, owner, peer, now),
                    executorLabel: peer?.machineName && peer.machineName !== peer.id
                        ? `${peer.machineName} (${peer.id})` : peer?.id,
                    announcementState,
                    slots: announcementState ? [] : slotsForExecutor(peer, route.generation),
                };
            });
        },
        queueAnnouncement(scopeId, { requestId, actorId, slot, expiresAt, origin, executorId, expectedGeneration, expectedRevision }) {
            return mutate(scopeId, (state, now) => {
                const previous = state.announcements.find(item => item.requestId === requestId);
                if (previous) {
                    return previous.actorId === actorId && previous.slot === slot && previous.origin === origin
                        && previous.expectedRevision === expectedRevision
                        && (executorId === undefined || previous.peerId === executorId)
                        && (expectedGeneration === undefined || previous.generation === expectedGeneration)
                        ? announcementResult(previous) : { status: 'rejected' };
                }
                if (!validId(requestId) || !validId(actorId) || !Number.isInteger(slot) || slot < 1 || slot > 99
                    || !Number.isSafeInteger(expiresAt) || expiresAt > now + MAX_ANNOUNCEMENT_START_MS
                    || !['telegram', 'windows'].includes(origin)) return { status: 'rejected' };
                if (expiresAt <= now) return { status: 'expired' };
                const route = view(state, now);
                const { confirmedExecutorId, generation } = route;
                const owner = state.peers.find(item => item.id === confirmedExecutorId);
                const catalogBound = executorId !== undefined || expectedGeneration !== undefined;
                if (catalogBound && (!owner || executorId !== owner.id || expectedGeneration !== generation)) {
                    if (origin !== 'telegram') return { status: 'rejected' };
                    if (!owner) {
                        const selected = state.peers.find(item => item.id === route.ownerId);
                        return { status: 'rejected', reason: audioStatus(route, selected, owner, now) };
                    }
                    return { status: 'rejected', reason: 'route_changed' };
                }
                if (catalogBound && !owner.slots?.some(record => record.number === slot)) return { status: 'rejected' };
                if (expectedRevision !== undefined && (!validRevision(expectedRevision) || !catalogBound
                    || owner.slots?.find(record => record.number === slot)?.revision !== expectedRevision))
                    return { status: 'slot_changed' };
                if (!owner || activeMusicControl(state, owner.id)) return { status: 'rejected' };
                const announcementState = currentAnnouncementState(state, owner);
                if (announcementState) return origin === 'telegram'
                    ? { status: 'rejected', reason: announcementState } : { status: 'rejected' };

                state.announcements = state.announcements.filter(item =>
                    !ANNOUNCEMENT_FINAL.has(item.status) || item.expiresAt + RECEIPT_MS > now);
                if (state.announcements.length >= ANNOUNCEMENT_RECEIPT_LIMIT) return { status: 'rejected' };

                const announcement = {
                    requestId, actorId, slot, expiresAt, origin, generation, peerId: confirmedExecutorId, catalogBound, expectedRevision,
                    status: 'accepted', commandId: null,
                };
                state.announcements.push(announcement);
                return announcementResult(announcement);
            });
        },
        claimAnnouncement(scopeId, deviceId, pollId) {
            return mutate(scopeId, (state, now) => {
                const forDevice = record => record.peerId === deviceId && record.status === 'accepted';
                // The Windows client keeps the poll ID until it reads the response.
                const item = (typeof pollId === 'string' ? state.announcements.find(record =>
                    forDevice(record) && record.commandId && record.pollId === pollId) : null)
                    ?? state.announcements.find(record => forDevice(record) && !record.commandId);
                if (!item) return null;
                const route = view(state, now);
                const peer = state.peers.find(record => record.id === deviceId);
                if (route.confirmedExecutorId !== deviceId || route.generation !== item.generation
                    || peer.announcementActive || (item.catalogBound && !peer.slots?.some(slot => slot.number === item.slot))) {
                    item.status = 'rejected';
                    return null;
                }

                if (item.expectedRevision !== undefined
                    && peer.slots?.find(slot => slot.number === item.slot)?.revision !== item.expectedRevision) {
                    item.status = 'slot_changed';
                    return null;
                }
                if (!item.commandId) {
                    item.commandId = nonce();
                    item.pollId = pollId ?? null;
                }
                return {
                    commandId: item.commandId, requestId: item.requestId, generation: item.generation,
                    targetId: item.peerId, slot: item.slot, expiresAt: item.expiresAt, origin: item.origin,
                    actorId: item.actorId, expectedRevision: item.expectedRevision,
                };
            });
        },
        acknowledgeAnnouncement(scopeId, deviceId, ack) {
            return mutate(scopeId, (state, now) => {
                const item = state.announcements.find(record => record.requestId === ack?.requestId);
                if (!item?.commandId || item.peerId !== deviceId || item.commandId !== ack.commandId
                    || item.generation !== ack.generation) return { status: 'mismatch' };
                if (item.status === ack.status) return announcementResult(item);
                const canAdvance = item.status === 'accepted' || item.status === 'playing';
                const deviceFinal = ANNOUNCEMENT_DEVICE_FINAL.has(ack.status);
                const canReconcile = item.status === 'unknown' && deviceFinal;
                if ((!canAdvance && !canReconcile) || (ack.status !== 'playing' && !deviceFinal))
                    return { status: 'mismatch' };
                item.status = ack.status;
                if (ack.status === 'playing') item.playingAt = now;
                return announcementResult(item);
            });
        },
        announcementStatus(scopeId, deviceId, requestId) {
            return mutate(scopeId, state => {
                const item = state.announcements.find(record =>
                    record.peerId === deviceId && record.requestId === requestId);
                return item ? announcementResult(item) : { status: 'unknown' };
            });
        },
        windowsAnnouncementStatus(scopeId, actorId, requestId) {
            return mutate(scopeId, state => {
                const item = state.announcements.find(record => record.requestId === requestId
                    && record.actorId === actorId && record.origin === 'windows');
                return item ? announcementResult(item) : { status: 'unknown' };
            });
        },
        queueMusicControl(scopeId, { requestId, actorId, executorId, generation, action, expectedInstance, value, expiresAt }) {
            return mutate(scopeId, (state, now) => {
                const prior = state.musicControls.find(item => item.requestId === requestId);
                if (prior) return prior.actorId === actorId && prior.targetId === executorId
                    && prior.generation === generation && prior.action === action && prior.expectedInstance === expectedInstance && prior.value === value
                    ? { status: prior.status, peerId: prior.targetId } : { status: 'rejected' };
                if (!validId(requestId) || !validId(actorId) || !musicActions.has(action)
                    || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 10_000)
                    return { status: 'rejected' };
                const route = view(state, now);
                const peer = state.peers.find(item => item.id === route.confirmedExecutorId);
                if (!peer || peer.id !== executorId || route.generation !== generation || !musicActionReady(peer, action, expectedInstance, value)
                    || currentAnnouncementState(state, peer) || activeMusicControl(state, peer.id))
                    return { status: 'rejected' };
                const timed = TIME_BOUND_MUSIC_ID.exec(requestId);
                if (timed && (Number(timed[1]) <= now - 60_000 || Number(timed[1]) > now + 60_000))
                    return { status: 'rejected' };
                const retained = state.musicControls.filter(item => TIME_BOUND_MUSIC_ID.test(item.requestId) === Boolean(timed));
                if (retained.length >= (timed ? MUSIC_RECEIPT_LIMIT : RECEIPT_LIMIT)) return { status: 'rejected' };
                state.musicControls.push({
                    requestId, actorId, targetId: executorId, generation, action, expectedInstance, value, expiresAt, status: 'accepted',
                });
                return { status: 'accepted', peerId: executorId };
            });
        },
        claimMusicControl(scopeId, deviceId) {
            return mutate(scopeId, (state, now) => {
                const item = activeMusicControl(state, deviceId);
                if (!item || item.commandId) return null;
                const route = view(state, now);
                const peer = state.peers.find(record => record.id === deviceId);
                if (route.confirmedExecutorId !== deviceId || route.generation !== item.generation
                    || !musicActionReady(peer, item.action, item.expectedInstance, item.value) || currentAnnouncementState(state, peer)) {
                    item.status = 'rejected';
                    return null;
                }
                item.commandId = nonce();
                const { commandId, requestId, generation, targetId, action, expectedInstance, value, expiresAt } = item;
                return { commandId, requestId, generation, targetId, action, expectedInstance, value, expiresAt };
            });
        },
        acknowledgeMusicControl(scopeId, deviceId, ack) {
            return mutate(scopeId, state => {
                const item = state.musicControls.find(record => record.requestId === ack.requestId);
                if (!item?.commandId || item.targetId !== deviceId || item.commandId !== ack.commandId || item.generation !== ack.generation)
                    return { status: 'mismatch' };
                if (item.status === 'accepted' || item.status === 'unknown') item.status = ack.status;
                return { status: item.status };
            });
        },
        playbackView(scopeId, { includeShiftReceipt = false } = {}) {
            return mutate(scopeId, (state, now) => {
                const route = view(state, now);
                const peer = state.peers.find(item => item.id === route.confirmedExecutorId);
                const owner = state.peers.find(item => item.id === route.ownerId);
                const phase = route.handoff?.phase;
                const other = state.peers.find(device => device.id !== route.ownerId);
                const eligible = state.peers.map(device => offlineRecovery(state, device,
                    state.peers.find(candidate => candidate.id !== device.id), now)).find(Boolean);
                const ownerCanResume = (!phase || SETTLED.has(phase))
                    && fresh(owner, now) && owner.ready && !owner.active
                    && (other.active !== true || previousOfflineAndConfirmed(state, other, now));
                return {
                    status: audioStatus(route, owner, peer, now),
                    ...(phase && !TERMINAL.has(phase) && { handoffPhase: phase }),
                    ...(includeShiftReceipt && TERMINAL.has(phase) && Number.isSafeInteger(route.handoff.finishedAt) && {
                        handoffReceipt: { requestId: route.handoff.requestId, targetId: route.handoff.targetId, phase,
                            finishedAt: route.handoff.finishedAt },
                    }),
                    ...(phase === 'stop_pending' && route.handoff.targetReadyConfirmed !== true && { awaitingTarget: true }),
                    ...(phase === 'cancelled' && {
                        cancelledHandoff: { requestId: route.handoff.requestId, reason: route.handoff.reason },
                    }),
                    resumeExecutorId: ownerCanResume ? owner.id : null,
                    ...(eligible && { offlineRecovery: eligible }),
                    ...(state.offlineStoppedDeviceId && { standDownDeviceId: state.offlineStoppedDeviceId }),
                    executor: peer ? {
                        deviceId: peer.id, machineName: peer.machineName, playing: peer.playing,
                        track: peer.track, libraryPath: peer.libraryPath, activePath: peer.activePath, error: peer.error,
                        ...(peer.audioOutput && { audioOutput: peer.audioOutput }),
                        ...(typeof peer.musicNextTrack === 'string' && { musicNextTrack: peer.musicNextTrack }),
                        generation: route.generation,
                        musicState: peer.announcementActive ? null : peer.musicState,
                        ...(!peer.announcementActive && peer.musicStopped === true && { musicStopped: true }),
                        musicInstance: peer.announcementActive ? null : peer.musicInstance,
                        musicDuration: peer.announcementActive ? null : peer.musicDuration,
                        musicPosition: peer.announcementActive ? null : peer.musicPosition,
                        musicVolume: peer.announcementActive ? null : peer.musicVolume,
                        musicMuted: peer.announcementActive ? null : peer.musicMuted,
                        musicControlPending: !!activeMusicControl(state, peer.id),
                        slots: currentAnnouncementState(state, peer) ? [] : slotsForExecutor(peer, route.generation),
                    } : null,
                    error: peer ? null : fresh(owner, now) ? owner.error : null,
                    devices: state.peers.map(device => ({
                        deviceId: device.id,
                        machineName: device.machineName ?? null,
                        ...(device.buildId && { appVersion: device.appVersion, buildId: device.buildId }),
                        online: fresh(device, now),
                        lastSeenAt: device.receivedAt ?? null,
                        ready: fresh(device, now) && device.ready === true,
                        error: fresh(device, now) ? device.error ?? null : null,
                        ...(fresh(device, now) && Array.isArray(device.mediaSlots) && { mediaSlots: device.mediaSlots }),
                    })),
                };
            });
        },
        status(scopeId) { return mutate(scopeId, (state, now) => view(state, now)); },
    };
}

function validMusicInstance(value) {
    return typeof value === 'string' && /^[a-f0-9]{32}-music-[0-9]{1,20}$/.test(value);
}

function musicActionReady(peer, action, expectedInstance, value) {
    if (!peer.active || peer.announcementActive) return false;
    if (action === 'pause-music') return peer.musicState === 'playing';
    if (action === 'resume-music') return peer.musicState === 'paused';
    if (action === 'volume-music') return peer.musicVolume !== null && Number.isFinite(value) && value >= 0 && value <= 1;
    if (action === 'mute-music') return peer.musicMuted !== null && (value === 0 || value === 1);
    if (!validMusicInstance(expectedInstance) || peer.musicInstance !== expectedInstance || peer.musicState === null) return false;
    if (action === 'seek-track') return peer.musicDuration > 0 && Number.isFinite(value) && value >= 0 && value <= peer.musicDuration;
    if (action === 'skip-track') return peer.musicDuration > 0 && (value === 10 || value === -10);
    return true;
}

function activeMusicControl(state, deviceId) {
    return state.musicControls.find(item => item.targetId === deviceId && item.status === 'accepted');
}

function holdsRoute(item, peer) {
    if (item.peerId !== peer.id) return false;
    return item.status === 'accepted' || item.status === 'playing'
        || (item.status === 'unknown' && peer.receivedAt <= Math.max(item.expiresAt, item.playingAt ?? 0));
}

function currentAnnouncementState(state, peer) {
    if (peer.announcementActive) return 'announcement_playing';
    const current = state.announcements.find(item => holdsRoute(item, peer));
    return {
        accepted: 'announcement_pending',
        playing: 'announcement_playing',
        unknown: 'announcement_unconfirmed',
    }[current?.status] ?? null;
}

function announcementResult(item) {
    return { status: item.status, peerId: item.peerId };
}

function fresh(peer, now) {
    return Number.isFinite(peer?.receivedAt) && now - peer.receivedAt >= 0 && now - peer.receivedAt <= PEER_FRESH_MS;
}

function readySlots(value) {
    if (!Array.isArray(value)) return [];
    const slots = new Map();
    for (const item of value.slice(0, 99)) {
        const name = optionalText(item?.name, 64);
        if (name && Number.isInteger(item.number) && item.number >= 1 && item.number <= 99)
            slots.set(item.number, {
                number: item.number, name,
                ...(validRevision(item.revision) ? { revision: item.revision } : {}),
            });
    }
    return [...slots.values()].sort((a, b) => a.number - b.number);
}

function validRevision(value) {
    return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function mediaSlots(value) {
    if (!Array.isArray(value)) return null;
    const slots = new Map();
    for (const item of value.slice(0, 104)) {
        const name = optionalText(item?.name, 100);
        if (!name || !Number.isInteger(item.number) || item.number < 1 || item.number === 100 || item.number > 105) continue;
        slots.set(item.number, {
            number: item.number,
            name,
            contentSha256: validRevision(item.contentSha256) ? item.contentSha256 : null,
        });
    }
    return [...slots.values()].sort((a, b) => a.number - b.number);
}

function optionalText(value, limit) {
    return typeof value === 'string' ? value.trim().slice(0, limit) || null : null;
}

function validId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

module.exports = { createPgAudioRouteStore, createLocationConsoleAudioRouting };
