/*
 * ChatSelection - choosing several messages of the open chat and acting on all of them.
 *
 * While it is on, every message carries one checkbox that covers it, so a tap can only choose: links, photos and
 * buttons under it do not react. The bar stands where the composer was; the draft in the composer stays untouched.
 * What the actions do belongs to the page (js/chat-page.js). Spec: docs/specs/chat-multi-actions.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatSelection = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // The same number as FORWARD_MAX in services/chatForwarding.js.
    var MAX = 30;
    var CHECK = '<span class="chat-select-dot" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></span>';

    function plural(count, one, few, many) {
        var tens = count % 100;
        var units = count % 10;
        if (units === 1 && tens !== 11) return one;
        if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return few;
        return many;
    }

    /** «1 повідомлення», «5 повідомлень». */
    function messagesText(count) {
        return count + ' ' + plural(count, 'повідомлення', 'повідомлення', 'повідомлень');
    }

    /** One text of several messages: who, when, what. A single message is copied as it is. */
    function joinTexts(items) {
        var texts = items.filter(function (item) { return item.text; });
        if (texts.length < 2) return texts.length ? texts[0].text : '';
        return texts.map(function (item) { return item.name + ', ' + item.time + ':\n' + item.text; }).join('\n\n');
    }

    /** What the bar may offer for these messages. */
    function offers(items) {
        return {
            forward: items.length > 0,
            copy: items.some(function (item) { return item.text; }),
            task: items.some(function (item) { return item.canTask; }),
            delete: items.some(function (item) { return item.canDelete; })
        };
    }

    /**
     * deps: feed, bar (elements), describe(el) -> item { id, seq, name, time, text, canTask, canDelete } or null when the
     *       message cannot be chosen, actions { forward, copy, task, delete }(items), notify(text), focusBack(id).
     */
    function create(deps) {
        var chosen = new Map(); // message id -> item, as it was when it was chosen
        var on = false;
        var count = deps.bar.querySelector('[data-selection-count]');
        // Messages that arrive, or are drawn again, while choosing is on.
        var arriving = new MutationObserver(function (records) {
            records.forEach(function (record) {
                record.addedNodes.forEach(function (node) {
                    if (node.nodeType !== 1) return;
                    if (node.matches('.chat-message')) paint(node);
                    else if (!node.closest('.chat-message')) node.querySelectorAll('.chat-message').forEach(paint);
                });
            });
        });

        function items() {
            return Array.from(chosen.values()).sort(function (a, b) { return a.seq - b.seq; });
        }

        function paintBar() {
            count.textContent = 'Вибрано: ' + chosen.size;
            var can = offers(items());
            deps.bar.querySelectorAll('[data-selection-action]').forEach(function (button) {
                button.disabled = !can[button.dataset.selectionAction];
            });
        }

        function paint(el) {
            var mark = el.querySelector(':scope > .chat-select-mark');
            var item = on ? deps.describe(el) : null;
            if (!item) {
                if (mark) mark.remove();
                el.classList.remove('is-selected');
                return;
            }
            if (!mark) {
                mark = document.createElement('button');
                mark.type = 'button';
                mark.className = 'chat-select-mark';
                mark.setAttribute('role', 'checkbox');
                mark.innerHTML = CHECK;
                el.appendChild(mark);
            }
            mark.setAttribute('aria-label', item.name + ', ' + item.time + ': ' + (item.text || 'без тексту').slice(0, 120));
            mark.setAttribute('aria-checked', String(chosen.has(item.id)));
            el.classList.toggle('is-selected', chosen.has(item.id));
        }

        function paintAll() { deps.feed.querySelectorAll('.chat-message').forEach(paint); }

        function toggle(el) {
            var item = deps.describe(el);
            if (!item) return;
            if (chosen.has(item.id)) chosen.delete(item.id);
            else if (chosen.size >= MAX) deps.notify('За раз можна вибрати до ' + messagesText(MAX) + '.', 'info');
            else chosen.set(item.id, item);
            if (!chosen.size) { stop(); return; }
            paint(el);
            paintBar();
        }

        function start(el) {
            if (on) return;
            on = true;
            deps.bar.hidden = false;
            arriving.observe(deps.feed, { childList: true, subtree: true });
            document.body.classList.add('is-selecting-messages');
            paintAll();
            toggle(el);
            var mark = el.querySelector(':scope > .chat-select-mark');
            if (mark) mark.focus({ preventScroll: true });
        }

        function stop() {
            if (!on) return;
            var focused = document.activeElement;
            var inside = deps.bar.contains(focused) || (focused && focused.classList.contains('chat-select-mark'));
            var message = inside && focused.closest('.chat-message');
            on = false;
            arriving.disconnect();
            chosen.clear();
            deps.bar.hidden = true;
            document.body.classList.remove('is-selecting-messages');
            paintAll();
            if (inside) deps.focusBack(message);
        }

        /** The message is deleted: it cannot be chosen any more. */
        function drop(id) {
            var el = deps.feed.querySelector('.chat-message[data-message-id="' + id + '"]');
            if (el) paint(el);
            if (!chosen.delete(String(id))) return;
            if (!chosen.size) stop();
            else paintBar();
        }

        deps.feed.addEventListener('click', function (event) {
            var mark = event.target.closest && event.target.closest('.chat-select-mark');
            if (!mark) return;
            event.stopPropagation();
            toggle(mark.closest('.chat-message'));
        });
        deps.bar.addEventListener('click', function (event) {
            if (event.target.closest('[data-selection-close]')) { stop(); return; }
            var button = event.target.closest('[data-selection-action]');
            if (button && !button.disabled) deps.actions[button.dataset.selectionAction](items());
        });

        return { start: start, stop: stop, drop: drop, isOn: function () { return on; } };
    }

    return { MAX: MAX, messagesText: messagesText, joinTexts: joinTexts, offers: offers, create: create };
}));
