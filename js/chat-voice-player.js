/* Chat voice notes, and the rule that only one voice, audio or video sounds at a time. */
(function () {
    'use strict';

    // ── One sound at a time ──────────────────────────────────────────────────
    // Whoever starts calls claim(owner, pause); the previous owner is paused, never rewound.
    // A claim is made at the tap, so a file that is still downloading cannot start over a later tap.
    var current = null;
    var ChatMediaCoordinator = Object.freeze({
        claim: function (owner, pause) {
            var previous = current;
            current = { owner: owner, pause: pause };
            if (previous && previous.owner !== owner) previous.pause();
        },
        release: function (owner) { if (current && current.owner === owner) current = null; },
        pauseAll: function () {
            var previous = current;
            current = null;
            if (previous) previous.pause();
        }
    });
    window.ChatMediaCoordinator = ChatMediaCoordinator;

    // Players with native controls (a video in a message, the preview of a recording) join by their "play" event.
    document.addEventListener('play', function (event) {
        var media = event.target;
        if (media && typeof media.pause === 'function') ChatMediaCoordinator.claim(media, function () { media.pause(); });
    }, true);

    // ── Voice notes ──────────────────────────────────────────────────────────
    var NAMES = { idle: 'Відтворити голосове', paused: 'Відтворити голосове', loading: 'Голосове завантажується', playing: 'Поставити на паузу' };
    var FAILED = {
        network: { title: 'Не завантажилося', name: 'Повторити завантаження голосового' },
        gone: { title: 'Недоступне', name: 'Голосове недоступне. Повторити завантаження голосового' },
        unsupported: { title: 'Не відтворюється тут', name: 'Цей пристрій не може відтворити голосове. Повторити спробу' }
    };
    var RETRY = 'Натисни, щоб повторити';
    var players = new WeakMap();
    // By message, so a redrawn card continues from the same second.
    var positions = new Map();

    // One speed for every voice note, kept on this device.
    var RATES = [1, 1.5, 2];
    var RATE_KEY = 'chatVoiceRate';
    var rate = 1;
    try { rate = RATES.indexOf(Number(localStorage.getItem(RATE_KEY))) === -1 ? 1 : Number(localStorage.getItem(RATE_KEY)); } catch (e) { /* storage blocked */ }

    function rateLabel() { return String(rate).replace('.', ',') + '×'; }

    function rateName() { return 'Швидкість ' + String(rate).replace('.', ',') + '. Змінити'; }

    // A new file resets playbackRate to the default one, so both are set.
    function applyRate(audio) {
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
    }

    function nextRate() {
        rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
        try { localStorage.setItem(RATE_KEY, String(rate)); } catch (e) { /* lasts until the page closes */ }
        document.querySelectorAll('.chat-voice-speed').forEach(function (button) {
            button.textContent = rateLabel();
            button.setAttribute('aria-label', rateName());
            var player = players.get(button.closest('.chat-voice-player'));
            if (player && player.audio) applyRate(player.audio);
        });
    }

    function clock(seconds) {
        var whole = Math.max(0, Math.round(seconds));
        return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
    }

    function notify(text) {
        if (typeof showNotification === 'function') showNotification(text, 'error');
    }

    function playerFor(card) {
        var player = players.get(card);
        if (!player) {
            player = { card: card, id: card.dataset.voiceId || '', state: 'idle', failure: '', audio: null, url: '', attempt: 0, timer: null, learned: 0 };
            players.set(card, player);
        }
        return player;
    }

    function total(player) {
        var own = player.audio ? player.audio.duration : 0;
        // A recorded file often has no length inside, and the browser then reports Infinity.
        if (isFinite(own) && own > 0) return own;
        return Number(player.card.dataset.voiceDuration) || player.learned;
    }

    /** «0:24» before listening, «0:10 з 0:24» once it has started. */
    function timeLabel(position, length, started) {
        // Nobody knows how long it is: count up while it plays instead of showing a false 0:00.
        if (!(length > 0)) return started ? clock(position) : 'Голосове';
        var whole = clock(Math.max(1, length));
        // Whole seconds that have passed, so the first second of the sound reads 0:00 and not 0:01.
        return started ? clock(Math.floor(Math.min(position, length))) + ' з ' + whole : whole;
    }

    function percent(position, length) {
        return length > 0 ? Math.min(100, position / length * 100) : 0;
    }

    function paintTrack(card, position, length, text) {
        var track = card.querySelector('.chat-voice-track');
        var seek = card.querySelector('.chat-voice-seek');
        if (track) track.style.setProperty('--voice-progress', percent(position, length).toFixed(2) + '%');
        if (!seek) return;
        seek.disabled = !(length > 0);
        if (length > 0) seek.max = String(length);
        seek.value = String(position);
        if (seek.getAttribute('aria-valuetext') !== text) seek.setAttribute('aria-valuetext', text);
    }

    function paint(player) {
        var card = player.card;
        var button = card.querySelector('.chat-voice-play-btn');
        var label = card.querySelector('.chat-voice-duration');
        var title = card.querySelector('.chat-voice-title');
        var length = total(player);
        var position = positions.get(player.id) || 0;
        var failure = player.state === 'failed' ? FAILED[player.failure] : null;
        var time = timeLabel(position, length, position > 0 || player.state === 'playing');
        card.dataset.voiceState = player.state;
        if (button) {
            button.classList.toggle('playing', player.state === 'playing');
            button.setAttribute('aria-label', failure ? failure.name : NAMES[player.state]);
            if (player.state === 'loading') button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
        }
        if (title) title.textContent = failure ? failure.title : '';
        if (label) label.textContent = failure ? RETRY : player.state === 'loading' ? 'Завантажується…' : time;
        paintTrack(card, position, length, time);
    }

    function setState(player, state, failure) {
        player.state = state;
        player.failure = failure || '';
        if (state !== 'playing') {
            clearInterval(player.timer);
            player.timer = null;
        }
        paint(player);
    }

    function tick(player) {
        if (player.state !== 'playing') return;
        if (!player.card.isConnected) { pause(player); return; }
        positions.set(player.id, player.audio.currentTime || 0);
        paint(player);
    }

    function pause(player) {
        // A newer number makes a download or a play() that is still on its way harmless.
        player.attempt++;
        if (player.state === 'playing') {
            positions.set(player.id, player.audio.currentTime || 0);
            player.audio.pause();
        }
        if (player.state === 'playing' || player.state === 'loading') setState(player, positions.get(player.id) ? 'paused' : 'idle');
    }

    function fail(player, kind, text, quiet) {
        player.attempt++;
        player.url = '';
        ChatMediaCoordinator.release(player);
        setState(player, 'failed', kind);
        if (!quiet) notify(text);
    }

    function createAudio(first) {
        var audio = new Audio();
        // Playing on hands the element over to the next card: `owner` is the card it sounds for now.
        audio.owner = first;
        // iPhone lets a later play() through only for an element that was touched inside the tap itself.
        if (typeof audio.load === 'function') audio.load();
        audio.addEventListener('ended', function () {
            var player = audio.owner;
            if (!total(player)) player.learned = audio.currentTime;
            positions.delete(player.id);
            ChatMediaCoordinator.release(player);
            setState(player, 'idle');
            playNext(player);
        });
        // Paused by the system (a call, headphones pulled out) or by the private-file cleanup.
        audio.addEventListener('pause', function () {
            if (audio.owner.state === 'playing' && audio.paused && !audio.ended) pause(audio.owner);
        });
        audio.addEventListener('error', function () {
            var player = audio.owner;
            if (player.state !== 'playing') return;
            if (audio.error && audio.error.code === 2) fail(player, 'network', 'Голосове вкладення недоступне.');
            else failUnsupported(player);
        });
        return audio;
    }

    /** The voice note further down the same feed goes on by itself. The view does not move. */
    function playNext(player) {
        var feed = player.card.isConnected && player.card.closest('#chatMessages');
        if (!feed) return;
        var cards = Array.prototype.slice.call(feed.querySelectorAll('.chat-voice-player'));
        var card = cards[cards.indexOf(player.card) + 1];
        if (!card) return;
        var next = playerFor(card);
        if (next.state === 'loading' || next.state === 'playing') return;
        // The same element, because the phone has already allowed it to sound.
        var audio = player.audio;
        if (typeof ChatPrivateUploads !== 'undefined') ChatPrivateUploads.bindAudio(player.card, null);
        player.audio = null;
        player.url = '';
        if (next.audio) next.audio.pause();
        next.audio = audio;
        next.url = '';
        audio.owner = next;
        start(next, true);
    }

    function failUnsupported(player) {
        fail(player, 'unsupported', 'Цей пристрій не може відтворити запис. Прослухайте його на іншому.');
    }

    // `byItself`: nobody pressed this card, so a refusal shows on the card only.
    async function start(player, byItself) {
        var card = player.card;
        var source = card.dataset.voiceUrl;
        if (!source) return;
        var attempt = ++player.attempt;
        ChatMediaCoordinator.claim(player, function () { pause(player); });
        if (!player.audio) player.audio = createAudio(player);
        var url = source;
        if (typeof ChatPrivateUploads !== 'undefined' && ChatPrivateUploads.apiPath(source)) {
            if (!player.url) setState(player, 'loading');
            try { url = await ChatPrivateUploads.urlFor(card, source); }
            catch (error) {
                if (attempt !== player.attempt) return;
                if (error.name === 'AbortError') { pause(player); return; }
                var status = Number(error.status || (error.payload && error.payload.status)) || 0;
                fail(player, [403, 404, 410].indexOf(status) !== -1 ? 'gone' : 'network', 'Голосове вкладення недоступне.', byItself);
                return;
            }
            // Another voice, video or photo was opened meanwhile: the file stays ready for the next tap.
            if (attempt !== player.attempt) return;
            if (!card.isConnected) { pause(player); return; }
            ChatPrivateUploads.bindAudio(card, player.audio);
        }
        var audio = player.audio;
        if (player.url !== url) {
            player.url = url;
            audio.src = url;
            var position = positions.get(player.id);
            if (position) audio.currentTime = position;
        }
        applyRate(audio);
        setState(player, 'playing');
        player.timer = setInterval(function () { tick(player); }, 100);
        Promise.resolve(audio.play()).catch(function (error) {
            // AbortError: the person paused it or started something else.
            if (error.name === 'AbortError' || attempt !== player.attempt) return;
            console.warn('Voice play error:', error);
            if (error.name === 'NotAllowedError') {
                pause(player);
                if (!byItself) notify('Торкніться ще раз, щоб прослухати.');
            } else failUnsupported(player);
        });
    }

    /** The person moved the progress line; the sound follows, and a paused one starts from there. */
    function seekTo(player, seconds) {
        var position = Math.max(0, Math.min(Number(seconds) || 0, total(player)));
        if (position) positions.set(player.id, position); else positions.delete(player.id);
        // Without a loaded file the position waits for the first play.
        if (player.audio && player.url) player.audio.currentTime = position;
        if (player.state === 'idle' || player.state === 'paused') player.state = position ? 'paused' : 'idle';
        paint(player);
    }

    function handleVoiceClick(card) {
        var player = playerFor(card);
        if (player.state === 'loading') return Promise.resolve();
        if (player.state === 'playing') { pause(player); return Promise.resolve(); }
        return start(player);
    }

    /** Text of a card that is being drawn; a message that was paused earlier keeps its second. */
    function durationLabel(duration, id) {
        var position = positions.get(String(id)) || 0;
        return timeLabel(position, Number(duration), position > 0);
    }

    /** How much of the line is filled on a card that is being drawn, 0–100. */
    function progress(duration, id) {
        return percent(positions.get(String(id)) || 0, Number(duration));
    }

    // This notice is local only. It never reads the recording or schedules transcription.
    var transcriptNotice;
    function showTranscriptNotice() {
        if (transcriptNotice && transcriptNotice.isConnected) return;
        transcriptNotice = showNotification('Розшифрування голосових повідомлень ще готується. Плануємо запустити приблизно за два тижні', 'info', {
            durationMs: 8500, actions: [], eventKey: 'voice-info-' + Date.now()
        });
    }

    // The whole card is the touch target; the button inside is what the keyboard and screen readers use.
    document.addEventListener('click', function (event) {
        var target = event.target && event.target.closest ? event.target : null;
        var card = target && target.closest('.chat-voice-player');
        if (card && target.closest('.chat-voice-transcribe')) {
            showTranscriptNotice();
            return;
        }
        if (card && target.closest('.chat-voice-speed')) {
            nextRate();
            return;
        }
        // A tap on the line moves the sound; it must not also start or stop it.
        if (card && !target.closest('.chat-voice-seek:not(:disabled), .chat-voice-stamp')) handleVoiceClick(card);
    });
    document.addEventListener('input', function (event) {
        var target = event.target;
        if (!target || !target.classList || !target.classList.contains('chat-voice-seek')) return;
        seekTo(playerFor(target.closest('.chat-voice-player')), target.value);
    });
    window.addEventListener('crm:auth-cleared', function () {
        ChatMediaCoordinator.pauseAll();
        positions.clear();
    });

    window._handleVoiceClick = handleVoiceClick;
    window.ChatVoicePlayer = Object.freeze({ toggle: handleVoiceClick, durationLabel: durationLabel, progress: progress, rateLabel: rateLabel, rateName: rateName });
}());
