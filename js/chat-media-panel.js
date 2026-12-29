/*
 * ChatMediaPanel - «Медіа»: every photo, file and link of the open conversation.
 *
 * The server sends only what this person may see (services/chatMediaList.js). A photo opens in the
 * gallery of the chat, a file downloads, and each of them leads back to its message.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatMediaPanel = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var KINDS = [
        { id: 'photos', label: 'Фото', empty: 'У цій розмові ще немає фото й відео.' },
        { id: 'files', label: 'Файли', empty: 'У цій розмові ще немає файлів.' },
        { id: 'links', label: 'Посилання', empty: 'У цій розмові ще немає посилань.' }
    ];

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function mediaDate(value) {
        var date = new Date(value);
        return isNaN(date.getTime()) ? '' : date.toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Kyiv' });
    }

    function origin(item) { return [item.authorName, mediaDate(item.createdAt)].filter(Boolean).join(' · '); }

    function jumpHtml(item) {
        return '<button type="button" class="chat-media-jump" data-media-jump="' + esc(item.messageId) + '" aria-label="Показати в чаті: ' + esc(origin(item)) + '">До чату</button>';
    }

    function photosHtml(item, helpers) {
        return item.files.map(function (file) {
            if (item.contentType === 'video') {
                return '<button type="button" class="chat-media-cell chat-media-cell--video" data-media-jump="' + esc(item.messageId) +
                    '" aria-label="Відео, ' + esc(origin(item)) + '. Показати в чаті"><span aria-hidden="true">▶</span>Відео</button>';
            }
            var url = helpers.safeUrl(file.url);
            return '<span class="chat-media-cell"><img ' + (/^\/uploads\/chat\//.test(url) ? 'data-chat-private-src' : 'src') + '="' + esc(url) +
                '" alt="' + esc((file.name || 'Фото') + ', ' + origin(item)) + '" class="chat-attached-image" loading="lazy" data-media-message="' + esc(item.messageId) + '"></span>';
        }).join('');
    }

    function fileHtml(item, helpers) {
        return item.files.map(function (file) {
            var url = helpers.safeUrl(file.url);
            var saved = /^\/uploads\/chat\//.test(url);
            return '<li class="chat-media-row"><a class="chat-media-main" href="' + esc(url) + '"' +
                (saved ? ' data-chat-private-url="' + esc(url) + '" data-chat-filename="' + esc(file.name) + '"' : ' target="_blank"') + ' rel="noopener" download>' +
                '<span class="chat-media-name">' + esc(file.name || 'Файл') + '</span>' +
                '<span class="chat-media-origin">' + esc([file.size ? helpers.fileSize(file.size) : '', origin(item)].filter(Boolean).join(' · ')) + '</span></a>' +
                jumpHtml(item) + '</li>';
        }).join('');
    }

    function linksHtml(item, helpers) {
        return item.links.map(function (link) {
            var url = helpers.safeUrl(link);
            return url ? '<li class="chat-media-row"><a class="chat-media-main" href="' + esc(url) + '" target="_blank" rel="noopener">' +
                '<span class="chat-media-name">' + esc(link.replace(/^https?:\/\/(www\.)?/i, '')) + '</span>' +
                '<span class="chat-media-origin">' + esc(origin(item)) + '</span></a>' + jumpHtml(item) + '</li>' : '';
        }).join('');
    }

    /** options: { root, getChannelId(), api(method, path), safeUrl, fileSize, jump(hit) } */
    function create(options) {
        var kind = 'photos';
        var items = [];
        var next = null;
        var channelId = null;
        var state = 'loading'; // loading | ready | failed
        var request = 0;

        function body() {
            if (!items.length) {
                if (state === 'loading') return '<p class="chat-media-note" role="status">Завантаження…</p>';
                if (state === 'ready') return '<p class="chat-media-note" role="status">' + KINDS.find(function (one) { return one.id === kind; }).empty + '</p>';
            }
            var html = kind === 'photos'
                ? '<div class="chat-media-grid">' + items.map(function (item) { return photosHtml(item, options); }).join('') + '</div>'
                : '<ul class="chat-media-list">' + items.map(function (item) { return (kind === 'files' ? fileHtml : linksHtml)(item, options); }).join('') + '</ul>';
            if (state === 'failed') {
                html += '<p class="chat-media-note" role="alert">Не вдалося завантажити. Перевір зв’язок.</p>' +
                    '<button type="button" class="chat-media-more" data-media-more>Повторити</button>';
            } else if (next) {
                html += '<button type="button" class="chat-media-more" data-media-more' + (state === 'loading' ? ' disabled>Завантаження…' : '>Показати давніші') + '</button>';
            }
            return html;
        }

        function draw() {
            options.root.innerHTML = '<div class="chat-media-kinds" role="group" aria-label="Що показати">' + KINDS.map(function (one) {
                return '<button type="button" class="chat-media-kind" data-media-kind="' + one.id + '" aria-pressed="' + (one.id === kind) + '">' + one.label + '</button>';
            }).join('') + '</div><div class="chat-media-body">' + body() + '</div>';
        }

        // Adds the next page under what is already there: the photos on the screen are not loaded again.
        function drawPage(added) {
            var list = options.root.querySelector('.chat-media-grid, .chat-media-list');
            if (!list || !added) return draw();
            var fresh = document.createElement('div');
            fresh.innerHTML = body();
            var from = list.children.length;
            Array.from(fresh.firstElementChild.children).slice(from).forEach(function (node) { list.appendChild(node); });
            while (list.nextSibling) list.nextSibling.remove();
            while (fresh.children.length > 1) list.parentNode.appendChild(fresh.children[1]);
        }

        async function fetchPage() {
            var current = ++request;
            var more = items.length > 0;
            state = 'loading';
            drawPage(more);
            try {
                var page = await options.api('GET', '/channels/' + channelId + '/media?kind=' + kind + (next ? '&before=' + next : ''));
                if (current !== request) return;
                if (!page) throw new Error('Немає відповіді від сервера');
                items = items.concat(page.items);
                next = page.nextBefore;
                state = 'ready';
            } catch (err) {
                if (current !== request) return;
                console.error('[Chat] Media list error:', err);
                state = 'failed';
            }
            drawPage(more);
        }

        function load() {
            channelId = options.getChannelId();
            items = [];
            next = null;
            if (channelId) fetchPage();
        }

        function jump(messageId) {
            var item = items.find(function (one) { return String(one.messageId) === String(messageId); });
            if (item) options.jump({ id: item.messageId, seq: item.seq, threadRootId: item.threadRootId, channelId: channelId });
        }

        options.root.addEventListener('click', function (event) {
            var button = event.target.closest('button');
            if (!button) return;
            if (button.dataset.mediaKind && button.dataset.mediaKind !== kind) {
                kind = button.dataset.mediaKind;
                load();
                options.root.querySelector('[data-media-kind="' + kind + '"]').focus();
            } else if (button.dataset.mediaJump) jump(button.dataset.mediaJump);
            else if (button.hasAttribute('data-media-more')) fetchPage();
        });

        return { load: load, jumpFrom: function (photo) { jump(photo.dataset.mediaMessage); } };
    }

    return { create: create, linksHtml: linksHtml, photosHtml: photosHtml, fileHtml: fileHtml };
}));
