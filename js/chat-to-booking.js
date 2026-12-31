/*
 * ChatToBooking - «В бронювання» in the menu of a message: choose an event, and a copy of the text or the photo stays in
 * it (js/booking-chat-notes.js shows it there). The server decides which events are offered. In the chat of an event
 * that event comes first. Spec: docs/specs/booking-chat-notes.md
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatToBooking = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    var CONTEXT = 'event_genix';
    var SEARCH_PAUSE_MS = 300;
    var dialog = null;
    var state = {};

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /** Is there anything in this message a booking can keep? The server has the last word. */
    function fits(element) {
        if (!element || typeof root.canAccessPage !== 'function' || !root.canAccessPage('/')) return false;
        var classes = element.classList;
        return !classes.contains('bot') && !classes.contains('has-poll') && (!classes.contains('has-media') || classes.contains('media-image'));
    }

    function whenText(booking) {
        var parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(booking.date || ''));
        return [parts ? parts[3] + '.' + parts[2] + '.' + parts[1] : '', booking.time].filter(Boolean).join(' · ');
    }

    function targetHtml(booking, busyId) {
        return '<li><button type="button" class="chat-to-booking-target" data-to-booking="' + esc(booking.id) + '"' + (busyId ? ' disabled' : '') + '>' +
            '<strong>' + esc(whenText(booking)) + '</strong><span>' + esc([booking.title, booking.room, booking.customer].filter(Boolean).join(' · ')) + '</span>' +
            '<small>' + (busyId === booking.id ? 'Додаю…' : '№ ' + esc(booking.id)) + '</small></button></li>';
    }

    /** `found` from the server: { event, bookings }, the event of this chat apart; a search answers only with `bookings`. */
    function listHtml(found, busyId) {
        var event = found.event ? '<h3>Свято цього чату</h3><ul>' + targetHtml(found.event, busyId) + '</ul>' : '';
        var others = found.bookings;
        return event + (others.length ? (event ? '<h3>Інші свята</h3>' : '') + '<ul>' + others.map(function (item) { return targetHtml(item, busyId); }).join('') + '</ul>' : '');
    }

    async function request(method, path, body, signal) {
        var headers = root.getAuthHeaders(Boolean(body));
        headers['X-Business-Context'] = CONTEXT;
        headers['X-Business-Scope'] = 'single';
        var response = await root.apiFetchWithAuthRetry('/api/booking-chat-notes' + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal: signal });
        if (!response) throw new Error('No answer');
        var data = await response.json().catch(function () { return {}; });
        if (!response.ok) throw Object.assign(new Error(data.error || ''), { status: response.status });
        return data;
    }

    // What the server explains is shown as it is; everything else is about the connection.
    function reason(error, fallback) {
        return error.status && error.status < 500 && error.message ? error.message : fallback;
    }

    function build() {
        dialog = root.document.createElement('dialog');
        dialog.className = 'chat-to-booking';
        dialog.setAttribute('aria-labelledby', 'chatToBookingTitle');
        dialog.innerHTML = '<div class="chat-to-booking-head"><h2 id="chatToBookingTitle">Додати в бронювання</h2><button type="button" class="chat-to-booking-close" data-to-booking-close aria-label="Закрити">&times;</button></div>' +
            '<input type="search" maxlength="100" placeholder="Дата 12.01, імʼя, програма, №" aria-label="Знайти бронювання" autocomplete="off">' +
            '<p class="chat-to-booking-status" role="status"></p><div class="chat-to-booking-list"></div>';
        root.document.body.appendChild(dialog);
        dialog.addEventListener('click', function (event) {
            event.stopPropagation();
            if (event.target === dialog || event.target.closest('[data-to-booking-close]')) return dialog.close();
            var target = event.target.closest('[data-to-booking]');
            if (target) return add(target.dataset.toBooking);
            if (event.target.closest('[data-to-booking-retry]')) return load();
            return undefined;
        });
        dialog.querySelector('input').addEventListener('input', function () {
            root.clearTimeout(state.timer);
            state.timer = root.setTimeout(load, SEARCH_PAUSE_MS);
        });
        dialog.addEventListener('close', function () {
            var own = state;
            root.clearTimeout(own.timer);
            if (own.abort) own.abort.abort();
            state = {};
            if (own.opener && own.opener.isConnected) own.opener.focus({ preventScroll: true });
        });
        // The page under the window listens for the same keys.
        root.addEventListener('keydown', function (event) {
            if (!dialog.open) return;
            event.stopImmediatePropagation();
            if (event.key !== 'Escape') return;
            event.preventDefault();
            dialog.close();
        }, true);
    }

    function paint() {
        var status = dialog.querySelector('.chat-to-booking-status');
        var html = state.found && !state.done ? listHtml(state.found, state.adding) : '';
        dialog.querySelector('input').hidden = Boolean(state.done);
        status.classList.toggle('is-error', Boolean(state.error));
        if (state.done) status.innerHTML = esc(state.done) + ' <a href="' + esc(state.href) + '">Відкрити бронювання</a>';
        else if (state.error) status.innerHTML = esc(state.error) + (state.found ? '' : ' <button type="button" data-to-booking-retry>Спробувати ще раз</button>');
        else status.textContent = !state.found ? 'Шукаю свята…' : html ? '' : state.query ? 'Нічого не знайдено.' : 'Найближчих свят немає. Знайдіть потрібне через пошук.';
        dialog.querySelector('.chat-to-booking-list').innerHTML = html;
    }

    async function load() {
        var own = state;
        if (own.adding || own.done) return;
        if (own.abort) own.abort.abort();
        var abort = own.abort = new root.AbortController();
        var query = dialog.querySelector('input').value.trim();
        own.error = '';
        if (query !== own.query) own.found = null;
        own.query = query;
        paint();
        try {
            own.found = await request('GET', '/targets?' + new URLSearchParams({ message: own.messageId, q: query }), null, abort.signal);
        } catch (error) {
            if (abort.signal.aborted) return;
            own.found = null;
            own.error = reason(error, 'Не вдалося завантажити бронювання.');
        }
        if (own === state && own.abort === abort) paint();
    }

    function bookingOf(found, id) {
        return [found.event].concat(found.bookings).find(function (item) { return item && item.id === id; });
    }

    async function add(id) {
        var own = state;
        if (own.adding || own.done) return;
        var booking = bookingOf(own.found, id);
        own.adding = id;
        own.error = '';
        paint();
        try {
            // Pressing again after a lost answer is safe: the server keeps one copy of a message in an event.
            var result = await request('POST', '', { messageId: own.messageId, bookingId: id });
            own.done = (result.added ? 'Додано в бронювання: ' : 'Це вже є в бронюванні: ') + [whenText(booking), booking.title].filter(Boolean).join(' · ') + '.';
            own.href = '/?' + new URLSearchParams({ date: booking.date, booking: id, open: 'booking-details' });
        } catch (error) {
            own.error = reason(error, 'Не додано. Перевірте звʼязок і натисніть ще раз.');
        }
        own.adding = '';
        if (own !== state) return;
        paint();
        if (own.done) dialog.querySelector('.chat-to-booking-status a').focus({ preventScroll: true });
    }

    function open(messageId, opener) {
        if (!dialog) build();
        if (dialog.open) dialog.close();
        state = { messageId: messageId, opener: opener || null, query: '' };
        dialog.querySelector('input').value = '';
        dialog.showModal();
        load();
    }

    return { fits: fits, listHtml: listHtml, open: open };
}));
