/*
 * ChatRequestForm - the window «Прохання». Its message gets the button «Беру» (js/chat-record-cards.js), and the first
 * colleague who presses it gets an ordinary task. Spec: docs/specs/chat-multi-actions.md
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatRequestForm = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /**
     * deps: overlay, api(method, path, body), newKey(), onCreated(message), focusBack().
     */
    function create(deps) {
        var overlay = deps.overlay;
        var form = overlay.querySelector('form');
        var field = form.elements.text;
        var submit = form.querySelector('[type="submit"]');
        var errorBox = form.querySelector('[data-request-error]');
        var channelId = null;
        var opened = 0;
        // The same words sent to the same chat after a lost answer must not become a second request.
        var attempt = null;

        function isOpen() { return overlay.style.display !== 'none'; }

        function open(id) {
            if (String(id) !== String(channelId)) field.value = '';
            channelId = id;
            opened += 1;
            errorBox.textContent = '';
            overlay.style.display = 'flex';
            field.focus();
        }

        // What was typed stays for this chat, so an accidental tap outside loses nothing.
        function close() {
            overlay.style.display = 'none';
            deps.focusBack();
        }

        form.addEventListener('submit', async function (event) {
            event.preventDefault();
            if (submit.disabled) return;
            var text = field.value.trim();
            if (!text) {
                errorBox.textContent = 'Напишіть, що треба зробити.';
                field.focus();
                return;
            }
            var target = channelId;
            var current = opened;
            var same = attempt && attempt.text === text && attempt.channelId === target;
            if (!same) attempt = { text: text, channelId: target, key: deps.newKey() };
            errorBox.textContent = '';
            submit.disabled = true;
            try {
                var message = await deps.api('POST', '/channels/' + target + '/messages', { content: text, request: true, clientMessageId: attempt.key });
                // No answer at all looks like an empty one here.
                if (!message) throw new Error('');
                attempt = null;
                if (field.value.trim() === text) field.value = '';
                deps.onCreated(message);
                if (current === opened && isOpen()) close();
            } catch (error) {
                errorBox.textContent = error.status && error.message ? error.message : 'Не надіслалось. Перевірте зв\'язок і спробуйте ще раз.';
            } finally {
                submit.disabled = false;
            }
        });
        form.querySelector('[data-request-cancel]').addEventListener('click', close);
        overlay.addEventListener('click', function (event) { if (event.target === overlay) close(); });

        return { open: open, close: close, isOpen: isOpen };
    }

    return { create: create };
}));
