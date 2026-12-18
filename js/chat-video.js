/* Chat video card: tap → loading → player, or a clear error with a retry on the same button. */
(function () {
    'use strict';

    var FAILED = {
        network: 'Відео не завантажилося',
        gone: 'Відео недоступне',
        unsupported: 'Цей пристрій не може відтворити відео'
    };
    // A phone that refuses to autoplay may stop at the metadata and never report a first frame.
    var METADATA_ONLY_MS = 1500;

    function setNote(box, text) {
        var note = box.querySelector('.chat-video-note');
        if (!note) {
            note = document.createElement('span');
            note.className = 'chat-video-note';
            note.setAttribute('role', 'status');
            box.appendChild(note);
        }
        note.textContent = text;
    }

    function setState(box, state, text) {
        box.dataset.state = state;
        box.classList.toggle('is-loading', state === 'loading');
        setNote(box, text || '');
        var button = box.querySelector('.chat-video-play');
        if (!button) return;
        if (!button.dataset.name) button.dataset.name = button.getAttribute('aria-label') || 'Відтворити відео';
        if (state === 'loading') button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
        button.setAttribute('aria-label', state === 'failed' ? text + '. Спробувати ще раз' : button.dataset.name);
    }

    async function play(box) {
        var source = box.dataset.videoUrl;
        if (!source || box.dataset.state === 'loading' || box.dataset.state === 'ready') return;
        var coordinator = window.ChatMediaCoordinator;
        var button = box.querySelector('.chat-video-play');
        var wanted = true; // false once another sound or a photo was opened while this file was loading
        var settled = false;
        var metadataTimer = null;

        var video = document.createElement('video');
        video.className = 'chat-attached-video';
        video.controls = true;
        video.playsInline = true;
        video.preload = 'metadata';
        // iPhone lets a later play() through only for an element that was touched inside the tap itself.
        if (typeof video.load === 'function') video.load();
        if (coordinator) coordinator.claim(video, function () { wanted = false; video.pause(); });
        setState(box, 'loading', 'Завантаження…');

        function ready() {
            if (settled) return;
            settled = true;
            clearTimeout(metadataTimer);
            var hadFocus = button && document.activeElement === button;
            setState(box, 'ready');
            if (hadFocus) video.focus();
        }
        function fail(kind) {
            if (box.dataset.state === 'failed') return;
            settled = true;
            clearTimeout(metadataTimer);
            if (coordinator) coordinator.release(video);
            video.remove();
            setState(box, 'failed', FAILED[kind]);
        }
        function reset() {
            settled = true;
            clearTimeout(metadataTimer);
            if (coordinator) coordinator.release(video);
            video.remove();
            setState(box, '');
        }

        ['loadeddata', 'canplay', 'playing'].forEach(function (name) { video.addEventListener(name, ready); });
        video.addEventListener('loadedmetadata', function () {
            if (!settled) metadataTimer = setTimeout(ready, METADATA_ONLY_MS);
        });
        video.addEventListener('error', function () {
            if (video.getAttribute('src')) fail(video.error && video.error.code === 2 ? 'network' : 'unsupported');
        });
        // The private file was released (another business, sign-out): back to the card instead of a dead player.
        video.addEventListener('emptied', function () {
            if (!video.getAttribute('src') && box.contains(video)) reset();
        });

        try {
            var url = source;
            if (typeof ChatPrivateUploads !== 'undefined' && ChatPrivateUploads.apiPath(source)) {
                url = await ChatPrivateUploads.urlFor(box, source, {
                    onProgress: function (part) {
                        if (box.dataset.state === 'loading') setNote(box, 'Завантаження… ' + Math.min(99, Math.floor(part * 100)) + '%');
                    }
                });
                ChatPrivateUploads.bindAudio(box, video);
            }
            if (!box.isConnected) { reset(); return; }
            video.src = url;
            box.appendChild(video);
            if (!wanted) return; // the player appears on loadeddata, paused
            Promise.resolve(video.play()).catch(function (error) {
                if (error && error.name === 'NotAllowedError') ready(); // the native play button is there
            });
        } catch (error) {
            if (error && error.name === 'AbortError') { reset(); return; }
            var status = Number(error && (error.status || (error.payload && error.payload.status))) || 0;
            fail([403, 404, 410].indexOf(status) !== -1 ? 'gone' : 'network');
        }
    }

    // Video cards load the file only on tap (private uploads come as an authenticated blob).
    document.addEventListener('click', function (event) {
        var button = event.target && event.target.closest && event.target.closest('.chat-video-play');
        var box = button && button.closest('.chat-video-attachment');
        if (!box) return;
        event.preventDefault();
        event.stopPropagation();
        play(box);
    });

    window.ChatVideo = Object.freeze({ play: play });
}());
