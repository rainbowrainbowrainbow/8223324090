/* Chat photo gallery: one dialog, one key listener, photos are told apart by their card and not by address. */
(function () {
    'use strict';

    var PHOTOS = '.chat-attached-image, .chat-attached-gif';
    var SWIPE_PX = 40;
    var view = null; // { overlay, photos, index, source, image, note, counter, actions }
    // photo -> [{ label, run }]: what the page lets this person do with the photo on the screen.
    var actionsFor = function () { return []; };

    function button(className, label, text) {
        var node = document.createElement('button');
        node.type = 'button';
        node.className = className;
        node.setAttribute('aria-label', label);
        node.textContent = text;
        return node;
    }

    function usable(photo) {
        return !photo.classList.contains('is-failed') && photo.dataset.privateState !== 'failed';
    }

    // An album is a gallery of its own, so is the «Медіа» panel. The main feed and an open thread
    // are separate too: the same message can be drawn in both.
    function photosAround(photo) {
        var own = photo.closest('.chat-album, #infoTab-media');
        var scope = own ? [own] : photo.closest('#chatThreadRoot, #chatThreadMessages')
            ? document.querySelectorAll('#chatThreadRoot, #chatThreadMessages')
            : document.querySelectorAll('#chatMessages');
        var list = [];
        scope.forEach(function (root) { list.push.apply(list, Array.from(root.querySelectorAll(PHOTOS))); });
        list = list.filter(function (item) { return item === photo || usable(item); });
        return list.indexOf(photo) === -1 ? [photo] : list;
    }

    function setNote(text) {
        view.note.textContent = text;
        view.note.hidden = !text;
        view.image.hidden = !!text;
    }

    function draw() {
        var photo = view.photos[view.index];
        var alt = photo.dataset.privateAlt || photo.alt;
        view.image.alt = alt || 'Зображення';
        if (view.counter) view.counter.textContent = (view.index + 1) + (photo.closest('.chat-album') ? ' з ' : ' / ') + view.photos.length;
        view.actions.replaceChildren.apply(view.actions, actionsFor(photo).map(function (action) {
            var node = button('chat-lightbox-action', action.label, action.label);
            node.addEventListener('click', action.run);
            return node;
        }));
        if (photo.dataset.chatPrivateSrc && photo.dataset.privateState !== 'ready') {
            // A photo above the visible part of the feed is not downloaded yet: ask for it now.
            view.image.removeAttribute('src');
            setNote(photo.dataset.privateState === 'failed' || !photo.isConnected ? 'Фото не завантажилося' : 'Завантаження…');
            // A failed photo is retried by the uploads module itself; asking again here would loop.
            if (photo.isConnected && photo.dataset.privateState !== 'failed' && window.ChatPrivateUploads) ChatPrivateUploads.load(photo);
            return;
        }
        setNote('');
        view.image.src = photo.currentSrc || photo.src;
    }

    function go(step) {
        view.index = (view.index + step + view.photos.length) % view.photos.length;
        draw();
    }

    function tearDown() {
        document.removeEventListener('keydown', onKeydown, true);
        document.removeEventListener('chat-private-image', onPrivateImage);
        view = null;
    }

    function close() {
        if (!view) return;
        var source = view.source;
        view.overlay.remove();
        tearDown();
        if (!source.isConnected) return;
        if (!source.hasAttribute('tabindex')) source.tabIndex = -1;
        source.focus({ preventScroll: true });
    }

    function onPrivateImage(event) {
        if (!view) return;
        if (event.target === view.photos[view.index] && event.detail && event.detail.state !== 'loading') draw();
    }

    // Capture phase: while the gallery is open, its keys must not reach the composer or the page shortcuts.
    function onKeydown(event) {
        if (!view) return;
        if (!view.overlay.isConnected) { tearDown(); return; } // removed by a sign-out or a change of business
        if (event.key === 'Escape') close();
        else if (event.key === 'ArrowLeft' && view.photos.length > 1) go(-1);
        else if (event.key === 'ArrowRight' && view.photos.length > 1) go(1);
        else if (event.key === 'Tab') {
            var buttons = Array.from(view.overlay.querySelectorAll('button'));
            var at = buttons.indexOf(document.activeElement);
            buttons[(at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
        } else return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function listenForSwipe(overlay) {
        var start = null;
        overlay.addEventListener('touchstart', function (event) {
            var zoomed = window.visualViewport && window.visualViewport.scale > 1.05;
            start = event.touches.length === 1 && !zoomed ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
        }, { passive: true });
        overlay.addEventListener('touchcancel', function () { start = null; }, { passive: true });
        overlay.addEventListener('touchend', function (event) {
            if (!start || !view || view.photos.length < 2) return;
            var touch = event.changedTouches[0];
            var dx = touch.clientX - start.x;
            var dy = touch.clientY - start.y;
            start = null;
            if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
        }, { passive: true });
    }

    function open(photo) {
        if (view) { view.overlay.remove(); tearDown(); }
        // A photo silences the chat, and closing it does not start the sound again.
        if (window.ChatMediaCoordinator) window.ChatMediaCoordinator.pauseAll();

        var photos = photosAround(photo);
        var overlay = document.createElement('div');
        overlay.className = 'chat-lightbox-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Перегляд фото');
        var closeButton = button('chat-lightbox-close', 'Закрити', '×');
        var image = document.createElement('img');
        image.className = 'chat-lightbox-img';
        var note = document.createElement('span');
        note.className = 'chat-lightbox-note';
        note.setAttribute('role', 'status');
        view = { overlay: overlay, photos: photos, index: photos.indexOf(photo), source: photo, image: image, note: note, counter: null, actions: document.createElement('div') };
        view.actions.className = 'chat-lightbox-actions';

        closeButton.addEventListener('click', close);
        overlay.addEventListener('click', function (event) { if (event.target === overlay) close(); });
        image.addEventListener('error', function () {
            if (view && view.image === image && image.getAttribute('src')) setNote('Фото не завантажилося');
        });
        overlay.appendChild(closeButton);
        if (photos.length > 1) {
            var previous = button('chat-lightbox-nav prev', 'Попереднє', '‹');
            previous.addEventListener('click', function () { go(-1); });
            overlay.appendChild(previous);
        }
        overlay.appendChild(image);
        overlay.appendChild(note);
        if (photos.length > 1) {
            var next = button('chat-lightbox-nav next', 'Наступне', '›');
            next.addEventListener('click', function () { go(1); });
            overlay.appendChild(next);
            view.counter = document.createElement('span');
            view.counter.className = 'chat-lightbox-counter';
            view.counter.setAttribute('aria-live', 'polite');
            overlay.appendChild(view.counter);
        }
        overlay.appendChild(view.actions);
        listenForSwipe(overlay);
        document.addEventListener('keydown', onKeydown, true);
        document.addEventListener('chat-private-image', onPrivateImage);
        document.body.appendChild(overlay);
        draw();
        closeButton.focus({ preventScroll: true });
    }

    document.addEventListener('click', function (event) {
        var photo = event.target && event.target.closest && event.target.closest(PHOTOS);
        if (!photo) return;
        event.preventDefault();
        event.stopPropagation();
        if (usable(photo)) open(photo);
    });

    window.ChatLightbox = Object.freeze({
        open: open,
        close: close,
        setActions: function (find) { actionsFor = find; }
    });
}());
