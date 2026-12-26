/*
 * Guest page of an event chat. Everything it shows comes from /api/guest-chat, which accepts
 * only this guest's own cookie. All text is written with textContent.
 */
(function () {
    'use strict';

    var API = '/api/guest-chat';
    var $ = function (id) { return document.getElementById(id); };
    var VIEWS = ['guestLoading', 'guestJoin', 'guestWaiting', 'guestClosed', 'guestChat'];
    var token = null;
    var inviteId = null;
    var source = null;
    var reconnectTimer = 0;
    var subtitleTimer = 0;
    var checkingSource = null;
    var seen = new Set();
    var lastId = 0;

    function show(view) {
        VIEWS.forEach(function (id) { $(id).hidden = id !== view; });
        $('guestApp').classList.toggle('is-chat', view === 'guestChat');
    }

    async function call(method, path, body) {
        var options = { method: method, credentials: 'same-origin', cache: 'no-store', headers: {} };
        if (body) {
            options.headers = { 'Content-Type': 'application/json', 'X-Guest-Chat': '1' };
            options.body = JSON.stringify(body);
        }
        var response;
        try {
            response = await fetch(API + path, options);
        } catch {
            throw Object.assign(new Error('Немає зв’язку. Перевірте інтернет і спробуйте ще раз.'), { status: 0 });
        }
        var data = await response.json().catch(function () { return {}; });
        if (!response.ok) throw Object.assign(new Error(data.error || 'Щось пішло не так. Спробуйте ще раз.'), { status: response.status, code: data.code });
        return data;
    }

    function stopLive() {
        clearTimeout(reconnectTimer);
        clearInterval(subtitleTimer);
        if (source) source.close();
        source = null;
    }

    // Ended access also removes the conversation from the screen.
    function closed(title, text, retry) {
        stopLive();
        $('guestMessages').replaceChildren();
        $('guestSub').textContent = '';
        seen.clear();
        lastId = 0;
        $('guestClosedTitle').textContent = title;
        $('guestClosedText').textContent = text;
        $('guestRetry').hidden = !retry;
        show('guestClosed');
    }

    function ended() {
        closed('Доступ завершено', 'Попросіть менеджера надіслати нове посилання, якщо чат ще потрібен.');
    }

    function failed(error) {
        if (error.status === 401) return ended();
        if (error.status === 404) return closed('Посилання не діє', 'Його вже використали або термін завершився. Попросіть менеджера надіслати нове.');
        closed('Не вдалося відкрити чат', error.message, true);
    }

    function time(value) {
        return new Date(value).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }

    function add(message) {
        if (seen.has(message.id)) return;
        seen.add(message.id);
        var list = $('guestMessages');
        var atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        var item = document.createElement('li');
        item.className = message.own ? 'is-own' : message.kind === 'staff' ? 'is-staff' : '';
        var meta = document.createElement('span');
        var role = message.own ? '' : message.kind === 'staff' ? ' · команда свята' : ' · гість';
        meta.textContent = (message.own ? 'Ви' : message.name) + role + ' · ' + time(message.at);
        var text = document.createElement('p');
        text.textContent = message.text;
        item.append(meta, text);
        list.append(item);
        if (atEnd || message.own) list.scrollTop = list.scrollHeight;
    }

    async function loadMessages(current) {
        var data;
        do {
            var after = lastId;
            data = await call('GET', '/' + inviteId + '/messages?after=' + after);
            if (source !== current) return;
            data.messages.forEach(add);
            // Only a full read moves the mark: a live message may overtake an earlier one.
            data.messages.forEach(function (message) { lastId = Math.max(lastId, message.id); });
            // The first request returns the newest page; later ones walk forward to the end.
            if (!after) break;
        } while (data.messages.length);
        $('guestNet').textContent = seen.size ? '' : 'Повідомлень ще немає. Напишіть перше.';
    }

    // The browser reconnects by itself after a network break, but not after an HTTP refusal.
    function goLive(confirmed) {
        stopLive();
        var current = source = new EventSource(API + '/' + inviteId + '/stream');
        if (confirmed) subtitleTimer = setInterval(refreshSubtitle, 15000);
        source.addEventListener('ready', function () {
            if (confirmed && source === current) loadMessages(current).catch(function (error) {
                if (source === current && error.status === 401) ended();
            });
        });
        source.addEventListener('message', function (event) {
            add(JSON.parse(event.data));
            $('guestNet').textContent = '';
        });
        source.addEventListener('confirmed', enter);
        source.addEventListener('end', function (event) {
            if (JSON.parse(event.data).reason === 'ended') return ended();
            closed('Чат відкрито в іншій вкладці', 'Щоб продовжити тут, натисніть кнопку.', true);
        });
        source.onerror = function () {
            if (source !== current) return;
            if (confirmed) $('guestNet').textContent = 'Зв’язок перервався. Відновлюємо…';
            if (source.readyState !== EventSource.CLOSED) return;
            stopLive();
            reconnectTimer = setTimeout(enter, 5000);
        };
    }

    function subtitle(session) {
        if (!session.expiresAt) return '';
        var day = session.eventDate && new Date(session.eventDate + 'T12:00:00');
        return (day ? day.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' }) + ' · ' : '') + 'доступ до ' + time(session.expiresAt);
    }

    // The message stream does not send booking-date changes. Read the current
    // session without redeeming another invite or reopening the conversation.
    async function refreshSubtitle() {
        var current = source;
        if (!current || checkingSource === current || document.hidden || $('guestChat').hidden) return;
        checkingSource = current;
        try {
            var session = await call('GET', '/' + inviteId + '/me');
            if (source !== current) return;
            if (session.state !== 'confirmed') return ended();
            var text = subtitle(session);
            if ($('guestSub').textContent !== text) $('guestSub').textContent = text;
        } catch (error) {
            if (source === current && error.status === 401) ended();
        } finally {
            if (checkingSource === current) checkingSource = null;
        }
    }

    async function enter() {
        try {
            var session = await call('GET', '/' + inviteId + '/me');
            var confirmed = session.state === 'confirmed';
            $('guestSub').textContent = subtitle(session);
            show(confirmed ? 'guestChat' : 'guestWaiting');
            goLive(confirmed);
        } catch (error) {
            // A short break while the chat is open must not wipe it.
            if (error.status !== 401 && !$('guestChat').hidden) {
                clearTimeout(reconnectTimer);
                reconnectTimer = setTimeout(enter, 5000);
                return;
            }
            failed(error);
        }
    }

    function joined(answer) {
        inviteId = answer.id;
        token = null;
        // The used link leaves the address bar; the cookie alone opens the chat after a reload.
        history.replaceState(null, '', location.pathname + '#chat=' + inviteId);
        return enter();
    }

    async function start() {
        show('guestLoading');
        var hash = new URLSearchParams(location.hash.slice(1));
        try {
            if (hash.get('k')) {
                token = hash.get('k');
                var answer = await call('POST', '/join', { token: token });
                if (answer.state !== 'name_required') return joined(answer);
                show('guestJoin');
                $('guestName').focus();
            } else if (/^[1-9][0-9]{0,17}$/.test(hash.get('chat') || '')) {
                inviteId = hash.get('chat');
                await enter();
            } else {
                closed('Відкрийте чат за посиланням', 'Посилання надсилає менеджер події. Воно діє для однієї людини.');
            }
        } catch (error) {
            failed(error);
        }
    }

    $('guestJoin').addEventListener('submit', async function (event) {
        event.preventDefault();
        var button = event.target.querySelector('button');
        if (button.disabled) return;
        button.disabled = true;
        $('guestJoinError').textContent = '';
        try {
            await joined(await call('POST', '/join', { token: token, name: $('guestName').value }));
        } catch (error) {
            if (error.status === 404) failed(error);
            else $('guestJoinError').textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });

    $('guestSend').addEventListener('submit', async function (event) {
        event.preventDefault();
        var button = event.target.querySelector('button');
        var field = $('guestText');
        if (button.disabled || !field.value.trim()) return;
        button.disabled = true;
        $('guestSendError').textContent = '';
        try {
            var answer = await call('POST', '/' + inviteId + '/messages', { text: field.value });
            field.value = '';
            add(answer.message);
            $('guestNet').textContent = '';
        } catch (error) {
            if (error.status === 401) ended();
            else $('guestSendError').textContent = error.message;
        } finally {
            button.disabled = false;
            field.focus();
        }
    });

    $('guestText').addEventListener('keydown', function (event) {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        if (matchMedia('(pointer: coarse)').matches) return;
        event.preventDefault();
        $('guestSend').requestSubmit();
    });

    $('guestRetry').addEventListener('click', start);
    document.addEventListener('visibilitychange', refreshSubtitle);
    window.addEventListener('hashchange', function () { stopLive(); start(); });
    start();
}());
