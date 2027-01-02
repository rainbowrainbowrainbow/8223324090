/*
 * ChatPersonalCards - the personal «CRM» conversation: cards «Оголошення», «Твоя зміна», «Клієнт заплатив завдаток»
 * and the line with announcements under its header. Nobody writes there but the CRM.
 *
 * A message carries only the number of a card. What is on it comes from /api/chat-personal for its owner and is never
 * stored. A new kind of card is one function in VIEWS. Spec: docs/specs/crm-personal-chat.md
 * js/chat-daily-cards.js shows the cards of the day through the same create() with a source of its own.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatPersonalCards = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var BATCH = 50;
    var RETRY_MS = [2000, 5000, 15000, 30000];
    var LONG_TEXT = 500;
    var ICONS = {
        announcement: '<path d="m3 9 15-5v16L3 15z"/><path d="m6 16 2 6"/><path d="M21 8v8"/>',
        shift_start: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        deposit: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="m9 15 2 2 4-4"/>',
        morning_summary: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>',
        shift_handover: '<path d="M4 8h14l-4-4"/><path d="M20 16H6l4 4"/>',
        schedule_wishes: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01"/>',
        agent_work: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5"/><circle cx="12" cy="12" r="2.5"/>',
        agent_safety: '<path d="M12 3 5 6v5c0 4.6 3 8 7 10 4-2 7-5.4 7-10V6z"/><path d="M12 8v4M12 15.5h.01"/>',
        purchase_approval: '<path d="M3 4h2l2.4 11h10.2L20 7H6"/><circle cx="9" cy="19.5" r="1.5"/><circle cx="16.5" cy="19.5" r="1.5"/>',
        purchase_dearer: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M12 14V8M9.5 10.5 12 8l2.5 2.5"/>',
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

    var WEEKDAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
    var dayNumbers = function (days) { return days.map(function (day) { return Number(day.slice(8)); }).join(', '); };

    /** A small calendar of the asked days only; a pressed day is one that does not suit. */
    function calendarHtml(card, picked, busy) {
        var first = new Date(card.from + 'T00:00:00Z');
        var days = [];
        for (var day = first; day.toISOString().slice(0, 10) <= card.through; day = new Date(day.getTime() + 86400000)) {
            var key = day.toISOString().slice(0, 10);
            days.push('<button type="button" data-personal-action="pick" data-value="' + key + '" aria-pressed="' + picked.includes(key) + '" aria-label="' +
                esc(day.toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })) + '"' +
                (days.length ? '' : ' style="grid-column-start:' + ((day.getUTCDay() + 6) % 7 + 1) + '"') + (busy ? ' disabled' : '') + '>' + day.getUTCDate() + '</button>');
        }
        return '<div class="chat-wish-days" role="group" aria-label="Дні, які не підходять">' +
            WEEKDAYS.map(function (name) { return '<span aria-hidden="true">' + name + '</span>'; }).join('') + days.join('') + '</div>';
    }

    /** «22–28 грудня», «29 грудня – 4 січня». */
    function daysText(from, until) {
        var day = function (value) { return new Date(value + 'T00:00:00Z').toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' }); };
        return from.slice(0, 7) === until.slice(0, 7) ? Number(from.slice(8)) + '–' + day(until) : day(from) + ' – ' + day(until);
    }

    var AGENT_ACTIONS = { question: 'Відповісти', approval: 'Переглянути умови', report: 'Переглянути результат', schedule: 'Переглянути розклад' };

    var PURCHASE_OVER = { withdrawn: 'Запит відкликано: закупівлю змінили або скасували.', expired: 'Строк запиту минув.' };

    function purchaseLines(card) {
        var rows = card.lines.map(function (line) { return { text: line.name, sub: line.count + (line.agreed ? ', погодили по ' + line.agreed : '') }; });
        if (card.linesTotal > rows.length) rows.push({ text: 'Усього позицій: ' + card.linesTotal });
        return '<ul class="chat-personal-rows">' + rows.map(rowHtml).join('') + '</ul>';
    }

    function purchaseLink(card, text) {
        return '<div class="chat-event-actions"><a class="chat-event-btn' + (card.state === 'open' ? ' is-primary' : '') + '" href="' + esc(card.url) + '">' + text + '</a></div>';
    }

    var wishText = function (days) { return days.length ? 'Просиш вільні: ' + dayNumbers(days) : 'Тобі все підходить'; };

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
        schedule_wishes: function (card, ui) {
            if (card.state === 'closed') return note('schedule_wishes', 'Це запитання вже недоступне.');
            var title = 'Графік на ' + card.label;
            var saved = card.days ? '<p class="chat-event-seen">' + icon('check') + wishText(card.days) + '</p>' : '';
            if (card.state !== 'open') return shell('schedule_wishes', title, esc(card.closedText), saved, true);
            var error = ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : '';
            if (card.days && !ui.picked) {
                return shell('schedule_wishes', title, 'Керівник бачить твою відповідь. Її можна змінити, поки графік не виставлено.', saved +
                    '<div class="chat-event-actions"><button type="button" class="chat-event-btn" data-personal-action="edit">Змінити</button></div>' + error);
            }
            var picked = ui.picked || [];
            var off = ui.busy ? ' disabled' : '';
            return shell('schedule_wishes', title, 'Познач дні, які тобі не підходять. Остаточно вирішує керівник.', calendarHtml(card, picked, ui.busy) +
                '<div class="chat-event-actions"><button type="button" class="chat-event-btn is-primary" data-personal-action="wish"' + (picked.length ? off : ' disabled') + '>' +
                (ui.busy ? 'Зберігаю…' : 'Готово') + '</button><button type="button" class="chat-event-btn" data-personal-action="all-fine"' + off + '>Мені все підходить</button></div>' + error);
        },
        /** An agent waits for a decision of this person. The decision itself is made on the page «Агенти», where everything about it is seen. */
        agent_work: function (card) {
            if (card.state === 'closed') return note('agent_work', 'Ця робота агента вам уже недоступна.');
            if (card.state !== 'open') return note('agent_work', (card.title ? esc(card.title) + ': ' : '') + 'уже вирішено.');
            return shell('agent_work', card.title, [card.agentName, card.task && card.task.title].filter(Boolean).map(esc).join(' · '),
                (card.risk ? '<p class="chat-event-error">Є ознаки небезпеки.</p>' : '') +
                (card.text ? '<p class="chat-personal-text">' + esc(card.text) + '</p>' : '') +
                '<div class="chat-event-actions"><a class="chat-event-btn is-primary" href="' + esc(card.url) + '">' + (AGENT_ACTIONS[card.type] || 'Відкрити роботу') + '</a></div>');
        },
        /** For people who may stop agents: something dangerous the CRM has not allowed, or how the last week went. */
        agent_safety: function (card, _ui, now) {
            if (card.state !== 'open') return note('agent_safety', 'Огляд безпеки агентів вам недоступний.');
            var review = '<div class="chat-event-actions"><a class="chat-event-btn is-primary" href="' + esc(card.url) + '">Відкрити огляд</a></div>';
            if (card.type === 'week') {
                return shell('agent_safety', 'Агенти за тиждень', esc(daysText(card.from, card.until)), '<ul class="chat-personal-rows">' + [
                    { text: 'Доручено робіт: ' + card.given + ', прийнято: ' + card.accepted }, { text: 'Відмов CRM: ' + card.refused + ', збоїв агентів: ' + card.failures },
                    card.signals ? { text: 'Сигналів безпеки: ' + card.signals, sub: 'Подивіться в огляді', alert: true } : { text: 'Сигналів безпеки немає' }
                ].map(rowHtml).join('') + '</ul>' + review);
            }
            return shell('agent_safety', 'Безпека агентів', [card.agentName, moment(card.lastAt, now)].map(esc).join(' · '),
                '<p class="chat-personal-text">' + esc(card.text) + '</p>' + (card.times > 1 ? '<p class="chat-event-count">Разів за день: ' + card.times + '</p>' : '') + review);
        },
        /** For those who may approve. The decision itself is made in the window of the purchase, where all its terms are seen. */
        purchase_approval: function (card, _ui, now) {
            if (card.state === 'closed') return note('purchase_approval', 'Ця закупівля вам недоступна.');
            if (card.state !== 'open') {
                var said = PURCHASE_OVER[card.state] || (card.state === 'approved' ? 'Погоджено: ' : 'Відхилено: ') + [card.by, moment(card.at, now)].filter(Boolean).join(', ') + '.';
                return shell('purchase_approval', card.what, esc(said), purchaseLink(card, 'Відкрити закупівлю'), true);
            }
            return shell('purchase_approval', 'Закупівля чекає вашого погодження', [card.supplier, card.total].filter(Boolean).map(esc).join(' · '), purchaseLines(card) +
                '<p class="chat-event-count">' + esc('Просить ' + [card.askedBy, moment(card.askedAt, now)].filter(Boolean).join(', ') + '. Чекає до ' + moment(card.until, now).replace(/^о /, '') + '.') + '</p>' +
                purchaseLink(card, 'Переглянути й вирішити'));
        },
        /** The invoice was higher than the approved price. Nothing waits for an answer: the goods are already taken. */
        purchase_dearer: function (card) {
            if (card.state !== 'open') return note('purchase_dearer', 'Ця закупівля вам недоступна.');
            return shell('purchase_dearer', 'Ціна в накладній вища, ніж погодили: на ' + card.more, [card.title, card.supplier].filter(Boolean).map(esc).join(' · '), purchaseLines(card) +
                '<p class="chat-event-count">' + esc('Товар прийнято' + (card.receivedBy ? ': ' + card.receivedBy : '') + '.') + '</p>' +
                purchaseLink(card, 'Відкрити закупівлю'));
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

    function forgetPicked(state) { state.picked = null; }

    /**
     * Where cards come from. By `name`: metadata.<name>Card, payload.<name>CardId, data-<name>-card and data-<name>-action.
     * `presses`: buttons that are one request, { action: { path, body(state), done(state) } }. `local`: buttons that only change the state on the screen. `explained`: refusals whose own words are shown.
     */
    var PERSONAL = {
        name: 'personal', base: '/api/chat-personal/cards', views: VIEWS, explained: [404, 409], failed: 'Не збереглось. Спробуй ще раз.',
        presses: {
            acknowledge: { path: 'acknowledge' },
            wish: { path: 'answer', body: function (state) { return { days: state.picked || [] }; }, done: forgetPicked },
            'all-fine': { path: 'answer', body: function () { return { days: [] }; }, done: forgetPicked }
        },
        local: {
            more: function (state) { state.full = true; },
            edit: function (state) { state.picked = state.view.days.slice(); },
            pick: function (state, day) {
                var picked = state.picked || [];
                state.picked = picked.includes(day) ? picked.filter(function (item) { return item !== day; }) : picked.concat(day).sort();
            }
        }
    };

    /** What one card says. `ui`: { busy, error, full, picked }. */
    function cardHtml(card, ui, now, views) {
        var view = (views || VIEWS)[card.kind];
        return view && card.state !== 'gone' ? view(card, ui || {}, now) : note(card.kind, 'Це повідомлення вже недоступне.');
    }

    function hasCard(msg, name) {
        var card = msg && !msg.deletedAt && msg.metadata && msg.metadata[(name || 'personal') + 'Card'];
        return Boolean(card && Number(card.id) > 0);
    }

    /** deps: api, notify, grow(element, change), messages (the feed), bar (the line under the header), announcements (TeamAnnouncements), canPublish(), source (PERSONAL). */
    function create(deps) {
        var win = deps.window || window;
        var doc = win.document;
        var source = deps.source || PERSONAL;
        var CARD = 'data-' + source.name + '-card';
        var ACTION = 'data-' + source.name + '-action';
        var cards = new Map();
        var wanted = new Set();
        var loading = false;
        var timer = 0;
        var failures = 0;

        var stateOf = function (id) {
            if (!cards.has(id)) cards.set(id, {});
            return cards.get(id);
        };
        var boxesOf = function (id) { return doc.querySelectorAll('[' + CARD + '="' + id + '"]'); };

        function fill(box, state) {
            if (!state.view) return;
            var html = cardHtml(state.view, state, undefined, source.views);
            // A repaint between a finger down and up would lose the press, so the same card is left alone.
            if (box.shownHtml === html) return;
            box.shownHtml = html;
            var active = box.contains(doc.activeElement) ? doc.activeElement : null;
            var caret = active && active.matches('textarea') ? [active.selectionStart, active.selectionEnd] : null;
            box.innerHTML = html;
            var bubble = box.closest('.chat-message');
            if (bubble) bubble.classList.add('has-event-card');
            // What a person is writing outlives every repaint.
            var field = box.querySelector('textarea');
            if (field) field.value = state.draft || '';
            if (field && caret) {
                field.focus({ preventScroll: true });
                field.setSelectionRange(caret[0], caret[1]);
            } else if (active) {
                // The same button after a repaint, so that a keyboard goes on from the pressed day.
                var next = Array.from(box.querySelectorAll('[' + ACTION + ']:not([disabled])')).find(function (button) {
                    return active.hasAttribute(ACTION) && button.getAttribute(ACTION) === active.getAttribute(ACTION) && button.dataset.value === active.dataset.value;
                }) || box.querySelector('[' + ACTION + ']:not([disabled]), a');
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
                var data = await deps.api('GET', source.base + '?ids=' + ids.join(','));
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

        async function press(id, action) {
            var state = stateOf(id);
            var request = source.presses[action];
            if (!request || state.busy || !state.view) return;
            state.busy = true;
            state.error = '';
            paint(id);
            try {
                state.view = (await deps.api('POST', source.base + '/' + id + '/' + request.path, request.body ? request.body(state) : undefined)).card;
                if (request.done) request.done(state);
            } catch (error) {
                state.error = source.explained.includes(error.status) ? error.message : source.failed;
                if (error.status) want([id]);
            }
            state.busy = false;
            paint(id);
        }

        function refresh() {
            failures = 0;
            clearTimeout(timer);
            timer = 0;
            want(Array.from(doc.querySelectorAll('[' + CARD + ']'), function (box) { return Number(box.getAttribute(CARD)); }));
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
            if (detail.eventType === 'chat:card-changed' && detail.payload && detail.payload[source.name + 'CardId']) want([Number(detail.payload[source.name + 'CardId'])]);
        });
        win.addEventListener('ws:reconnected', refresh);
        win.addEventListener('online', refresh);
        doc.addEventListener('visibilitychange', function () { if (!doc.hidden) refresh(); });
        if (source === PERSONAL) win.addEventListener('chat:channel-selected', function (event) { openChannel(event.detail.type === 'crm'); });
        if (deps.bar) deps.bar.addEventListener('click', function (event) {
            var button = event.target.closest('[data-personal-bar]');
            if (button) deps.announcements[button.dataset.personalBar === 'new' ? 'openForm' : 'openList'](button);
        });
        if (deps.messages) deps.messages.addEventListener('click', function (event) {
            var button = event.target.closest('[' + ACTION + ']');
            var box = button && button.closest('[' + CARD + ']');
            if (!box) return;
            var id = Number(box.getAttribute(CARD));
            var action = button.getAttribute(ACTION);
            var local = source.local && source.local[action];
            if (!local) return press(id, action);
            if (stateOf(id).busy || !stateOf(id).view) return;
            local(stateOf(id), button.dataset.value);
            paint(id);
        });
        if (deps.messages) deps.messages.addEventListener('input', function (event) {
            var box = event.target.matches('textarea') && event.target.closest('[' + CARD + ']');
            if (box) stateOf(Number(box.getAttribute(CARD))).draft = event.target.value;
        });

        return {
            /** The place of a card inside a message; it is filled as soon as the server answers. */
            messageHtml: function (msg) {
                if (!hasCard(msg, source.name)) return '';
                var id = Number(msg.metadata[source.name + 'Card'].id);
                want([id], 30);
                return '<div class="chat-event-card chat-personal-card" ' + CARD + '="' + id + '"></div>';
            },
            /** The message element is ready: a card already known is shown without a jump. */
            mount: function (el) {
                var box = el.querySelector('[' + CARD + ']');
                if (box) fill(box, stateOf(Number(box.getAttribute(CARD))));
            }
        };
    }

    return { cardHtml: cardHtml, create: create, esc: esc, hasCard: hasCard, icon: icon, moment: moment, place: place, section: section, shell: shell };
}));
