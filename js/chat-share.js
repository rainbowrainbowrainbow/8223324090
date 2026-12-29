/*
 * ChatShare - the button «У чат» on a booking, a customer and a product: choose a chat, and a live card arrives there.
 *
 * A page puts ChatShare.buttonHtml({ kind, id, businessContext, className }) into its markup. The server decides whether
 * this person may share the record and what every reader sees on the card. Spec: docs/specs/chat-record-cards.md
 */
(function (root) {
    'use strict';

    var CONTEXT = 'event_genix';
    var LABELS = { booking: 'бронювання', customer: 'клієнта', product: 'товар' };
    var dialog = null;
    var state = {};

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /**
     * Only for people with the Park chat, and only for records of the Park. The booking summary is a page without the
     * shared state of the rights: there the button is shown and the window says it when the server refuses the chat.
     */
    function available(businessContext) {
        if ((businessContext || CONTEXT) !== CONTEXT) return false;
        return !root.AppState || root.canAccessPage('/chat') === true;
    }

    function buttonHtml(record) {
        if (!record || !LABELS[record.kind] || !record.id || !available(record.businessContext)) return '';
        return '<button type="button" class="chat-share-btn ' + esc(record.className) + '" data-chat-share="' + record.kind + '" data-share-id="' + esc(record.id) +
            '" aria-haspopup="dialog">У чат</button>';
    }

    async function request(method, path, body) {
        var headers = root.getAuthHeaders(Boolean(body));
        headers['X-Business-Context'] = CONTEXT;
        headers['X-Business-Scope'] = 'single';
        var response = await root.apiFetchWithAuthRetry('/api/chat' + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
        var data = await response.json().catch(function () { return {}; });
        if (!response.ok) throw Object.assign(new Error(data.error || 'Chat request failed'), { status: response.status });
        return data;
    }

    function build() {
        dialog = root.document.createElement('dialog');
        dialog.className = 'chat-share-dialog';
        dialog.setAttribute('aria-labelledby', 'chatShareTitle');
        dialog.innerHTML = '<div class="chat-share-head"><h2 id="chatShareTitle"></h2><button type="button" class="chat-share-close" data-share-close aria-label="Закрити">&times;</button></div>' +
            '<input type="search" class="chat-share-search" placeholder="Знайти чат або людину" aria-label="Знайти чат або людину" autocomplete="off">' +
            '<p class="chat-share-status" role="status"></p><ul class="chat-share-list"></ul>';
        root.document.body.appendChild(dialog);
        dialog.addEventListener('click', function (event) {
            // A dialog of the page may lie under this one: its own handlers must not see these clicks.
            event.stopPropagation();
            if (event.target === dialog || event.target.closest('[data-share-close]')) return dialog.close();
            var target = event.target.closest('[data-share-to]');
            if (target) return send(Number(target.dataset.shareTo));
            if (event.target.closest('[data-share-retry]')) return load();
            return undefined;
        });
        dialog.querySelector('input').addEventListener('input', paint);
        dialog.addEventListener('close', function () {
            var opener = state.opener;
            state = {};
            if (opener && opener.isConnected) opener.focus({ preventScroll: true });
        });
    }

    function paint() {
        var search = dialog.querySelector('input');
        var status = dialog.querySelector('.chat-share-status');
        var query = search.value.trim().toLocaleLowerCase('uk');
        var found = (state.channels || []).filter(function (channel) { return String(channel.name || '').toLocaleLowerCase('uk').includes(query); });
        search.hidden = Boolean(state.sentTo);
        status.classList.toggle('is-error', Boolean(state.error));
        if (state.error) status.innerHTML = esc(state.error) + (state.channels ? '' : ' <button type="button" class="chat-share-link" data-share-retry>Спробувати ще раз</button>');
        else if (state.sentTo) status.innerHTML = 'Картку надіслано: ' + esc(state.sentTo.name) + '. <a class="chat-share-link" href="/chat.html?channelId=' + state.sentTo.id + '">Відкрити чат</a>';
        else status.textContent = !state.channels ? 'Завантажую чати…' : found.length ? '' : 'Нічого не знайдено.';
        dialog.querySelector('ul').innerHTML = state.sentTo ? '' : found.map(function (channel) {
            var busy = state.sending === channel.id;
            return '<li><button type="button" class="chat-share-target" data-share-to="' + Number(channel.id) + '"' + (state.sending ? ' disabled' : '') + '><span>' + esc(channel.name) + '</span><small>' +
                (busy ? 'Надсилаю…' : channel.isDm ? 'Особистий' : '') + '</small></button></li>';
        }).join('');
    }

    async function load() {
        var own = state;
        own.error = '';
        paint();
        try {
            var channels = await request('GET', '/channels');
            own.channels = (Array.isArray(channels) ? channels : channels.channels || []).filter(function (channel) {
                return channel.type !== 'assistant' && channel.linkedEntityType !== 'assistant_dialog';
            });
        } catch (error) {
            own.error = error.status === 403 ? 'Чат вам недоступний.' : 'Не вдалося завантажити чати.';
        }
        if (own === state) paint();
    }

    async function send(channelId) {
        var own = state;
        if (own.sending || own.sentTo) return;
        var channel = own.channels.find(function (item) { return Number(item.id) === channelId; });
        own.sending = channel.id;
        own.error = '';
        // The same key for a repeated press after a lost answer: the card is never sent twice.
        own.keys[channelId] = own.keys[channelId] || root.crypto.randomUUID();
        paint();
        try {
            await request('POST', '/channels/' + channelId + '/messages', { recordCard: { kind: own.kind, id: own.id }, clientMessageId: own.keys[channelId] });
            own.sentTo = channel;
        } catch (error) {
            own.error = error.status && error.status < 500 ? error.message : 'Не надіслано. Перевірте звʼязок і натисніть ще раз.';
        }
        own.sending = 0;
        if (own !== state) return;
        paint();
        if (own.sentTo) dialog.querySelector('.chat-share-status a').focus({ preventScroll: true });
    }

    function open(record, opener) {
        if (!dialog) build();
        if (dialog.open) dialog.close();
        state = { kind: record.kind, id: record.id, opener: opener || null, keys: {} };
        dialog.querySelector('h2').textContent = 'Надіслати ' + LABELS[record.kind] + ' у чат';
        dialog.querySelector('input').value = '';
        paint();
        dialog.showModal();
        load();
    }

    // On the way down: the windows of a customer and a booking keep clicks to themselves.
    root.document.addEventListener('click', function (event) {
        var button = event.target.closest && event.target.closest('[data-chat-share]');
        if (!button) return;
        event.preventDefault();
        open({ kind: button.dataset.chatShare, id: button.dataset.shareId }, button);
    }, true);

    // A page window under this one listens for Escape and Tab: while a chat is being chosen, the keys belong here.
    root.addEventListener('keydown', function (event) {
        if (!dialog || !dialog.open) return;
        event.stopImmediatePropagation();
        if (event.key !== 'Escape') return;
        event.preventDefault();
        dialog.close();
    }, true);

    root.ChatShare = { available: available, buttonHtml: buttonHtml, open: open };
}(window));
