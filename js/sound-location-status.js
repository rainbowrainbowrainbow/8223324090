/**
 * js/sound-location-status.js — live status and web pult of the location audio PCs.
 * Rights come from the server: canSelect (switch PC), canMusic (music), canAnnounce (slots),
 * canManageLibrary (pin/unpin the location's announcement library, generate a new voice
 * announcement into a free slot when the server has a Gemini key, and copy a PC's own slots
 * into the CRM library while it is off: «Перенести слоти з ПК»).
 * The panel stays hidden for users the server refuses.
 * window.SoundLocationLibrary lets the library tab pin sounds and start pinned items; it
 * fires 'sound-location-library' on document whenever the library view changes.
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
    const PIN_REASON_TEXT = {
        unsupported_format: 'формат не підтримується на ПК (лише MP3, WAV, M4A, AAC)',
        too_large: 'файл більший за 10 МБ',
        not_in_database: 'файл не збережено в сховищі CRM',
        blob_missing: 'файл не знайдено в сховищі CRM',
        sound_missing: 'запис уже видалено',
        name_invalid: 'назва має містити від 1 до 64 символів',
        slot_empty: 'цей слот уже порожній',
        request: 'некоректний запит',
    };
    const PC_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac']);
    const MAX_PC_BYTES = 10 * 1024 * 1024;
    const LIBRARY_EVERY = 4;
    const MAX_TEXT = 500;
    const START_WAIT_MS = 60000;
    const FIRST_PIN_WARNING = 'ПК локації перестануть показувати власні слоти й гратимуть лише слоти з CRM.';
    const GENERATOR_ERRORS = {
        AUDIO_GENERATOR_NOT_CONFIGURED: 'генератор голосу не налаштовано',
        AUDIO_GENERATOR_TEXT_INVALID: 'текст має містити від 1 до 500 символів',
        AUDIO_GENERATOR_BUSY: 'зачекайте завершення попередньої генерації і спробуйте за хвилину',
        AUDIO_GENERATOR_TIMEOUT: 'сервіс генерації голосу не відповів вчасно',
        AUDIO_GENERATOR_TOO_LARGE: 'згенерований файл більший за 10 МБ, скоротіть текст',
        AUDIO_GENERATOR_FAILED: 'сервіс генерації голосу відповів помилкою',
        AUDIO_LIBRARY_CONFLICT: 'бібліотеку щойно змінили, перевірте список і повторіть',
        AUDIO_LIBRARY_FORBIDDEN: 'створювати оголошення можуть лише адміністратор і директор',
    };
    const IMPORT_WARNING = 'Слоти цього ПК стануть бібліотекою CRM; після цього ПК гратимуть лише слоти з CRM.';
    const IMPORT_POLL_MS = 1500;
    const IMPORT_WATCH_MS = 11 * 60 * 1000;
    const IMPORT_FINAL = new Set(['completed', 'failed', 'expired']);
    const IMPORT_SLOT_REASONS = {
        unsupported_format: 'формат не підтримується (лише MP3, WAV, M4A, AAC)',
        too_large: 'файл більший за 10 МБ',
        missing_file: 'файл не знайдено на ПК',
        upload_missing: 'файл не надійшов у CRM',
        upload_failed: 'файл не надійшов у CRM',
        not_reported: 'ПК не підтвердив файл',
        import_failed: 'не перенесено',
    };
    const IMPORT_FAILURES = {
        nothing_uploaded: 'ПК не надіслав жодного придатного файлу',
        library_active: 'на ПК уже діє бібліотека CRM',
        library_on: 'бібліотеку вже увімкнули іншим способом',
        expired: 'ПК не завершив перенесення за 10 хвилин',
    };
    const IMPORT_ERRORS = {
        AUDIO_LIBRARY_ALREADY_ON: 'бібліотека на ПК уже увімкнена',
        AUDIO_DEVICE_OFFLINE: 'цей ПК зараз не на зв’язку',
        AUDIO_IMPORT_BUSY: 'перенесення вже триває',
        AUDIO_LIBRARY_FORBIDDEN: 'переносити слоти можуть лише адміністратор і директор',
    };
    let importRun = null;
    let importStarting = false;
    let importNotice = null;
    let generating = false;
    let state = null;
    let timer = null;
    let stopped = false;
    let failures = 0;
    let busy = false;
    let library = null;
    let libraryError = false;
    let libraryLoading = null;
    let ticks = 0;
    const announcements = new Map();

    const el = id => document.getElementById(id);
    const requestId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');
    const notify = (message, type) => { if (typeof window.showNotification === 'function') window.showNotification(message, type); };

    // apiFetchWithAuthRetry answers null instead of a Response while the CRM session is
    // settling (page load, token refresh), even after the server already replied 200. Reads
    // are retried quickly so the first poll still renders the panel; writes are not repeated.
    const SESSION_RETRY_MS = [250, 500, 1000];
    async function request(path, body) {
        const fetcher = typeof apiFetchWithAuthRetry === 'function' ? apiFetchWithAuthRetry : fetch;
        for (let attempt = 0; ; attempt += 1) {
            const headers = typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {};
            const options = { headers: { ...headers }, cache: 'no-store' };
            if (body !== undefined) {
                options.method = 'POST';
                options.headers['Content-Type'] = 'application/json';
                options.body = JSON.stringify(body);
            }
            const response = await fetcher(BASE + path, options);
            if (response) return response;
            if (body !== undefined || attempt >= SESSION_RETRY_MS.length) throw new Error('CRM session is not ready');
            await new Promise(resolve => setTimeout(resolve, SESSION_RETRY_MS[attempt]));
        }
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
        renderLibrary();
        panel.hidden = false;
    }

    // ── Announcement library ("Бібліотека на ПК") ─────────────────────────────

    function executorSlot(number) {
        const slots = state && state.executor ? state.executor.slots : [];
        return slots.find(slot => slot.number === number) || null;
    }

    function itemOnExecutor(item) {
        const slot = executorSlot(item.slot);
        return !!slot && slot.sha256 === item.sha256;
    }

    // Library sync is all-or-nothing on the PC, so the device state applies to every item;
    // the executing PC also proves an item directly by reporting its file hash.
    function syncLabel(item, device) {
        const report = device.library;
        if (device.executing && itemOnExecutor(item)) return { tone: 'ok', text: 'на ПК' };
        if (report && report.current) return { tone: 'ok', text: 'на ПК' };
        if (report && report.state === 'syncing') return { tone: 'warn', text: 'оновлюється' };
        return { tone: 'bad', text: 'не завантажено' };
    }

    function libraryDevices() {
        const reports = new Map((library && library.devices || []).map(device => [device.deviceId, device.library]));
        return (state ? state.devices : []).map(device => ({
            ...device, library: device.library || reports.get(device.deviceId) || null,
        }));
    }

    function renderLibrary() {
        const section = el('soundLocationLibrary');
        if (!section || !state) return;
        const canManage = !!(library && library.canManageLibrary);
        // With a CRM library the PC slots are the library, so only the library list is shown.
        const managed = !!(library && library.enabled);
        const slotColumn = el('soundLocationSlotsColumn');
        if (slotColumn) slotColumn.hidden = managed;
        el('soundLocationGrid')?.toggleAttribute('data-library', managed);
        section.hidden = !library ? !libraryError : !(library.enabled || canManage);
        renderGenerate();
        renderImport();
        if (section.hidden) return;
        const error = el('soundLocationLibraryError');
        error.hidden = !libraryError;
        error.textContent = !libraryError ? '' : library
            ? 'Не вдалося оновити бібліотеку на ПК, показано останній відомий стан.'
            : 'Не вдалося завантажити бібліотеку. Спробуємо ще раз за кілька секунд.';
        const meta = el('soundLocationLibraryMeta');
        meta.textContent = library && library.enabled
            ? `${library.items.length} ${library.items.length === 1 ? 'запис' : 'записів'} · версія ${library.revision.slice(0, 8)}`
            : '';
        const list = el('soundLocationLibraryList');
        if (!library) { setList(list, libraryError ? '' : '<li class="sls-empty">Завантаження…</li>'); return; }
        if (!library.items.length) {
            setList(list, `<li class="sls-empty">${canManage
                ? (library.importAvailable
                    ? 'Ще нічого не закріплено. Перенесіть слоти з ПК, створіть нове оголошення нижче або оберіть запис у бібліотеці й натисніть «Закріпити на ПК…».'
                    : 'Ще нічого не закріплено. Створіть нове оголошення нижче або оберіть запис у бібліотеці й натисніть «Закріпити на ПК…».')
                : 'Ще нічого не закріплено.'}</li>`);
            return;
        }
        const devices = libraryDevices();
        setList(list, library.items.map(item => {
            const run = announcements.get('item:' + item.itemId);
            const result = run ? `<span class="sls-slot-state" data-final="${run.final ? 'yes' : 'no'}">${esc(STATUS_TEXT[run.status] || run.status)}${run.reason ? ' · ' + esc(REASON_TEXT[run.reason] || run.reason) : ''}</span>` : '';
            const sync = devices.map(device => {
                const label = syncLabel(item, device);
                return `<span class="sls-sync" data-tone="${label.tone}">${esc(device.machineName || device.deviceId)}: ${esc(label.text)}${device.online ? '' : ' · офлайн'}</span>`;
            }).join('');
            const ready = itemOnExecutor(item);
            const start = state.permissions.canAnnounce
                ? `<button type="button" class="sls-btn sls-play" data-item="${esc(item.itemId)}" data-name="${esc(item.name)}"${busy || (run && !run.final) || !ready ? ' disabled' : ''}${ready ? '' : ' title="Файл ще не завантажено на ПК, що грає"'}>Запустити</button>` : '';
            const remove = canManage
                ? `<button type="button" class="sls-btn" data-unpin="${esc(item.slot)}" data-name="${esc(item.name)}"${busy ? ' disabled' : ''}>Прибрати</button>` : '';
            const soundName = item.soundName && item.soundName !== item.name ? `<span class="sls-library-sound">з бібліотеки: ${esc(item.soundName)}</span>` : '';
            return `<li class="sls-library-item">
                <span class="sls-slot-n" aria-label="Слот ${esc(item.slot)}">${esc(item.slot)}</span>
                <span class="sls-slot-name">${esc(item.name)}${soundName}<span class="sls-sync-row">${sync}</span>${result}</span>
                <span class="sls-library-actions">${start}${remove}</span>
            </li>`;
        }).join(''));
    }

    // Rewrite the list only when its markup changes, so focus and clicks survive the refresh.
    function setList(list, html) {
        if (list.slsHtml === html) return;
        list.slsHtml = html;
        list.innerHTML = html;
    }

    function publishLibrary() {
        document.dispatchEvent(new CustomEvent('sound-location-library', { detail: snapshot() }));
    }

    function snapshot() {
        if (!library || !state) return null;
        return {
            enabled: library.enabled, revision: library.revision, items: library.items.slice(),
            canManageLibrary: library.canManageLibrary === true, canAnnounce: state.permissions.canAnnounce === true,
            isOnPc: itemOnExecutor,
        };
    }

    function loadLibrary() {
        if (libraryLoading) return libraryLoading;
        libraryLoading = (async () => {
            try {
                const response = await request('library');
                if (!response.ok) throw new Error('HTTP ' + response.status);
                library = await response.json();
                libraryError = false;
                // Another manager (or this page before a reload) may have an import running.
                if (library.activeImport && (!importRun || importRun.importId !== library.activeImport.importId)) {
                    const source = (state ? state.devices : []).find(device => device.deviceId === library.activeImport.deviceId);
                    importRun = {
                        importId: library.activeImport.importId,
                        name: source ? source.machineName || source.deviceId : library.activeImport.deviceId,
                        view: { state: library.activeImport.state, slots: [] }, final: false,
                    };
                    followImport(importRun);
                }
            } catch (_error) {
                libraryError = true;
            } finally {
                libraryLoading = null;
            }
            renderLibrary();
            publishLibrary();
            return library;
        })();
        return libraryLoading;
    }

    // Same rule as the server's default name: at most 64 code units, a long name ends in
    // "…" at a word boundary when that keeps at least half the room.
    function shortName(value) {
        const name = String(value || '').replace(/\s+/g, ' ').trim();
        if (name.length <= 64) return name;
        let cut = name.slice(0, 63);
        if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
        const space = cut.lastIndexOf(' ');
        if (space >= 32 && name[cut.length] !== ' ') cut = cut.slice(0, space);
        cut = cut.replace(/[\s,.;:!?—–-]+$/, '');
        return cut ? cut + '…' : '';
    }

    function pinnableReason(sound) {
        if (sound.storage_provider !== 'postgres') return 'not_in_database';
        const match = /\.([a-z0-9]{1,8})$/i.exec(String(sound.storage_key || sound.filename || '').split(/[?#]/)[0]);
        if (!match || !PC_EXTENSIONS.has(match[1].toLowerCase())) return 'unsupported_format';
        if (Number(sound.file_size) > MAX_PC_BYTES) return 'too_large';
        return null;
    }

    async function libraryRequest(path, body, label) {
        busy = true;
        if (state) render(state);
        try {
            const response = await request(path, body);
            const result = await response.json().catch(() => ({}));
            if (response.ok) return result;
            if (result.code === 'AUDIO_LIBRARY_CONFLICT') notify(`${label}: бібліотеку щойно змінили, перевірте список і повторіть`, 'warning');
            else if (result.code === 'AUDIO_LIBRARY_ITEM_INVALID') notify(`${label}: ${PIN_REASON_TEXT[result.reason] || 'некоректний запис'}`, 'error');
            else if (result.code === 'AUDIO_ITEM_NOT_ON_PC') notify(`${label}: файл ще не завантажено на ПК, що грає`, 'warning');
            else if (result.code === 'AUDIO_ITEM_UNKNOWN') notify(`${label}: запис уже прибрали з бібліотеки`, 'warning');
            else if (result.code === 'AUDIO_NO_EXECUTOR') notify(`${label}: немає підтвердженого ПК для звуку`, 'warning');
            else notify(`${label}: немає доступу або помилка`, 'error');
            return null;
        } catch (_error) {
            notify(`${label}: немає зв’язку з CRM`, 'error');
            return null;
        } finally {
            busy = false;
            await loadLibrary();
            refresh();
        }
    }

    async function pinSound(sound) {
        const reason = pinnableReason(sound);
        if (reason) { notify(`Не можна закріпити: ${PIN_REASON_TEXT[reason]}`, 'warning'); return; }
        const current = await loadLibrary();
        if (!current || !current.canManageLibrary) { notify('Закріплення на ПК недоступне', 'error'); return; }
        if (typeof window.formModal !== 'function') return;
        const bySlot = new Map(current.items.map(item => [item.slot, item]));
        const existing = current.items.find(item => item.soundId === sound.id);
        let free = 1;
        while (bySlot.has(free) && free < 99) free += 1;
        const options = [];
        for (let number = 1; number <= 99; number += 1) {
            const taken = bySlot.get(number);
            options.push({ value: String(number), label: taken ? `${number} — замінить «${taken.name}»` : `${number} — вільний` });
        }
        const defaultName = shortName(sound.name);
        const values = await window.formModal('Закріпити на ПК локації', [
            { key: 'note', type: 'note', text: current.enabled
                ? 'Запис завантажиться на ПК локації й стане кнопкою оголошення з цим номером. Слоти на ПК керуються з CRM.'
                : `Це перший запис бібліотеки на ПК. ${FIRST_PIN_WARNING} Запис стане кнопкою оголошення з цим номером.` },
            { key: 'slot', label: 'Номер слота', type: 'select', defaultValue: String(existing ? existing.slot : free), options },
            { key: 'name', label: 'Назва на ПК (до 64 символів)', defaultValue: defaultName, required: true },
            { key: 'replace', type: 'dynamicNote', announce: true, render: vals => {
                const taken = bySlot.get(Number(vals.slot));
                return taken ? `Слот ${vals.slot} зараз зайнятий записом «${taken.name}» — його буде замінено.` : `Слот ${vals.slot} вільний.`;
            } },
        ], {
            icon: '📌', okText: 'Закріпити',
            validate: vals => {
                const name = String(vals.name || '').trim();
                if (!name || name.length > 64) return { message: PIN_REASON_TEXT.name_invalid, key: 'name' };
                return null;
            },
        });
        if (!values) return;
        const result = await libraryRequest('library/pin', {
            requestId: requestId(), slot: Number(values.slot), soundId: Number(sound.id),
            name: String(values.name).trim(), expectedRevision: current.enabled ? current.revision : null,
        }, 'Закріплення');
        if (result) notify(`«${String(values.name).trim()}» закріплено в слоті ${values.slot}`, 'success');
    }

    async function unpinItem(slot, name) {
        if (!library || !library.enabled) return;
        const last = library.items.length === 1;
        const message = last
            ? `Прибрати «${name}» з ПК локації? Це останній запис: бібліотеку буде вимкнено, і ПК повернуться до своїх власних слотів.`
            : `Прибрати «${name}» з ПК локації? Кнопка слота ${slot} зникне на ПК після оновлення.`;
        if (!await confirmAction(message, 'Прибрати')) return;
        const result = await libraryRequest('library/unpin', { requestId: requestId(), slot, expectedRevision: library.revision }, 'Прибрати з ПК');
        if (result) notify(result.revision === null ? `«${name}» прибрано, бібліотеку на ПК вимкнено` : `«${name}» прибрано з ПК`, 'success');
    }

    async function announceItem(itemId, name) {
        if (!await confirmAction(`Запустити оголошення «${name}» на локації?`, 'Запустити')) return;
        const id = requestId();
        const key = 'item:' + itemId;
        const result = await libraryRequest('announce', { requestId: id, itemId }, 'Оголошення');
        if (!result) return;
        if (result.status !== 'accepted') {
            notify(`Оголошення: ${STATUS_TEXT[result.status] || result.status}${result.reason ? ' (' + (REASON_TEXT[result.reason] || result.reason) + ')' : ''}`, 'warning');
            return;
        }
        announcements.set(key, { status: 'accepted', final: false });
        if (state) render(state);
        followAnnouncement(key, id);
    }

    // ── Import a PC's own slots («Перенести слоти з ПК») ─────────────────────

    // Online PCs, the playing one first: it is the default source.
    function importSources() {
        return (state ? state.devices : []).filter(device => device.online)
            .sort((a, b) => Number(b.executing === true) - Number(a.executing === true));
    }

    function importStatus(text, tone) {
        const status = el('soundLocationImportStatus');
        if (!status) return;
        if (status.textContent !== (text || '')) status.textContent = text || '';
        if (tone) status.dataset.tone = tone; else delete status.dataset.tone;
    }

    function importProgress(run) {
        const view = run.view || { state: 'requested', slots: [] };
        const slots = Array.isArray(view.slots) ? view.slots : [];
        if (view.state === 'requested') return [`Чекаю на ПК ${run.name}: він почне передавати файли за кілька секунд…`, 'busy'];
        if (view.state === 'uploading') return [`ПК ${run.name} передає файли… Отримано: ${view.uploaded || 0}.`, 'busy'];
        if (view.state === 'completed') {
            const imported = slots.filter(entry => entry.state === 'imported').length;
            return [`Перенесено ${imported} з ${slots.length} слотів. ПК перейдуть на слоти з CRM за кілька секунд.`, 'ok'];
        }
        const reason = view.state === 'expired' ? IMPORT_FAILURES.expired : IMPORT_FAILURES[view.reason] || 'помилка CRM';
        return [`Не вдалося перенести слоти: ${reason}. Бібліотеку не увімкнено, ПК грають свої слоти.`, 'bad'];
    }

    function renderImport() {
        const box = el('soundLocationImport');
        if (!box) return;
        const show = !!(library && library.canManageLibrary && library.importAvailable && (!library.enabled || importRun));
        box.hidden = !show;
        if (!show) return;
        const active = !!(importRun && !importRun.final);
        box.setAttribute('aria-busy', active || importStarting ? 'true' : 'false');
        const sources = importSources();
        const select = el('soundLocationImportSource');
        const chosen = select.value;
        const options = sources.map(device => `<option value="${esc(device.deviceId)}">${esc(device.machineName || device.deviceId)}${device.executing ? ' · грає зараз' : ''}</option>`).join('');
        if (select.slsHtml !== options) {
            select.slsHtml = options;
            select.innerHTML = options;
            if (sources.some(device => device.deviceId === chosen)) select.value = chosen;
        }
        el('soundLocationImportSourceField').hidden = !!library.enabled || sources.length < 2;
        el('soundLocationImportHint').hidden = !!library.enabled;
        const source = sources.find(device => device.deviceId === select.value) || sources[0] || null;
        const start = el('soundLocationImportStart');
        start.hidden = !!library.enabled;
        const label = source ? `Перенести слоти з ПК ${source.machineName || source.deviceId}` : 'Перенести слоти з ПК';
        if (start.textContent !== label) start.textContent = label;
        start.disabled = !source || active || importStarting || busy;
        select.disabled = active || importStarting;
        if (importRun) importStatus(...importProgress(importRun));
        else if (importStarting) importStatus('Запускаю перенесення…', 'busy');
        else if (importNotice) importStatus(importNotice.text, importNotice.tone);
        else if (!source) importStatus('Немає ПК на зв’язку: перенесення стане доступним, коли ПК буде онлайн.', 'warn');
        else importStatus('', '');
        const slots = importRun && importRun.view && Array.isArray(importRun.view.slots) ? importRun.view.slots : [];
        const list = el('soundLocationImportResult');
        list.hidden = !slots.length;
        setList(list, slots.map(entry => {
            const imported = entry.state === 'imported';
            const note = imported ? 'перенесено' : 'пропущено · ' + (IMPORT_SLOT_REASONS[entry.reason] || 'причина невідома');
            return `<li data-state="${imported ? 'imported' : 'skipped'}">
                <span class="sls-import-mark" aria-hidden="true">${imported ? '✓' : '–'}</span>
                <span class="sls-slot-n" aria-label="Слот ${esc(entry.slot)}">${esc(entry.slot)}</span>
                <span class="sls-import-name">${esc(entry.name || 'без назви')}<span class="sls-import-reason">${esc(note)}</span></span>
            </li>`;
        }).join(''));
    }

    async function startImport() {
        if (importStarting || (importRun && !importRun.final) || !library || library.enabled) return;
        const select = el('soundLocationImportSource');
        const sources = importSources();
        const source = sources.find(device => device.deviceId === select.value) || sources[0];
        if (!source) return;
        const name = source.machineName || source.deviceId;
        if (!await confirmAction(`Перенести слоти з ПК ${name}?\n\n${IMPORT_WARNING}`, 'Перенести')) return;
        importStarting = true;
        importNotice = null;
        importRun = null;
        renderImport();
        try {
            const response = await request('library/import', { requestId: requestId(), deviceId: source.deviceId });
            const result = await response.json().catch(() => ({}));
            if (response.ok || (result.code === 'AUDIO_IMPORT_BUSY' && result.importId)) {
                if (!response.ok) notify('Перенесення слотів уже триває, показую його стан', 'warning');
                importRun = { importId: result.importId, name, view: { state: 'requested', slots: [] }, final: false };
                followImport(importRun);
            } else {
                importNotice = { text: `Не вдалося почати перенесення: ${IMPORT_ERRORS[result.code] || 'немає доступу або помилка'}.`, tone: 'bad' };
            }
        } catch (_error) {
            importNotice = { text: 'Не вдалося почати перенесення: немає зв’язку з CRM.', tone: 'bad' };
        } finally {
            importStarting = false;
            renderImport();
        }
    }

    async function followImport(run) {
        const deadline = Date.now() + IMPORT_WATCH_MS;
        while (importRun === run && !run.final && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, IMPORT_POLL_MS));
            try {
                const response = await request('library/import/' + encodeURIComponent(run.importId));
                if (response.status === 404) { run.view = { state: 'failed', slots: [] }; run.final = true; }
                else if (response.ok) {
                    run.view = await response.json();
                    run.final = IMPORT_FINAL.has(run.view.state);
                }
            } catch (_error) { /* keep waiting */ }
            if (importRun === run) renderImport();
        }
        if (!run.final) {
            run.view = { state: 'expired', slots: [] };
            run.final = true;
        }
        if (importRun !== run) return;
        if (run.view.state === 'completed') notify(`Слоти з ПК ${run.name} перенесено в CRM`, 'success');
        await loadLibrary();
        refresh();
        window.SoundPage?.loadLibrary?.();
    }

    // ── New voice announcement («Нове оголошення») ────────────────────────────

    function renderGenerate() {
        const form = el('soundLocationGenerate');
        if (!form) return;
        // Only library managers on a server with the generator wired see the form.
        form.hidden = !(library && library.canManageLibrary && 'generatorConfigured' in library);
        if (form.hidden) return;
        const configured = library.generatorConfigured === true;
        el('soundLocationGenerateOff').hidden = configured;
        el('soundLocationGenerateWarn').hidden = !!library.enabled;
        form.setAttribute('aria-busy', generating ? 'true' : 'false');
        for (const control of form.querySelectorAll('textarea, input, button')) control.disabled = !configured || generating;
    }

    function generateStatus(text, tone) {
        const status = el('soundLocationGenerateStatus');
        if (!status) return;
        status.textContent = text || '';
        if (tone) status.dataset.tone = tone; else delete status.dataset.tone;
    }

    function freeSlot(current) {
        const capacity = current.slotCapacity || 10;
        const taken = new Set(current.items.map(item => item.slot));
        for (let slot = 1; slot <= capacity; slot += 1) if (!taken.has(slot)) return slot;
        return null;
    }

    // Never overwrite silently: when every slot is taken the user picks the one to replace.
    async function pickReplacement(slots) {
        if (typeof window.formModal !== 'function' || !slots.length) return null;
        const values = await window.formModal('Усі слоти зайняті', [
            { key: 'note', type: 'note', text: `Усі ${slots.length} слотів бібліотеки зайняті. Оберіть слот: його запис буде замінено новим оголошенням.` },
            { key: 'slot', label: 'Слот для заміни', type: 'select', defaultValue: String(slots[slots.length - 1].slot),
                options: slots.map(choice => ({ value: String(choice.slot), label: `${choice.slot} — замінить «${choice.name || 'порожній'}»` })) },
        ], { icon: '🔁', okText: 'Замінити' });
        return values ? Number(values.slot) : null;
    }

    async function postGenerate(body) {
        const response = await request('library/generate', body);
        const result = await response.json().catch(() => ({}));
        return { ok: response.ok, status: response.status, result };
    }

    async function generateAnnouncement(startAfter) {
        if (generating) return;
        const textInput = el('soundLocationGenerateText');
        const nameInput = el('soundLocationGenerateName');
        const text = textInput.value.trim();
        const name = nameInput.value.trim();
        if (!text || text.length > MAX_TEXT) {
            generateStatus(`Введіть текст оголошення (1–${MAX_TEXT} символів).`, 'bad');
            textInput.setAttribute('aria-invalid', 'true');
            textInput.focus();
            return;
        }
        textInput.removeAttribute('aria-invalid');
        const current = await loadLibrary();
        if (!current || !current.canManageLibrary || !current.generatorConfigured) {
            generateStatus('Генератор голосу недоступний.', 'bad');
            return;
        }
        if (!current.enabled && !await confirmAction(
            `Це перше оголошення для локації. ${FIRST_PIN_WARNING} Продовжити?`, 'Продовжити')) return;
        const body = { requestId: requestId(), text, ...(name ? { name } : {}) };
        if (!freeSlot(current)) {
            const slot = await pickReplacement(Array.from({ length: current.slotCapacity || 10 }, (_, index) => {
                const item = current.items.find(entry => entry.slot === index + 1);
                return { slot: index + 1, name: item ? item.name : null };
            }));
            if (!slot) return;
            Object.assign(body, { slot, expectedRevision: current.revision });
        }
        generating = true;
        renderGenerate();
        el('soundLocationGeneratePreview').hidden = true;
        generateStatus('Генерую голос… Це може тривати до хвилини.', 'busy');
        let outcome = null;
        try {
            let answer = await postGenerate(body);
            if (answer.status === 409 && answer.result.code === 'AUDIO_LIBRARY_FULL') {
                const slot = await pickReplacement(answer.result.slots || []);
                if (!slot) { generateStatus('Скасовано: усі слоти зайняті.', ''); return; }
                generateStatus('Генерую голос… Це може тривати до хвилини.', 'busy');
                answer = await postGenerate({ ...body, requestId: requestId(), slot, expectedRevision: answer.result.revision });
            }
            if (!answer.ok) {
                const reason = GENERATOR_ERRORS[answer.result.code] || answer.result.message
                    || (answer.result.code === 'AUDIO_LIBRARY_ITEM_INVALID' ? PIN_REASON_TEXT[answer.result.reason] : null)
                    || 'помилка сервера';
                generateStatus(`Не вдалося створити оголошення: ${reason}.`.replace(/\.\.$/, '.'), 'bad');
                return;
            }
            outcome = answer.result;
            textInput.value = '';
            nameInput.value = '';
            updateCount();
            const turnedOn = outcome.firstPin ? ' Бібліотеку на ПК увімкнено.' : '';
            generateStatus(`«${outcome.name}» поставлено в слот ${outcome.slot}.${turnedOn}`, 'ok');
            notify(`Оголошення «${outcome.name}» поставлено в слот ${outcome.slot}`, 'success');
            if (typeof outcome.url === 'string' && outcome.url.startsWith('/uploads/')) {
                el('soundLocationGeneratePreviewLabel').textContent = `Прослухати «${outcome.name}»`;
                el('soundLocationGenerateAudio').src = outcome.url;
                el('soundLocationGeneratePreview').hidden = false;
            }
        } catch (_error) {
            generateStatus('Не вдалося створити оголошення: немає зв’язку з CRM.', 'bad');
        } finally {
            generating = false;
            await loadLibrary();
            renderGenerate();
            refresh();
            window.SoundPage?.loadLibrary?.();
        }
        if (outcome && startAfter) await startWhenOnPc(outcome);
    }

    // The PC downloads a new library file in the background; start it once the playing PC
    // reports that slot with the same file, for at most a minute.
    async function startWhenOnPc(outcome) {
        if (!state || !state.permissions.canAnnounce) return;
        const base = `«${outcome.name}» поставлено в слот ${outcome.slot}.`;
        generateStatus(`${base} Завантажується на ПК…`, 'busy');
        const deadline = Date.now() + START_WAIT_MS;
        while (Date.now() < deadline) {
            const onPc = state && state.executor && state.executor.slots
                .some(slot => slot.number === outcome.slot && slot.sha256 === outcome.sha256);
            if (onPc) {
                const id = requestId();
                const key = 'item:' + outcome.itemId;
                const result = await libraryRequest('announce', { requestId: id, itemId: outcome.itemId }, 'Оголошення');
                if (!result) { generateStatus(`${base} Запустити не вдалося.`, 'bad'); return; }
                if (result.status !== 'accepted') {
                    generateStatus(`${base} Запуск: ${STATUS_TEXT[result.status] || result.status}${result.reason ? ' (' + (REASON_TEXT[result.reason] || result.reason) + ')' : ''}.`, 'bad');
                    return;
                }
                generateStatus(`${base} Запущено, стан видно в списку вище.`, 'ok');
                announcements.set(key, { status: 'accepted', final: false });
                if (state) render(state);
                followAnnouncement(key, id);
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
            try {
                const response = await request('state');
                if (response.ok) render(await response.json());
            } catch (_error) { /* keep waiting */ }
        }
        generateStatus(`${base} Файл ще не завантажився на ПК. Запустіть його кнопкою «Запустити», коли біля запису з’явиться «на ПК».`, 'warn');
    }

    function updateCount() {
        const input = el('soundLocationGenerateText');
        const count = el('soundLocationGenerateCount');
        if (input && count) count.textContent = `${input.value.length} / ${MAX_TEXT}`;
    }

    window.SoundLocationLibrary = {
        snapshot,
        pinnableReason: sound => {
            const reason = pinnableReason(sound);
            return reason ? PIN_REASON_TEXT[reason] : null;
        },
        pin: sound => pinSound(sound),
        announce: (itemId, name) => announceItem(itemId, name),
    };

    async function refresh() {
        clearTimeout(timer);
        timer = null;
        if (stopped) return;
        const notice = el('soundLocationUnavailable');
        if (notice && !state && !failures) {
            notice.hidden = false;
            notice.textContent = 'Завантажуємо стан колонок…';
        }
        try {
            const response = await request('state');
            if ([401, 403, 404].includes(response.status)) {
                stopped = true;
                el('soundLocationStatus').hidden = true;
                // 404 means the location pilot is switched off: say so instead of showing nothing.
                const unavailable = notice;
                if (unavailable) {
                    unavailable.hidden = false;
                    unavailable.textContent = response.status === 404
                        ? 'Керування колонками локації вимкнено.'
                        : 'Керування колонками локації тут зараз недоступне.';
                }
                return;
            }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            render(await response.json());
            if (notice) notice.hidden = true;
            if (ticks % LIBRARY_EVERY === 0) loadLibrary();
            else publishLibrary();
            ticks += 1;
            failures = 0;
            el('soundLocationStale').hidden = true;
        } catch (_error) {
            failures += 1;
            const stale = el('soundLocationStale');
            if (stale && state) stale.hidden = false;
            if (notice && !state) {
                notice.hidden = false;
                notice.textContent = 'Тимчасово не вдалося отримати стан колонок. ';
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.className = 'btn-outline';
                retry.textContent = 'Повторити';
                retry.onclick = () => { retry.disabled = true; refresh(); };
                notice.append(retry);
            }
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
                if (!await confirmAction(`Перемкнути звук локації на «${button.dataset.name}»? Музика на поточному ПК зупиниться.`, 'Перемкнути')) return;
                await send('select', { requestId: requestId(), targetId: button.dataset.select }, 'Перемикання ПК');
            } else if (button.dataset.music) {
                const body = { requestId: requestId(), action: button.dataset.music };
                if (button.dataset.value !== undefined) body.value = Number(button.dataset.value);
                await send('music', body, 'Музика');
            } else if (button.dataset.item) {
                await announceItem(button.dataset.item, button.dataset.name);
            } else if (button.dataset.unpin) {
                await unpinItem(Number(button.dataset.unpin), button.dataset.name);
            } else if (button.dataset.slot) {
                const slot = Number(button.dataset.slot);
                if (!await confirmAction(`Запустити оголошення «${button.dataset.name}» на локації?`, 'Запустити')) return;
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

    el('soundLocationImportStart')?.addEventListener('click', event => {
        event.stopPropagation();
        startImport();
    });
    el('soundLocationImportSource')?.addEventListener('change', () => renderImport());

    const generateForm = el('soundLocationGenerate');
    if (generateForm) {
        generateForm.addEventListener('submit', event => {
            event.preventDefault();
            const submitter = event.submitter || document.activeElement;
            generateAnnouncement(!!(submitter && submitter.dataset && submitter.dataset.generate === 'start'));
        });
        el('soundLocationGenerateText').addEventListener('input', updateCount);
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { clearTimeout(timer); timer = null; } else if (!timer) refresh();
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
    else refresh();
})();
