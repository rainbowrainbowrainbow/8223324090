/*
 * ChatArchive - the «Архів» panel: find an archived channel, restore the same one
 * (package 3, stream H). The server decides which channels are listed and who may
 * restore them (the same right as archiving, sent as canRestore).
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatArchive = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function filterChannels(channels, query) {
        var needle = String(query || '').trim().toLocaleLowerCase('uk-UA');
        if (!needle) return channels;
        return channels.filter(function (channel) {
            return ((channel.name || '') + ' ' + (channel.description || '')).toLocaleLowerCase('uk-UA').includes(needle);
        });
    }

    function archivedDate(value) {
        var date = new Date(value);
        if (!value || isNaN(date.getTime())) return '';
        return 'В архіві з ' + date.toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Kyiv' });
    }

    function stateHtml(text, retry, error) {
        return '<div class="chat-notes-state' + (error ? ' chat-notes-state--error' : '') + '" role="' + (error ? 'alert' : 'status') + '">' +
            '<p>' + text + '</p>' + (retry ? '<button type="button" class="chat-modal-btn" data-archive-retry>Спробувати ще раз</button>' : '') + '</div>';
    }

    function listHtml(channels, query, busyId) {
        var found = filterChannels(channels, query);
        if (!found.length) return stateHtml(channels.length ? 'За цим запитом каналів не знайдено.' : 'Архівованих каналів немає.');
        return '<ul class="chat-archive-cards">' + found.map(function (channel) {
            var busy = String(channel.id) === String(busyId);
            var since = archivedDate(channel.archivedAt);
            return '<li class="chat-archive-card">' +
                '<div class="chat-archive-name">' + esc(channel.name) + '</div>' +
                (channel.description ? '<div class="chat-archive-desc">' + esc(channel.description) + '</div>' : '') +
                (since ? '<div class="chat-note-meta">' + esc(since) + '</div>' : '') +
                (channel.canRestore ? '<button type="button" class="chat-modal-btn chat-archive-restore" data-archive-restore="' + esc(channel.id) + '"' +
                    (busyId ? ' disabled' : '') + ' aria-label="Відновити канал ' + esc(channel.name) + '">' + (busy ? 'Відновлюю…' : 'Відновити') + '</button>' : '') +
            '</li>';
        }).join('') + '</ul>';
    }

    /** deps: api(method, path), notify(text, type), confirm(text), onRestored(channelId). */
    function create(deps) {
        var view = null;
        var channels = null;
        var query = '';
        var busyId = null;
        var request = 0;

        function shown() { return Boolean(view && view.isConnected); }
        function list() { return view.querySelector('[data-archive-list]'); }
        function renderList() { if (shown() && channels) list().innerHTML = listHtml(channels, query, busyId); }

        async function load(silent) {
            if (!shown()) return;
            var mine = ++request;
            if (!silent) list().innerHTML = stateHtml('Завантаження…');
            try {
                var loaded = await deps.api('GET', '/archived-channels');
                if (mine !== request || !shown()) return;
                if (!Array.isArray(loaded)) throw new Error('archive_unavailable');
                channels = loaded;
                view.querySelector('[data-archive-search]').hidden = !channels.length;
                renderList();
            } catch (err) {
                if (mine !== request || !shown() || (silent && channels)) return;
                list().innerHTML = stateHtml('Не вдалося завантажити архів.', true, true);
            }
        }

        async function restore(id) {
            var channel = (channels || []).find(function (item) { return String(item.id) === String(id); });
            if (!channel || busyId) return;
            if (!await deps.confirm('Відновити канал «' + channel.name + '»? Історія, файли й учасники залишаться ті самі.') || busyId) return;
            busyId = id;
            renderList();
            var result = null;
            var failure = null;
            try { result = await deps.api('POST', '/channels/' + id + '/restore'); } catch (err) { failure = err; }
            busyId = null;
            if (!result) {
                renderList();
                var button = shown() && view.querySelector('[data-archive-restore="' + Number(id) + '"]');
                if (button) button.focus();
                deps.notify(failure && failure.status && failure.message ? failure.message : 'Не вдалося відновити канал. Спробуйте ще раз.', 'error');
                return;
            }
            deps.notify('Канал відновлено', 'success');
            await deps.onRestored(id);
        }

        return {
            open: function (bodyEl) {
                channels = null;
                query = '';
                bodyEl.innerHTML = '<div class="chat-archive">' +
                    '<div data-archive-search hidden><input type="search" class="chat-archive-search" aria-label="Пошук в архіві" placeholder="Пошук в архіві…"></div>' +
                    '<div data-archive-list></div></div>';
                view = bodyEl.firstElementChild;
                view.addEventListener('input', function (e) { query = e.target.value; renderList(); });
                view.addEventListener('click', function (e) {
                    var button = e.target.closest('[data-archive-restore]');
                    if (button) restore(button.dataset.archiveRestore);
                    if (e.target.closest('[data-archive-retry]')) load();
                });
                return load();
            },
            refresh: function () { return load(true); }
        };
    }

    return { filterChannels: filterChannels, listHtml: listHtml, create: create };
}));
