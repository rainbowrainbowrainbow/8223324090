/*
 * ChatGuests - guest links of an event chat: create a link, admit a guest, end access,
 * and talk in the separate guest chat. The server decides every right (chat.channels.manage
 * plus access to that event chat); this file only hides what it would refuse.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatGuests = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var LIST_POLL_MS = 10000;
    var CHAT_POLL_MS = 5000;
    var BADGE_POLL_MS = 60000;
    var TERM_LABELS = { 1: '1 день', 7: '7 днів', 30: '30 днів' };

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function moment(value) {
        var date = new Date(value);
        if (!value || isNaN(date.getTime())) return '';
        return date.toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
    }

    function isEventChannel(channel) {
        return Boolean(channel) && !channel.isDm && (channel.type === 'booking' || channel.linkedEntityType === 'booking');
    }

    function canManageGuests() {
        return typeof canAccess === 'function' && canAccess('chat.channels.manage') === true;
    }

    function rowText(invite) {
        if (invite.state === 'pending') return 'Чекає на підтвердження';
        if (invite.state === 'confirmed') return 'У чаті до ' + moment(invite.expiresAt);
        if (invite.state === 'unused') return 'Ще не відкрили. Діє до ' + moment(invite.expiresAt);
        if (invite.state === 'expired') return 'Термін завершився ' + moment(invite.expiresAt);
        return 'Доступ закрито';
    }

    function rowHtml(invite, askId) {
        var name = invite.guestName || 'Посилання на ' + (TERM_LABELS[invite.termDays] || invite.termDays + ' дн.');
        var button = function (action, text, kind) {
            return '<button type="button" class="chat-guests-btn' + (kind ? ' chat-guests-btn--' + kind : '') + '" data-guest-action="' + action + '" data-id="' + invite.id + '" aria-label="' + esc(text + ': ' + name) + '">' + text + '</button>';
        };
        var actions = '';
        if (askId === invite.id) {
            actions = '<span class="chat-guests-ask">Точно?</span>' + button('revoke', 'Так, закрити', 'danger') + button('keep', 'Ні');
        } else if (invite.state === 'pending') {
            actions = button('confirm', 'Впустити', 'primary') + button('ask', 'Відмовити');
        } else if (invite.state === 'confirmed') {
            actions = button('ask', 'Закрити доступ');
        } else if (invite.state === 'unused') {
            actions = button('ask', 'Скасувати');
        }
        return '<li class="chat-guests-row chat-guests-row--' + invite.state + '"><div class="chat-guests-who"><strong>' + esc(name) + '</strong><span>' +
            esc(rowText(invite)) + '</span></div>' + (actions ? '<div class="chat-guests-actions">' + actions + '</div>' : '') + '</li>';
    }

    var ORDER = { pending: 0, confirmed: 1, unused: 2 };

    function listHtml(invites, askId) {
        var open = invites.filter(function (item) { return item.state in ORDER; })
            .sort(function (a, b) { return ORDER[a.state] - ORDER[b.state] || b.id - a.id; });
        var ended = invites.filter(function (item) { return !(item.state in ORDER); });
        var html = open.length
            ? '<ul class="chat-guests-list">' + open.map(function (item) { return rowHtml(item, askId); }).join('') + '</ul>'
            : '<p class="chat-guests-empty">Гостей ще немає. Створіть посилання й надішліть його гостю.</p>';
        if (ended.length) {
            html += '<details class="chat-guests-ended"><summary>Завершені (' + ended.length + ')</summary><ul class="chat-guests-list">' +
                ended.map(function (item) { return rowHtml(item, null); }).join('') + '</ul></details>';
        }
        return html;
    }

    function messageHtml(message) {
        return '<li class="chat-guests-msg' + (message.own ? ' is-own' : '') + '"><span class="chat-guests-msg-meta">' + esc(message.name) +
            (message.kind === 'guest' ? ' · гість' : '') + ' · ' + esc(moment(message.at)) + '</span><p>' + esc(message.text) + '</p></li>';
    }

    var DIALOG_HTML = '<div class="chat-guests-head"><div><h2 id="chatGuestsTitle">Гості події</h2><p data-guests-event></p></div>' +
        '<button type="button" class="chat-guests-close" data-guest-action="close" aria-label="Закрити">&times;</button></div>' +
        '<div class="chat-guests-tabs" role="tablist" aria-label="Розділи">' +
            '<button type="button" role="tab" id="chatGuestsTabList" aria-controls="chatGuestsList" data-guest-tab="list">Гості</button>' +
            '<button type="button" role="tab" id="chatGuestsTabChat" aria-controls="chatGuestsChat" data-guest-tab="chat">Гостьовий чат</button></div>' +
        '<p class="chat-guests-status" data-guests-status role="status"></p>' +
        '<section class="chat-guests-pane" id="chatGuestsList" role="tabpanel" aria-labelledby="chatGuestsTabList">' +
            '<p class="chat-guests-note">Гість бачить лише окремий гостьовий чат. Внутрішній чат команди йому недоступний.</p>' +
            '<form class="chat-guests-new" data-guests-new><fieldset><legend>Скільки діє доступ</legend>' +
                [1, 7, 30].map(function (days) {
                    return '<label><input type="radio" name="chatGuestTerm" value="' + days + '"' + (days === 7 ? ' checked' : '') + '><span>' + TERM_LABELS[days] + '</span></label>';
                }).join('') + '</fieldset><button type="submit" class="chat-guests-btn chat-guests-btn--primary">Створити посилання</button></form>' +
            '<div class="chat-guests-link" data-guests-link hidden><label for="chatGuestsLinkInput">Посилання для одного гостя</label>' +
                '<div><input id="chatGuestsLinkInput" type="text" readonly><button type="button" class="chat-guests-btn chat-guests-btn--primary" data-guest-action="copy">Скопіювати</button></div>' +
                '<p>Скопіюйте зараз: потім це посилання не можна показати ще раз.</p></div>' +
            '<div data-guests-rows><p class="chat-guests-empty">Завантаження…</p></div></section>' +
        '<section class="chat-guests-pane chat-guests-pane--chat" id="chatGuestsChat" role="tabpanel" aria-labelledby="chatGuestsTabChat" hidden>' +
            '<ol class="chat-guests-msgs" data-guests-msgs aria-live="polite" tabindex="0" aria-label="Повідомлення гостьового чату"></ol>' +
            '<form class="chat-guests-send" data-guests-send><textarea rows="2" maxlength="2000" aria-label="Повідомлення гостям" placeholder="Повідомлення гостям"></textarea>' +
            '<button type="submit" class="chat-guests-btn chat-guests-btn--primary">Надіслати</button></form></section>';

    function create(deps) {
        var doc = deps.document || document;
        var dialog = null;
        var channel = null;       // the event chat shown in the open dialog
        var watched = null;       // the event chat open behind it, for the header button
        var state = {};
        var listTimer = 0;
        var chatTimer = 0;
        var badgeTimer = 0;
        var $ = function (selector) { return dialog.querySelector(selector); };
        var url = function (id, tail) { return '/api/event-guest-chat/' + id + tail; };

        function setStatus(text, error) {
            var line = $('[data-guests-status]');
            line.textContent = text || '';
            line.classList.toggle('is-error', Boolean(error));
        }

        function fail(error, text) {
            setStatus((error && error.message) || text, true);
        }

        function paintBadge(invites) {
            var button = doc.getElementById('chatGuestsHeaderBtn');
            if (!button) return;
            var waiting = (invites || []).filter(function (item) { return item.state === 'pending'; }).length;
            button.querySelector('[data-guests-count]').textContent = waiting || '';
            button.classList.toggle('has-waiting', waiting > 0);
            var label = waiting ? 'Гості події: чекають на підтвердження ' + waiting : 'Гості події';
            button.title = label;
            button.setAttribute('aria-label', label);
        }

        function paintList() {
            var box = $('[data-guests-rows]');
            var html = listHtml(state.invites, state.askId);
            if (html === state.html) return;
            state.html = html;
            var active = doc.activeElement && box.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-id') : null;
            var ended = box.querySelector('details');
            var wasOpen = Boolean(ended && ended.open);
            box.innerHTML = html;
            if (wasOpen && box.querySelector('details')) box.querySelector('details').open = true;
            if (active) (box.querySelector('[data-id="' + active + '"]') || $('[data-guests-new] button')).focus();
        }

        async function loadList() {
            var id = channel && channel.id;
            if (!id) return;
            var request = ++state.listRequest;
            try {
                var data = await deps.api('GET', url(id, '/invites'));
                if (!channel || channel.id !== id || request !== state.listRequest || !data) return;
                state.invites = data.invites;
                if (state.listFailed) { state.listFailed = false; setStatus(''); }
                paintList();
                // A link that somebody has already used, or that was cancelled, must not be sent again.
                if (state.linkId && !data.invites.some(function (item) { return item.id === state.linkId && item.state === 'unused'; })) {
                    state.linkId = null;
                    $('#chatGuestsLinkInput').value = '';
                    $('[data-guests-link]').hidden = true;
                }
                if (watched && watched.id === id) paintBadge(data.invites);
            } catch (error) {
                if (!channel || channel.id !== id || request !== state.listRequest) return;
                state.listFailed = true;
                if (!state.invites) $('[data-guests-rows]').innerHTML = '<p class="chat-guests-empty">Список не завантажився. Спробуємо ще раз за кілька секунд.</p>';
                fail(error, 'Не вдалося оновити список гостей.');
            }
        }

        function addMessages(messages) {
            var list = $('[data-guests-msgs]');
            var atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
            var added = 0;
            messages.forEach(function (message) {
                if (state.seen[message.id]) return;
                state.seen[message.id] = true;
                state.lastId = Math.max(state.lastId, message.id);
                list.insertAdjacentHTML('beforeend', messageHtml(message));
                added += 1;
            });
            var empty = list.querySelector('.chat-guests-empty');
            if (!Object.keys(state.seen).length && !empty) list.innerHTML = '<li class="chat-guests-empty">Повідомлень ще немає.</li>';
            else if (added && empty) empty.remove();
            if (added && atEnd) list.scrollTop = list.scrollHeight;
        }

        async function loadMessages() {
            var id = channel && channel.id;
            if (!id || state.chatBusy) return;
            state.chatBusy = true;
            var current = state;
            try {
                var data = await deps.api('GET', url(id, '/messages?after=' + state.lastId));
                if (state !== current || !data) return;
                addMessages(data.messages);
                if (state.chatFailed) { state.chatFailed = false; setStatus(''); }
            } catch (error) {
                if (state !== current) return;
                state.chatFailed = true;
                fail(error, 'Не вдалося оновити гостьовий чат.');
            } finally {
                current.chatBusy = false;
            }
        }

        function showTab(name) {
            state.tab = name;
            dialog.querySelectorAll('[data-guest-tab]').forEach(function (tab) {
                var on = tab.getAttribute('data-guest-tab') === name;
                tab.setAttribute('aria-selected', String(on));
                tab.tabIndex = on ? 0 : -1;
            });
            $('#chatGuestsList').hidden = name !== 'list';
            $('#chatGuestsChat').hidden = name !== 'chat';
            clearInterval(chatTimer);
            if (name !== 'chat') return;
            loadMessages();
            chatTimer = setInterval(function () { if (!doc.hidden) loadMessages(); }, CHAT_POLL_MS);
        }

        async function act(action, id) {
            if (action === 'ask' || action === 'keep') {
                state.askId = action === 'ask' ? id : null;
                return paintList();
            }
            if (state.busy) return;
            state.busy = true;
            var current = state;
            try {
                await deps.api('POST', url(channel.id, '/invites/' + id + '/' + action), {});
                if (state !== current) return;
                state.askId = null;
                setStatus(action === 'confirm' ? 'Гостя впущено.' : 'Доступ закрито.');
            } catch (error) {
                if (state === current) fail(error, 'Не вдалося виконати дію.');
            } finally {
                current.busy = false;
            }
            if (state === current) await loadList();
        }

        async function copyLink() {
            var input = $('#chatGuestsLinkInput');
            input.select();
            try {
                await navigator.clipboard.writeText(input.value);
                setStatus('Посилання скопійовано.');
            } catch {
                setStatus('Посилання виділено. Скопіюйте його вручну.');
            }
        }

        async function createLink(event) {
            event.preventDefault();
            if (state.busy) return;
            state.busy = true;
            var current = state;
            var submit = $('[data-guests-new] button');
            submit.disabled = true;
            try {
                var termDays = Number($('[name="chatGuestTerm"]:checked').value);
                var data = await deps.api('POST', url(channel.id, '/invites'), { termDays: termDays });
                if (state !== current || !data) return;
                $('#chatGuestsLinkInput').value = doc.defaultView.location.origin + '/guest-chat#k=' + data.token;
                state.linkId = data.invite.id;
                $('[data-guests-link]').hidden = false;
                setStatus('Посилання створено.');
                await loadList();
            } catch (error) {
                if (state === current) fail(error, 'Не вдалося створити посилання.');
            } finally {
                current.busy = false;
                submit.disabled = false;
            }
        }

        async function sendMessage(event) {
            event.preventDefault();
            var field = $('[data-guests-send] textarea');
            var text = field.value.trim();
            if (!text || state.sending) return;
            state.sending = true;
            var current = state;
            var submit = $('[data-guests-send] button');
            submit.disabled = true;
            try {
                await deps.api('POST', url(channel.id, '/messages'), { text: text });
                if (state !== current) return;
                field.value = '';
                setStatus('');
                await loadMessages();
                var list = $('[data-guests-msgs]');
                list.scrollTop = list.scrollHeight;
            } catch (error) {
                if (state === current) fail(error, 'Повідомлення не надіслано.');
            } finally {
                current.sending = false;
                submit.disabled = false;
                if (state === current) field.focus();
            }
        }

        function stop() {
            clearInterval(listTimer);
            clearInterval(chatTimer);
            channel = null;
            state = {};
        }

        function build() {
            dialog = doc.createElement('dialog');
            dialog.className = 'chat-guests';
            dialog.setAttribute('aria-labelledby', 'chatGuestsTitle');
            dialog.innerHTML = DIALOG_HTML;
            doc.body.appendChild(dialog);
            dialog.addEventListener('close', stop);
            dialog.addEventListener('click', function (event) {
                if (event.target === dialog) return dialog.close();
                var tab = event.target.closest('[data-guest-tab]');
                if (tab) return showTab(tab.getAttribute('data-guest-tab'));
                var button = event.target.closest('[data-guest-action]');
                if (!button) return;
                var action = button.getAttribute('data-guest-action');
                if (action === 'close') return dialog.close();
                if (action === 'copy') return copyLink();
                act(action, Number(button.getAttribute('data-id')));
            });
            $('[role="tablist"]').addEventListener('keydown', function (event) {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                showTab(state.tab === 'list' ? 'chat' : 'list');
                $('[data-guest-tab="' + state.tab + '"]').focus();
            });
            $('[data-guests-new]').addEventListener('submit', createLink);
            $('[data-guests-send]').addEventListener('submit', sendMessage);
            $('[data-guests-send] textarea').addEventListener('keydown', function (event) {
                if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) sendMessage(event);
            });
        }

        function open(target) {
            if (!isEventChannel(target) || !canManageGuests()) return;
            if (!dialog) build();
            if (dialog.open) dialog.close();
            channel = target;
            state = { invites: null, html: null, askId: null, listRequest: 0, lastId: 0, seen: {}, tab: 'list' };
            $('[data-guests-event]').textContent = target.name || '';
            $('[data-guests-link]').hidden = true;
            $('#chatGuestsLinkInput').value = '';
            $('[data-guests-rows]').innerHTML = '<p class="chat-guests-empty">Завантаження…</p>';
            $('[data-guests-msgs]').innerHTML = '';
            $('[data-guests-send] textarea').value = '';
            setStatus('');
            showTab('list');
            dialog.showModal();
            loadList();
            clearInterval(listTimer);
            listTimer = setInterval(function () { if (!doc.hidden) loadList(); }, LIST_POLL_MS);
        }

        async function refreshBadge() {
            var target = watched;
            if (!target || doc.hidden || channel) return;
            try {
                var data = await deps.api('GET', url(target.id, '/invites'));
                if (data && watched === target) paintBadge(data.invites);
            } catch { /* the header count is optional; the dialog reports errors */ }
        }

        // Called whenever another chat is opened.
        function watch(next) {
            var button = doc.getElementById('chatGuestsHeaderBtn');
            var allowed = isEventChannel(next) && canManageGuests();
            if (button) button.hidden = !allowed;
            clearInterval(badgeTimer);
            if (dialog && dialog.open && (!next || !channel || next.id !== channel.id)) dialog.close();
            watched = allowed ? next : null;
            if (!allowed) return;
            paintBadge([]);
            refreshBadge();
            badgeTimer = setInterval(refreshBadge, BADGE_POLL_MS);
        }

        var headerButton = doc.getElementById('chatGuestsHeaderBtn');
        if (headerButton) headerButton.addEventListener('click', function () { open(watched); });

        return { open: open, watch: watch };
    }

    return { create: create, isEventChannel: isEventChannel, listHtml: listHtml, messageHtml: messageHtml };
}));
