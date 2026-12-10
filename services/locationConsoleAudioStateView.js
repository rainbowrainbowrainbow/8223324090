'use strict';

// Read-only operator view of the location audio route for the CRM web page.
// It deliberately drops local file paths and the device resume hint, which only
// the Windows executors need.
function toOperatorAudioState(playback, { locationName, canSelect, canMusic, canAnnounce, silent, now }) {
    const executor = playback?.executor;
    return {
        locationName: locationName ?? null,
        checkedAt: new Date(now).toISOString(),
        permissions: { canSelect: canSelect === true, canMusic: canMusic === true, canAnnounce: canAnnounce === true },
        silent: silent === true,
        status: playback?.status ?? 'offline',
        awaitingTarget: playback?.awaitingTarget === true,
        cancelledHandoff: playback?.cancelledHandoff ? { reason: playback.cancelledHandoff.reason ?? null } : null,
        error: playback?.error ?? null,
        executor: executor ? {
            deviceId: executor.deviceId,
            machineName: executor.machineName ?? null,
            playing: executor.playing === true,
            track: executor.track ?? null,
            nextTrack: executor.musicNextTrack ?? null,
            musicState: executor.musicState ?? null,
            musicStopped: executor.musicStopped === true,
            position: numberOrNull(executor.musicPosition),
            duration: numberOrNull(executor.musicDuration),
            volume: numberOrNull(executor.musicVolume),
            muted: typeof executor.musicMuted === 'boolean' ? executor.musicMuted : null,
            controlPending: executor.musicControlPending === true,
            audioOutput: executor.audioOutput ?? null,
            error: executor.error ?? null,
            slots: Array.isArray(executor.slots)
                ? executor.slots.map(slot => ({ number: slot.number, name: slot.name }))
                : [],
        } : null,
        devices: Array.isArray(playback?.devices) ? playback.devices.map(device => ({
            deviceId: device.deviceId,
            machineName: device.machineName ?? null,
            appVersion: device.appVersion ?? null,
            online: device.online === true,
            ready: device.ready === true,
            lastSeenAt: Number.isFinite(device.lastSeenAt) ? new Date(device.lastSeenAt).toISOString() : null,
            error: device.error ?? null,
            executing: executor?.deviceId === device.deviceId,
        })) : [],
    };
}

function numberOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

module.exports = { toOperatorAudioState };
