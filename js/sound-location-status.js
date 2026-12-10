/**
 * js/sound-location-status.js — live status and web pult of the location audio PCs.
 * Rights come from the server: canSelect (switch PC), canMusic (music), canAnnounce (slots).
 * The panel stays hidden for users the server refuses.
 */
(function () {
    'use strict';

    const BASE = '/api/location-console/session/web-audio/';
    const REFRESH_MS = 4000;
    const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const STATUS_TEXT = {
        accepted: 'у черзі', playing: 'грає', played: 'відтворено', rejected: 'відхилено',
        interrupted: 'перервано', slot_changed: 'слот змінився на ПК', expired: 'ПК не встиг узяти',
        unknown: 'стан невідомий', already_selected: 'цей ПК уже вибрано', unavailable: 'зараз неможливо',
        blocked: 'триває інше перемикання',
    };
    const REASON_TEXT = {
        target_unavailable: 'ПК не готовий', target_unregistered: 'ПК ще не виходив на зв’язок',
        previous_busy: 'на ПК зараз оголошення', music_control_pending: 'виконується інша команда музики',
        target_active: 'ПК уже грає', previous_inactive: 'поточний ПК не відповідає', route_changed: 'ПК змінився',
    };
    let state = null;
    let timer = null;
    let stopped = false;
    let failures = 0;
    let busy = false;
    const announcements = new Map();

    const el = id => document.getElementById(id);
    const requestId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');
    const notify = (message, type) => { if (typeof window.showNotification === 'function') window.showNotification(message, type); };

    function request(path, body) {
        const fetcher = typeof apiFetchWithAuthRetry === 'function' ? apiFetchWithAuthRetry : fetch;
        const headers = typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {};
        const options = { headers: { ...headers }, cache: 'no-store' };
        if (body !== undefined) {
            options.method = 'POST';
            options.headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }
        return fetcher(BASE + path, options);
    }

    function clock(seconds) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
        const total = Math.floor(seconds);
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    }

    function headline(s) {
        const executor = s.executor;
        if (s.status === 'confirmed' && executor) {
            const where = executor.machineName || executor.deviceId;
            if (executor.musicState === 'playing') return { tone: 'ok', text: `Грає на ${where}` };
            if (executor.musicState === 'paused') return { tone: 'warn', text: `Пауза на ${where}` };
            return { tone: 'ok', text: `Звук на ${where}, музика не грає` };
        }
        if (s.status === 'switching') return { tone: 'warn', text: 'Перемикання ПК…' };
        if (s.status === 'unknown') return { tone: 'warn', text: 'Стан звуку не підтверджено' };
        return { tone: 'bad', text: 'ПК локації не на зв’язку' };
    }

    function seenAgo(iso) {
        if (!iso) return 'ще не виходив на зв’язок';
        const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
        if (seconds < 60) return `${seconds} с тому`;
        if (seconds < 3600) return `${Math.round(seconds / 60)} хв тому`;
        return new Date(iso).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }

    function musicControls(s, executor) {
        if (!s.permissions.canMusic || !executor || !executor.musicState) return '';
        const lock = busy || executor.controlPending ? ' disabled' : '';
        const playing = executor.musicState === 'playing';
        const volume = typeof executor.volume === 'number' ? Math.round(executor.volume * 100) : 0;
        return `
            <div class="sls-controls" role="group" aria-label="Керування музикою">
                <button type="button" class="sls-btn" data-music="previous-track"${lock} aria-label="Попередній трек">⏮</button>
                <button type="button" class="sls-btn sls-btn-main" data-music="${playing ? 'pause-music' : 'resume-music'}"${lock}>${playing ? 'Пауза' : 'Продовжити'}</button>
                <button type="button" class="sls-btn" data-music="next-track"${lock} aria-label="Наступний трек">⏭</button>
                <button type="button" class="sls-btn" data-music="mute-music" data-value="${executor.muted ? 0 : 1}"${lock || (s.silent && executor.muted ? ' disabled' : '')}>${executor.muted ? 'Увімкнути звук' : 'Вимкнути звук'}</button>
            </div>
            <label class="sls-volume">
                <span>Гучність</span>
                <input type="range" id="soundLocationVolume" min="0" max="100" step="5" value="${volume}"${lock || (s.silent ? ' disabled' : '')}>
                <output for="soundLocationVolume">${volume}%</output>
            </label>
            ${s.silent ? '<p class="sls-note">Пілот беззвучний: гучність можна лише вимкнути.</p>' : ''}`;
    }

    function render(s) {
        state = s;
        const panel = el('soundLocationStatus');
        if (!panel) return;
        const head = headline(s);
        const executor = s.executor;
        el('soundLocationName').textContent = s.locationName || 'Локація';
        const pill = el('soundLocationPill');
        pill.textContent = head.text;
        pill.dataset.tone = head.tone;

        const now = el('soundLocationNow');
        const volumeInput = el('soundLocationVolume');
        const dragging = volumeInput && document.activeElement === volumeInput;
        if (!dragging) {
            let body;
            if (executor && executor.track) {
                const position = clock(executor.position);
                const duration = clock(executor.duration);
                const pct = executor.duration > 0 && executor.position >= 0
                    ? Math.min(100, Math.round((executor.position / executor.duration) * 100)) : 0;
                const volume = typeof executor.volume === 'number' ? Math.round(executor.volume * 100) : null;
                body = `
                    <div class="sls-track" title="${esc(executor.track)}">${esc(executor.track)}</div>
                    <div class="sls-progress" role="progressbar" aria-label="Позиція треку" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
                    <div class="sls-meta">
                        <span>${esc(position)}${duration ? ' / ' + esc(duration) : ''}</span>
                        <span>${executor.muted ? 'Звук вимкнено' : volume === null ? '' : 'Гучність ' + volume + '%'}</span>
                    </div>
                    ${executor.nextTrack ? `<div class="sls-next">Далі: ${esc(executor.nextTrack)}</div>` : ''}`;
            } else {
                body = `<div class="sls-empty">${executor ? 'Музика зараз не грає' : 'Немає підтвердженого ПК для звуку'}</div>`;
            }
            now.innerHTML = body + musicControls(s, executor);
        }

        const problem = (executor && executor.error) || s.error;
        const alert = el('soundLocationError');
        alert.hidden = !problem;
        alert.textContent = problem ? `Помилка ПК: ${problem}` : '';

        el('soundLocationDevices').innerHTML = s.devices.map(device => {
            const canSwitch = s.permissions.canSelect && !device.executing && device.online && device.ready && s.status !== 'switching';
            return `
            <li class="sls-device" data-online="${device.online ? 'yes' : 'no'}">
                <span class="sls-dot" aria-hidden="true"></span>
                <span class="sls-device-name">${esc(device.machineName || device.deviceId)}${device.executing ? ' <b>· грає тут</b>' : ''}</span>
                <span class="sls-device-meta">${device.online ? (device.ready ? 'на зв’язку' : 'на зв’язку, не готовий') : 'офлайн · ' + esc(seenAgo(device.lastSeenAt))}${device.appVersion ? ' · v' + esc(device.appVersion) : ''}</span>
                ${canSwitch ? `<button type="button" class="sls-btn sls-switch" data-select="${esc(device.deviceId)}" data-name="${esc(device.machineName || device.deviceId)}"${busy ? ' disabled' : ''}>Перемкнути сюди</button>` : ''}
            </li>`;
        }).join('');

        const slots = executor ? executor.slots : [];
        el('soundLocationSlots').innerHTML = slots.length
            ? slots.map(slot => {
                const run = announcements.get(slot.number);
                const result = run ? `<span class="sls-slot-state" data-final="${run.final ? 'yes' : 'no'}">${esc(STATUS_TEXT[run.status] || run.status)}${run.reason ? ' · ' + esc(REASON_TEXT[run.reason] || run.reason) : ''}</span>` : '';
                const button = s.permissions.canAnnounce
                    ? `<button type="button" class="sls-btn sls-play" data-slot="${esc(slot.number)}" data-name="${esc(slot.name)}"${busy || (run && !run.final) ? ' disabled' : ''}>Запустити</button>` : '';
                return `<li><span class="sls-slot-n">${esc(slot.number)}</span><span class="sls-slot-name">${esc(slot.name)}${result}</span>${button}</li>`;
            }).join('')
            : '<li class="sls-empty">Слотів оголошень немає</li>';

        el('soundLocationUpdated').textContent = 'Оновлено ' + new Date(s.checkedAt).toLocaleTimeString('uk-UA');
        panel.hidden = false;
    }

    async function refresh() {
        clearTimeout(timer);
        timer = null;
        if (stopped) return;
        try {
            const response = await request('state');
            if ([401, 403, 404].includes(response.status)) { stopped = true; el('soundLocationStatus').hidden = true; return; }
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

    async function send(path, body, label) {
        busy = true;
        if (state) render(state);
        try {
            const response = await request(path, body);
            const result = await response.json().catch(() => ({}));
            if (!response.ok) {
                notify(`${label}: ${response.status === 409 ? 'на ПК зараз нема чого керувати' : 'немає доступу або помилка'}`, 'error');
                return null;
            }
            if (result.status !== 'accepted') {
                notify(`${label}: ${STATUS_TEXT[result.status] || result.status}${result.reason ? ' (' + (REASON_TEXT[result.reason] || result.reason) + ')' : ''}`, 'warning');
            }
            return result;
        } catch (_error) {
            notify(`${label}: немає зв’язку з CRM`, 'error');
            return null;
        } finally {
            busy = false;
            refresh();
        }
    }

    async function followAnnouncement(slot, id) {
        for (let attempt = 0; attempt < 30; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            try {
                const response = await request('announce/' + encodeURIComponent(id));
                if (!response.ok) break;
                const result = await response.json();
                const final = !['accepted', 'playing'].includes(result.status);
                announcements.set(slot, { status: result.status, reason: result.reason, final });
                if (state) render(state);
                if (final) return;
            } catch (_error) { /* keep waiting */ }
        }
        const run = announcements.get(slot);
        if (run && !run.final) announcements.set(slot, { ...run, final: true });
        if (state) render(state);
    }

    async function confirmAction(message, okText) {
        if (typeof window.confirmModal !== 'function') return true;
        return window.confirmModal(message, { type: 'warning', okText, cancelText: 'Скасувати' });
    }

    const panel = el('soundLocationStatus');
    if (panel) {
        panel.addEventListener('click', async event => {
            const button = event.target.closest('button');
            if (!button || button.disabled || busy) return;
            if (button.dataset.select) {
                if (!await confirmAction(`Перемкнути звук локації на <b>${esc(button.dataset.name)}</b>? Музика на поточному ПК зупиниться.`, 'Перемкнути')) return;
                await send('select', { requestId: requestId(), targetId: button.dataset.select }, 'Перемикання ПК');
            } else if (button.dataset.music) {
                const body = { requestId: requestId(), action: button.dataset.music };
                if (button.dataset.value !== undefined) body.value = Number(button.dataset.value);
                await send('music', body, 'Музика');
            } else if (button.dataset.slot) {
                const slot = Number(button.dataset.slot);
                if (!await confirmAction(`Запустити оголошення <b>${esc(button.dataset.name)}</b> на локації?`, 'Запустити')) return;
                const id = requestId();
                const result = await send('announce', { requestId: id, slot }, 'Оголошення');
                if (result && result.status === 'accepted') {
                    announcements.set(slot, { status: 'accepted', final: false });
                    if (state) render(state);
                    followAnnouncement(slot, id);
                }
            }
        });
        panel.addEventListener('input', event => {
            if (event.target.id !== 'soundLocationVolume') return;
            const output = event.target.parentElement.querySelector('output');
            if (output) output.textContent = event.target.value + '%';
        });
        panel.addEventListener('change', async event => {
            if (event.target.id !== 'soundLocationVolume') return;
            const value = Math.max(0, Math.min(100, Number(event.target.value))) / 100;
            event.target.blur();
            await send('music', { requestId: requestId(), action: 'volume-music', value }, 'Гучність');
        });
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { clearTimeout(timer); timer = null; } else if (!timer) refresh();
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
    else refresh();
})();
