/**
 * sound-engine.js — CRM sound engine v29.0.0
 * Themes: prism (WAV, default), rock, classic, subtle (Web Audio synth).
 * SoundPolicy is a pure decision layer (mapping, priority, dedupe,
 * defaults) so it can be unit-tested in Node; SoundEngine is the browser player.
 */
(function (global) {
    'use strict';

    // ─── POLICY (pure, no DOM) ────────────────────────────────────────────────
    var KINDS = ['message-sent', 'message-dm', 'message-group', 'mention', 'task-new', 'reminder', 'urgent', 'error', 'task-complete'];
    var THEMES = ['prism', 'rock', 'classic', 'subtle'];
    var DEFAULT_THEME = 'prism';
    var DEFAULT_KINDS = {
        'message-sent': false,
        'message-dm': true,
        'message-group': true,
        'mention': true,
        'task-new': true,
        'reminder': true,
        'urgent': true,
        'error': true,
        'task-complete': false
    };
    // Which volume slider scales a sound: chats, tasks or reminders.
    var KIND_GROUP = {
        'message-sent': 'chat', 'message-dm': 'chat', 'message-group': 'chat', 'mention': 'chat', 'error': 'chat',
        'task-new': 'tasks', 'urgent': 'tasks', 'task-complete': 'tasks',
        'reminder': 'reminders'
    };
    // The two profile toggles: «Звуки чату» and «Інші звуки CRM» (tasks, reminders).
    var SOUND_GROUPS = ['chat', 'other'];
    function soundGroup(kind) { return KIND_GROUP[kind] === 'chat' ? 'chat' : 'other'; }
    // «Тільки важливе» keeps these only.
    var IMPORTANT = { 'mention': true, 'task-new': true, 'urgent': true, 'reminder': true, 'error': true };
    var INCOMING_CHAT = { 'message-dm': true, 'message-group': true, 'mention': true };
    // Higher wins when several candidates describe the same event.
    var PRIORITY = { 'urgent': 90, 'error': 80, 'mention': 70, 'reminder': 60, 'task-new': 50, 'message-dm': 40, 'message-group': 30, 'task-complete': 20, 'message-sent': 10 };
    var CHANNEL_MODES = ['all', 'mentions', 'none'];
    var URGENT_PRIORITIES = { urgent: true, critical: true, high_urgent: true, emergency: true, 'терміново': true, 'критичний': true };
    var DEDUPE_WINDOW_MS = 8000;
    var DEFAULT_MASTER_VOLUME = 1;
    // The default before the louder one. A saved row always holds a volume, so this value without
    // `volumeSet` means "never touched the slider" and follows the current default.
    var OLD_DEFAULT_VOLUME = 0.6;
    // The Prism files peak at 12-44% of full scale. A full slider brings each one near the limit;
    // lower positions are boosted less, so a quiet setting stays quiet.
    var TARGET_PEAK = 0.95;
    var MAX_BOOST = 4;

    function clamp01(v, fallback) {
        var n = Number(v);
        if (!isFinite(n)) return fallback;
        return Math.max(0, Math.min(1, n));
    }

    // Playback gain for a slider volume and the loudest sample of the sound; peak * gain never exceeds 1.
    function outputGain(volume, peak) {
        var v = clamp01(volume, DEFAULT_MASTER_VOLUME);
        var boost = peak > 0 ? Math.max(1, Math.min(MAX_BOOST, TARGET_PEAK / peak)) : 1;
        return v * (1 + (boost - 1) * v);
    }

    function defaultPrefs() {
        return {
            theme: DEFAULT_THEME,
            enabled: true,
            volume: DEFAULT_MASTER_VOLUME,
            volumes: { chat: 1, tasks: 1, reminders: 1 },
            groups: { chat: true, other: true },
            kinds: Object.assign({}, DEFAULT_KINDS),
            dnd: false,
            importantOnly: false,
            channels: {}
        };
    }

    // Accepts anything (server row, localStorage, user input) and returns a safe object.
    function normalizePrefs(raw) {
        var d = defaultPrefs();
        raw = raw && typeof raw === 'object' ? raw : {};
        var out = d;
        if (THEMES.indexOf(raw.theme) !== -1) out.theme = raw.theme;
        if (raw.enabled !== undefined) out.enabled = !!raw.enabled;
        out.volume = clamp01(raw.volume, d.volume);
        if (raw.volumeSet === true) out.volumeSet = true;
        else if (out.volume === OLD_DEFAULT_VOLUME) out.volume = DEFAULT_MASTER_VOLUME;
        var groups = raw.groups && typeof raw.groups === 'object' ? raw.groups : {};
        SOUND_GROUPS.forEach(function (g) { if (groups[g] !== undefined) out.groups[g] = !!groups[g]; });
        var vols = raw.volumes && typeof raw.volumes === 'object' ? raw.volumes : {};
        out.volumes = {
            chat: clamp01(vols.chat, 1),
            tasks: clamp01(vols.tasks, 1),
            reminders: clamp01(vols.reminders, 1)
        };
        var kinds = raw.kinds && typeof raw.kinds === 'object' ? raw.kinds : {};
        KINDS.forEach(function (k) { if (kinds[k] !== undefined) out.kinds[k] = !!kinds[k]; });
        if (raw.dnd !== undefined) out.dnd = !!raw.dnd;
        if (raw.importantOnly !== undefined) out.importantOnly = !!raw.importantOnly;
        var channels = raw.channels && typeof raw.channels === 'object' ? raw.channels : {};
        Object.keys(channels).slice(0, 500).forEach(function (id) {
            if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && CHANNEL_MODES.indexOf(channels[id]) !== -1 && channels[id] !== 'all') {
                out.channels[id] = channels[id];
            }
        });
        return out;
    }

    function resolveKind(candidates) {
        var best = null;
        (candidates || []).forEach(function (k) {
            if (PRIORITY[k] === undefined) return;
            if (best === null || PRIORITY[k] > PRIORITY[best]) best = k;
        });
        return best;
    }

    function isUrgentPriority(value) {
        return !!URGENT_PRIORITIES[String(value || '').trim().toLowerCase()];
    }

    // Incoming chat message -> sound kind (mention wins over dm/group).
    function classifyMessage(ev) {
        ev = ev || {};
        if (ev.isOwn) return null;
        if (ev.mentioned || ev.replyToMe) return 'mention';
        return ev.isDm ? 'message-dm' : 'message-group';
    }

    function newState() {
        return { seen: {} };
    }

    function prune(state, now) {
        Object.keys(state.seen).forEach(function (k) { if (now - state.seen[k] > DEDUPE_WINDOW_MS * 2) delete state.seen[k]; });
    }

    // Decide whether to play. Mutates `state` only when the answer is play=true.
    // ev: { kind, channelId, key, isOwn, viewing, channelMuted, forced }
    function decide(prefs, ev, state, now) {
        var deny = function (reason) { return { play: false, reason: reason, kind: ev && ev.kind || null, volume: 0 }; };
        if (!ev || KINDS.indexOf(ev.kind) === -1) return deny('unknown-kind');
        prefs = prefs || defaultPrefs();
        state = state || newState();
        now = now === undefined ? Date.now() : now;
        var kind = ev.kind;
        if (!prefs.enabled) return deny('master-off');
        if (prefs.dnd) return deny('dnd');
        if (prefs.groups && prefs.groups[soundGroup(kind)] === false) return deny('group-off');
        if (!prefs.kinds[kind]) return deny('kind-off');
        if (prefs.importantOnly && !IMPORTANT[kind]) return deny('important-only');
        if (INCOMING_CHAT[kind]) {
            if (ev.isOwn) return deny('own-message');
            var mode = (ev.channelId !== undefined && ev.channelId !== null) ? prefs.channels[String(ev.channelId)] : undefined;
            // The server mute («Вимкнути сповіщення для цього чату») wins; only a stricter local mode adds to it.
            if (!mode) mode = 'all';
            if (ev.channelMuted && mode === 'all') mode = 'mentions';
            if (mode === 'none') return deny('channel-none');
            if (mode === 'mentions' && kind !== 'mention') return deny('channel-mentions-only');
        }
        var key = ev.key ? String(ev.key) : null;
        if (key) {
            prune(state, now);
            if (state.seen[key] !== undefined && now - state.seen[key] < DEDUPE_WINDOW_MS) return deny('duplicate');
        }
        if (key) state.seen[key] = now;
        var volume = clamp01(prefs.volume, DEFAULT_MASTER_VOLUME) * clamp01(prefs.volumes[KIND_GROUP[kind]], 1);
        return { play: true, reason: 'ok', kind: kind, volume: volume };
    }

    var SoundPolicy = {
        KINDS: KINDS, THEMES: THEMES, DEFAULT_THEME: DEFAULT_THEME, DEFAULT_KINDS: DEFAULT_KINDS,
        KIND_GROUP: KIND_GROUP, soundGroup: soundGroup, outputGain: outputGain, IMPORTANT: IMPORTANT, PRIORITY: PRIORITY, CHANNEL_MODES: CHANNEL_MODES,
        DEDUPE_WINDOW_MS: DEDUPE_WINDOW_MS, DEFAULT_MASTER_VOLUME: DEFAULT_MASTER_VOLUME,
        defaultPrefs: defaultPrefs, normalizePrefs: normalizePrefs, resolveKind: resolveKind,
        isUrgentPriority: isUrgentPriority, classifyMessage: classifyMessage, newState: newState, decide: decide
    };
    if (typeof module !== 'undefined' && module.exports) module.exports.SoundPolicy = SoundPolicy;
    global.SoundPolicy = SoundPolicy;

    // ─── ENGINE (browser) ─────────────────────────────────────────────────────
    var DEFAULT_TASK_SETTINGS = {
        enabled: true,
        volume: 0.4,
        theme: 'subtle'
    };
    var TASK_SOUND_THEMES = ['rock', 'classic', 'subtle'];
    var PREFS_KEY = 'eg_sound_prefs';
    var CLAIMS_KEY = 'eg_sound_claims';
    var WAV_BASE = 'sounds/prism/';
    var VIEW_CLAIM_GRACE_MS = 60; // a tab that is not viewing the chat waits so the viewing tab's claim lands first
    var CLAIM_LOCK_MS = 2000; // by then the claim itself has reached every tab
    var MESSAGE_DEFER_MS = 180; // lets a server «mention» event for the same message win
    var SERVER_URL = '/api/sound-settings';
    // Legacy play() names -> prism kinds. connect/disconnect/reaction stay silent in every theme now.
    var LEGACY_NAME_TO_KIND = {
        'message-new': 'message-dm', 'mention': 'mention', 'error': 'error',
        'task-new': 'task-new', 'task-complete': 'task-complete'
    };
    var LEGACY_SYNTH = {
        'message-dm': 'message-new', 'message-group': 'message-new', 'message-sent': 'message-sent', 'mention': 'mention',
        'error': 'error', 'task-new': 'task-new', 'reminder': 'task-new', 'urgent': 'task-new', 'task-complete': 'task-complete'
    };

    var SoundEngine = {
        ctx: null,
        enabled: true,
        volume: DEFAULT_MASTER_VOLUME,
        theme: DEFAULT_THEME,
        prefs: defaultPrefs(),
        taskSettings: Object.assign({}, DEFAULT_TASK_SETTINGS),
        _state: newState(),
        _tabId: Math.random().toString(36).slice(2),
        _buffers: {},      // kind -> AudioBuffer
        _peaks: {},        // kind -> loudest sample of that buffer (0..1)
        _raw: {},          // kind -> Promise<ArrayBuffer>
        _htmlAudio: {},    // kind -> HTMLAudioElement (fallback)
        _pending: {},      // message id -> timer (deferred message sound)
        _mentionSeen: {},  // message id -> ts
        _serverLoaded: false,
        _ownerUid: null,        // user the in-memory prefs are known to belong to (set after the server answers)
        _explicitChange: false, // this page lifetime the user changed settings on purpose
        _saveTimer: null,
        _gestureBound: false,
        lastDecision: null,

        init: function () {
            if (this._inited) return;
            this._inited = true;
            this._loadPrefs();
            this._loadTaskSettings();
            this._bindGesture();
            this.preload();
            this._bindFlush();
            this.syncFromServer();
        },

        _getCtx: function () {
            if (!this.ctx) {
                try {
                    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
                } catch (e) {
                    console.warn('[SoundEngine] Web Audio API not supported');
                    return null;
                }
            }
            if (this.ctx.state === 'suspended') {
                try { this.ctx.resume(); } catch (e) { /* ignore */ }
            }
            return this.ctx;
        },

        // Call from a user gesture (also bound automatically on first tap/click/key).
        unlock: function () {
            var ctx = this._getCtx();
            if (ctx) this._decodeAll();
        },

        _bindGesture: function () {
            if (this._gestureBound || typeof document === 'undefined') return;
            this._gestureBound = true;
            var self = this;
            var handler = function () {
                ['pointerdown', 'keydown', 'touchstart'].forEach(function (n) { document.removeEventListener(n, handler, true); });
                self.unlock();
            };
            ['pointerdown', 'keydown', 'touchstart'].forEach(function (n) { document.addEventListener(n, handler, true); });
        },

        // ─── Preferences (localStorage + server) ─────────────────────────────
        _currentUserId: function () {
            try {
                if (typeof AppState !== 'undefined' && AppState && AppState.currentUser && AppState.currentUser.id) return String(AppState.currentUser.id);
            } catch (e) { /* ignore */ }
            return null;
        },

        _applyPrefs: function (prefs) {
            this.prefs = normalizePrefs(prefs);
            this.enabled = this.prefs.enabled;
            this.volume = this.prefs.volume;
            this.theme = this.prefs.theme;
        },

        // Legacy chat_sound_settings is written only after an explicit user change,
        // so its presence means the user chose a theme; keep their old behaviour (all sounds on).
        _migrateLegacy: function () {
            var prefs = defaultPrefs();
            try {
                var saved = localStorage.getItem('chat_sound_settings');
                if (saved) {
                    var s = JSON.parse(saved) || {};
                    if (THEMES.indexOf(s.theme) !== -1) prefs.theme = s.theme;
                    if (s.enabled !== undefined) prefs.enabled = !!s.enabled;
                    if (s.volume !== undefined) prefs.volume = clamp01(s.volume, prefs.volume);
                    if (prefs.theme !== 'prism') {
                        KINDS.forEach(function (k) { prefs.kinds[k] = true; });
                    }
                }
                var task = localStorage.getItem('task_sound_settings');
                if (task && JSON.parse(task).enabled === false) {
                    prefs.kinds['task-new'] = false; prefs.kinds['urgent'] = false; prefs.kinds['task-complete'] = false;
                }
            } catch (e) { /* ignore */ }
            return prefs;
        },

        _loadPrefs: function () {
            var raw = null;
            try { raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch (e) { raw = null; }
            var uid = this._currentUserId();
            // Stored prefs are trusted only when stamped with the signed-in user. While the user is still
            // unknown (page just loaded) they shape local behaviour tentatively; syncFromServer() verifies
            // the owner before anything is uploaded.
            var ownedByMe = raw && raw.prefs && raw.uid && uid && String(raw.uid) === uid;
            var tentative = raw && raw.prefs && !uid;
            if (ownedByMe || tentative) {
                this._applyPrefs(raw.prefs);
            } else {
                this._applyPrefs(this._migrateLegacy());
            }
        },

        _persistLocal: function () {
            try {
                localStorage.setItem(PREFS_KEY, JSON.stringify({ uid: this._ownerUid || this._currentUserId(), prefs: this.prefs }));
            } catch (e) { /* ignore */ }
        },

        getPrefs: function () { return normalizePrefs(this.prefs); },

        // patch: partial prefs (shallow merge of volumes/kinds/channels). Persists locally and to the server.
        setPrefs: function (patch, options) {
            var cur = this.getPrefs();
            patch = patch || {};
            var merged = Object.assign({}, cur, patch);
            if (patch.volumes) merged.volumes = Object.assign({}, cur.volumes, patch.volumes);
            if (patch.volume !== undefined && clamp01(patch.volume, cur.volume) !== cur.volume) merged.volumeSet = true;
            if (patch.groups) merged.groups = Object.assign({}, cur.groups, patch.groups);
            if (patch.kinds) merged.kinds = Object.assign({}, cur.kinds, patch.kinds);
            if (patch.channels) merged.channels = patch.channels;
            this._applyPrefs(merged);
            this._persistLocal();
            if (!options || options.sync !== false) { this._explicitChange = true; this._scheduleServerSave(); }
            try { document.dispatchEvent(new CustomEvent('soundprefs:change', { detail: this.getPrefs() })); } catch (e) { /* ignore */ }
            return this.getPrefs();
        },

        setChannelMode: function (channelId, mode) {
            var channels = Object.assign({}, this.prefs.channels);
            if (mode === "all" || CHANNEL_MODES.indexOf(mode) === -1) delete channels[String(channelId)];
            else channels[String(channelId)] = mode;
            return this.setPrefs({ channels: channels });
        },
        getChannelMode: function (channelId) { return this.prefs.channels[String(channelId)] || 'all'; },

        // Legacy API used by the chat popover: theme/enabled/volume fields.
        saveSettings: function () {
            this.setPrefs({ theme: this.theme, enabled: this.enabled, volume: this.volume });
        },

        _authHeaders: function (json) {
            try {
                if (typeof getAuthHeaders === 'function') return getAuthHeaders(!!json);
            } catch (e) { /* ignore */ }
            return null;
        },

        syncFromServer: function () {
            var self = this;
            var headers = this._authHeaders(false);
            if (!headers || !headers.Authorization || typeof fetch !== 'function') return Promise.resolve(null);
            return fetch(SERVER_URL, { headers: headers }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
                if (!data || data.success === false) return null;
                self._serverLoaded = true;
                var uid = data.userId != null ? String(data.userId) : self._currentUserId();
                if (uid) self._ownerUid = uid;
                var changed = function () { try { document.dispatchEvent(new CustomEvent('soundprefs:change', { detail: self.getPrefs() })); } catch (e) { /* ignore */ } };
                if (data.settings) {
                    self._applyPrefs(data.settings);
                    self._persistLocal();
                    changed();
                } else if (uid && (self._ownsLocalPrefs(uid) || self._explicitChange)) {
                    // First server copy of settings that belong to this user.
                    self._persistLocal();
                    self._scheduleServerSave();
                } else {
                    // Nothing proves the local copy is this user's (other account on this browser, or only the
                    // old unowned chat_sound_settings key): behave from defaults/legacy, upload nothing.
                    self._applyPrefs(self._migrateLegacy());
                    changed();
                }
                return data;
            }).catch(function () { return null; });
        },

        _ownsLocalPrefs: function (uid) {
            try {
                var raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
                return !!(raw && raw.prefs && raw.uid && String(raw.uid) === String(uid));
            } catch (e) { return false; }
        },

        _putSettings: function (keepalive) {
            var headers = this._authHeaders(true);
            if (!headers || !headers.Authorization || typeof fetch !== 'function') return;
            if (!(this._ownerUid || this._currentUserId())) return; // owner unknown: never upload
            var init = { method: 'PUT', headers: headers, body: JSON.stringify({ settings: this.getPrefs() }) };
            if (keepalive) init.keepalive = true;
            fetch(SERVER_URL, init).catch(function () { /* local copy stays */ });
        },

        _scheduleServerSave: function () {
            var self = this;
            clearTimeout(this._saveTimer);
            this._saveTimer = setTimeout(function () { self._saveTimer = null; self._putSettings(false); }, 600);
        },

        // A pending debounced save must not be lost when the user leaves the page.
        _flushSave: function () {
            if (!this._saveTimer) return;
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
            this._putSettings(true);
        },

        _bindFlush: function () {
            if (typeof window === 'undefined' || !window.addEventListener) return;
            var self = this;
            window.addEventListener('pagehide', function () { self._flushSave(); });
            if (typeof document !== 'undefined') {
                document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') self._flushSave(); });
            }
        },

        // ─── WAV loading (fetch once, decode once, cache) ───────────────────
        _wavUrl: function (kind) {
            var base = (typeof document !== 'undefined' && document.baseURI) ? document.baseURI : '';
            try { return new URL(WAV_BASE + kind + '.wav', base || undefined).href; } catch (e) { return WAV_BASE + kind + '.wav'; }
        },

        preload: function () {
            var self = this;
            if (typeof fetch !== 'function') return;
            KINDS.forEach(function (kind) {
                if (self._raw[kind]) return;
                self._raw[kind] = fetch(self._wavUrl(kind)).then(function (r) {
                    if (!r.ok) throw new Error('HTTP ' + r.status);
                    return r.arrayBuffer();
                }).catch(function (e) { delete self._raw[kind]; return null; });
            });
        },

        _decodeAll: function () {
            var self = this;
            var ctx = this.ctx;
            if (!ctx) return;
            this.preload();
            KINDS.forEach(function (kind) {
                if (self._buffers[kind] || !self._raw[kind]) return;
                self._raw[kind].then(function (ab) {
                    if (!ab || self._buffers[kind]) return;
                    var copy = ab.slice(0);
                    var done = function (buf) { if (buf) self._buffers[kind] = buf; };
                    try {
                        var p = ctx.decodeAudioData(copy, done, function () { /* fallback to HTMLAudio */ });
                        if (p && p.then) p.then(done, function () { /* ignore */ });
                    } catch (e) { /* ignore */ }
                });
            });
        },

        _peakOf: function (kind) {
            if (this._peaks[kind] === undefined) {
                var peak = 0;
                try {
                    var data = this._buffers[kind].getChannelData(0);
                    for (var i = 0; i < data.length; i++) { var a = Math.abs(data[i]); if (a > peak) peak = a; }
                } catch (e) { peak = 0; }
                this._peaks[kind] = peak;
            }
            return this._peaks[kind];
        },

        _playWav: function (kind, volume) {
            var ctx = this._getCtx();
            var buf = this._buffers[kind];
            if (ctx && buf && ctx.state === 'running') {
                var src = ctx.createBufferSource();
                var gain = ctx.createGain();
                src.buffer = buf;
                gain.gain.value = outputGain(volume, this._peakOf(kind));
                src.connect(gain);
                gain.connect(ctx.destination);
                src.start(0);
                return true;
            }
            // Fallback: HTMLAudio (also covers a buffer that is not decoded yet).
            try {
                var el = this._htmlAudio[kind];
                if (!el) { el = new Audio(this._wavUrl(kind)); this._htmlAudio[kind] = el; }
                var node = el.cloneNode();
                node.volume = Math.max(0, Math.min(1, volume));
                var pr = node.play();
                if (pr && pr.catch) pr.catch(function () { /* autoplay blocked until a gesture */ });
                return true;
            } catch (e) { return false; }
        },

        // ─── Cross-tab claim: one sound per device ──────────────────────────
        _claim: function (key) {
            if (!key) return true;
            var now = Date.now();
            try {
                var map = JSON.parse(localStorage.getItem(CLAIMS_KEY) || '{}') || {};
                Object.keys(map).forEach(function (k) { if (now - (map[k].t || 0) > DEDUPE_WINDOW_MS * 2) delete map[k]; });
                var cur = map[key];
                if (cur && cur.id !== this._tabId && now - cur.t < DEDUPE_WINDOW_MS) return false;
                map[key] = { id: this._tabId, t: now };
                localStorage.setItem(CLAIMS_KEY, JSON.stringify(map));
                var check = JSON.parse(localStorage.getItem(CLAIMS_KEY) || '{}')[key];
                return !check || check.id === this._tabId;
            } catch (e) { return true; }
        },

        // ─── Public event API ──────────────────────────────────────────────
        // ev: { kind, key, channelId, isOwn, viewing, channelMuted }. Returns the decision.
        emit: function (kind, ev) {
            ev = Object.assign({}, ev || {}, { kind: kind });
            var decision = decide(this.prefs, ev, this._state, Date.now());
            this.lastDecision = decision;
            if (!decision.play) return decision;
            if (!this._claim(ev.key || ('kind:' + kind + ':' + (ev.channelId || '')))) {
                decision = { play: false, reason: 'other-tab', kind: kind, volume: 0 };
                this.lastDecision = decision;
                return decision;
            }
            var self = this;
            this._onceForAllTabs(ev.key, function () { self._output(kind, decision.volume); });
            return decision;
        },

        // Two tabs are two processes: both can read the claims before either write arrives, and the message would
        // ring twice. A browser lock is given to one of them only.
        _onceForAllTabs: function (key, play) {
            var locks = key && typeof navigator !== 'undefined' && navigator.locks;
            if (!locks || !locks.request) { play(); return; }
            locks.request('eg-sound:' + key, { ifAvailable: true }, function (lock) {
                if (!lock) return undefined;
                play();
                return new Promise(function (resolve) { setTimeout(resolve, CLAIM_LOCK_MS); });
            }).catch(play);
        },

        _output: function (kind, volume) {
            if (this.theme === 'prism') {
                this._playWav(kind, volume);
                return;
            }
            // Legacy synth themes: one sound only, never together with WAV.
            var ctx = this._getCtx();
            if (!ctx) return;
            var name = LEGACY_SYNTH[kind];
            try {
                if (name.indexOf('task-') === 0) {
                    this._playTaskScoped(name, { enabled: true, volume: Math.min(1, volume / OLD_DEFAULT_VOLUME * 0.4), theme: TASK_SOUND_THEMES.indexOf(this.theme) !== -1 ? this.theme : 'subtle' });
                } else if (this.theme === 'rock') this._playRock(name);
                else if (this.theme === 'classic') this._playClassic(name);
                else this._playSubtle(name);
            } catch (e) { console.warn('[SoundEngine] play error:', e); }
        },

        // Listening to every sound regardless of toggles (settings «preview» buttons).
        preview: function (kind) {
            if (LEGACY_NAME_TO_KIND[kind]) kind = LEGACY_NAME_TO_KIND[kind];
            if (KINDS.indexOf(kind) === -1) return false;
            this.unlock();
            var volume = clamp01(this.prefs.volume, DEFAULT_MASTER_VOLUME) * clamp01(this.prefs.volumes[KIND_GROUP[kind]], 1);
            this._output(kind, Math.max(0.05, volume));
            return true;
        },

        // Incoming chat message. msg: { id, channelId, isDm, isOwn, mentioned, replyToMe, viewing, channelMuted }
        // A plain message sound is deferred briefly so a server mention event for the same id can replace it.
        incomingMessage: function (msg) {
            msg = msg || {};
            var kind = classifyMessage(msg);
            if (!kind) return null;
            var id = msg.id !== undefined && msg.id !== null ? String(msg.id) : null;
            var base = { channelId: msg.channelId, viewing: !!msg.viewing, channelMuted: !!msg.channelMuted, isOwn: !!msg.isOwn, key: id ? 'msg:' + id : null };
            if (id && base.viewing) this._claim(base.key);
            if (kind === 'mention') {
                if (id && this._pending[id]) { clearTimeout(this._pending[id]); delete this._pending[id]; }
                return this._emitAfterGrace('mention', base);
            }
            if (id && this._mentionSeen[id]) return null;
            var self = this;
            if (!id) return this.emit(kind, base);
            if (this._pending[id]) return null;
            this._pending[id] = setTimeout(function () {
                delete self._pending[id];
                self.emit(kind, base);
            }, MESSAGE_DEFER_MS);
            return { play: false, reason: 'deferred', kind: kind };
        },

        // Server mention event for a message (can arrive before or after chat:message).
        mentionEvent: function (msg) {
            msg = msg || {};
            var id = msg.id !== undefined && msg.id !== null ? String(msg.id) : null;
            if (id) {
                this._mentionSeen[id] = Date.now();
                var self = this;
                Object.keys(this._mentionSeen).forEach(function (k) { if (Date.now() - self._mentionSeen[k] > 60000) delete self._mentionSeen[k]; });
                if (this._pending[id]) { clearTimeout(this._pending[id]); delete this._pending[id]; }
            }
            var ev = { channelId: msg.channelId, viewing: !!msg.viewing, channelMuted: !!msg.channelMuted, isOwn: !!msg.isOwn, key: id ? 'msg:' + id : null };
            if (id && ev.viewing) this._claim(ev.key);
            return this._emitAfterGrace('mention', ev);
        },

        // A tab that is not viewing the chat gives the viewing tab a moment to claim the message first.
        _emitAfterGrace: function (kind, ev) {
            if (ev.viewing || !ev.key) return this.emit(kind, ev);
            var self = this;
            var key = ev.key;
            if (this._pending[key]) clearTimeout(this._pending[key]);
            this._pending[key] = setTimeout(function () { delete self._pending[key]; self.emit(kind, ev); }, VIEW_CLAIM_GRACE_MS);
            return { play: false, reason: 'deferred', kind: kind };
        },

        // Task sounds: urgent beats task-new when both describe the same task.
        taskEvent: function (task) {
            task = task || {};
            var kinds = ['task-new'];
            if (isUrgentPriority(task.priority) || task.urgent) kinds.push('urgent');
            var kind = resolveKind(kinds);
            var key = task.key || (task.notificationId ? 'task:n' + task.notificationId : (task.id ? 'task:' + task.id : null));
            return this.emit(kind, { key: key });
        },

        _normalizeSoundSettings: function (settings, defaults) {
            settings = settings || {};
            var volume = Number(settings.volume);
            if (!Number.isFinite(volume)) volume = defaults.volume;
            volume = Math.max(0, Math.min(1, volume));
            var theme = String(settings.theme || defaults.theme).trim();
            if (TASK_SOUND_THEMES.indexOf(theme) === -1) theme = defaults.theme;
            return {
                enabled: settings.enabled !== undefined ? Boolean(settings.enabled) : defaults.enabled,
                volume: volume,
                theme: theme
            };
        },

        _loadTaskSettings: function () {
            try {
                var saved = localStorage.getItem('task_sound_settings');
                this.taskSettings = this._normalizeSoundSettings(saved ? JSON.parse(saved) : {}, DEFAULT_TASK_SETTINGS);
            } catch (e) {
                this.taskSettings = Object.assign({}, DEFAULT_TASK_SETTINGS);
            }
        },

        saveTaskSettings: function (settings) {
            if (settings) this.configureTask(settings, { persist: false });
            try {
                localStorage.setItem('task_sound_settings', JSON.stringify(this.taskSettings));
            } catch (e) { /* ignore */ }
            return this.getTaskSettings();
        },

        configureTask: function (settings, options) {
            this.taskSettings = this._normalizeSoundSettings(
                Object.assign({}, this.taskSettings || DEFAULT_TASK_SETTINGS, settings || {}),
                DEFAULT_TASK_SETTINGS
            );
            if (!options || options.persist !== false) this.saveTaskSettings();
            return this.getTaskSettings();
        },

        getTaskSettings: function () {
            return Object.assign({}, this.taskSettings || DEFAULT_TASK_SETTINGS);
        },

        // Legacy entry point. Every call now goes through the policy; connect/disconnect/reaction/
        // message-sent are silent here (message-sent plays only on the outbox ack via emit()).
        play: function (name, channelId) {
            var kind = LEGACY_NAME_TO_KIND[name];
            if (!kind) return;
            this.emit(kind, { channelId: channelId });
        },

        playTask: function (name) {
            var kind = LEGACY_NAME_TO_KIND[name];
            if (kind) this.emit(kind, {});
        },

        // ─── SYNTH THEMES ────────────────────────────────────────────────────────


        _playTaskScoped: function (name, settings) {
            if (settings.theme === 'rock') {
                if (name === 'task-new') {
                    this._taskSoftChime(settings.volume, [523.25, 659.25], 0.34);
                    return;
                }
                this._taskTone(1320, 0.11, settings.volume, 'triangle');
                if (name === 'task-complete') {
                    setTimeout(this._taskTone.bind(this, 1760, 0.13, settings.volume, 'triangle'), 70);
                }
                return;
            }
            if (settings.theme === 'classic') {
                if (name === 'task-new') {
                    this._taskSoftChime(settings.volume, [587.33, 739.99], 0.32);
                    return;
                }
                this._taskTone(name === 'task-complete' ? 1050 : 780, 0.16, settings.volume, 'sine');
                return;
            }
            if (name === 'task-new') {
                this._taskSoftChime(settings.volume, [493.88, 659.25], 0.38);
                return;
            }
            this._taskTone(1050, 0.07, settings.volume, 'sine');
        },

        _taskSoftChime: function (volume, notes, duration) {
            var ctx = this.ctx;
            if (!ctx) return;
            var safeVolume = Math.max(0, Math.min(1, volume));
            var master = ctx.createGain();
            master.gain.setValueAtTime(0.0001, ctx.currentTime);
            master.gain.linearRampToValueAtTime(safeVolume * 0.18, ctx.currentTime + 0.035);
            master.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration + 0.18);
            master.connect(ctx.destination);
            (notes || [523.25, 659.25]).forEach(function (freq, index) {
                var start = ctx.currentTime + index * 0.085;
                var osc = ctx.createOscillator();
                var gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, start);
                gain.gain.setValueAtTime(0.0001, start);
                gain.gain.linearRampToValueAtTime(index === 0 ? 0.72 : 0.56, start + 0.025);
                gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
                osc.connect(gain);
                gain.connect(master);
                osc.start(start);
                osc.stop(start + duration + 0.02);
            });
        },

        _taskTone: function (freq, duration, volume, type) {
            var ctx = this.ctx;
            if (!ctx) return;
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            osc.type = type || 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)) * 0.5, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + duration + 0.01);
        },

        _playRock: function (name) {
            switch (name) {
                case 'message-new':    this._rockMessageNew(); break;
                case 'message-sent':   this._rockMessageSent(); break;
                case 'mention':        this._rockMention(); break;
                case 'connect':        this._rockConnect(); break;
                case 'disconnect':     this._rockDisconnect(); break;
                case 'error':          this._rockError(); break;
                case 'reaction':       this._rockReaction(); break;
                case 'task-new':       this._rockTaskNew(); break;
                case 'task-complete':  this._rockTaskComplete(); break;
                default:               this._rockMessageNew(); break;
            }
        },

        // message-new: 3 random guitar harmonic variants
        _rockMessageNew: function () {
            var variants = [
                this._rockHarmonic.bind(this, 880, 0.15),
                this._rockHarmonic.bind(this, 1100, 0.12),
                this._rockHarmonic.bind(this, 660, 0.18)
            ];
            variants[Math.floor(Math.random() * variants.length)]();
        },

        // message-sent: palm-muted strum — quiet, short
        _rockMessageSent: function () {
            this._rockHarmonic(440, 0.08, 15);
        },

        // mention: power chord — root + fifth + octave
        _rockMention: function () {
            var root = 220;
            var self = this;
            [root, root * 1.5, root * 2].forEach(function (freq, i) {
                setTimeout(function () {
                    self._rockHarmonic(freq, 0.35, 40);
                }, i * 25);
            });
        },

        // connect: 3-note intro lick (rising)
        _rockConnect: function () {
            var notes = [330, 440, 550];
            var self = this;
            notes.forEach(function (freq, i) {
                setTimeout(function () {
                    self._rockHarmonic(freq, 0.12, 20);
                }, i * 80);
            });
        },

        // disconnect: fade out chord
        _rockDisconnect: function () {
            this._rockHarmonic(330, 0.4, 10);
        },

        // error: dissonant stab — minor second
        _rockError: function () {
            var self = this;
            this._rockHarmonic(440, 0.15, 50);
            setTimeout(function () {
                self._rockHarmonic(466, 0.12, 50); // Bb — dissonant with A
            }, 30);
        },

        // reaction: bell harmonic — high ringing tone
        _rockReaction: function () {
            this._rockBell(1760, 0.2);
        },

        // task-new: snare hit simulation
        _rockTaskNew: function () {
            this._rockSnare();
        },

        // task-complete: short positive two-tone confirmation
        _rockTaskComplete: function () {
            var self = this;
            this._rockBell(1320, 0.12);
            setTimeout(function () {
                self._rockBell(1760, 0.16);
            }, 75);
        },

        // Base: guitar harmonic (pinch) with optional distortion
        _rockHarmonic: function (freq, duration, distAmt) {
            var ctx = this.ctx;
            if (!ctx) return;
            distAmt = distAmt || 30;
            duration = duration || 0.2;

            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            var distortion = ctx.createWaveShaper();

            distortion.curve = this._makeDistortionCurve(distAmt);

            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(freq, ctx.currentTime);
            // Slight pitch bend — more expressive
            osc.frequency.exponentialRampToValueAtTime(freq * 0.95, ctx.currentTime + duration);

            gain.gain.setValueAtTime(this.volume * 0.6, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

            osc.connect(distortion);
            distortion.connect(gain);
            gain.connect(ctx.destination);

            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + duration + 0.01);
        },

        // Bell harmonic — sine + overtone
        _rockBell: function (freq, duration) {
            var ctx = this.ctx;
            if (!ctx) return;

            var osc1 = ctx.createOscillator();
            var osc2 = ctx.createOscillator();
            var gain = ctx.createGain();

            osc1.type = 'sine';
            osc1.frequency.value = freq;
            osc2.type = 'sine';
            osc2.frequency.value = freq * 2.756; // inharmonic overtone → bell character

            gain.gain.setValueAtTime(this.volume * 0.4, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

            osc1.connect(gain);
            osc2.connect(gain);
            gain.connect(ctx.destination);

            osc1.start(ctx.currentTime);
            osc2.start(ctx.currentTime);
            osc1.stop(ctx.currentTime + duration + 0.01);
            osc2.stop(ctx.currentTime + duration + 0.01);
        },

        // Snare: noise burst + tone
        _rockSnare: function () {
            var ctx = this.ctx;
            if (!ctx) return;

            // Noise buffer
            var bufSize = ctx.sampleRate * 0.15;
            var buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
            var data = buf.getChannelData(0);
            for (var i = 0; i < bufSize; i++) {
                data[i] = Math.random() * 2 - 1;
            }

            var noise = ctx.createBufferSource();
            noise.buffer = buf;

            var noiseFilter = ctx.createBiquadFilter();
            noiseFilter.type = 'bandpass';
            noiseFilter.frequency.value = 2000;
            noiseFilter.Q.value = 0.6;

            var noiseGain = ctx.createGain();
            noiseGain.gain.setValueAtTime(this.volume * 0.6, ctx.currentTime);
            noiseGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);

            noise.connect(noiseFilter);
            noiseFilter.connect(noiseGain);
            noiseGain.connect(ctx.destination);
            noise.start(ctx.currentTime);
            noise.stop(ctx.currentTime + 0.16);

            // Tone layer
            var osc = ctx.createOscillator();
            var oscGain = ctx.createGain();
            osc.frequency.setValueAtTime(200, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(80, ctx.currentTime + 0.08);
            oscGain.gain.setValueAtTime(this.volume * 0.4, ctx.currentTime);
            oscGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
            osc.connect(oscGain);
            oscGain.connect(ctx.destination);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.11);
        },

        // Distortion curve
        _makeDistortionCurve: function (amount) {
            var samples = 256;
            var curve = new Float32Array(samples);
            for (var i = 0; i < samples; i++) {
                var x = (i * 2) / samples - 1;
                curve[i] = ((Math.PI + amount) * x) / (Math.PI + amount * Math.abs(x));
            }
            return curve;
        },

        // ─── CLASSIC THEME ───────────────────────────────────────────────────────

        _playClassic: function (name) {
            var freqMap = {
                'message-new':  [800, 0.18],
                'message-sent': [600, 0.12],
                'mention':      [900, 0.28],
                'connect':      [700, 0.22],
                'disconnect':   [500, 0.30],
                'error':        [400, 0.20],
                'reaction':     [1200, 0.15],
                'task-new':     [750, 0.20],
                'task-complete': [1050, 0.18]
            };
            var p = freqMap[name] || freqMap['message-new'];
            this._classicBell(p[0], p[1]);
        },

        _classicBell: function (freq, duration) {
            var ctx = this.ctx;
            if (!ctx) return;
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(this.volume * 0.5, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + duration + 0.01);
        },

        // ─── SUBTLE THEME ─────────────────────────────────────────────────────────

        _playSubtle: function (name) {
            var freqMap = {
                'message-new':  [1000, 0.06],
                'message-sent': [800,  0.04],
                'mention':      [1100, 0.10],
                'connect':      [900,  0.08],
                'disconnect':   [700,  0.08],
                'error':        [600,  0.06],
                'reaction':     [1200, 0.05],
                'task-new':     [850,  0.07],
                'task-complete': [1050, 0.07]
            };
            var p = freqMap[name] || freqMap['message-new'];
            this._classicBell(p[0], p[1]);
        }
    };

    // Expose globally
    global.SoundEngine = SoundEngine;
    if (typeof module !== "undefined" && module.exports) module.exports.SoundEngine = SoundEngine;

    // Auto-init (browser only)
    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", function () { SoundEngine.init(); });
        } else {
            SoundEngine.init();
        }
    }

})(typeof window !== "undefined" ? window : globalThis);
