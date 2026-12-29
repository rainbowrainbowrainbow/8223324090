/*
 * EventFeedback - what the team answered after an event, on the page of a booking and in the card of a customer.
 * The server decides who reads it: without the right, or without answers, nothing appears. Never printed: the
 * booking page is also given to customers. Spec: docs/specs/chat-event-finish.md
 */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.EventFeedback = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
    'use strict';

    var OUTCOMES = { good: 'Усе добре', problem: 'Були проблеми' };

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function listHtml(events) {
        return '<h4>Відповіді команди після свята</h4>' + events.map(function (event) {
            return '<div class="event-feedback-event"><h5>' + esc([event.date, event.time].filter(Boolean).join(' · ')) + '</h5><ul>' + event.answers.map(function (answer) {
                return '<li><strong class="' + (answer.outcome === 'problem' ? 'is-problem' : 'is-good') + '">' + OUTCOMES[answer.outcome] + '</strong>' +
                    (answer.name ? ' <span>' + esc(answer.name) + '</span>' : '') + (answer.comment ? '<p>' + esc(answer.comment) + '</p>' : '') + '</li>';
            }).join('') + '</ul></div>';
        }).join('');
    }

    /** `subject`: { booking: id } or { customer: id }. The box stays hidden until there is something to say. */
    async function show(box, subject) {
        if (!box) return;
        var key = JSON.stringify(subject);
        if (box.dataset.subject !== key) { box.hidden = true; box.innerHTML = ''; }
        box.dataset.subject = key;
        var events = null;
        try {
            var response = await root.fetch('/api/chat-cards/feedback?' + new URLSearchParams(subject), { headers: root.getAuthHeaders(false), cache: 'no-store' });
            // No chat in this account or business: there is nothing to say here.
            if (response.status === 401 || response.status === 403) events = [];
            else if (response.ok) events = (await response.json()).events;
        } catch (error) { /* said below */ }
        if (box.dataset.subject !== key) return;
        box.hidden = Boolean(events && !events.length);
        box.innerHTML = events ? (events.length ? listHtml(events) : '')
            : '<p role="alert">Відповіді команди не завантажились.</p><button type="button">Спробувати ще раз</button>';
        var retry = box.querySelector('button');
        if (retry) retry.addEventListener('click', function () { retry.disabled = true; show(box, subject); });
    }

    return { listHtml: listHtml, show: show };
}));
