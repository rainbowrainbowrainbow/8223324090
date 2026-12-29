/*
 * ChatWrite - the «Написати» button beside a person outside the chat: schedule, tasks, dashboard.
 *
 * A page puts ChatWrite.slotHtml({ staffId | userId, name }) into its markup. The slot becomes a button when the
 * person can open the Park chat, a short explanation when they have no CRM login, and nothing for yourself or
 * when you have no chat. `explained` means that the row itself already says there is no CRM login.
 * The server decides who may write to whom; a page only shows what it answered.
 */
(function (root) {
    'use strict';

    var RELOAD_MS = 5 * 60 * 1000;
    var contacts = null;
    var scheduled = false;

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function icon(off) {
        return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.8-.9L3 21l1.9-5.2a8.4 8.4 0 1 1 16.1-4.3z"/>' + (off ? '<path d="m4 4 16 16"/>' : '') + '</svg>';
    }

    function slotHtml(person) {
        var staffId = Number(person && person.staffId) || 0;
        var userId = Number(person && person.userId) || 0;
        if (!staffId && !userId) return '';
        return '<span class="chat-write" data-chat-write' + (userId ? ' data-user-id="' + userId + '"' : ' data-staff-id="' + staffId + '"') +
            (person.explained ? ' data-explained' : '') + ' data-name="' + esc(person.name) + '"></span>';
    }

    async function request(method, path, body) {
        var headers = root.getAuthHeaders(Boolean(body));
        headers['X-Business-Context'] = 'event_genix';
        headers['X-Business-Scope'] = 'single';
        var response = await root.apiFetchWithAuthRetry('/api/chat' + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
        if (!response.ok) throw Object.assign(new Error('Chat request failed'), { status: response.status });
        return response.json();
    }

    function loadContacts() {
        if (contacts && Date.now() - contacts.at < RELOAD_MS) return contacts.promise;
        var promise = request('GET', '/contacts').then(function (data) {
            return { me: data.me, users: new Set(data.people.map(function (person) { return person.userId; })),
                staff: new Map(data.people.flatMap(function (person) { return person.staffIds.map(function (id) { return [id, person.userId]; }); })) };
        }).catch(function (error) {
            // No access to the chat is an answer; a lost network is asked again with the next list.
            if (error.status !== 403) contacts = null;
            return null;
        });
        contacts = { at: Date.now(), promise: promise };
        return promise;
    }

    async function fill() {
        scheduled = false;
        var slots = root.document.querySelectorAll('[data-chat-write]:empty:not([data-ready])');
        if (!slots.length) return;
        var known = await loadContacts();
        if (!known) return;
        slots.forEach(function (slot) {
            slot.dataset.ready = '1';
            var staffId = Number(slot.dataset.staffId);
            var userId = Number(slot.dataset.userId) || known.staff.get(staffId) || 0;
            if (userId === known.me.userId || (staffId && known.me.staffIds.includes(staffId))) return;
            if (known.users.has(userId)) {
                slot.innerHTML = '<button type="button" class="chat-write-btn" data-chat-write-to="' + userId + '" title="Написати в чат" aria-label="Написати: ' + esc(slot.dataset.name) + '">' + icon() + '</button>';
            } else if (!slot.hasAttribute('data-explained')) {
                var why = 'Написати не можна: немає входу в чат CRM';
                slot.innerHTML = '<span class="chat-write-none" role="img" title="' + why + '" aria-label="' + why + '">' + icon(true) + '</span>';
            }
        });
    }

    function schedule() {
        if (scheduled) return;
        scheduled = true;
        root.requestAnimationFrame(function () { fill(); });
    }

    async function write(button) {
        if (button.disabled) return;
        button.disabled = true;
        try {
            var channel = await request('POST', '/dm', { targetUserId: Number(button.dataset.chatWriteTo) });
            root.location.href = '/chat.html?channelId=' + encodeURIComponent(channel.id);
        } catch (error) {
            if (typeof root.showNotification === 'function') root.showNotification('Не вдалося відкрити розмову. Спробуйте ще раз.', 'error');
        } finally {
            button.disabled = false;
        }
    }

    // The button sits inside rows that open something else: only the chat answers this press.
    root.addEventListener('click', function (event) {
        var button = event.target.closest && event.target.closest('[data-chat-write-to]');
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        write(button);
    }, true);
    root.addEventListener('keydown', function (event) {
        if ((event.key === 'Enter' || event.key === ' ') && event.target.closest && event.target.closest('[data-chat-write-to]')) event.stopPropagation();
    }, true);

    new MutationObserver(function (changes) {
        if (changes.some(function (change) { return change.addedNodes.length; })) schedule();
    }).observe(root.document.documentElement, { childList: true, subtree: true });

    root.ChatWrite = { slotHtml: slotHtml };
}(window));
