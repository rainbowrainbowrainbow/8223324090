/*
 * ChatRecordCards - a booking, a customer, a product or a room to clean inside a chat message.
 *
 * The message holds only the kind of the record. What is on the card comes from /api/chat-cards/records, already
 * cut for this person, and is never stored. Created by js/chat-event-cards.js. Spec: docs/specs/chat-record-cards.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatRecordCards = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var BASE = '/api/chat-cards/records';
    var BATCH = 50;
    var RETRY_MS = [2000, 5000, 15000, 30000];
    // The neutral text of a card says the same as the card, so it is hidden under it. A person's own text stays.
    var TEXTS = { booking: 'Картка бронювання', customer: 'Картка клієнта', product: 'Картка товару', cleaning: 'Потрібне прибирання' };
    var OPEN_LABELS = { booking: 'Відкрити бронювання', customer: 'Відкрити клієнта', product: 'Відкрити товар' };
    var CLOSED = 'Цей запис вам недоступний.';
    var GONE = {
        booking: 'Свято скасовано.', customer: 'Клієнт в архіві.', product: 'Товар знято з продажу.', cleaning: 'Прибирання вже не потрібне.'
    };
    var ICONS = {
        booking: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/>',
        customer: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
        product: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><path d="M7.5 7.5h.01"/>',
        cleaning: '<path d="M14 3 11 12"/><path d="M6 12h11l2 9H4z"/><path d="M9 17v4M14 17v4"/>',
        done: '<path d="M20 6 9 17l-5-5"/>'
    };

    function icon(name) {
        return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
    }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function head(kind, title, line, muted) {
        return '<div class="chat-event-head' + (muted ? ' is-muted' : '') + '"><span class="chat-event-icon">' + icon(kind) + '</span><div>' +
            (title ? '<strong>' + esc(title) + '</strong>' : '') + (line ? '<p>' + esc(line) + '</p>' : '') + '</div></div>';
    }

    function fieldHtml(field) {
        var value = field.key === 'phone' ? '<a href="tel:' + esc(field.value.replace(/[^\d+]/g, '')) + '">' + esc(field.value) + '</a>' : esc(field.value);
        return '<div><dt>' + esc(field.label) + '</dt><dd>' + value + '</dd></div>';
    }

    function clock(value) {
        return new Date(value).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
    }

    function cleaningHtml(card, ui, moment) {
        if (card.state === 'done') {
            return head('done', 'Прибрано', [card.room, card.doneAt ? moment(card.doneAt) : '', card.doneBy].filter(Boolean).join(' · '), true);
        }
        return head('cleaning', 'Прибрати: ' + (card.room || 'кімнату'), card.until ? 'До ' + clock(card.until) : 'Свято завершилось') +
            '<div class="chat-event-actions"><button type="button" class="chat-event-btn is-primary" data-record-action="cleaned"' + (ui.busy ? ' disabled' : '') + '>' +
            icon('done') + (ui.busy ? 'Зберігаю…' : 'Прибрано') + '</button></div>' +
            (ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : '');
    }

    // The heading takes these fields; a long menu is in the sheet «Свято».
    var IN_HEAD = { booking: ['date', 'time', 'room', 'menu'], customer: ['name'], product: ['name', 'price'] };

    /** What one card says to this person. `ui`: { busy, error }. */
    function cardHtml(card, ui, moment) {
        ui = ui || {};
        if (card.state === 'gone' || card.state === 'cancelled') return head(card.kind, '', GONE[card.kind], true);
        if (card.kind === 'cleaning' && (card.state === 'open' || card.state === 'done')) return cleaningHtml(card, ui, moment);
        if (card.state !== 'active') return head(card.kind, '', CLOSED, true);
        var field = card.fields.reduce(function (all, item) { all[item.key] = item.value; return all; }, {});
        var line = function (keys) { return keys.map(function (key) { return field[key]; }).filter(Boolean).join(' · '); };
        var title = card.kind === 'booking' ? line(['date', 'time']) : field.name;
        var under = card.kind === 'booking' ? field.room : card.kind === 'product' ? field.price : 'Клієнт';
        var rest = card.fields.filter(function (item) { return IN_HEAD[card.kind].indexOf(item.key) < 0; });
        var actions = (card.url ? '<a class="chat-event-btn" href="' + esc(card.url) + '">' + OPEN_LABELS[card.kind] + '</a>' : '') +
            (card.kind === 'booking' ? '<button type="button" class="chat-event-btn" data-record-action="about">Про свято</button>' : '');
        return head(card.kind, title, under) +
            (rest.length ? '<dl class="chat-event-fields">' + rest.map(fieldHtml).join('') + '</dl>' : '') +
            (actions ? '<div class="chat-event-actions">' + actions + '</div>' : '');
    }

    /**
     * deps: api(method, path, body), grow(element, change), moment(value) for «о 17:20»,
     *       openSheet(source, opener) opens the sheet «Свято».
     */
    function create(deps) {
        var win = deps.window || window;
        var doc = win.document;
        var cards = new Map();      // message id -> { view, busy, error }
        var wanted = new Set();
        var loading = false;
        var timer = 0;
        var failures = 0;

        function stateOf(id) {
            if (!cards.has(id)) cards.set(id, {});
            return cards.get(id);
        }

        function boxesOf(id) { return doc.querySelectorAll('[data-record-card="' + id + '"]'); }

        function fill(box, state) {
            if (!state.view) return;
            var html = cardHtml(state.view, state, deps.moment);
            // A repaint between a finger down and up would lose the press, so the same card is left alone.
            if (box.shownHtml === html) return;
            box.shownHtml = html;
            var focused = box.contains(doc.activeElement) && (doc.activeElement.dataset.recordAction || 'link');
            box.innerHTML = html;
            var bubble = box.closest('.chat-message');
            var text = bubble && bubble.querySelector('.chat-bubble-content');
            if (text && text.textContent.trim() === TEXTS[state.view.kind]) bubble.classList.add('has-event-card');
            if (focused) {
                var again = box.querySelector('[data-record-action="' + focused + '"]') || box.querySelector('a, button');
                if (again) again.focus({ preventScroll: true });
            }
        }

        function paint(id) {
            boxesOf(id).forEach(function (box) { deps.grow(box, function () { fill(box, stateOf(id)); }); });
        }

        function want(ids, delay) {
            ids.forEach(function (id) { wanted.add(id); });
            if (loading || timer || !wanted.size) return;
            timer = setTimeout(load, delay || 0);
        }

        async function load() {
            timer = 0;
            if (loading) return;
            var ids = Array.from(wanted).filter(function (id) { return boxesOf(id).length; }).slice(0, BATCH);
            if (!ids.length) { wanted.clear(); return; }
            ids.forEach(function (id) { wanted.delete(id); });
            loading = true;
            var pause = 0;
            try {
                var data = await deps.api('GET', BASE + '?messages=' + ids.join(','));
                failures = 0;
                var found = new Map(((data && data.cards) || []).map(function (view) { return [view.messageId, view]; }));
                ids.forEach(function (id) {
                    var state = stateOf(id);
                    if (state.busy) return;
                    if (found.has(id)) state.view = found.get(id);
                    else if (state.view) state.view = { kind: state.view.kind, state: 'closed' };
                    paint(id);
                });
            } catch (error) {
                // Without the network the message keeps its neutral text (or the last card) and asks again.
                ids.forEach(function (id) { wanted.add(id); });
                pause = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
            }
            loading = false;
            want([], pause);
        }

        async function markCleaned(id) {
            var state = stateOf(id);
            if (state.busy || !state.view) return;
            state.busy = true;
            state.error = '';
            paint(id);
            try {
                state.view = (await deps.api('POST', BASE + '/' + id + '/cleaned')).card;
            } catch (error) {
                state.error = error.status === 409 || error.status === 404 ? error.message : 'Не збереглось. Спробуйте ще раз.';
                if (error.status) want([id]);
            }
            state.busy = false;
            paint(id);
        }

        /** A booking number in a text gets its card a moment after the message. */
        function attach(id) {
            var text = doc.querySelector('.chat-message[data-message-id="' + id + '"] .chat-bubble-content');
            if (!text) return;
            var box = doc.createElement('div');
            box.className = 'chat-event-card';
            box.dataset.recordCard = id;
            text.insertAdjacentElement('afterend', box);
        }

        function visibleIds() {
            return Array.from(doc.querySelectorAll('[data-record-card]'), function (box) { return Number(box.dataset.recordCard); });
        }

        function refresh() {
            failures = 0;
            clearTimeout(timer);
            timer = 0;
            want(visibleIds());
        }

        win.addEventListener('ws:chat', function (event) {
            var detail = event.detail || {};
            var id = detail.eventType === 'chat:card-changed' && detail.payload ? Number(detail.payload.messageId) : 0;
            if (!id) return;
            stateOf(id);
            if (!boxesOf(id).length) attach(id);
            want([id]);
        });
        win.addEventListener('ws:reconnected', refresh);
        win.addEventListener('online', refresh);
        doc.addEventListener('visibilitychange', function () { if (!doc.hidden) refresh(); });
        doc.addEventListener('click', function (event) {
            var button = event.target.closest && event.target.closest('[data-record-action]');
            var box = button && button.closest('[data-record-card]');
            if (!box) return;
            var id = Number(box.dataset.recordCard);
            if (button.dataset.recordAction === 'cleaned') markCleaned(id);
            if (button.dataset.recordAction === 'about') deps.openSheet({ path: '/records/' + id, cardId: id }, button);
        });

        return {
            /** The place of the card inside a message; it is filled as soon as the server answers. */
            messageHtml: function (msg) {
                var id = Number(msg && msg.id);
                var data = (msg && msg.metadata) || {};
                if (!id || msg.deletedAt || !(data.recordCard || data.bookingPreview || cards.has(id))) return '';
                want([id], 30);
                return '<div class="chat-event-card" data-record-card="' + id + '"></div>';
            },
            /** The message element is ready: a card already known is shown without a jump. */
            mount: function (el) {
                var box = el.querySelector('[data-record-card]');
                if (box) fill(box, stateOf(Number(box.dataset.recordCard)));
            }
        };
    }

    return { cardHtml: cardHtml, create: create };
}));
