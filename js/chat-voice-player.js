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
    var NAMES = { idle: 'Відтворити голосове', paused: 'Відтворити голосове', loading: 'Завантаження голосового', playing: 'Поставити на паузу' };
    var FAILED = {
        network: { name: 'Голосове не завантажилося. Спробувати ще раз', label: 'Ще раз' },
        gone: { name: 'Голосове недоступне. Спробувати ще раз', label: 'Недоступне' },
        unsupported: { name: 'Цей пристрій не може відтворити голосове. Спробувати ще раз', label: '' }
    };
    var players = new WeakMap();
    // By message, so a redrawn card continues from the same second.
    var positions = new Map();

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

    function paint(player) {
        var card = player.card;
        var button = card.querySelector('.chat-voice-play-btn');
        var label = card.querySelector('.chat-voice-duration');
        var length = total(player);
        var position = positions.get(player.id) || 0;
        var failure = player.state === 'failed' ? FAILED[player.failure] : null;
        card.dataset.voiceState = player.state;
        if (button) {
            button.classList.toggle('playing', player.state === 'playing');
            button.setAttribute('aria-label', failure ? failure.name : NAMES[player.state]);
            if (player.state === 'loading') button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
        }
        if (label) {
            if (failure && failure.label) label.textContent = failure.label;
            else if (length > 0) label.textContent = clock(position ? length - position : Math.max(1, length));
            // Nobody knows how long it is: count up while it plays instead of showing a false 0:00.
            else label.textContent = position || player.state === 'playing' ? clock(position) : 'Голосове';
        }
        var bars = card.querySelectorAll('.chat-voice-bar');
        bars.forEach(function (bar, i) {
            bar.classList.toggle('active', position > 0 && length > 0 && i / bars.length <= position / length);
        });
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

    function fail(player, kind, text) {
        player.attempt++;
        player.url = '';
        ChatMediaCoordinator.release(player);
        setState(player, 'failed', kind);
        notify(text);
    }

    function createAudio(player) {
        var audio = new Audio();
        // iPhone lets a later play() through only for an element that was touched inside the tap itself.
        if (typeof audio.load === 'function') audio.load();
        audio.addEventListener('ended', function () {
            if (!total(player)) player.learned = audio.currentTime;
            positions.delete(player.id);
            ChatMediaCoordinator.release(player);
            setState(player, 'idle');
        });
        // Paused by the system (a call, headphones pulled out) or by the private-file cleanup.
        audio.addEventListener('pause', function () {
            if (player.state === 'playing' && audio.paused && !audio.ended) pause(player);
        });
        audio.addEventListener('error', function () {
            if (player.state !== 'playing') return;
            if (audio.error && audio.error.code === 2) fail(player, 'network', 'Голосове вкладення недоступне.');
            else failUnsupported(player);
        });
        return audio;
    }

    function failUnsupported(player) {
        fail(player, 'unsupported', 'Цей пристрій не може відтворити запис. Прослухайте його на іншому.');
    }

    async function start(player) {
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
                fail(player, [403, 404, 410].indexOf(status) !== -1 ? 'gone' : 'network', 'Голосове вкладення недоступне.');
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
        setState(player, 'playing');
        player.timer = setInterval(function () { tick(player); }, 100);
        Promise.resolve(audio.play()).catch(function (error) {
            // AbortError: the person paused it or started something else.
            if (error.name === 'AbortError' || attempt !== player.attempt) return;
            console.warn('Voice play error:', error);
            if (error.name === 'NotAllowedError') {
                pause(player);
                notify('Торкніться ще раз, щоб прослухати.');
            } else failUnsupported(player);
        });
    }

    function handleVoiceClick(card) {
        var player = playerFor(card);
        if (player.state === 'loading') return Promise.resolve();
        if (player.state === 'playing') { pause(player); return Promise.resolve(); }
        return start(player);
    }

    /** Label of a card that has not been touched yet. */
    function durationLabel(duration) {
        return Number(duration) > 0 ? clock(Math.max(1, Number(duration))) : 'Голосове';
    }

    // The whole card is the touch target; the button inside is what the keyboard and screen readers use.
    document.addEventListener('click', function (event) {
        var card = event.target && event.target.closest && event.target.closest('.chat-voice-player');
        if (card) handleVoiceClick(card);
    });
    window.addEventListener('crm:auth-cleared', function () {
        ChatMediaCoordinator.pauseAll();
        positions.clear();
    });

    window._handleVoiceClick = handleVoiceClick;
    window.ChatVoicePlayer = Object.freeze({ toggle: handleVoiceClick, durationLabel: durationLabel });
}());
