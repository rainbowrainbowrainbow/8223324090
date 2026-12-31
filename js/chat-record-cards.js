/*
 * ChatRecordCards - a booking, a customer, a product, a room to clean, what is being bought or a request to take inside a chat message.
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
    var ADDED = '.chat-link-preview, .guardian-action-buttons, .chat-thread-badge, .chat-reactions, .chat-msg-actions';
    // The neutral text of a card says the same as the card, so it is hidden under it. A person's own text stays.
    var TEXTS = { booking: 'Картка бронювання', customer: 'Картка клієнта', product: 'Картка товару', cleaning: 'Потрібне прибирання', event_feedback: 'Як пройшло свято?' };
    var OPEN_LABELS = { booking: 'Відкрити бронювання', customer: 'Відкрити клієнта', product: 'Відкрити товар' };
    var CLOSED = 'Цей запис вам недоступний.';
    var GONE = {
        booking: 'Свято скасовано.', customer: 'Клієнт в архіві.', product: 'Товар знято з продажу.', cleaning: 'Прибирання вже не потрібне.', event_feedback: 'Свято скасовано.'
    };
    var ICONS = {
        booking: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/>',
        customer: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
        product: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><path d="M7.5 7.5h.01"/>',
        cleaning: '<path d="M14 3 11 12"/><path d="M6 12h11l2 9H4z"/><path d="M9 17v4M14 17v4"/>',
        purchase_need: '<path d="M3 4h2l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h7.9a1.5 1.5 0 0 0 1.5-1.2L20 8H6"/><path d="M9.5 20h.01M17 20h.01"/>',
        event_feedback: '<path d="M21 12a8 8 0 0 1-11.5 7.2L4 21l1.8-5.5A8 8 0 1 1 21 12z"/>',
        request: '<path d="M18 11V6a2 2 0 0 0-4 0v4V4a2 2 0 0 0-4 0v7V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0z"/>',
        agent_work: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5"/><circle cx="12" cy="12" r="2.5"/>',
        problem: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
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

    function head(kind, title, line, muted, ownIcon) {
        return '<div class="chat-event-head' + (muted ? ' is-muted' : '') + '"><span class="chat-event-icon">' + (ownIcon || icon(kind)) + '</span><div>' +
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

    var OUTCOMES = { good: 'Усе добре', problem: 'Були проблеми' };

    /** Two buttons save at once; the line of text appears with the answer and has its own button. */
    function feedbackHtml(card, ui) {
        if (card.state === 'early') return head('event_feedback', '', 'Свято ще не завершилось.', true);
        var answer = card.answer;
        var when = [card.date, card.time, card.room].filter(Boolean).join(' · ');
        if (!card.canPress) {
            return head('event_feedback', 'Як пройшло свято?', when, true) +
                '<p class="chat-event-by">' + (answer ? 'Ваша відповідь: ' + OUTCOMES[answer.outcome] + (answer.comment ? '. ' + esc(answer.comment) : '') : 'Час на відповідь минув.') + '</p>';
        }
        return head('event_feedback', 'Як пройшло свято?', when) +
            '<div class="chat-event-actions" role="group" aria-label="Ваша відповідь">' + Object.keys(OUTCOMES).map(function (key) {
                var chosen = Boolean(answer && answer.outcome === key);
                return '<button type="button" class="chat-event-btn' + (chosen ? ' is-chosen' : '') + '" data-record-action="' + key + '" aria-pressed="' + chosen + '"' + (ui.busy ? ' disabled' : '') + '>' +
                    icon(key === 'good' ? 'done' : 'problem') + OUTCOMES[key] + '</button>';
            }).join('') + '</div>' +
            (answer ? '<label class="chat-event-comment"><span>' + (answer.outcome === 'problem' ? 'Що сталося?' : 'Хочете щось додати?') + '</span>' +
                '<textarea rows="2" maxlength="500" data-record-comment></textarea></label>' +
                '<div class="chat-event-actions"><button type="button" class="chat-event-btn" data-record-action="comment"' + (ui.busy ? ' disabled' : '') + '>' + (ui.busy ? 'Зберігаю…' : 'Зберегти текст') + '</button></div>' +
                (ui.busy || ui.error ? '' : '<p class="chat-event-seen" role="status">' + icon('done') + (answer.comment ? 'Відповідь і текст збережено' : 'Відповідь збережено') + '</p>')
                : ui.busy ? '<p class="chat-event-note" role="status">Зберігаю…</p>' : '') +
            (ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : '');
    }

    function actionButton(action, label, ui, primary) {
        return '<button type="button" class="chat-event-btn' + (primary ? ' is-primary' : '') + '" data-record-action="' + action + '"' + (ui.busy ? ' disabled' : '') + '>' + label + '</button>';
    }

    /** «Закінчуються капці»: a line for everything that is bought because of these words, and where it is now. */
    function needHtml(card) {
        return card.needs.map(function (need) {
            return head(need.state === 'done' ? 'done' : 'purchase_need', need.title, need.text, need.state !== 'open') +
                (need.url ? '<div class="chat-event-actions"><a class="chat-event-btn" href="' + esc(need.url) + '">Відкрити потребу</a></div>' : '');
        }).join('');
    }

    /** «Прохання»: the words are the message itself, the card says whose it is now. */
    function requestHtml(card, ui, moment) {
        var at = card.at ? moment(card.at) : '';
        if (card.state === 'done') return head('done', 'Зроблено', [card.by, at].filter(Boolean).join(' · '), true);
        var buttons = card.state === 'free' ? (card.canTake ? actionButton('take', ui.busy ? 'Зберігаю…' : 'Беру', ui, true) : '')
            : (card.mine ? actionButton('done', icon('done') + (ui.busy ? 'Зберігаю…' : 'Готово'), ui, true) + actionButton('release', 'Не зможу', ui) : '') +
                (card.url ? '<a class="chat-event-btn" href="' + esc(card.url) + '">Відкрити задачу</a>' : '');
        return (card.state === 'free' ? head('request', 'Прохання', 'Ще ніхто не взяв')
            : head('request', card.mine ? 'Це на вас' : 'Виконує: ' + card.by, at ? 'Взято ' + at : '')) +
            (buttons ? '<div class="chat-event-actions">' + buttons + '</div>' : '') +
            (ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : '');
    }

    var AGENT_WAITS = { needs_input: 'Чекає вашої відповіді', ready_for_review: 'Готово, перевірте результат', failed: 'Потрібна ваша допомога' };

    /**
     * Who works on this message and where the work is. Everybody in the chat sees the agent and its state; the rest comes only to
     * those who see the task. Nothing at all is shown when agents are off or the task is private. Spec: docs/specs/agent-work.md
     */
    function agentWorkHtml(card, moment) {
        if (card.state === 'hidden' || card.state === 'closed') return '';
        var over = card.state === 'accepted' || card.state === 'stopped';
        var line = card.waitsFor === 'you' ? AGENT_WAITS[card.state]
            : card.label + (card.state === 'running' && card.startedAt ? ' · почав ' + moment(card.startedAt) : '') + (card.waitsFor ? ' · ' + card.waitsFor : '');
        // The same icon as on the page «Агенти», so an agent is recognised at a glance.
        var face = card.state !== 'accepted' && typeof AgentWork !== 'undefined' && AgentWork.face ? AgentWork.face(card.avatar) : '';
        return head(card.state === 'accepted' ? 'done' : 'agent_work', 'Агент «' + card.agentName + '»', line, over, face) +
            (card.steps && card.steps.length ? '<ul class="chat-agent-steps">' + card.steps.map(function (step) {
                return '<li><span>' + esc(step.agentName) + '</span> ' + esc(step.label) + '</li>';
            }).join('') + '</ul>' : '') +
            (card.url ? '<div class="chat-event-actions"><a class="chat-event-btn' + (card.canAct ? ' is-primary' : '') + '" href="' + esc(card.url) + '">Відкрити роботу</a></div>' : '');
    }

    // The heading takes these fields; a long menu is in the sheet «Свято».
    var IN_HEAD = { booking: ['date', 'time', 'room', 'menu'], customer: ['name'], product: ['name', 'price'] };

    /** What one card says to this person. `ui`: { busy, error }. */
    function cardHtml(card, ui, moment) {
        ui = ui || {};
        if (card.kind === 'agent_work') return agentWorkHtml(card, moment);
        if (card.state === 'gone' || card.state === 'cancelled') return head(card.kind, '', GONE[card.kind], true);
        if (card.kind === 'cleaning' && (card.state === 'open' || card.state === 'done')) return cleaningHtml(card, ui, moment);
        if (card.kind === 'request' && card.state !== 'closed') return requestHtml(card, ui, moment);
        if (card.kind === 'event_feedback' && (card.state === 'open' || card.state === 'early')) return feedbackHtml(card, ui);
        if (card.kind === 'purchase_need' && card.state === 'active') return needHtml(card);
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

        /** «Збережено» is not said over words that are not saved yet. */
        function markUnsaved(box, state) {
            var note = box.querySelector('.chat-event-seen');
            if (note) note.hidden = state.draft !== undefined && state.draft !== state.view.answer.comment;
        }

        function fill(box, state) {
            if (!state.view) return;
            var html = cardHtml(state.view, state, deps.moment);
            // A repaint between a finger down and up would lose the press, so the same card is left alone.
            if (box.shownHtml === html) return;
            box.shownHtml = html;
            var focused = box.contains(doc.activeElement) && (doc.activeElement.dataset.recordAction || (doc.activeElement.matches('textarea') ? 'text' : 'link'));
            box.innerHTML = html;
            var field = box.querySelector('[data-record-comment]');
            if (field) field.value = state.draft === undefined ? state.view.answer.comment : state.draft;
            if (field) markUnsaved(box, state);
            if (field && focused === 'text') { field.focus({ preventScroll: true }); field.setSelectionRange(field.value.length, field.value.length); focused = ''; }
            var bubble = box.closest('.chat-message');
            if (bubble && html) bubble.classList.remove('media-only'); // a photo without words has no frame, a card needs one
            var text = bubble && bubble.querySelector('.chat-bubble-content');
            if (text && text.textContent.trim() === TEXTS[state.view.kind]) bubble.classList.add('has-event-card');
            // Once, and only when the server has said that the agent has really begun while this page was open. The next state takes
            // the mark away, or its new icon would move again; not before the movement is seen, two states may come in one frame.
            if (state.began) {
                box.classList.add('is-agent-started');
                box.startUnseen = true;
                box.addEventListener('animationstart', function () { box.startUnseen = false; }, { once: true });
            } else if (!box.startUnseen) box.classList.remove('is-agent-started');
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
            var ids = Array.from(wanted).filter(function (id) { return boxesOf(id).length || bubbleOf(id); }).slice(0, BATCH);
            if (!ids.length) { wanted.clear(); return; }
            ids.forEach(function (id) { wanted.delete(id); });
            loading = true;
            var pause = 0;
            try {
                var data = await deps.api('GET', BASE + '?messages=' + ids.join(','));
                failures = 0;
                var found = new Map(((data && data.cards) || []).map(function (view) { return [view.messageId, view]; }));
                ids.forEach(function (id) {
                    if (!found.has(id) && !cards.has(id)) return; // a message without a card
                    var state = stateOf(id);
                    if (!boxesOf(id).length) attach(id);
                    if (state.busy) return;
                    var before = state.view;
                    if (found.has(id)) state.view = found.get(id);
                    else if (state.view) state.view = { kind: state.view.kind, state: 'closed' };
                    state.began = Boolean(state.live && !(before && before.startedAt) && state.view && state.view.startedAt);
                    paint(id);
                    state.began = false;
                });
            } catch (error) {
                // Without the network the message keeps its neutral text (or the last card) and asks again.
                ids.forEach(function (id) { wanted.add(id); });
                pause = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
            }
            loading = false;
            want([], pause);
        }

        /** One press: the button waits, the answer of the server replaces the card, a failure is said under it. */
        async function save(id, action, body, saved) {
            var state = stateOf(id);
            if (state.busy || !state.view) return;
            state.busy = true;
            state.error = '';
            paint(id);
            try {
                state.view = (await deps.api('POST', BASE + '/' + id + '/' + action, body)).card;
                if (saved) saved(state);
            } catch (error) {
                state.error = [400, 403, 404, 409].indexOf(error.status) >= 0 ? error.message : 'Не збереглось. Спробуйте ще раз.';
                if (error.status) want([id]);
            }
            state.busy = false;
            paint(id);
        }

        function bubbleOf(id) {
            var message = doc.querySelector('.chat-message[data-message-id="' + id + '"]');
            return message && (message.querySelector('.chat-bubble') || message);
        }

        /**
         * A message may get its card later: a booking number in it is found, a manager writes down what has to be bought.
         * The card stands under what was said or shown (a photo comes without words), above what others added.
         */
        function attach(id) {
            var bubble = bubbleOf(id);
            if (!bubble) return;
            var box = doc.createElement('div');
            box.className = 'chat-event-card';
            box.dataset.recordCard = id;
            bubble.insertBefore(box, bubble.querySelector(ADDED));
        }

        function visibleIds() {
            return Array.from(doc.querySelectorAll('[data-record-card]'), function (box) { return Number(box.dataset.recordCard); });
        }

        /** Nobody told a page that slept. The newest messages without a card are asked about too: one may have come meanwhile. */
        function refresh() {
            failures = 0;
            clearTimeout(timer);
            timer = 0;
            var newest = Array.from(doc.querySelectorAll('.chat-message[data-message-id]'), function (message) { return Number(message.dataset.messageId); });
            want(visibleIds().concat(newest.filter(Boolean).slice(-BATCH)));
        }

        win.addEventListener('ws:chat', function (event) {
            var detail = event.detail || {};
            var id = detail.eventType === 'chat:card-changed' && detail.payload ? Number(detail.payload.messageId) : 0;
            if (!id) return;
            stateOf(id).live = true;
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
            var action = button.dataset.recordAction;
            if (['cleaned', 'take', 'done', 'release'].indexOf(action) >= 0) save(id, action);
            if (action === 'good' || action === 'problem') save(id, 'feedback', { outcome: action });
            if (action === 'comment') {
                var sent = box.querySelector('[data-record-comment]').value;
                save(id, 'feedback', { outcome: stateOf(id).view.answer.outcome, comment: sent }, function (state) {
                    // What was typed while the text was on its way is not lost.
                    if (state.draft === undefined || state.draft === sent) delete state.draft;
                });
            }
            if (button.dataset.recordAction === 'about') deps.openSheet({ path: '/records/' + id, cardId: id }, button);
        });

        // The words live here until they are saved, so a repaint or another chat does not lose them.
        doc.addEventListener('input', function (event) {
            var box = event.target.matches && event.target.matches('[data-record-comment]') && event.target.closest('[data-record-card]');
            if (!box) return;
            stateOf(Number(box.dataset.recordCard)).draft = event.target.value;
            markUnsaved(box, stateOf(Number(box.dataset.recordCard)));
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
