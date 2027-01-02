/*
 * ChatEventCards - the event behind a chat: the header of an event chat, the sheet «Свято», the cards
 * «Свято змінилось» and «Кухня готова», and their switches in the settings of the general chat.
 *
 * A message carries only the number of a card. What is on it comes from /api/chat-cards, already cut for
 * this person, and is never stored. Spec: docs/specs/chat-booking-card.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatEventCards = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var BASE = '/api/chat-cards';
    var BATCH = 50;
    var RETRY_MS = [2000, 5000, 15000, 30000];
    // The people who have not looked are listed at once in a small team, on request in a large one.
    var OPEN_LIST_MAX = 4;
    var RULE_LABELS = {
        chat_card_booking_changed: 'Картка, коли свято змінилось',
        chat_card_unseen_task: 'Задача, якщо не натиснули «Бачив»',
        chat_card_kitchen_ready: 'Картка, коли кухня готова',
        chat_card_cleaning: 'Картка «Прибрати кімнату» після свята',
        chat_card_feedback: 'Питання команді після свята: як усе пройшло',
        chat_event_archive: 'Чат свята в архів через 7 днів після свята',
        chat_personal_shift_start: 'Особисто: початок зміни',
        chat_personal_deposit: 'Особисто: клієнт заплатив завдаток',
        chat_personal_schedule_wishes: 'Особисто: побажання до графіка'
    };
    var NOTES = {
        superseded: 'Свято змінилось ще раз. Новіша картка нижче.',
        reverted: 'Зміну скасовано. У святі все як було.',
        cancelled: 'Свято скасовано.',
        past: 'Свято вже завершилось.',
        closed: 'Ця картка вже недоступна.',
        quiet: 'Зміна не стосується вашої роботи.'
    };

    var ICONS = {
        change: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
        kitchen: '<path d="M4 18h16"/><path d="M5 15a7 7 0 0 1 14 0z"/><path d="M12 8V5"/>',
        eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        next: '<path d="m9 6 6 6-6 6"/>'
    };

    function icon(name) {
        return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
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

    function values(fields) {
        return (fields || []).reduce(function (all, field) { all[field.key] = field.value; return all; }, {});
    }

    function changeHtml(change) {
        return '<div class="chat-event-change"><dt>' + esc(change.label) + '</dt><dd>' +
            '<span class="chat-event-after">' + (change.after ? esc(change.after) : 'прибрано') + '</span>' +
            (change.before ? '<del><span class="chat-event-sr">було: </span>' + esc(change.before) + '</del>' : '') + '</dd></div>';
    }

    function personHtml(person, now) {
        var state = person.seenAt ? 'переглянуто ' + moment(person.seenAt, now)
            : person.taskAt ? 'задача ' + moment(person.taskAt, now) : 'ще не переглянуто';
        return '<li' + (person.seenAt ? '' : ' class="is-waiting"') + '><span>' + esc(person.name) + '</span><span>' + state + '</span></li>';
    }

    function seenHtml(card, now) {
        if (!card.total) return '';
        var count = 'Бачили ' + card.seen + ' з ' + card.total;
        if (!card.people || !card.people.length) return '<p class="chat-event-count">' + count + '</p>';
        return '<details class="chat-event-people"' + (card.people.length <= OPEN_LIST_MAX ? ' open' : '') + '><summary>' + count + '</summary><ul>' +
            card.people.map(function (person) { return personHtml(person, now); }).join('') + '</ul></details>';
    }

    function shell(kind, title, body, muted) {
        return '<div class="chat-event-head' + (muted ? ' is-muted' : '') + '"><span class="chat-event-icon">' + icon(kind) + '</span><div>' + title + '</div></div>' + body;
    }

    var ABOUT = '<button type="button" class="chat-event-btn" data-event-action="about">Про свято</button>';

    /** What one card says to this person. `ui`: { busy, error }. */
    function cardHtml(card, ui, now) {
        ui = ui || {};
        if (card.kind === 'kitchen_ready' && (card.state === 'ready' || card.state === 'withdrawn')) {
            var ready = card.state === 'ready';
            return shell('kitchen', '<strong>' + (ready ? 'Кухня готова' : 'Кухня ще не готова') + '</strong><p>Видача ' + esc(card.servingTime) +
                (card.room ? ' · ' + esc(card.room) : '') + '</p>', '<div class="chat-event-actions">' + ABOUT + '</div>', !ready);
        }
        if (card.kind === 'kitchen_ready' && card.state === 'superseded') {
            return shell('kitchen', '<p>Кухня натиснула «Готово» ще раз. Новіша картка нижче.</p>', '', true);
        }
        if (card.state !== 'open') return shell('change', '<p>' + (NOTES[card.state] || NOTES.closed) + '</p>', '', true);
        var event = values(card.event);
        var changed = 'Змінено ' + moment(card.changedAt, now) + (card.changedBy ? ' · ' + esc(card.changedBy) : '');
        return shell('change', '<strong>Свято змінилось</strong><p>' + [event.date, event.time].filter(Boolean).map(esc).join(' · ') + '</p>',
            '<dl class="chat-event-changes">' + card.changes.map(changeHtml).join('') + '</dl>' +
            '<p class="chat-event-by">' + changed + '</p>' +
            '<div class="chat-event-actions">' +
                (card.canPress ? '<button type="button" class="chat-event-btn is-primary" data-event-action="seen"' + (ui.busy ? ' disabled' : '') + '>' +
                    icon('eye') + (ui.busy ? 'Зберігаю…' : 'Бачив') + '</button>' : '') + ABOUT +
            '</div>' +
            (card.seenAt ? '<p class="chat-event-seen">' + icon('check') + 'Переглянуто ' + moment(card.seenAt, now) + '</p>' : '') +
            (ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : '') + seenHtml(card, now));
    }

    /** The two lines under the name of an event chat. */
    function headerHtml(event) {
        if (!event) return '';
        if (event.state === 'cancelled') return '<div class="chat-event-strip is-cancelled"><strong>Свято скасовано</strong></div>';
        var field = values(event.fields);
        var line = function (keys) { return keys.map(function (key) { return field[key]; }).filter(Boolean).map(esc).join(' · '); };
        return '<button type="button" class="chat-event-strip" data-event-action="header" aria-haspopup="dialog"><span><strong>' + line(['time', 'room']) +
            '</strong><span>' + line(['date', 'program', 'host']) + '</span></span>' + icon('next') + '</button>';
    }

    function servingHtml(serving, ui) {
        var busy = ui.busy === serving.key;
        var items = serving.items.map(function (item) {
            return '<li>' + esc([item.title, '×', String(item.quantity).replace('.', ','), item.servingUnit].filter(Boolean).join(' ')) + '</li>';
        }).join('');
        return '<li class="chat-event-serving"><div><strong>Видача ' + esc(serving.time) + '</strong>' +
            (serving.readyAt ? '<span class="chat-event-seen">' + icon('check') + 'Готово ' + moment(serving.readyAt) + '</span>' : '') +
            '<ul>' + items + '</ul></div>' +
            (serving.canPress ? '<button type="button" class="chat-event-btn' + (serving.readyAt ? '' : ' is-primary') + '" data-event-action="ready" data-key="' + esc(serving.key) +
                '" data-ready="' + !serving.readyAt + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Зберігаю…' : serving.readyAt ? 'Ще не готово' : 'Готово') + '</button>' : '') + '</li>';
    }

    /** The body of the sheet. `state`: { loading, error, event, busy, saveError }. */
    function sheetHtml(state) {
        if (state.error) {
            return '<p class="chat-event-error" role="alert">' + esc(state.error) + '</p><button type="button" class="chat-event-btn" data-event-action="retry">Спробувати ще раз</button>';
        }
        var event = state.event;
        if (!event) return '<p class="chat-event-note" role="status">Завантажую…</p>';
        if (event.state === 'cancelled') return '<p class="chat-event-note">Свято скасовано.</p>';
        return '<dl class="chat-event-fields">' + event.fields.map(function (field) {
            var value = field.key === 'phone' ? '<a href="tel:' + esc(field.value.replace(/[^\d+]/g, '')) + '">' + esc(field.value) + '</a>' : esc(field.value);
            return '<div><dt>' + esc(field.label) + '</dt><dd>' + value + '</dd></div>';
        }).join('') + '</dl>' +
            (event.servings.length ? '<ul class="chat-event-servings">' + event.servings.map(function (serving) { return servingHtml(serving, state); }).join('') + '</ul>' : '') +
            (state.saveError ? '<p class="chat-event-error" role="alert">' + esc(state.saveError) + '</p>' : '') +
            (event.url ? '<a class="chat-event-btn is-link" href="' + esc(event.url) + '">Відкрити бронювання</a>' : '');
    }

    function hasCard(msg) {
        return Boolean(msg && !msg.deletedAt && msg.metadata && msg.metadata.card && Number(msg.metadata.card.id) > 0);
    }

    function isGeneralChat(channel) {
        return Boolean(channel) && !channel.isDm && channel.linkedEntityType === 'business';
    }

    /**
     * deps: api(method, path, body), notify(text, type), grow(element, change) runs a change of height and keeps the feed in place,
     *       header (element for the strip), messages (the feed), canSetRules(), confirm(text) before old chats go to the archive.
     */
    function create(deps) {
        var win = deps.window || window;
        var doc = win.document;
        var cards = new Map();      // id -> { view, busy, error }
        var wanted = new Set();
        var loading = false;
        var timer = 0;
        var failures = 0;
        var header = { channelId: null, request: 0, event: null, failures: 0, timer: 0 };
        var sheet = null;
        var sheetState = {};
        var opener = null;

        var stateOf = function (id) {
            if (!cards.has(id)) cards.set(id, {});
            return cards.get(id);
        };
        var boxesOf = function (id) { return doc.querySelectorAll('[data-event-card="' + id + '"]'); };

        function fill(box, state) {
            var bubble = box.closest('.chat-message');
            if (!state.view) return;
            var html = cardHtml(state.view, state);
            // A repaint between a finger down and up would lose the press, so the same card is left alone.
            if (box.shownHtml === html) return;
            box.shownHtml = html;
            var focused = box.contains(doc.activeElement) && doc.activeElement.dataset.eventAction;
            var list = box.querySelector('.chat-event-people');
            box.innerHTML = html;
            if (list && box.querySelector('.chat-event-people')) box.querySelector('.chat-event-people').open = list.open;
            if (bubble) bubble.classList.add('has-event-card');
            if (focused) {
                var again = box.querySelector('[data-event-action="' + focused + '"]') || box.querySelector('[data-event-action]');
                if (again) again.focus({ preventScroll: true });
            }
        }

        function paint(id) {
            var state = stateOf(id);
            boxesOf(id).forEach(function (box) {
                deps.grow(box, function () { fill(box, state); });
            });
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
                    var known = stateOf(id).view;
                    if (found.has(id)) stateOf(id).view = found.get(id);
                    else if (known) stateOf(id).view = { id: id, kind: known.kind, state: 'closed' };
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

        function visibleIds() {
            return Array.from(doc.querySelectorAll('[data-event-card]'), function (box) { return Number(box.dataset.eventCard); });
        }

        async function press(id) {
            var state = stateOf(id);
            if (state.busy || !state.view) return;
            state.busy = true;
            state.error = '';
            paint(id);
            try {
                var data = await deps.api('POST', BASE + '/' + id + '/seen', { revision: state.view.revision });
                state.view = data.card;
            } catch (error) {
                state.error = error.status === 409 || error.status === 404 ? error.message : 'Не збереглось. Спробуйте ще раз.';
                if (error.status) want([id]);
            }
            state.busy = false;
            paint(id);
        }

        // ---- Header of the event chat ----
        function paintHeader() {
            if (!deps.header) return;
            var html = headerHtml(header.event);
            if (deps.header.shownHtml === html) return;
            deps.header.shownHtml = html;
            var focused = deps.header.contains(doc.activeElement);
            deps.header.innerHTML = html;
            deps.header.hidden = !header.event;
            if (focused && deps.header.firstElementChild) deps.header.firstElementChild.focus({ preventScroll: true });
        }

        async function loadHeader() {
            clearTimeout(header.timer);
            var id = header.channelId;
            var request = ++header.request;
            if (!id) return;
            try {
                var data = await deps.api('GET', BASE + '/channel/' + id);
                if (request !== header.request) return;
                header.failures = 0;
                header.event = data && data.event;
                deps.grow(null, paintHeader);
            } catch (error) {
                if (request !== header.request) return;
                if (error.status === 403 || error.status === 404) { header.event = null; paintHeader(); return; }
                header.timer = setTimeout(loadHeader, RETRY_MS[Math.min(header.failures++, RETRY_MS.length - 1)]);
            }
        }

        function openChannel(id, isDm) {
            if (String(id) !== String(header.channelId)) {
                header.event = null;
                closeSheet();
                paintHeader();
            }
            header.channelId = isDm ? null : id;
            header.failures = 0;
            loadHeader();
        }

        // ---- The sheet ----
        function buildSheet() {
            sheet = doc.createElement('dialog');
            sheet.className = 'chat-event-sheet';
            sheet.setAttribute('aria-labelledby', 'chatEventSheetTitle');
            sheet.innerHTML = '<div class="chat-event-sheet-head"><h2 id="chatEventSheetTitle">Свято</h2>' +
                '<button type="button" class="chat-event-close" data-event-action="close" aria-label="Закрити">&times;</button></div><div class="chat-event-sheet-body"></div>';
            doc.body.appendChild(sheet);
            sheet.addEventListener('click', function (event) {
                if (event.target === sheet) return sheet.close();
                var button = event.target.closest('[data-event-action]');
                if (!button) return undefined;
                if (button.dataset.eventAction === 'close') return sheet.close();
                if (button.dataset.eventAction === 'retry') { sheetState.error = ''; paintSheet(); return loadSheet(); }
                if (button.dataset.eventAction === 'ready') return saveReady(button.dataset.key, button.dataset.ready === 'true');
                return undefined;
            });
            sheet.addEventListener('close', function () {
                sheetState = {};
                if (opener && opener.isConnected) opener.focus({ preventScroll: true });
                opener = null;
            });
        }

        function paintSheet() {
            var body = sheet.querySelector('.chat-event-sheet-body');
            var html = sheetHtml(sheetState);
            if (body.shownHtml === html) return;
            body.shownHtml = html;
            var key = body.contains(doc.activeElement) && doc.activeElement.dataset.key;
            body.innerHTML = html;
            if (key) (body.querySelector('[data-key="' + key + '"]:not(:disabled)') || sheet.querySelector('.chat-event-close')).focus({ preventScroll: true });
        }

        async function loadSheet() {
            var state = sheetState;
            var request = state.request = (state.request || 0) + 1;
            try {
                var data = await deps.api('GET', BASE + state.path + (state.cardId ? '/event' : ''));
                if (state !== sheetState || request !== state.request) return;
                if (data && data.event) { state.event = data.event; state.error = ''; }
                else { state.event = null; state.error = 'Ця картка вже недоступна.'; }
            } catch (error) {
                if (state !== sheetState || request !== state.request) return;
                if (error.status === 403 || error.status === 404) { state.event = null; state.error = 'Ця картка вже недоступна.'; }
                else if (!state.event) state.error = 'Не вдалося завантажити. Перевірте звʼязок.';
            }
            paintSheet();
        }

        function openSheet(source, from) {
            if (!sheet) buildSheet();
            if (sheet.open) sheet.close();
            opener = from || null;
            sheetState = source;
            paintSheet();
            sheet.showModal();
            loadSheet();
        }

        function closeSheet() {
            if (sheet && sheet.open) sheet.close();
        }

        async function saveReady(key, ready) {
            var state = sheetState;
            if (state.busy) return;
            state.busy = key;
            state.saveError = '';
            paintSheet();
            try {
                await deps.api('PUT', BASE + state.path + '/ready', { key: key, ready: ready });
            } catch (error) {
                state.saveError = error.status ? error.message : 'Не збереглось. Спробуйте ще раз.';
            }
            if (state !== sheetState) return;
            state.busy = '';
            paintSheet();
            loadSheet();
        }

        // ---- Events ----
        function onClick(event) {
            var button = event.target.closest('[data-event-action]');
            if (!button) return;
            if (button.dataset.eventAction === 'header') {
                openSheet({ path: '/channel/' + header.channelId, event: header.event }, button);
                return;
            }
            var box = button.closest('[data-event-card]');
            var id = box && Number(box.dataset.eventCard);
            if (!id) return;
            if (button.dataset.eventAction === 'seen') press(id);
            if (button.dataset.eventAction === 'about') openSheet({ path: '/' + id, cardId: id }, button);
        }

        function refresh() {
            failures = 0;
            clearTimeout(timer);
            timer = 0;
            want(visibleIds());
            loadHeader();
            if (sheet && sheet.open) loadSheet();
        }

        win.addEventListener('ws:chat', function (event) {
            var detail = event.detail || {};
            if (detail.eventType !== 'chat:card-changed' || !detail.payload) return;
            if (detail.payload.cardId) want([Number(detail.payload.cardId)]);
            if (String(detail.payload.channelId) === String(header.channelId)) loadHeader();
            if (sheet && sheet.open) loadSheet();
        });
        win.addEventListener('ws:reconnected', refresh);
        win.addEventListener('online', refresh);
        doc.addEventListener('visibilitychange', function () { if (!doc.hidden) refresh(); });
        win.addEventListener('chat:channel-selected', function (event) { openChannel(event.detail.id, event.detail.isDm); });
        if (deps.messages) deps.messages.addEventListener('click', onClick);
        if (deps.header) deps.header.addEventListener('click', onClick);

        // Bookings, customers, products and rooms to clean: js/chat-record-cards.js.
        var records = win.ChatRecordCards ? win.ChatRecordCards.create({ window: win, api: deps.api, grow: deps.grow, moment: moment, openSheet: openSheet }) : null;

        return {
            /** The place of a card inside a message; it is filled as soon as the server answers. */
            messageHtml: function (msg) {
                if (!hasCard(msg)) return records ? records.messageHtml(msg) : '';
                var id = Number(msg.metadata.card.id);
                want([id], 30);
                return '<div class="chat-event-card" data-event-card="' + id + '"></div>';
            },
            /** The message element is ready: a card already known is shown without a jump. */
            mount: function (el) {
                var box = el.querySelector('[data-event-card]');
                if (box) fill(box, stateOf(Number(box.dataset.eventCard)));
                if (records) records.mount(el);
            },
            sheetIsOpen: function () { return Boolean(sheet && sheet.open); },
            closeSheet: closeSheet,
            rulesHtml: function (channel) {
                return isGeneralChat(channel) && deps.canSetRules() ? '<div class="chat-event-rules" data-event-rules></div>' : '';
            },
            bindRules: function (container) {
                var box = container.querySelector('[data-event-rules]');
                if (box) bindRules(box, deps);
            }
        };
    }

    /** «1 чат», «3 чати», «12 чатів». */
    function chatsText(count) {
        var last = count % 100 > 10 && count % 100 < 15 ? 0 : count % 10;
        return count + (last === 1 ? ' чат' : last > 1 && last < 5 ? ' чати' : ' чатів');
    }

    /** The switches in the settings of a chat. `list`: { path, title, label(rule), body } for another list than the one of the general chat. */
    async function bindRules(box, deps, list) {
        list = Object.assign({ path: BASE + '/rules', title: 'Повідомлення від CRM', label: function (rule) { return RULE_LABELS[rule.code]; } }, list);
        var backlog = {};
        // The change card comes without a sound: only the task reminds of a change nobody has looked at.
        var quietNote = function () {
            var note = box.querySelector('[data-rule-note]');
            var tasks = box.querySelector('[data-rule="chat_card_unseen_task"]');
            if (!note || !tasks) return;
            note.innerHTML = 'Приходить без звуку. Вмикайте разом із перемикачем нижче: задача нагадає тому, хто не натиснув «Бачив».' +
                (tasks.checked ? '' : ' <strong>Зараз він вимкнений, і про непомічену зміну ніхто не нагадає.</strong>');
        };
        var draw = function (rules) {
            var withTasks = rules.some(function (rule) { return rule.code === 'chat_card_unseen_task'; });
            rules.forEach(function (rule) { backlog[rule.code] = rule.backlog; });
            box.innerHTML = !rules.length ? '' : '<div class="chat-info-section-label">' + list.title + '</div>' + rules.map(function (rule) {
                var noted = withTasks && rule.code === 'chat_card_booking_changed';
                return '<div class="chat-event-rule"><label for="rule_' + rule.code + '">' + list.label(rule) + '</label><label class="chat-mute-toggle">' +
                    '<input type="checkbox" id="rule_' + rule.code + '" data-rule="' + rule.code + '"' + (rule.active ? ' checked' : '') + (noted ? ' aria-describedby="rule_note"' : '') +
                    '><span class="chat-mute-slider"></span></label></div>' + (noted ? '<p class="chat-event-note chat-event-rule-note" id="rule_note" data-rule-note role="status"></p>' : '');
            }).join('');
            quietNote();
        };
        var load = async function () {
            box.innerHTML = '<p class="chat-event-note" role="status">Завантажую налаштування карток…</p>';
            try {
                draw((await deps.api('GET', list.path)).rules);
            } catch (error) {
                box.innerHTML = '<p class="chat-event-error" role="alert">Налаштування карток не завантажились.</p><button type="button" class="chat-event-btn" data-rules-retry>Спробувати ще раз</button>';
                box.querySelector('[data-rules-retry]').addEventListener('click', load);
            }
        };
        box.addEventListener('change', async function (event) {
            var input = event.target;
            if (!input.dataset.rule) return;
            var active = input.checked;
            input.disabled = true;
            var code = input.dataset.rule;
            var body = { active: active };
            try {
                if (active && backlog[code] !== undefined) {
                    // The number is asked for again: the settings may have been open for a while.
                    backlog[code] = ((await deps.api('GET', list.path)).rules.find(function (rule) { return rule.code === code; }) || {}).backlog || 0;
                    body.backlog = backlog[code];
                    if (body.backlog && !await deps.confirm('Одразу підуть в архів ' + chatsText(body.backlog) + ' свят, які минули понад 7 днів тому. Нічого не видаляється, кожен чат можна повернути з архіву.')) {
                        input.checked = false;
                        return;
                    }
                }
                await deps.api('PATCH', list.path + '/' + code, body);
                quietNote();
                deps.notify(!active ? 'Вимкнено' : code === 'chat_card_feedback' ? 'Увімкнено. Питаємо лише про свята, що закінчаться відтепер' : 'Увімкнено', 'success');
            } catch (error) {
                input.checked = !active;
                quietNote();
                deps.notify(error.status === 409 ? error.message : 'Не вдалося змінити налаштування. Спробуйте ще раз.', 'error');
            } finally {
                input.disabled = false;
            }
        });
        await load();
    }

    return { cardHtml: cardHtml, bindRules: bindRules, chatsText: chatsText, create: create, hasCard: hasCard, headerHtml: headerHtml, moment: moment, sheetHtml: sheetHtml };
}));
