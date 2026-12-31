/*
 * BookingChatNotes - the block «З чату»: texts and photos people have added to an event from a chat
 * (js/chat-to-booking.js). Shown in the card of a booking and in the card of a customer. The server decides who reads
 * it; without notes nothing appears. Spec: docs/specs/booking-chat-notes.md
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.BookingChatNotes = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    var CONTEXT = 'event_genix';
    var URL_BASE = '/api/booking-chat-notes';
    var viewer = null;
    // image -> address of its bytes on this device, given back when the picture leaves the page.
    var pictures = new Map();
    var observer = null;

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function when(value) {
        var date = new Date(value);
        return isNaN(date) ? '' : new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(date);
    }

    function dayText(value) {
        var parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
        return parts ? parts[3] + '.' + parts[2] + '.' + parts[1] : '';
    }

    function notesHtml(notes) {
        return '<ul class="booking-chat-notes-list">' + notes.map(function (note) {
            return '<li data-note="' + Number(note.id) + '">' +
                (note.photos.length ? '<div class="booking-chat-notes-photos">' + note.photos.map(function (id, index) {
                    return '<button type="button" class="booking-chat-notes-photo" data-note-photo="' + Number(id) + '" aria-label="Відкрити фото ' + (index + 1) + ' з ' + note.photos.length + '"><img alt=""></button>';
                }).join('') + '</div>' : '') +
                (note.text ? '<p>' + esc(note.text) + '</p>' : '') +
                '<div class="booking-chat-notes-meta"><span>' + esc([note.addedBy, when(note.addedAt)].filter(Boolean).join(' · ')) + '</span>' +
                (note.canRemove ? '<button type="button" class="booking-chat-notes-remove" data-note-remove="' + Number(note.id) + '">Прибрати</button>' : '') +
                '</div></li>';
        }).join('') + '</ul>';
    }

    /** `answer` is what the server sent: { notes } for a booking, { events } for a customer. */
    function contentHtml(answer) {
        if (answer.notes) return answer.notes.length ? '<h4>З чату</h4>' + notesHtml(answer.notes) : '';
        var events = answer.events || [];
        return events.length ? '<h4>З чату</h4>' + events.map(function (event) {
            return '<h5>' + esc([dayText(event.date), event.time, event.title].filter(Boolean).join(' · ')) + '</h5>' + notesHtml(event.notes);
        }).join('') : '';
    }

    async function request(path, options) {
        var response = await root.apiFetchWithAuthRetry(URL_BASE + path, Object.assign({ headers: root.getAuthHeaders(false), cache: 'no-store' }, options));
        if (!response) throw new Error('No answer');
        return response;
    }

    function say(text) {
        if (typeof root.showNotification === 'function') root.showNotification(text, 'error');
    }

    /** `subject`: { booking: id } or { customer: id }. The box stays hidden until there is something to show. */
    async function show(box, subject) {
        if (!box) return;
        var key = JSON.stringify(subject);
        if (box.dataset.subject !== key) { box.hidden = true; box.innerHTML = ''; }
        box.dataset.subject = key;
        bind(box);
        var turn = box._chatNotesTurn = (box._chatNotesTurn || 0) + 1;
        var answer = null;
        try {
            var response = await request('?' + new URLSearchParams(subject));
            // Another business, no such event or no right to open it: there is nothing to say here.
            if ([401, 403, 404].indexOf(response.status) !== -1) {
                answer = { notes: [] };
                // Chromium keeps the request open until its body is read.
                await response.text();
            } else if (response.ok) answer = await response.json();
        } catch (error) { /* said below */ }
        if (turn !== box._chatNotesTurn || !box.isConnected) return;
        var html = answer ? contentHtml(answer) : '<h4>З чату</h4><p role="alert">Нотатки з чату не завантажились.</p><button type="button" class="booking-chat-notes-retry" data-notes-retry>Спробувати ще раз</button>';
        box.innerHTML = html;
        box.hidden = !html;
        releaseGone();
        box.querySelectorAll('[data-note-photo] img').forEach(watch);
    }

    function subjectOf(box) { return JSON.parse(box.dataset.subject); }

    function bind(box) {
        if (box.dataset.notesBound) return;
        box.dataset.notesBound = '1';
        box.addEventListener('click', function (event) {
            var target = event.target.closest('[data-notes-retry], [data-note-remove], [data-note-photo]');
            if (!target) return;
            if (target.hasAttribute('data-notes-retry')) { target.disabled = true; show(box, subjectOf(box)); }
            else if (target.hasAttribute('data-note-remove')) remove(box, target);
            else openPhoto(target);
        });
    }

    async function remove(box, button) {
        var sure = typeof root.confirmModal === 'function' ? await root.confirmModal('Прибрати це з бронювання? У чаті повідомлення лишиться.', { okText: 'Прибрати', danger: true }) : true;
        if (!sure || !button.isConnected) return;
        button.disabled = true;
        try {
            var response = await request('/' + button.dataset.noteRemove, { method: 'DELETE' });
            // 404: somebody has removed it already, the fresh list says so.
            if (response.ok || response.status === 404) return show(box, subjectOf(box));
            say((await response.json().catch(function () { return {}; })).error || 'Не вдалося прибрати. Спробуйте ще раз.');
        } catch (error) { say('Не вдалося прибрати. Перевірте звʼязок.'); }
        button.disabled = false;
    }

    // ---- photos: only with the login of this person, only when they come into view ----

    function releaseGone() {
        pictures.forEach(function (url, image) {
            if (!image.isConnected) { URL.revokeObjectURL(url); pictures.delete(image); }
        });
    }

    function watch(image) {
        if (typeof root.IntersectionObserver !== 'function') return load(image);
        observer = observer || new root.IntersectionObserver(function (entries) {
            entries.forEach(function (entry) {
                if (!entry.isIntersecting) return;
                observer.unobserve(entry.target);
                load(entry.target);
            });
        }, { rootMargin: '200px' });
        observer.observe(image);
        return undefined;
    }

    async function load(image) {
        var button = image.closest('[data-note-photo]');
        button.dataset.state = 'loading';
        try {
            var response = await request('/photos/' + button.dataset.notePhoto);
            if (!response.ok) throw new Error('Photo unavailable');
            var url = URL.createObjectURL(await response.blob());
            if (!image.isConnected) return URL.revokeObjectURL(url);
            pictures.set(image, url);
            image.src = url;
            button.dataset.state = 'ready';
        } catch (error) { button.dataset.state = 'failed'; }
        return undefined;
    }

    function openPhoto(button) {
        // A photo that did not arrive is asked for again by the same tap.
        if (button.dataset.state === 'failed') return load(button.querySelector('img'));
        if (button.dataset.state !== 'ready') return undefined;
        if (!viewer) {
            viewer = root.document.createElement('dialog');
            viewer.className = 'booking-chat-notes-viewer';
            viewer.setAttribute('aria-label', 'Фото з чату');
            viewer.innerHTML = '<button type="button" aria-label="Закрити">&times;</button><img alt="Фото з чату">';
            viewer.addEventListener('click', function (event) {
                event.stopPropagation();
                if (event.target.tagName !== 'IMG') viewer.close();
            });
            viewer.addEventListener('close', function () { viewer.querySelector('img').removeAttribute('src'); });
            root.document.body.appendChild(viewer);
            // The booking under the photo also listens for Escape: while a photo is open, the key belongs to it.
            root.addEventListener('keydown', function (event) {
                if (!viewer.open) return;
                event.stopImmediatePropagation();
                if (event.key !== 'Escape') return;
                event.preventDefault();
                viewer.close();
            }, true);
        }
        viewer.querySelector('img').src = pictures.get(button.querySelector('img'));
        viewer.showModal();
        return undefined;
    }

    /** The place of the block in the card of a booking. It fills itself as soon as the card is on the page. */
    function blockHtml(booking) {
        var id = booking && booking.id;
        if (!id || (booking.businessContext || CONTEXT) !== CONTEXT) return '';
        root.setTimeout(function () {
            root.document.querySelectorAll('[data-booking-chat-notes]:not([data-subject])').forEach(function (box) {
                show(box, { booking: box.dataset.bookingChatNotes });
            });
        }, 0);
        return '<section class="booking-chat-notes" data-booking-chat-notes="' + esc(id) + '" aria-label="З чату" hidden></section>';
    }

    return { blockHtml: blockHtml, contentHtml: contentHtml, show: show };
}));
