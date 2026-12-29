/*
 * ChatSearchFilters - «Від кого» and «Коли» of the chat search.
 * Days are calendar days in Kyiv, both ends included (services/chatService.js searchMessages).
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatSearchFilters = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var PERIODS = [
        { id: '', label: 'Будь-коли' },
        { id: 'today', label: 'Сьогодні', days: 0 },
        { id: 'week', label: '7 днів', days: 6 },
        { id: 'month', label: '30 днів', days: 29 },
        { id: 'custom', label: 'Свої дати' }
    ];

    /** YYYY-MM-DD of the day in Kyiv, `back` days before `now`. */
    function kyivDay(now, back) {
        var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
        var date = new Date(today + 'T00:00:00Z');
        date.setUTCDate(date.getUTCDate() - (back || 0));
        return date.toISOString().slice(0, 10);
    }

    /** The part of the search address that carries the filters. */
    function toQuery(filters, now) {
        var period = PERIODS.find(function (one) { return one.id === filters.period; });
        var from = period && period.days != null ? kyivDay(now, period.days) : filters.period === 'custom' ? filters.from : '';
        var to = filters.period === 'custom' ? filters.to : '';
        // The other way round is a slip of the hand, not a wish to find nothing.
        if (from && to && from > to) { var later = from; from = to; to = later; }
        return (filters.person ? '&from_user=' + encodeURIComponent(filters.person) : '') +
            (from ? '&date_from=' + from : '') + (to ? '&date_to=' + to : '');
    }

    /** options: { root, onChange() } */
    function create(options) {
        var root = options.root;
        if (!root) return null;
        var request = 0;
        root.innerHTML =
            '<label class="chat-search-filter"><span>Від кого</span><select data-filter="person"><option value="">Будь-хто</option></select></label>' +
            '<label class="chat-search-filter"><span>Коли</span><select data-filter="period">' + PERIODS.map(function (one) {
                return '<option value="' + one.id + '">' + one.label + '</option>';
            }).join('') + '</select></label>' +
            '<span class="chat-search-days" hidden>' +
                '<label class="chat-search-filter"><span>Від дати</span><input type="date" data-filter="from"></label>' +
                '<label class="chat-search-filter"><span>До дати</span><input type="date" data-filter="to"></label></span>';
        var field = function (name) { return root.querySelector('[data-filter="' + name + '"]'); };
        var days = root.querySelector('.chat-search-days');

        root.addEventListener('change', function () {
            days.hidden = field('period').value !== 'custom';
            options.onChange();
        });

        // The people of this conversation, or of all chats. The chosen person stays while they are on the list.
        async function show(loadPeople) {
            var current = ++request;
            root.hidden = false;
            var people = [];
            try { people = await loadPeople(); } catch (err) { console.error('[Chat] Search people error:', err); }
            if (current !== request) return;
            var select = field('person');
            var chosen = select.value;
            select.replaceChildren(select.options[0]);
            people.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'uk'); }).forEach(function (person) {
                select.add(new Option(person.name, person.username));
            });
            select.value = chosen;
            if (select.selectedIndex < 0) { select.value = ''; options.onChange(); }
        }

        return {
            show: show,
            reset: function () {
                request++;
                root.hidden = true;
                days.hidden = true;
                ['person', 'period', 'from', 'to'].forEach(function (name) { field(name).value = ''; });
            },
            query: function () {
                return toQuery({ person: field('person').value, period: field('period').value, from: field('from').value, to: field('to').value }, new Date());
            }
        };
    }

    return { create: create, kyivDay: kyivDay, toQuery: toQuery };
}));
