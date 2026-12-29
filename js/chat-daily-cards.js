/*
 * ChatDailyCards - shared cards of the day in the chat of the managers: «Підсумок за …» in the morning and
 * «Передача зміни» in the evening with «Передав» and «Прийняв», and their switches in the settings of that chat.
 *
 * Loading, repeating and repainting are those of js/chat-personal-cards.js; here is only what a card says.
 * What is on it comes from /api/chat-daily, already cut for this person. Spec: docs/specs/chat-daily-cards.md
 */
(function (root, factory) {
    'use strict';
    var node = typeof module === 'object' && module.exports;
    var api = factory(node ? require('./chat-personal-cards') : root.ChatPersonalCards, node ? require('./chat-event-cards') : root.ChatEventCards);
    if (node) module.exports = api;
    else root.ChatDailyCards = api;
}(typeof self !== 'undefined' ? self : this, function (base, eventCards) {
    'use strict';

    var BASE = '/api/chat-daily';
    var MAX_NOTE = 1000;
    var esc = base.esc;
    var RULES = {
        chat_daily_summary: { label: 'Ранковий підсумок', about: 'Щодня о 9:00: що було вчора' },
        chat_daily_handover: { label: 'Передача зміни', about: 'Щодня за 30 хвилин до закриття' }
    };
    var TASK_STATES = { done: 'Уже зроблено', closed: 'Уже закрито', missed: 'Не зроблено' };

    function dayText(day) {
        return new Date(day + 'T12:00:00Z').toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    }

    /** `list` is null when this person has no access to it: then the card says nothing rather than «немає». */
    function listSection(title, list, empty, rowOf) {
        if (!list) return '';
        var rows = list.items.map(rowOf);
        if (list.total > rows.length) rows.push({ text: 'І ще ' + (list.total - rows.length) });
        if (list.hidden) rows.push({ text: rows.length ? 'Є й інші, які вам не видно' : 'Є, але вам їх не видно' });
        return base.section(title, rows.length ? rows : [{ text: empty }]);
    }

    function taskRow(task) {
        return { text: task.title, sub: TASK_STATES[task.state] || task.owner || '', url: task.url };
    }

    function eventRow(event) {
        return { text: [event.date, event.time, base.place(event)].filter(Boolean).join(' · ') || 'Свято', url: event.url };
    }

    function pressHtml(action, text, ui) {
        return '<div class="chat-event-actions"><button type="button" class="chat-event-btn is-primary" data-daily-action="' + action + '"' + (ui.busy ? ' disabled' : '') + '>' +
            (ui.busy ? 'Зберігаю…' : text) + '</button></div>';
    }

    function doneHtml(text, at, name, now) {
        return '<p class="chat-event-seen">' + base.icon('check') + esc([text + ' ' + base.moment(at, now), name].filter(Boolean).join(' · ')) + '</p>';
    }

    var NOTHING = '<p class="chat-event-note">Для ваших доступів тут нічого немає.</p>';

    var VIEWS = {
        morning_summary: function (card) {
            var quiet = card.repairs && card.tasks && !card.repairs.total && !card.tasks.total && !card.tasks.hidden;
            var body = (card.events == null ? '' : base.section('Свята', [{ text: card.events ? 'Свят за день: ' + card.events : 'Вчора свят не було' }])) +
                listSection('Поломки', card.repairs, 'Нових поломок не записано', taskRow) +
                listSection('Незроблені задачі', card.tasks, 'Немає', taskRow);
            return base.shell('morning_summary', 'Підсумок за ' + dayText(card.about), quiet ? 'Проблем не записано' : '', body || NOTHING);
        },
        shift_handover: function (card, ui, now) {
            var body = listSection('Не полагоджено', card.repairs, 'Усе полагоджено', taskRow) +
                listSection('Задачі, що зависли', card.tasks, 'Завислих задач немає', taskRow) +
                listSection('Свята попереду', card.events, 'До кінця завтрашнього дня немає', eventRow);
            var field = 'dailyNote' + card.id;
            return base.shell('shift_handover', 'Передача зміни', dayText(card.day), (body || NOTHING) +
                (card.note ? '<div class="chat-personal-section"><h4>Нотатка</h4><p class="chat-personal-text">' + esc(card.note) + '</p></div>' : '') +
                (card.canHandOver ? '<div class="ta-field chat-daily-note"><label for="' + field + '">Що ще передати (необовʼязково)</label><textarea id="' + field + '" rows="2" maxlength="' + MAX_NOTE + '"' +
                    (ui.busy ? ' readonly' : '') + '></textarea></div>' + pressHtml('hand-over', 'Передав', ui) : '') +
                (card.handedAt ? doneHtml('Передано', card.handedAt, card.handedBy, now) : card.canHandOver ? '' : '<p class="chat-event-count">Цю зміну не передали.</p>') +
                (card.canAccept ? pressHtml('accept', 'Прийняв', ui) : '') +
                (card.acceptedAt ? doneHtml('Прийнято', card.acceptedAt, card.acceptedBy, now)
                    : card.handedAt && !card.canAccept ? '<p class="chat-event-count">Чекаємо, поки інша людина натисне «Прийняв».</p>' : '') +
                (ui.error ? '<p class="chat-event-error" role="alert">' + esc(ui.error) + '</p>' : ''), card.state === 'past');
        }
    };

    var SOURCE = {
        name: 'daily', base: BASE + '/cards', views: VIEWS, explained: [400, 403, 404, 409], failed: 'Не збереглось. Спробуйте ще раз.',
        presses: {
            'hand-over': { path: 'hand-over', body: function (state) { return { note: state.draft || '' }; }, done: function (state) { state.draft = ''; } },
            accept: { path: 'accept' }
        }
    };

    /** Chats the server may accept; it checks once more and answers with an empty list for the others. */
    function mayHaveRules(channel) {
        return Boolean(channel) && !channel.isDm && !channel.isDefault && !channel.linkedEntityType && ['dm', 'assistant', 'crm', 'booking'].indexOf(channel.type) < 0;
    }

    function ruleLabel(rule) {
        var text = RULES[rule.code];
        return text.label + '<small class="chat-daily-rule-note">' + (rule.elsewhere ? 'Зараз надсилається в інший чат. Увімкніть, щоб перенести сюди.' : text.about) + '</small>';
    }

    /** deps: api, notify, grow, messages, canSetRules(). */
    function create(deps) {
        var cards = base.create({ window: deps.window, api: deps.api, grow: deps.grow, messages: deps.messages, source: SOURCE });
        return {
            messageHtml: cards.messageHtml,
            mount: cards.mount,
            rulesHtml: function (channel) {
                return mayHaveRules(channel) && deps.canSetRules() ? '<div class="chat-event-rules" data-daily-rules></div>' : '';
            },
            bindRules: function (container, channel) {
                var box = container.querySelector('[data-daily-rules]');
                if (box) eventCards.bindRules(box, deps, { path: BASE + '/channel/' + Number(channel.id) + '/rules', title: 'Картки дня в цьому чаті', label: ruleLabel });
            }
        };
    }

    return {
        cardHtml: function (card, ui, now) { return base.cardHtml(card, ui, now, VIEWS); },
        create: create, hasCard: function (msg) { return base.hasCard(msg, 'daily'); }, mayHaveRules: mayHaveRules
    };
}));
