/*
 * ChatAlbum - several photos in one chat message.
 *
 * The composer holds an album in the same place as a single file: { name, size, album: [File] }.
 * The photos travel one by one and become a message only when all of them have arrived
 * (services/chatAlbums.js), so a broken connection costs one photo, never the album.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatAlbum = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var MAX = 10;
    var MAX_ROUNDS = 3;
    var previews = new Map(); // clientMessageId -> [{ url, name }] of photos that are still on their way

    function title(count) { return count + ' фото'; }

    // The formats the server keeps as pictures; anything else is an ordinary file.
    function isPhoto(file) {
        return Boolean(file) && /^(image\/|$)/i.test(file.type || '') && /\.(jpe?g|png|gif|webp)$/i.test(file.name || '');
    }

    function filesOf(pending) {
        return pending ? pending.album || [pending] : [];
    }

    /** One photo stays a file; several become an album. */
    function pack(files) {
        if (files.length < 2) return files[0] || null;
        return {
            name: title(files.length), type: '', album: files,
            size: files.reduce(function (sum, file) { return sum + file.size; }, 0)
        };
    }

    /**
     * What the composer holds after the person chose, dropped or pasted files.
     * Photos join the photos already there; anything that does not fit is named in `notes`.
     */
    function pick(current, picked, tooBig) {
        var notes = [];
        var files = Array.from(picked || []).filter(function (file) {
            var problem = tooBig(file);
            if (problem) notes.push(picked.length > 1 ? '«' + file.name + '»: ' + problem : problem);
            return !problem;
        });
        if (!files.length) return { pending: current, notes: notes };
        var photos = files.filter(isPhoto);
        var others = files.filter(function (file) { return !isPhoto(file); });
        if (!photos.length) {
            if (others.length > 1) notes.push('Документи й відео надсилаються по одному. Додано лише «' + others[0].name + '».');
            return { pending: others[0], notes: notes };
        }
        if (others.length) {
            notes.push('В альбомі можуть бути лише фото. Не додано: ' +
                others.map(function (file) { return '«' + file.name + '»'; }).join(', ') + '. Надішли окремо.');
        }
        var before = filesOf(current);
        var all = (before.every(isPhoto) ? before : []).concat(photos);
        if (all.length > MAX) notes.push('В альбомі може бути до ' + MAX + ' фото. Не додано: ' + (all.length - MAX) + '.');
        return { pending: pack(all.slice(0, MAX)), notes: notes };
    }

    /** The photos of an album message, or [] when the message holds one file or none. */
    function photosOf(metadata) {
        var album = metadata && Array.isArray(metadata.album) ? metadata.album : [];
        return album.length > 1 ? album.filter(function (photo) { return photo && photo.url; }) : [];
    }

    /** The server's stand-in for a caption («📷 5 фото»): a preview for lists, noise under the photos. */
    function isPlaceholder(text) { return /^📷\s*(?:\d+\s+)?фото$/i.test(String(text || '').trim()); }

    /** The name of a photo for the server: the last part of its address. */
    function photoKey(url) {
        return decodeURIComponent(String(url || '').split(/[?#]/)[0].split('/').pop());
    }

    // helpers: { esc, safeUrl(url), isPrivate(url) } of the page.
    function gridHtml(photos, helpers) {
        return '<div class="chat-album" role="group" aria-label="Альбом: ' + title(photos.length) + '" data-count="' + photos.length + '">' +
            photos.map(function (photo, index) {
                var own = String(photo.url).indexOf('blob:') === 0;
                var url = own ? photo.url : helpers.safeUrl(photo.url);
                var alt = (photo.name || 'Фото') + ', ' + (index + 1) + ' з ' + photos.length;
                return '<span class="chat-album-cell"><img ' + (!own && helpers.isPrivate(url) ? 'data-chat-private-src' : 'src') + '="' + helpers.esc(url) +
                    '" alt="' + helpers.esc(alt) + '" class="chat-attached-image" loading="lazy" draggable="false"' +
                    (own ? '' : ' data-album-photo="' + helpers.esc(photoKey(url)) + '"') + '></span>';
            }).join('') + '</div>';
    }

    /** The photos of an unsent album as a message would hold them, read from the phone itself. */
    function localMetadata(clientMessageId, files) {
        if (!previews.has(clientMessageId)) {
            previews.set(clientMessageId, files.map(function (file) { return { url: URL.createObjectURL(file), name: file.name, type: 'image' }; }));
        }
        var photos = previews.get(clientMessageId);
        return { file: photos[0], album: photos };
    }

    function releaseLocal(clientMessageId) {
        (previews.get(clientMessageId) || []).forEach(function (photo) { URL.revokeObjectURL(photo.url); });
        previews.delete(clientMessageId);
    }

    /**
     * Small pictures of the chosen photos in the composer, each with its own «×».
     * handlers: { onRemove(index), onAdd() }. Returns a function that frees the pictures.
     */
    function drawStrip(container, files, handlers) {
        var urls = files.map(function (file) { return URL.createObjectURL(file); });
        var strip = document.createElement('div');
        strip.className = 'chat-album-strip';
        strip.setAttribute('role', 'list');
        strip.setAttribute('aria-label', 'Вибрані фото');
        files.forEach(function (file, index) {
            var item = document.createElement('span');
            item.className = 'chat-album-strip-item';
            item.setAttribute('role', 'listitem');
            var image = document.createElement('img');
            image.src = urls[index];
            image.alt = file.name;
            var remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'chat-album-strip-remove';
            remove.textContent = '×';
            remove.setAttribute('aria-label', 'Прибрати фото ' + (index + 1) + ': ' + file.name);
            remove.addEventListener('click', function () { handlers.onRemove(index); });
            item.append(image, remove);
            strip.appendChild(item);
        });
        if (files.length < MAX) {
            var add = document.createElement('button');
            add.type = 'button';
            add.className = 'chat-album-strip-add';
            add.textContent = '+';
            add.setAttribute('aria-label', 'Додати ще фото');
            add.addEventListener('click', handlers.onAdd);
            strip.appendChild(add);
        }
        var count = document.createElement('span');
        count.className = 'chat-album-strip-count';
        count.setAttribute('role', 'status');
        count.textContent = files.length + ' з ' + MAX;
        container.replaceChildren(strip, count);
        return function () { urls.forEach(function (url) { URL.revokeObjectURL(url); }); };
    }

    /**
     * Brings an album to the server. options:
     *   count          how many photos;
     *   resumed        an earlier attempt may have got through: ask before sending anything again;
     *   upload(index)  sends one photo;
     *   commit()       turns the photos into a message; refuses with code album_parts_missing and `missing`.
     */
    async function deliver(options) {
        var missing = Array.from({ length: options.count }, function (_, index) { return index; });
        // The stored message, or null when some photos have to be sent (again).
        async function commit() {
            var message;
            try { message = await options.commit(); }
            catch (err) {
                var parts = err && err.code === 'album_parts_missing' && err.payload && err.payload.missing;
                if (!Array.isArray(parts) || !parts.length) throw err;
                missing = parts;
                return null;
            }
            // No answer: the message may be stored, so the next attempt asks first.
            if (!message || message.id == null) throw new Error('Немає відповіді від сервера');
            return message;
        }
        var sent = options.resumed ? await commit() : null;
        for (var round = 0; !sent && round < MAX_ROUNDS; round++) {
            for (var i = 0; i < missing.length; i++) await options.upload(missing[i]);
            sent = await commit();
        }
        if (sent) return sent;
        throw new Error('Не всі фото дійшли до сервера');
    }

    return {
        MAX: MAX, title: title, isPhoto: isPhoto, filesOf: filesOf, pack: pack, pick: pick, photosOf: photosOf,
        isPlaceholder: isPlaceholder, photoKey: photoKey, gridHtml: gridHtml, localMetadata: localMetadata,
        releaseLocal: releaseLocal, drawStrip: drawStrip, deliver: deliver
    };
}));
