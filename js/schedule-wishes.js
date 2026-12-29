/*
 * ScheduleWishes - what people asked for in the next schedule, for the person who composes it: the list above the
 * schedule and in the task «Виставити графік», and the mark on a day of the schedule. It only shows: a wish never
 * changes the schedule. People answer in the chat, js/chat-personal-cards.js. Spec: docs/specs/schedule-wishes.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ScheduleWishes = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var FAILED = { failed: true, periods: [] };
    var MARK = 'просить вільний';

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /** Never throws: without the wishes the schedule still opens and says that they are missing. */
    async function load(from, to, request, options) {
        try {
            var response = await request('/api/schedule-wishes?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to), options);
            if (response.status === 403) return { periods: [] };
            if (!response.ok) return FAILED;
            var data = await response.json();
            return { periods: Array.isArray(data.periods) ? data.periods : [] };
        } catch (error) {
            return FAILED;
        }
    }

    /** Did this person ask for this day off? */
    function asks(wishes, staffId, date) {
        return Boolean(wishes) && wishes.periods.some(function (period) {
            return period.from <= date && date <= period.through && period.people.some(function (person) {
                return Number(person.staffId) === Number(staffId) && (person.days || []).includes(date);
            });
        });
    }

    function markHtml(wishes, staffId, date) {
        return asks(wishes, staffId, date) ? '<span class="sch-wish">' + MARK + '</span>' : '';
    }

    function late(person) {
        return person.late ? ' <span class="schedule-wish-late">відповідь пізно</span>' : '';
    }

    function group(title, people, line) {
        return people.length ? '<div class="schedule-wish-group"><h4>' + title + ': ' + people.length + '</h4><ul>' +
            people.map(function (person) { return '<li>' + line(person) + '</li>'; }).join('') + '</ul></div>' : '';
    }

    /** One period: a line with the numbers, the names under it. */
    function periodHtml(period, open) {
        var people = period.people;
        var off = people.filter(function (person) { return person.days && person.days.length; });
        var fine = people.filter(function (person) { return person.days && !person.days.length; });
        var silent = people.filter(function (person) { return person.asked && !person.days; });
        var unasked = people.filter(function (person) { return !person.asked; });
        var name = function (person) { return esc(person.name) + late(person); };
        return '<details class="schedule-wishes"' + (open ? ' open' : '') + ' data-wishes-period="' + esc(period.from) + '"><summary><strong>Побажання на ' + esc(period.label) + '</strong> <span>' +
            [off.length && 'просять вільні дні: ' + off.length, fine.length && 'усе підходить: ' + fine.length, silent.length && 'не відповіли: ' + silent.length]
                .filter(Boolean).join(' · ') + '</span></summary><div class="schedule-wish-groups">' +
            group('Просять вільні дні', off, function (person) {
                return esc(person.name) + ' · <b>' + person.days.map(function (day) { return Number(day.slice(8)); }).join(', ') + '</b>' + late(person);
            }) + group('Не відповіли', silent, name) + group('Усе підходить', fine, name) + group('Не отримали запитання, бо не мають чату в CRM', unasked, name) +
            '</div></details>';
    }

    /** `openPeriods`: periods whose names stay on the screen after a repaint. */
    function listHtml(wishes, openPeriods) {
        if (!wishes) return '';
        if (wishes.failed) return '<p class="schedule-wishes-failed" role="status">Побажання людей зараз не завантажились. Онови сторінку.</p>';
        return wishes.periods.map(function (period) { return periodHtml(period, (openPeriods || []).includes(period.from)); }).join('');
    }

    function render(box, wishes) {
        if (!box) return;
        var open = Array.from(box.querySelectorAll('details[open]'), function (item) { return item.dataset.wishesPeriod; });
        var html = listHtml(wishes, open);
        // The schedule repaints after every saved day; the list with the focus in it stays as it is.
        if (box.shownWishes !== wishes) box.innerHTML = html;
        box.shownWishes = wishes;
        box.hidden = !html;
    }

    return { MARK: MARK, asks: asks, listHtml: listHtml, load: load, markHtml: markHtml, periodHtml: periodHtml, render: render };
}));
