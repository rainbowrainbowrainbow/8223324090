/*
 * ChatTaskOutcomes - the switch «Надсилати сюди рішення по задачах» in the chat settings panel.
 * The server decides who may change it (the same right as renaming the chat, sent as canManage)
 * and keeps it off in every chat until somebody switches it on.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatTaskOutcomes = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function isAvailable(channel) {
        return Boolean(channel && channel.canManage === true && !channel.isDm);
    }

    function rowHtml(channel) {
        if (!isAvailable(channel)) return '';
        return '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:44px;padding:12px 16px;border-bottom:1px solid var(--border-color);">' +
            '<label for="_infoPanelTaskOutcomes" style="cursor:pointer">Надсилати сюди рішення по задачах</label>' +
            '<label class="chat-mute-toggle" style="flex-shrink:0">' +
                '<input type="checkbox" id="_infoPanelTaskOutcomes"' + (channel.taskOutcomesEnabled ? ' checked' : '') + '>' +
                '<span class="chat-mute-slider"></span>' +
            '</label>' +
        '</div>';
    }

    /** deps: api(method, path, body), notify(text, type). */
    function bind(container, channel, deps) {
        var input = container.querySelector('#_infoPanelTaskOutcomes');
        if (!input) return;
        input.addEventListener('change', async function () {
            var enabled = input.checked;
            input.disabled = true;
            try {
                await deps.api('PATCH', '/channels/' + channel.id, { taskOutcomesEnabled: enabled });
                channel.taskOutcomesEnabled = enabled;
                deps.notify(enabled ? 'Рішення по задачах надходитимуть у цей чат' : 'Рішення по задачах сюди більше не надходитимуть', 'success');
            } catch (err) {
                input.checked = !enabled;
                deps.notify('Не вдалося змінити налаштування. Спробуйте ще раз.', 'error');
            } finally {
                input.disabled = false;
            }
        });
    }

    return { bind: bind, rowHtml: rowHtml };
}));
