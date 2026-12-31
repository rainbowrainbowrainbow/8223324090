/* Built-in chat sticker / GIF picker (pilot flag `mediaCatalog`) and catalog message rendering.
 *
 * Two parts live here so chat-page.js only needs small hooks:
 *   - ChatMediaPicker.messageHtml(msg, esc)  renders a stored catalog sticker/GIF for EVERY viewer
 *     (an ID is all the message carries; files are derived from it), with a static preview and
 *     play-on-tap when the person prefers reduced motion or reduced data use.
 *   - ChatMediaPicker.create(options)         the picker panel opened from the composer «+» menu.
 *
 * Search is js/chat-media-search.js (Ukrainian synonyms). The panel never talks to GIPHY by
 * itself: chat-page.js passes callbacks, and GIPHY shows up only when the server reports a provider.
 */
(function () {
    'use strict';

    var BASE = '/assets/chat-media/';
    // Full animations, stickers and previews reuse filenames with a 30-day immutable cache.
    var MEDIA_VERSION = '?v=motion1';
    var ID_RE = /^eg-([sg])-([a-z0-9-]{1,40})$/;
    var RECENT_LIMIT = 24;
    var FAV_LIMIT = 60;
    var KIND_LABEL = { sticker: 'Стікер', gif: 'GIF' };

    function pathsFor(id) {
        var m = ID_RE.exec(String(id || ''));
        if (!m) return null;
        var sticker = m[1] === 's';
        return {
            id: m[0],
            kind: sticker ? 'sticker' : 'gif',
            file: BASE + (sticker ? 'stickers/' : 'gifs/') + m[2] + '.webp' + MEDIA_VERSION,
            preview: BASE + 'previews/' + m[1] + '-' + m[2] + '.webp' + MEDIA_VERSION
        };
    }

    function preferStill() {
        if (window.navigator && window.navigator.connection && window.navigator.connection.saveData) return true;
        try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
        catch (_) { return false; }
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // ── Automatic recovery ───────────────────────────────────────────────────
    // A few spaced attempts, then silence until the network or the person comes back.
    var RETRY_DELAYS = [2000, 5000, 15000, 30000, 60000];
    var retries = new Map(); // key (an element or a marker object) -> { attempt, timer, run }

    function settle(key) {
        var entry = retries.get(key);
        if (!entry) return;
        clearTimeout(entry.timer);
        retries.delete(key);
    }

    function fire(key) {
        var entry = retries.get(key);
        if (!entry) return;
        if (key.isConnected === false) { settle(key); return; }
        clearTimeout(entry.timer);
        entry.timer = null;
        entry.run();
    }

    function retryLater(key, run) {
        var entry = retries.get(key) || { attempt: 0, timer: null };
        retries.set(key, entry);
        clearTimeout(entry.timer);
        entry.run = run;
        entry.timer = entry.attempt < RETRY_DELAYS.length ? setTimeout(function () { fire(key); }, RETRY_DELAYS[entry.attempt++]) : null;
    }

    // Safari ignores the same address after a failure unless it is taken off first,
    // and a lazy image hidden behind its note would never load.
    function reload(img, src) {
        img.loading = 'eager';
        img.removeAttribute('src');
        img.src = src;
    }

    function retryNow() {
        Array.from(retries.keys()).forEach(function (key) {
            retries.get(key).attempt = 0;
            fire(key);
        });
    }
    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) retryNow(); });

    // ── Message rendering ────────────────────────────────────────────────────
    function catalogRef(msg) {
        var ref = msg && msg.metadata && msg.metadata.catalogMedia;
        return ref && typeof ref.id === 'string' ? pathsFor(ref.id) : null;
    }

    function messageLabel(msg, ref) {
        var text = String(msg.content || '').trim();
        return text && !/^https?:/i.test(text) ? text : KIND_LABEL[ref.kind];
    }

    function messageHtml(msg) {
        var ref = catalogRef(msg);
        if (!ref) return '';
        var label = escapeHtml(messageLabel(msg, ref));
        if (ref.kind === 'sticker') {
            return '<div class="chat-sticker-message chat-media-sticker"><img class="chat-sticker-image" data-chat-media-img="sticker" src="' + ref.file +
                '" alt="' + label + '" width="160" height="160" loading="lazy"></div>';
        }
        if (preferStill()) {
            return '<div class="chat-gif-message chat-media-gif"><button type="button" class="chat-media-gif-play" data-chat-media-gif="' +
                ref.file + '" data-chat-media-still="' + ref.preview + '" aria-pressed="false" aria-label="Відтворити: ' + label + '">' +
                '<img class="chat-attached-gif" data-chat-media-img="gif" src="' + ref.preview + '" alt="" width="240" height="240" loading="lazy">' +
                '<span class="chat-media-gif-badge" aria-hidden="true">▶ GIF</span></button></div>';
        }
        return '<div class="chat-gif-message chat-media-gif"><img class="chat-attached-gif" data-chat-media-img="gif" src="' + ref.file +
            '" alt="' + label + '" width="240" height="240" loading="lazy"></div>';
    }

    // A GIF keeps its place in the message and loads itself when the network is back.
    function gifFailed(img) {
        if (!img.classList.contains('is-failed')) {
            img.classList.add('is-failed');
            var note = document.createElement('span');
            note.className = 'chat-media-missing';
            note.setAttribute('role', 'status');
            note.textContent = 'GIF не завантажився';
            img.after(note);
            var button = img.closest('[data-chat-media-gif]');
            if (button) button.disabled = true;
        }
        retryLater(img, function () {
            reload(img, img.getAttribute('src'));
        });
    }

    document.addEventListener('load', function (event) {
        var img = event.target;
        if (!img || img.tagName !== 'IMG' || !img.matches('.chat-gif-message .chat-attached-gif.is-failed')) return;
        settle(img);
        img.classList.remove('is-failed');
        var note = img.nextElementSibling;
        if (note && note.classList.contains('chat-media-missing')) note.remove();
        var button = img.closest('[data-chat-media-gif]');
        if (button) button.disabled = false;
    }, true);

    // A sticker ID that is no longer in the catalog (or an asset that is gone) shows a calm placeholder, not a broken image.
    // Image errors do not bubble, so listen in the capture phase.
    document.addEventListener('error', function (event) {
        var img = event.target;
        if (!img || img.tagName !== 'IMG') return;
        if (img.matches('.chat-gif-message .chat-attached-gif')) { gifFailed(img); return; }
        if (!img.hasAttribute('data-chat-media-img')) return;
        var note = document.createElement('span');
        note.className = 'chat-media-missing';
        note.setAttribute('role', 'img');
        note.setAttribute('aria-label', 'Стікер більше недоступний');
        note.textContent = 'Стікер недоступний';
        img.replaceWith(note);
    }, true);

    // Tap on a still GIF plays it; tap again returns to the still.
    document.addEventListener('click', function (event) {
        var button = event.target && event.target.closest && event.target.closest('[data-chat-media-gif]');
        if (!button) return;
        event.preventDefault();
        // Registered before chat-page.js: the tap toggles playback and must not open the image lightbox.
        event.stopImmediatePropagation();
        var img = button.querySelector('img');
        var playing = button.getAttribute('aria-pressed') === 'true';
        if (img) img.src = playing ? button.getAttribute('data-chat-media-still') : button.getAttribute('data-chat-media-gif');
        button.setAttribute('aria-pressed', playing ? 'false' : 'true');
        var label = (button.getAttribute('aria-label') || '').replace(/^(Відтворити|Зупинити):/, '');
        button.setAttribute('aria-label', (playing ? 'Відтворити:' : 'Зупинити:') + label);
        var badge = button.querySelector('.chat-media-gif-badge');
        if (badge) badge.hidden = !playing;
    });

    // ── Picker tiles ─────────────────────────────────────────────────────────
    function blockedNotice(button) {
        var panel = button.closest('.chat-media-panel');
        var live = panel && panel.querySelector('.chat-media-live');
        if (live) live.textContent = 'Прев’ю ще не завантажилося, зачекайте.';
    }

    /** A tile can be sent only after its preview has loaded; a failed preview retries by itself. */
    function guardTile(button, img, preview, onPick) {
        var placeholder = null;
        button.setAttribute('aria-disabled', 'true');
        img.addEventListener('load', function () {
            settle(img);
            img.hidden = false;
            if (placeholder) { placeholder.remove(); placeholder = null; }
            button.removeAttribute('aria-disabled');
        });
        img.addEventListener('error', function () {
            // The animation shown on hover failed: the still preview is enough to send it.
            if (img.getAttribute('src') !== preview) { img.src = preview; return; }
            button.setAttribute('aria-disabled', 'true');
            img.hidden = true;
            if (!placeholder) {
                placeholder = document.createElement('span');
                placeholder.className = 'chat-media-placeholder is-failed';
                placeholder.setAttribute('aria-hidden', 'true');
                button.appendChild(placeholder);
            }
            retryLater(img, function () { reload(img, preview); });
        });
        button.addEventListener('click', function () {
            if (button.getAttribute('aria-disabled') === 'true') blockedNotice(button);
            else onPick();
        });
    }

    // ── Catalog loading ──────────────────────────────────────────────────────
    var loading = null;
    function loadCatalog() {
        if (loading) return loading;
        function getJson(name) {
            return fetch(BASE + name, { credentials: 'same-origin' }).then(function (r) {
                if (!r.ok) throw new Error(name + ' ' + r.status);
                return r.json();
            });
        }
        loading = Promise.all([getJson('catalog.json'), getJson('emoji-uk.json')]).then(function (parts) {
            // Preserve historical messages and explicit favourites, but list only one version per motif.
            var catalog = parts[0];
            var previous = new Map();
            (catalog.stickers || []).forEach(function (item) {
                if (item.replaces) previous.set(item.replaces, null);
            });
            catalog.stickers = (catalog.stickers || []).filter(function (item) {
                if (!previous.has(item.id)) return true;
                previous.set(item.id, item);
                return false;
            });
            var search = window.ChatMediaSearch.createIndex({ catalog: catalog, emoji: parts[1] });
            var packs = { sticker: [], gif: [] };
            [['sticker', catalog.stickers], ['gif', catalog.gifs]].forEach(function (pair) {
                (pair[1] || []).forEach(function (item) {
                    var list = packs[pair[0]];
                    var pack = list.filter(function (p) { return p.name === item.pack; })[0];
                    if (!pack) { pack = { name: item.pack, items: [] }; list.push(pack); }
                    pack.items.push(item);
                });
            });
            return { catalog: catalog, search: search, packs: packs, previous: previous };
        }, function (error) { loading = null; throw error; });
        return loading;
    }

    // ── Per-person history ───────────────────────────────────────────────────
    function readList(key) {
        try { var list = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(list) ? list.filter(function (id) { return typeof id === 'string'; }) : []; }
        catch (_) { return []; }
    }
    function writeList(key, list) {
        try { localStorage.setItem(key, JSON.stringify(list)); } catch (_) { /* storage full or blocked */ }
    }

    // ── Picker ───────────────────────────────────────────────────────────────
    function el(tag, className, attrs) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (attrs) Object.keys(attrs).forEach(function (name) { node.setAttribute(name, attrs[name]); });
        return node;
    }

    function create(options) {
        var host = options.host;
        var panel = null;
        var state = null; // { tab, query, data, tabs, search, body, giphy }
        var isOpen = false;
        var searchTimer = null;
        var giphyTimer = null;
        var giphyToken = 0;
        var giphyRetry = {};

        function historyKey(type) {
            return 'pzp_chat_media_' + type + '_v1:' + (options.getUserId() || 'anon') + ':' + (options.getScope ? options.getScope() : '');
        }

        function remember(id) {
            if (!pathsFor(id)) return;
            var list = readList(historyKey('recent')).filter(function (x) { return x !== id; });
            list.unshift(id);
            writeList(historyKey('recent'), list.slice(0, RECENT_LIMIT));
        }

        function toggleFavourite(id) {
            var list = readList(historyKey('fav'));
            var at = list.indexOf(id);
            if (at === -1) list.unshift(id); else list.splice(at, 1);
            writeList(historyKey('fav'), list.slice(0, FAV_LIMIT));
            return at === -1;
        }

        function build() {
            panel = el('div', 'chat-media-panel', { role: 'dialog', 'aria-label': 'Стікери та GIF' });
            panel.hidden = true;
            var head = el('div', 'chat-media-head');
            var tabs = el('div', 'chat-media-tabs', { role: 'tablist', 'aria-label': 'Тип' });
            var tabButtons = {};
            [['sticker', 'Стікери'], ['gif', 'GIF']].forEach(function (pair) {
                var button = el('button', 'chat-media-tab', { type: 'button', role: 'tab', 'aria-selected': 'false', 'data-tab': pair[0] });
                button.textContent = pair[1];
                button.addEventListener('click', function () { setTab(pair[0], true); });
                tabs.appendChild(button);
                tabButtons[pair[0]] = button;
            });
            var close = el('button', 'chat-media-close', { type: 'button', 'aria-label': 'Закрити' });
            close.textContent = '×';
            close.addEventListener('click', function () { api.close(true); });
            head.appendChild(tabs);
            head.appendChild(close);

            var search = el('input', 'chat-media-search', { type: 'search', 'aria-label': 'Шукати стікер або GIF', placeholder: 'Пошук: торт, дякую, готово…', autocomplete: 'off', enterkeyhint: 'search' });
            search.addEventListener('input', function () {
                clearTimeout(searchTimer);
                searchTimer = setTimeout(function () { state.query = search.value; render(); }, 120);
            });
            var body = el('div', 'chat-media-body', { tabindex: '-1' });
            var status = el('div', 'chat-media-live', { role: 'status', 'aria-live': 'polite' });

            panel.appendChild(head);
            panel.appendChild(search);
            panel.appendChild(body);
            panel.appendChild(status);
            panel.addEventListener('keydown', function (event) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    api.close(true);
                }
            });
            host.appendChild(panel);
            state = { tab: 'sticker', query: '', data: null, tabButtons: tabButtons, search: search, body: body, status: status, giphy: null, failed: false };
        }

        function setTab(tab, focusSearch) {
            state.tab = tab;
            state.query = '';
            state.search.value = '';
            state.giphy = null;
            render();
            if (focusSearch) state.search.focus();
        }

        function tile(item, extraClass) {
            var paths = pathsFor(item.id);
            var cell = el('div', 'chat-media-cell' + (extraClass ? ' ' + extraClass : ''));
            var button = el('button', 'chat-media-tile', { type: 'button', 'data-media-id': item.id, 'aria-label': (KIND_LABEL[paths.kind]) + ': ' + item.title, title: item.title });
            var img = el('img', '', { src: paths.preview, alt: '', decoding: 'async', width: '96', height: '96', loading: 'lazy', draggable: 'false' });
            button.appendChild(img);
            guardTile(button, img, paths.preview, function () {
                options.onPick({ id: item.id, kind: paths.kind, title: item.title });
            });
            if (paths.kind === 'gif') {
                var caption = el('span', 'chat-media-caption', { 'aria-hidden': 'true' });
                caption.textContent = item.title;
                button.appendChild(caption);
            }
            if (paths.kind === 'gif' && !preferStill()) {
                var show = function (src) { if (!button.hasAttribute('aria-disabled') && img.getAttribute('src') !== src) img.src = src; };
                var play = function () { show(paths.file); };
                var stop = function () { show(paths.preview); };
                button.addEventListener('mouseenter', play);
                button.addEventListener('focus', play);
                button.addEventListener('mouseleave', stop);
                button.addEventListener('blur', stop);
            }
            cell.appendChild(button);
            var fav = el('button', 'chat-media-fav', { type: 'button', 'data-fav-id': item.id });
            var paint = function (on) {
                fav.setAttribute('aria-pressed', on ? 'true' : 'false');
                fav.setAttribute('aria-label', (on ? 'Прибрати з обраного: ' : 'Додати в обране: ') + item.title);
                fav.textContent = on ? '★' : '☆';
                cell.classList.toggle('is-fav', on);
            };
            paint(readList(historyKey('fav')).indexOf(item.id) !== -1);
            fav.addEventListener('click', function (event) {
                event.stopPropagation();
                var on = toggleFavourite(item.id);
                paint(on);
                state.status.textContent = on ? 'Додано в обране' : 'Прибрано з обраного';
                if (!state.query) render(true);
            });
            cell.appendChild(fav);
            return cell;
        }

        function section(title, items, className) {
            if (!items.length) return null;
            var wrap = el('section', 'chat-media-section' + (className ? ' ' + className : ''));
            var heading = el('h3', 'chat-media-section-title');
            heading.textContent = title;
            var grid = el('div', 'chat-media-grid');
            items.forEach(function (item) { grid.appendChild(tile(item)); });
            wrap.appendChild(heading);
            wrap.appendChild(grid);
            return wrap;
        }

        function note(text, className) {
            var node = el('div', 'chat-media-state' + (className ? ' ' + className : ''));
            node.textContent = text;
            return node;
        }

        function catalogFailure() {
            var failed = note('Не вдалося завантажити стікери та GIF. Пробуємо ще раз… ', 'is-error');
            var retry = el('button', 'chat-media-retry', { type: 'button' });
            retry.textContent = 'Спробувати ще';
            retry.addEventListener('click', function () { api.open(state.tab); });
            failed.appendChild(retry);
            return failed;
        }

        function loadData() {
            loadCatalog().then(function (data) {
                settle(panel);
                state.data = data;
                state.failed = false;
                state.status.textContent = '';
                if (isOpen) render();
            }, function () {
                if (!isOpen) { settle(panel); return; } // the next opening asks again
                if (!state.failed) {
                    state.failed = true;
                    state.status.textContent = 'Не вдалося завантажити стікери та GIF. Пробуємо ще раз.';
                    render();
                }
                retryLater(panel, loadData);
            });
        }

        function byIds(ids, tab) {
            var out = [];
            ids.forEach(function (id) {
                var found = state.data.search.findById(id) || state.data.previous.get(id);
                if (found && pathsFor(id).kind === tab) out.push(found);
            });
            return out;
        }

        function render(keepScroll) {
            if (!state) return;
            var tab = state.tab;
            Object.keys(state.tabButtons).forEach(function (name) {
                var selected = name === tab;
                state.tabButtons[name].setAttribute('aria-selected', selected ? 'true' : 'false');
                state.tabButtons[name].tabIndex = selected ? 0 : -1;
            });
            panel.setAttribute('data-tab', tab);
            var scroll = keepScroll ? state.body.scrollTop : 0;
            state.body.textContent = '';
            if (!state.data) { state.body.appendChild(state.failed ? catalogFailure() : note('Завантаження…')); return; }
            var query = state.query.trim();
            if (query) {
                var found = state.data.search.searchMedia(query, { kind: tab });
                var results = section('Знайдено', found);
                if (results) {
                    state.body.appendChild(results);
                } else {
                    state.body.appendChild(note('Нічого не знайдено. Спробуйте інше слово.'));
                    // The word may exist only in the other tab («де всі» is a GIF): offer a one-tap switch.
                    var otherTab = tab === 'gif' ? 'sticker' : 'gif';
                    var others = state.data.search.searchMedia(query, { kind: otherTab });
                    if (others.length) {
                        var jump = el('button', 'chat-media-switch', { type: 'button' });
                        jump.textContent = (otherTab === 'gif' ? 'Показати в GIF' : 'Показати в стікерах') + ' (' + others.length + ')';
                        jump.addEventListener('click', function () {
                            var keep = state.query;
                            setTab(otherTab, false);
                            state.query = keep;
                            state.search.value = keep;
                            render();
                            state.search.focus();
                        });
                        state.body.appendChild(jump);
                    }
                }
                state.status.textContent = found.length ? 'Знайдено: ' + found.length : 'Нічого не знайдено';
                if (tab === 'gif') scheduleGiphy(query);
            } else {
                var recent = section('Недавні', byIds(readList(historyKey('recent')), tab).slice(0, 12), 'chat-media-recent');
                var favourite = section('Обране', byIds(readList(historyKey('fav')), tab), 'chat-media-favourites');
                if (recent) state.body.appendChild(recent);
                if (favourite) state.body.appendChild(favourite);
                state.data.packs[tab].forEach(function (pack) {
                    var node = section(pack.name, pack.items);
                    if (node) state.body.appendChild(node);
                });
                if (tab === 'gif') scheduleGiphy('');
            }
            if (tab === 'gif') renderGifExtras();
            state.body.scrollTop = scroll;
        }

        // «+ Свій GIF», private upload history and the optional GIPHY row.
        function renderGifExtras() {
            if (options.onUploadGif) {
                var own = el('div', 'chat-media-own');
                var upload = el('button', 'chat-media-upload', { type: 'button' });
                upload.textContent = '+ Свій GIF';
                upload.addEventListener('click', function () { options.onUploadGif(); });
                own.appendChild(upload);
                state.body.insertBefore(own, state.body.firstChild);
            }
            if (options.renderLegacyGifs && !state.query.trim()) {
                var legacy = options.renderLegacyGifs();
                if (legacy) state.body.insertBefore(legacy, state.body.children[1] || null);
            }
            if (state.giphy && state.giphy.results && state.giphy.results.length) {
                var wrap = el('section', 'chat-media-section chat-media-giphy');
                var title = el('h3', 'chat-media-section-title');
                title.textContent = 'GIPHY';
                var grid = el('div', 'chat-media-grid');
                state.giphy.results.forEach(function (gif) {
                    var cell = el('div', 'chat-media-cell');
                    var button = el('button', 'chat-media-tile', { type: 'button', 'aria-label': 'GIF: ' + (gif.title || 'GIPHY'), title: gif.title || 'GIF' });
                    var img = el('img', '', { src: gif.preview, alt: '', loading: 'lazy', width: '96', height: '96', draggable: 'false' });
                    button.appendChild(img);
                    guardTile(button, img, gif.preview, function () { options.onPickGiphy(gif.url, gif.preview); });
                    cell.appendChild(button);
                    grid.appendChild(cell);
                });
                wrap.appendChild(title);
                wrap.appendChild(grid);
                state.body.appendChild(wrap);
            }
        }

        // GIPHY stays optional: asked only when the server already has a provider, never errors.
        function scheduleGiphy(query) {
            if (!options.searchGiphy) return;
            if (state.giphy && state.giphy.query === query) return; // redrawn with its own answer: nothing to ask
            state.giphy = null; // results of another word must not stay under this one
            clearTimeout(giphyTimer);
            settle(giphyRetry);
            var token = ++giphyToken;
            var ask = function () {
                Promise.resolve(options.searchGiphy(query || 'trending')).then(function (data) {
                    if (token !== giphyToken || !state || state.tab !== 'gif' || state.query.trim() !== query.trim()) return;
                    var results = Array.isArray(data) ? data : (data && data.results) || [];
                    var provider = Array.isArray(data) ? 'legacy' : data && data.provider;
                    settle(giphyRetry);
                    state.giphy = provider ? { results: results, query: query } : null;
                    if (state.giphy && results.length) render(true);
                }).catch(function () {
                    // Provider down: the built-in catalog stays usable while GIPHY is asked again.
                    if (token === giphyToken && isOpen) retryLater(giphyRetry, ask);
                });
            };
            giphyTimer = setTimeout(ask, query ? 400 : 0);
        }

        var api = {
            isOpen: function () { return isOpen; },
            remember: remember,
            open: function (tab) {
                if (!panel) build();
                isOpen = true;
                panel.hidden = false;
                state.tab = tab === 'gif' ? 'gif' : 'sticker';
                state.query = '';
                state.search.value = '';
                state.giphy = null;
                state.failed = false;
                render();
                if (!state.data) {
                    loadData();
                }
                if (options.onOpen) options.onOpen();
                state.search.focus();
            },
            close: function (returnFocus) {
                if (!isOpen) return false;
                isOpen = false;
                if (panel) panel.hidden = true;
                clearTimeout(searchTimer);
                clearTimeout(giphyTimer);
                giphyToken++;
                settle(giphyRetry);
                if (options.onClose) options.onClose(!!returnFocus);
                return true;
            },
            refresh: function () { if (isOpen) render(true); },
            element: function () { return panel; }
        };
        return api;
    }

    window.ChatMediaPicker = Object.freeze({ create: create, messageHtml: messageHtml, pathsFor: pathsFor, catalogRef: catalogRef, load: loadCatalog, guardTile: guardTile });
}());
