/*
 * ChatPersonalCards - the personal «CRM» conversation: cards «Оголошення», «Твоя зміна», «Клієнт заплатив завдаток»
 * and the line with announcements under its header. Nobody writes there but the CRM.
 *
 * A message carries only the number of a card. What is on it comes from /api/chat-personal for its owner and is never
 * stored. A new kind of card is one function in VIEWS. Spec: docs/specs/crm-personal-chat.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatPersonalCards = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var BASE = '/api/chat-personal/cards';
    var BATCH = 50;
    var RETRY_MS = [2000, 5000, 15000, 30000];
    var LONG_TEXT = 500;
    var ICONS = {
        announcement: '<path d="m3 9 15-5v16L3 15z"/><path d="m6 16 2 6"/><path d="M21 8v8"/>',
        shift_start: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        deposit: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="m9 15 2 2 4-4"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        next: '<path d="m9 6 6 6-6 6"/>'
    };

    function icon(name) {
        return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || ICONS.announcement) + '</svg>';
    }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function kyivDay(value) {
        return new Date(value).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    }

    /** «о 14:28» today, «27 грудня о 14:28» on another day. */
    function moment(value, now) {
        if (!value) return '';
        var time = new Date(value).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
        var day = kyivDay(value) === kyivDay(now || Date.now()) ? ''
            : new Date(value).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'Europe/Kyiv' }) + ' ';
        return day + 'о ' + time;
    }

    function shell(kind, title, sub, body, muted) {
        return '<div class="chat-event-head' + (muted ? ' is-muted' : '') + '"><span class="chat-event-icon">' + icon(kind) + '</span><div><strong>' + esc(title) + '</strong>' +
            (sub ? '<p>' + sub + '</p>' : '') + '</div></div>' + (body || '');
    }

    function note(kind, text) {
        return '<div class="chat-event-head is-muted"><span class="chat-event-icon">' + icon(kind) + '</span><div><p>' + text + '</p></div></div>';
    }

    /** One line that opens its section; without an address it is only text. */
    function rowHtml(row) {
        var inside = '<span class="chat-personal-row-text"><span>' + esc(row.text) + '</span>' + (row.sub ? '<small' + (row.alert ? ' class="is-alert"' : '') + '>' + esc(row.sub) + '</small>' : '') + '</span>';
        return '<li>' + (row.url ? '<a class="chat-personal-row" href="' + esc(row.url) + '">' + inside + icon('next') + '</a>' : '<div class="chat-personal-row">' + inside + '</div>') + '</li>';
    }

    function section(title, rows) {
        return '<div class="chat-personal-section"><h4>' + title + '</h4><ul>' + rows.map(rowHtml).join('') + '</ul></div>';
    }

    var place = function (event) { return [event.room, event.program].filter(Boolean).join(' · '); };

    var VIEWS = {
        announcement: function (card, ui, now) {
            if (card.state === 'withdrawn') return note('announcement', 'Це оголошення прибрали.');
            var text = card.body || '';
            var cut = text.length > LONG_TEXT && !ui.full;
            return shell('announcement', card.title, [card.author, moment(card.publishedAt, now)].filter(Boolean).map(esc).join(' · '),
                (text ? '<p class="chat-personal-text">' + esc(cut ? text.slice(0, LONG_TEXT).trimEnd() + '…' : text) + '</p>' : '') +
                (cut ? '<button type="button" class="chat-personal-more" data-personal-action="more">Читати далі</button>' : '') +
                (card.canAcknowledge ? '<div class="chat-event-actions"><button type="button" class="chat-event-btn is-primary" data-personal-action="acknowledge"' + (ui.busy ? ' disabled' : '') + '>' +
                    (ui.busy ? 'Зберігаю…' : 'Ознайомився') + '</button></div>' : '') +
                (card.acknowledgedAt ? '<p class="chat-event-seen">' + icon('check') + 'Ознайомлено ' + moment(card.acknowledgedAt, now) + '</p>'
                    : card.state === 'ended' ? '<p class="chat-event-count">Оголошення вже не діє.</p>' : '') +
                (ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : ''), card.state === 'ended');
        },
        shift_start: function (card) {
            if (card.state === 'past') return note('shift_start', 'Зміна ' + esc(card.from) + '–' + esc(card.until) + ' завершилась.');
            if (card.state !== 'open') return note('shift_start', 'Цієї зміни вже немає у графіку.');
            var events = card.events.map(function (event) { return { text: [event.time, place(event)].filter(Boolean).join(' · ') || 'Свято', url: event.url }; });
            if (card.eventsTotal > events.length) events.push({ text: 'Усього свят: ' + card.eventsTotal });
            var tasks = card.tasks.items.map(function (task) { return { text: task.title, sub: task.overdue ? 'Прострочена' : '', alert: task.overdue, url: task.url }; });
            if (card.tasks.total > tasks.length) tasks.push({ text: 'Усі задачі: ' + card.tasks.total, url: card.tasksUrl });
            return shell('shift_start', 'Сьогодні працюєш до ' + card.until, '', '<ul class="chat-personal-rows">' +
                rowHtml({ text: 'Графік: ' + card.from + '–' + card.until, url: card.scheduleUrl }) + '</ul>' +
                section('Твої свята', events.length ? events : [{ text: 'Сьогодні немає' }]) +
                section('Твої задачі', tasks.length ? tasks : [{ text: 'На сьогодні немає' }]));
        },
        deposit: function (card) {
            if (card.state === 'closed') return note('deposit', 'Це бронювання тобі вже недоступне.');
            if (card.state === 'cancelled') return note('deposit', 'Свято скасовано.');
            var event = card.event || {};
            return shell('deposit', card.state === 'withdrawn' ? 'Підтвердження завдатку зняли' : 'Клієнт заплатив завдаток',
                [event.date, event.time, place(event)].filter(Boolean).map(esc).join(' · '),
                '<div class="chat-event-actions"><a class="chat-event-btn is-primary" href="' + esc(card.url) + '">Відкрити бронювання</a></div>', card.state === 'withdrawn');
        }
    };

    /** What one card says. `ui`: { busy, error, full }. */
    function cardHtml(card, ui, now) {
        var view = VIEWS[card.kind];
        return view && card.state !== 'gone' ? view(card, ui || {}, now) : note(card.kind, 'Це повідомлення вже недоступне.');
    }

    function hasCard(msg) {
        return Boolean(msg && !msg.deletedAt && msg.metadata && msg.metadata.personalCard && Number(msg.metadata.personalCard.id) > 0);
    }

    /** deps: api, notify, grow(element, change), messages (the feed), bar (the line under the header), announcements (TeamAnnouncements), canPublish(). */
    function create(deps) {
        var win = deps.window || window;
        var doc = win.document;
        var cards = new Map();
        var wanted = new Set();
        var loading = false;
        var timer = 0;
        var failures = 0;

        var stateOf = function (id) {
            if (!cards.has(id)) cards.set(id, {});
            return cards.get(id);
        };
        var boxesOf = function (id) { return doc.querySelectorAll('[data-personal-card="' + id + '"]'); };

        function fill(box, state) {
            if (!state.view) return;
            var html = cardHtml(state.view, state);
            // A repaint between a finger down and up would lose the press, so the same card is left alone.
            if (box.shownHtml === html) return;
            box.shownHtml = html;
            var focused = box.contains(doc.activeElement);
            box.innerHTML = html;
            var bubble = box.closest('.chat-message');
            if (bubble) bubble.classList.add('has-event-card');
            if (focused) {
                var next = box.querySelector('[data-personal-action], a');
                if (next) next.focus({ preventScroll: true });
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
                var data = await deps.api('GET', BASE + '?ids=' + ids.join(','));
                failures = 0;
                var found = new Map(((data && data.cards) || []).map(function (view) { return [view.id, view]; }));
                ids.forEach(function (id) {
                    if (stateOf(id).busy) return;
                    stateOf(id).view = found.get(id) || { id: id, kind: (stateOf(id).view || {}).kind, state: 'gone' };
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

        async function acknowledge(id) {
            var state = stateOf(id);
            if (state.busy || !state.view) return;
            state.busy = true;
            state.error = '';
            paint(id);
            try {
                state.view = (await deps.api('POST', BASE + '/' + id + '/acknowledge')).card;
            } catch (error) {
                state.error = error.status === 409 || error.status === 404 ? error.message : 'Не збереглось. Спробуй ще раз.';
                if (error.status) want([id]);
            }
            state.busy = false;
            paint(id);
        }

        function refresh() {
            failures = 0;
            clearTimeout(timer);
            timer = 0;
            want(Array.from(doc.querySelectorAll('[data-personal-card]'), function (box) { return Number(box.dataset.personalCard); }));
        }

        function openChannel(isCrm) {
            doc.body.classList.toggle('is-crm-chat', isCrm);
            if (!deps.bar) return;
            deps.bar.hidden = !isCrm;
            deps.bar.innerHTML = !isCrm ? '' : '<button type="button" class="chat-event-btn" data-personal-bar="list">Оголошення</button>' +
                (deps.canPublish() ? '<button type="button" class="chat-event-btn" data-personal-bar="new">Нове оголошення</button>' : '');
        }

        win.addEventListener('ws:chat', function (event) {
            var detail = event.detail || {};
            if (detail.eventType === 'chat:card-changed' && detail.payload && detail.payload.personalCardId) want([Number(detail.payload.personalCardId)]);
        });
        win.addEventListener('ws:reconnected', refresh);
        win.addEventListener('online', refresh);
        doc.addEventListener('visibilitychange', function () { if (!doc.hidden) refresh(); });
        win.addEventListener('chat:channel-selected', function (event) { openChannel(event.detail.type === 'crm'); });
        if (deps.bar) deps.bar.addEventListener('click', function (event) {
            var button = event.target.closest('[data-personal-bar]');
            if (button) deps.announcements[button.dataset.personalBar === 'new' ? 'openForm' : 'openList'](button);
        });
        if (deps.messages) deps.messages.addEventListener('click', function (event) {
            var button = event.target.closest('[data-personal-action]');
            var box = button && button.closest('[data-personal-card]');
            if (!box) return;
            var id = Number(box.dataset.personalCard);
            if (button.dataset.personalAction === 'more') { stateOf(id).full = true; paint(id); }
            if (button.dataset.personalAction === 'acknowledge') acknowledge(id);
        });

        return {
            /** The place of a card inside a message; it is filled as soon as the server answers. */
            messageHtml: function (msg) {
                if (!hasCard(msg)) return '';
                var id = Number(msg.metadata.personalCard.id);
                want([id], 30);
                return '<div class="chat-event-card chat-personal-card" data-personal-card="' + id + '"></div>';
            },
            /** The message element is ready: a card already known is shown without a jump. */
            mount: function (el) {
                var box = el.querySelector('[data-personal-card]');
                if (box) fill(box, stateOf(Number(box.dataset.personalCard)));
            }
        };
    }

    return { cardHtml: cardHtml, create: create, hasCard: hasCard, moment: moment };
}));
