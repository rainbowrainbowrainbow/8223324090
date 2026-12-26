/**
 * Sound settings panel («Звуки та сповіщення») for the personal settings tab.
 * All state lives in SoundEngine (and, through it, on the server per user);
 * this file only draws controls and forwards changes.
 */
(function (global) {
    'use strict';
    if (global.SoundSettingsUI) return;

    var SOUNDS = [
        { kind: 'message-dm', label: 'Особисте повідомлення', hint: 'Вхідне повідомлення в особистому чаті', group: 'chat' },
        { kind: 'message-group', label: 'Повідомлення в групі', hint: 'Група, канал, кімната або чат бронювання, навіть коли розмова відкрита', group: 'chat' },
        { kind: 'message-sent', label: 'Повідомлення надіслано', hint: 'Після підтвердження сервером', group: 'chat' },
        { kind: 'mention', label: 'Згадка або відповідь вам', hint: '@згадка чи відповідь на ваше повідомлення', group: 'chat' },
        { kind: 'error', label: 'Помилка', hint: 'Не вдалося надіслати або виконати важливу дію', group: 'chat' },
        { kind: 'task-new', label: 'Нова задача', hint: 'Вам призначили задачу або додали співвиконавцем', group: 'tasks' },
        { kind: 'urgent', label: 'Термінове', hint: 'Термінова задача або критична подія для вас', group: 'tasks' },
        { kind: 'task-complete', label: 'Задачу виконано', hint: 'Ви успішно завершили задачу', group: 'tasks' },
        { kind: 'reminder', label: 'Нагадування', hint: 'Спрацювало нагадування по задачі', group: 'reminders' }
    ];
    var THEMES = [
        { id: 'prism', label: 'Призма' },
        { id: 'rock', label: 'Яскрава' },
        { id: 'classic', label: 'Класична' },
        { id: 'subtle', label: 'Тиха' }
    ];
    var VOLUME_GROUPS = [
        { id: 'chat', label: 'Чати' },
        { id: 'tasks', label: 'Задачі' },
        { id: 'reminders', label: 'Нагадування' }
    ];
    // Two separate switches: chat sounds, and everything else (tasks and reminders).
    var SOUND_GROUPS = [
        { id: 'chat', label: 'Звуки чату', hint: 'Повідомлення, згадки й помилки надсилання' },
        { id: 'other', label: 'Інші звуки CRM', hint: 'Задачі та нагадування' }
    ];
    var CHANNEL_MODES = [
        { id: 'all', label: 'Усі повідомлення' },
        { id: 'mentions', label: 'Лише згадки' },
        { id: 'none', label: 'Без звуку' }
    ];

    var PUSH_TEXT_HINT = 'Текст повідомлення й назва задачі на екрані телефона. Якщо вимкнути, видно лише, хто написав і де';

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function pct(v) { return Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 100); }

    function switchGroup(group) { return group === 'chat' ? 'chat' : 'other'; }
    function canOpenChatSettings() {
        if (global.CrmChatApp && global.CrmChatApp.active && !global.CrmChatApp.crmMode) return false;
        try { return typeof global.canAccessPage === 'function' && !!global.canAccessPage('/chat-settings'); } catch (err) { return false; }
    }

    function engine() { return global.SoundEngine && global.SoundEngine.getPrefs ? global.SoundEngine : null; }

    function render(prefs) {
        var themeOptions = THEMES.map(function (t) {
            return '<option value="' + t.id + '"' + (prefs.theme === t.id ? ' selected' : '') + '>' + t.label + '</option>';
        }).join('');
        var volumeRows = VOLUME_GROUPS.map(function (g) {
            return '<label class="snd-row" data-snd-needs="' + switchGroup(g.id) + '"><span>' + g.label + '</span>'
                + '<input type="range" min="0" max="100" step="5" value="' + pct(prefs.volumes[g.id]) + '" data-snd-volume="' + g.id + '" aria-label="Гучність: ' + g.label + '">'
                + '<output>' + pct(prefs.volumes[g.id]) + '%</output></label>';
        }).join('');
        var groupRows = SOUND_GROUPS.map(function (g) {
            return '<label class="snd-switch" data-snd-needs="master"><input type="checkbox" data-snd-group="' + g.id + '"' + (prefs.groups[g.id] ? ' checked' : '') + '>'
                + '<span class="snd-switch-track" aria-hidden="true"></span><span class="snd-sound-text"><b>' + g.label + '</b><small>' + g.hint + '</small></span></label>';
        }).join('');
        var soundRows = SOUNDS.map(function (s) {
            var id = 'snd-kind-' + s.kind;
            return '<li class="snd-sound" data-snd-needs="' + switchGroup(s.group) + '">'
                + '<label class="snd-switch"><input type="checkbox" id="' + id + '" data-snd-kind="' + s.kind + '"' + (prefs.kinds[s.kind] ? ' checked' : '') + '>'
                + '<span class="snd-switch-track" aria-hidden="true"></span>'
                + '<span class="snd-sound-text"><b>' + esc(s.label) + '</b><small>' + esc(s.hint) + '</small></span></label>'
                + '<button type="button" class="snd-preview" data-snd-preview="' + s.kind + '" aria-label="Прослухати: ' + esc(s.label) + '">▶ Прослухати</button>'
                + '</li>';
        }).join('');
        return '<div class="snd-head"><div><span class="profile-kicker">Звуки та сповіщення</span>'
            + '<h3 id="soundSettingsHeading">Звуки CRM</h3></div></div>'
            + '<p class="snd-note">Видимі сповіщення залишаються, навіть коли звук вимкнено. Налаштування зберігаються для вашого акаунта на всіх пристроях.</p>'
            + '<div class="snd-block">'
            + '<label class="snd-switch snd-master"><input type="checkbox" data-snd-master' + (prefs.enabled ? ' checked' : '') + '>'
            + '<span class="snd-switch-track" aria-hidden="true"></span><span class="snd-sound-text"><b>Звуки увімкнено</b><small>Головний вимикач усіх звуків CRM</small></span></label>'
            + '<p class="snd-state" data-snd-state role="status" hidden></p>'
            + groupRows
            + '<label class="snd-row" data-snd-needs="master"><span>Гучність</span><input type="range" min="0" max="100" step="5" value="' + pct(prefs.volume) + '" data-snd-volume="master" aria-label="Загальна гучність">'
            + '<output>' + pct(prefs.volume) + '%</output></label>'
            + '<label class="snd-row" data-snd-needs="master"><span>Тема</span><select data-snd-theme aria-label="Тема звуків">' + themeOptions + '</select></label>'
            + '<div class="snd-actions" data-snd-needs="master"><button type="button" class="snd-preview" data-snd-preview="message-dm">▶ Прослухати</button></div>'
            + '</div>'
            + '<div class="snd-block"><h4>Сповіщення на телефоні</h4>'
            + '<p class="snd-note">Коли CRM закрита, звук і вигляд сповіщення задає сам телефон, а не CRM. Гучність вище діє лише для відкритої CRM.</p>'
            + '<label class="snd-switch"><input type="checkbox" data-push-text disabled><span class="snd-switch-track" aria-hidden="true"></span>'
            + '<span class="snd-sound-text"><b>Показувати текст у сповіщеннях</b><small data-push-text-note role="status">' + PUSH_TEXT_HINT + '</small></span></label>'
            + '<div class="snd-actions">'
            + '<button type="button" class="snd-preview" data-snd-push-check>Перевірити сповіщення</button>'
            + (canOpenChatSettings() ? '<a class="snd-preview snd-link" href="/chat-settings">Налаштування чату</a>' : '')
            + '</div></div>'
            + '<div class="snd-block"><h4>Гучність за розділами</h4>' + volumeRows + '</div>'
            + '<div class="snd-block"><h4>Режими</h4>'
            + '<label class="snd-switch"><input type="checkbox" data-snd-dnd' + (prefs.dnd ? ' checked' : '') + '><span class="snd-switch-track" aria-hidden="true"></span>'
            + '<span class="snd-sound-text"><b>Не турбувати</b><small>Повністю без звуків, поки режим увімкнено</small></span></label>'
            + '<label class="snd-switch"><input type="checkbox" data-snd-important' + (prefs.importantOnly ? ' checked' : '') + '><span class="snd-switch-track" aria-hidden="true"></span>'
            + '<span class="snd-sound-text"><b>Тільки важливе</b><small>Лише згадки, нові та термінові задачі, нагадування й помилки</small></span></label></div>'
            + '<div class="snd-block"><h4>Окремі звуки</h4><ul class="snd-sounds">' + soundRows + '</ul></div>'
            + '<details class="snd-block snd-channels" data-snd-channels><summary>Звук у окремих чатах</summary>'
            + '<p class="snd-note">Для кожного чату: усі повідомлення, лише згадки або без звуку. Повністю вимкнути сповіщення чату можна в самому чаті: «Ще» → «Вимкнути сповіщення для цього чату».</p>'
            + '<div data-snd-channel-list role="status">Завантаження…</div></details>';
    }

    function bind(root) {
        var e = engine();
        if (!e) return;
        function repaintValues() {
            var p = e.getPrefs();
            root.querySelectorAll('[data-snd-volume]').forEach(function (input) {
                var key = input.dataset.sndVolume;
                var v = pct(key === 'master' ? p.volume : p.volumes[key]);
                if (String(input.value) !== String(v)) input.value = v;
                if (input.nextElementSibling) input.nextElementSibling.textContent = v + '%';
            });
        }
        // Off means visibly off: whatever makes no sound now is dimmed and cannot be used.
        function paintAvailability() {
            var p = e.getPrefs();
            root.querySelectorAll('[data-snd-needs]').forEach(function (row) {
                var need = row.dataset.sndNeeds;
                var on = !!p.enabled && (need === 'master' || p.groups[need] !== false);
                row.classList.toggle('snd-off', !on);
                row.querySelectorAll('[data-snd-volume], [data-snd-theme], [data-snd-preview], [data-snd-group], [data-snd-kind]').forEach(function (el) { el.disabled = !on; });
            });
            var state = root.querySelector('[data-snd-state]');
            var text = !p.enabled ? 'Звуки вимкнено. Увімкніть їх, щоб змінити гучність і тему або прослухати.'
                : p.dnd ? 'Зараз діє «Не турбувати»: звуків не буде, доки режим увімкнено.' : '';
            state.hidden = !text;
            if (state.textContent !== text) state.textContent = text;
        }
        root.addEventListener('change', function (ev) {
            var t = ev.target;
            if (t.matches('[data-snd-master]')) e.setPrefs({ enabled: t.checked });
            else if (t.matches('[data-snd-group]')) { var g = {}; g[t.dataset.sndGroup] = t.checked; e.setPrefs({ groups: g }); }
            else if (t.matches('[data-snd-dnd]')) e.setPrefs({ dnd: t.checked });
            else if (t.matches('[data-snd-important]')) e.setPrefs({ importantOnly: t.checked });
            else if (t.matches('[data-snd-theme]')) { e.setPrefs({ theme: t.value }); e.preview('message-dm'); }
            else if (t.matches('[data-snd-kind]')) { var k = {}; k[t.dataset.sndKind] = t.checked; e.setPrefs({ kinds: k }); }
            else if (t.matches('[data-snd-channel]')) e.setChannelMode(t.dataset.sndChannel, t.value);
        });
        root.addEventListener('input', function (ev) {
            var t = ev.target;
            if (!t.matches('[data-snd-volume]')) return;
            var value = Number(t.value) / 100;
            var key = t.dataset.sndVolume;
            if (t.nextElementSibling) t.nextElementSibling.textContent = t.value + '%';
            if (key === 'master') e.setPrefs({ volume: value });
            else { var v = {}; v[key] = value; e.setPrefs({ volumes: v }); }
        });
        root.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-snd-preview]');
            if (btn) { e.unlock(); e.preview(btn.dataset.sndPreview); }
            if (ev.target.closest('[data-snd-push-check]') && global.CrmPushCheck) global.CrmPushCheck.open();
        });
        var channelsBox = root.querySelector('[data-snd-channels]');
        if (channelsBox) channelsBox.addEventListener('toggle', function () {
            if (channelsBox.open) loadChannels(root);
        });
        global.document.addEventListener('soundprefs:change', function () {
            if (!root.isConnected) return;
            var p = e.getPrefs();
            root.querySelector('[data-snd-master]').checked = p.enabled;
            root.querySelector('[data-snd-dnd]').checked = p.dnd;
            root.querySelector('[data-snd-important]').checked = p.importantOnly;
            root.querySelector('[data-snd-theme]').value = p.theme;
            root.querySelectorAll('[data-snd-kind]').forEach(function (i) { i.checked = !!p.kinds[i.dataset.sndKind]; });
            root.querySelectorAll('[data-snd-group]').forEach(function (i) { i.checked = p.groups[i.dataset.sndGroup] !== false; });
            repaintValues();
            paintAvailability();
        });
        paintAvailability();
    }

    function authHeaders() {
        try { if (typeof global.getAuthHeaders === 'function') return global.getAuthHeaders(false); } catch (err) { /* ignore */ }
        return {};
    }

    function loadChannels(root) {
        var host = root.querySelector('[data-snd-channel-list]');
        if (!host || host.dataset.loaded) return;
        var e = engine();
        fetch('/api/chat/channels', { headers: authHeaders(), credentials: 'same-origin' })
            .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
            .then(function (list) {
                var channels = Array.isArray(list) ? list : (list && list.channels) || [];
                host.dataset.loaded = '1';
                if (!channels.length) { host.textContent = 'Чатів поки немає.'; return; }
                host.removeAttribute('role');
                host.innerHTML = '<ul class="snd-sounds">' + channels.map(function (c) {
                    var name = c.displayName || c.name || ('Чат ' + c.id);
                    var mode = e.getChannelMode(c.id);
                    // The server mute wins, so the local choice is locked while it is on.
                    return '<li class="snd-sound' + (c.muted ? ' snd-off' : '') + '"><span class="snd-sound-text"><b>' + esc((c.isDm ? '' : '# ') + name) + '</b>'
                        + (c.muted ? '<small>Сповіщення вимкнено в чаті</small>' : '') + '</span>'
                        + '<select data-snd-channel="' + esc(c.id) + '"' + (c.muted ? ' disabled' : '') + ' aria-label="Звук чату ' + esc(name) + '">'
                        + CHANNEL_MODES.map(function (m) { return '<option value="' + m.id + '"' + (mode === m.id ? ' selected' : '') + '>' + m.label + '</option>'; }).join('')
                        + '</select></li>';
                }).join('') + '</ul>';
            })
            .catch(function () { host.textContent = 'Не вдалося завантажити список чатів. Спробуйте ще раз.'; });
    }

    function pushTextRequest(method, body) {
        var headers = Object.assign({}, authHeaders(), body ? { 'Content-Type': 'application/json' } : {});
        return fetch('/api/chat/preferences', { method: method, headers: headers, credentials: 'same-origin', body: body ? JSON.stringify(body) : undefined })
            .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); });
    }

    // Unlike sounds, this choice lives on the server only: the server decides what a push says.
    function bindPushText(root) {
        var box = root.querySelector('[data-push-text]');
        var note = root.querySelector('[data-push-text-note]');
        pushTextRequest('GET').then(function (data) {
            box.checked = !data.preferences.push_hide_text;
            box.disabled = false;
        }).catch(function () { note.textContent = 'Не вдалося завантажити це налаштування. Оновіть сторінку.'; });
        box.addEventListener('change', function () {
            box.disabled = true;
            pushTextRequest('PATCH', { pushHideText: !box.checked })
                .then(function () { note.textContent = PUSH_TEXT_HINT; })
                .catch(function () {
                    box.checked = !box.checked;
                    note.textContent = 'Не вдалося зберегти. Спробуйте ще раз.';
                })
                .then(function () { box.disabled = false; });
        });
    }

    var anchorDone = false;

    function mount(section) {
        var e = engine();
        if (!section) return;
        if (!e) { section.hidden = true; return; }
        if (section.dataset.sndMounted) return; // the page re-runs its listeners; bind this section once
        section.dataset.sndMounted = '1';
        section.hidden = false;
        section.classList.add('snd-settings');
        section.setAttribute('aria-labelledby', 'soundSettingsHeading');
        section.innerHTML = render(e.getPrefs());
        bind(section);
        bindPushText(section);
        if (anchorDone || global.location.hash !== '#sound-settings') return;
        anchorDone = true;
        if (section.closest('details')) section.closest('details').open = true;
        section.scrollIntoView({ block: 'start' });
    }

    global.SoundSettingsUI = { mount: mount, SOUNDS: SOUNDS };
})(typeof window !== 'undefined' ? window : globalThis);
