/**
 * js/sound-location-status.js — read-only live status of the location audio PCs.
 * Shown only to CRM users whom the server lets read /api/location-console/session/audio/state.
 */
(function () {
    'use strict';

    const ENDPOINT = '/api/location-console/session/audio/state';
    const REFRESH_MS = 4000;
    const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    let timer = null;
    let stopped = false;
    let failures = 0;

    function el(id) { return document.getElementById(id); }

    function clock(seconds) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
        const total = Math.floor(seconds);
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    }

    function headline(state) {
        const executor = state.executor;
        if (state.status === 'confirmed' && executor) {
            const where = executor.machineName || executor.deviceId;
            if (executor.musicState === 'playing') return { tone: 'ok', text: `Грає на ${where}` };
            if (executor.musicState === 'paused') return { tone: 'warn', text: `Пауза на ${where}` };
            return { tone: 'ok', text: `Звук на ${where}, музика не грає` };
        }
        if (state.status === 'switching') return { tone: 'warn', text: 'Перемикання ПК…' };
        if (state.status === 'unknown') return { tone: 'warn', text: 'Стан звуку не підтверджено' };
        return { tone: 'bad', text: 'ПК локації не на зв’язку' };
    }

    function seenAgo(iso) {
        if (!iso) return 'ще не виходив на зв’язок';
        const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
        if (seconds < 60) return `${seconds} с тому`;
        if (seconds < 3600) return `${Math.round(seconds / 60)} хв тому`;
        return new Date(iso).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }

    function render(state) {
        const panel = el('soundLocationStatus');
        if (!panel) return;
        const head = headline(state);
        const executor = state.executor;
        el('soundLocationName').textContent = state.locationName || 'Локація';
        const pill = el('soundLocationPill');
        pill.textContent = head.text;
        pill.dataset.tone = head.tone;

        const now = el('soundLocationNow');
        if (executor && executor.track) {
            const position = clock(executor.position);
            const duration = clock(executor.duration);
            const pct = executor.duration > 0 && executor.position >= 0
                ? Math.min(100, Math.round((executor.position / executor.duration) * 100)) : 0;
            const volume = typeof executor.volume === 'number' ? Math.round(executor.volume * 100) : null;
            now.innerHTML = `
                <div class="sls-track" title="${esc(executor.track)}">${esc(executor.track)}</div>
                <div class="sls-progress" role="progressbar" aria-label="Позиція треку" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
                <div class="sls-meta">
                    <span>${esc(position)}${duration ? ' / ' + esc(duration) : ''}</span>
                    <span>${executor.muted ? 'Звук вимкнено' : volume === null ? '' : 'Гучність ' + volume + '%'}</span>
                </div>
                ${executor.nextTrack ? `<div class="sls-next">Далі: ${esc(executor.nextTrack)}</div>` : ''}`;
        } else {
            now.innerHTML = `<div class="sls-empty">${executor ? 'Музика зараз не грає' : 'Немає підтвердженого ПК для звуку'}</div>`;
        }

        const problem = (executor && executor.error) || state.error;
        const alert = el('soundLocationError');
        alert.hidden = !problem;
        alert.textContent = problem ? `Помилка ПК: ${problem}` : '';

        el('soundLocationDevices').innerHTML = state.devices.map(device => `
            <li class="sls-device" data-online="${device.online ? 'yes' : 'no'}">
                <span class="sls-dot" aria-hidden="true"></span>
                <span class="sls-device-name">${esc(device.machineName || device.deviceId)}${device.executing ? ' <b>· грає тут</b>' : ''}</span>
                <span class="sls-device-meta">${device.online ? (device.ready ? 'на зв’язку' : 'на зв’язку, не готовий') : 'офлайн · ' + esc(seenAgo(device.lastSeenAt))}${device.appVersion ? ' · v' + esc(device.appVersion) : ''}</span>
            </li>`).join('');

        const slots = executor ? executor.slots : [];
        el('soundLocationSlots').innerHTML = slots.length
            ? slots.map(slot => `<li><span class="sls-slot-n">${esc(slot.number)}</span>${esc(slot.name)}</li>`).join('')
            : '<li class="sls-empty">Слотів оголошень немає</li>';

        el('soundLocationUpdated').textContent = 'Оновлено ' + new Date(state.checkedAt).toLocaleTimeString('uk-UA');
        panel.hidden = false;
    }

    async function refresh() {
        timer = null;
        if (stopped) return;
        try {
            const fetcher = typeof apiFetchWithAuthRetry === 'function' ? apiFetchWithAuthRetry : fetch;
            const headers = typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {};
            const response = await fetcher(ENDPOINT, { headers, cache: 'no-store' });
            if ([401, 403, 404].includes(response.status)) { stopped = true; return; }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            render(await response.json());
            failures = 0;
            el('soundLocationStale').hidden = true;
        } catch (_error) {
            failures += 1;
            const stale = el('soundLocationStale');
            if (stale && !el('soundLocationStatus').hidden) stale.hidden = false;
        }
        schedule();
    }

    function schedule() {
        if (stopped || timer || document.hidden) return;
        timer = setTimeout(refresh, failures ? Math.min(30000, REFRESH_MS * 2 ** failures) : REFRESH_MS);
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { clearTimeout(timer); timer = null; } else if (!timer) refresh();
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
    else refresh();
})();
