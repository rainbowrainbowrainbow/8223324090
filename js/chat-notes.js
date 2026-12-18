/*
 * ChatNotes - the «Нотатки» tab of the chat info panel (package 3, stream H).
 *
 * Notes belong to one channel. «Тільки я» is seen by its author only, «Для каналу»
 * by the current members of that channel; the server enforces both. Only the author
 * edits or deletes a note. Typed text is kept until it is saved or cancelled.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatNotes = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var TEXT_MAX = 4000;
    var COUNTER_FROM = 3600;
    var NEW_NOTE = 'new';
    var SCOPE_LABELS = { private: 'Тільки я', channel: 'Для каналу' };

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /** Error text for a note the server would refuse, or null. */
    function textError(value) {
        var length = String(value == null ? '' : value).trim().length;
        if (!length) return 'Напишіть текст нотатки.';
        if (length > TEXT_MAX) return 'Нотатка задовга: ' + length + ' із ' + TEXT_MAX + ' символів. Скоротіть текст.';
        return null;
    }

    function counterText(value) {
        var length = String(value == null ? '' : value).trim().length;
        return length >= COUNTER_FROM ? length + ' / ' + TEXT_MAX : '';
    }

    function noteDate(value) {
        var date = new Date(value);
        if (!value || isNaN(date.getTime())) return '';
        return date.toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Kyiv' });
    }

    function wasEdited(note) {
        return Boolean(note.createdAt && note.updatedAt) && new Date(note.updatedAt) - new Date(note.createdAt) > 1000;
    }

    function menuHtml(note) {
        var items = [];
        if (note.isOwn) items.push(['edit', 'Редагувати']);
        items.push(['copy', 'Копіювати текст']);
        if (note.isOwn) items.push(['delete', 'Видалити']);
        return '<div class="chat-note-menu" role="menu" aria-label="Дії з нотаткою">' + items.map(function (item) {
            return '<button type="button" role="menuitem" data-note-action="' + item[0] + '"' +
                (item[0] === 'delete' ? ' class="chat-note-menu-danger"' : '') + '>' + item[1] + '</button>';
        }).join('') + '</div>';
    }

    function noteCardHtml(note, menuOpen) {
        var meta = [];
        if (!note.isOwn && note.authorName) meta.push(note.authorName);
        var date = noteDate(note.createdAt);
        if (date) meta.push(date);
        if (wasEdited(note)) meta.push('змінено');
        var shared = note.visibility === 'channel';
        return '<li class="chat-note-card" data-note-id="' + esc(note.id) + '">' +
            '<div class="chat-note-head">' +
                '<span class="chat-note-scope' + (shared ? ' chat-note-scope--channel' : '') + '">' +
                    SCOPE_LABELS[shared ? 'channel' : 'private'] + '</span>' +
                '<div class="chat-note-menu-wrap">' +
                    '<button type="button" class="chat-note-menu-btn" data-note-menu aria-haspopup="menu" aria-expanded="' +
                        (menuOpen ? 'true' : 'false') + '" aria-label="Дії з нотаткою">' +
                        '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>' +
                    '</button>' + (menuOpen ? menuHtml(note) : '') +
                '</div>' +
            '</div>' +
            '<div class="chat-note-text">' + esc(note.text || note.content || note.title || '') + '</div>' +
            '<div class="chat-note-meta">' + esc(meta.join(' · ')) + '</div>' +
        '</li>';
    }

    function editorHtml(draft, saving, error) {
        function option(value) {
            return '<label class="chat-note-scope-option"><input type="radio" name="chatNoteScope" value="' + value + '"' +
                (draft.scope === value ? ' checked' : '') + (saving ? ' disabled' : '') + '><span>' + SCOPE_LABELS[value] + '</span></label>';
        }
        return '<form class="chat-note-editor" novalidate>' +
            '<label class="chat-note-editor-label" for="chatNoteText">' + (draft.noteId ? 'Редагування нотатки' : 'Нова нотатка') + '</label>' +
            '<textarea id="chatNoteText" rows="4" aria-describedby="chatNoteCounter chatNoteError"' +
                (error ? ' aria-invalid="true"' : '') + (saving ? ' readonly' : '') + '>\n' + esc(draft.text) + '</textarea>' +
            '<div class="chat-note-counter" id="chatNoteCounter">' + counterText(draft.text) + '</div>' +
            '<fieldset class="chat-note-scopes"><legend>Хто бачить</legend>' + option('private') + option('channel') + '</fieldset>' +
            '<div class="chat-note-error" id="chatNoteError" role="alert">' + esc(error || '') + '</div>' +
            '<div class="chat-note-editor-actions">' +
                '<button type="button" class="chat-modal-btn" data-note-cancel' + (saving ? ' disabled' : '') + '>Скасувати</button>' +
                '<button type="submit" class="chat-modal-btn chat-modal-btn-primary"' + (saving ? ' disabled' : '') + '>' +
                    (saving ? 'Зберігаю…' : 'Зберегти') + '</button>' +
            '</div>' +
        '</form>';
    }

    function stateHtml(text, retry, error) {
        return '<div class="chat-notes-state' + (error ? ' chat-notes-state--error' : '') + '" role="' + (error ? 'alert' : 'status') + '">' +
            '<p>' + text + '</p>' + (retry ? '<button type="button" class="chat-modal-btn" data-notes-retry>Спробувати ще раз</button>' : '') + '</div>';
    }

    /**
     * deps: root (element), getChannelId(), isOpen(), api(method, path, body),
     * notify(text, type), confirm(text), copy(text).
     */
    function create(deps) {
        var rootEl = deps.root;
        var doc = rootEl.ownerDocument;
        rootEl.innerHTML =
            '<div class="chat-notes">' +
                '<button type="button" class="chat-modal-btn chat-modal-btn-primary chat-notes-add" data-note-add>Додати нотатку</button>' +
                '<div data-notes-editor></div>' +
                '<div data-notes-list></div>' +
            '</div>';
        var addBtn = rootEl.querySelector('[data-note-add]');
        var editorEl = rootEl.querySelector('[data-notes-editor]');
        var listEl = rootEl.querySelector('[data-notes-list]');

        var channelId = null;
        var notes = null;
        var request = 0;
        var openMenuId = null;
        var cardsHtml = '';
        var drafts = {};   // channel id -> { new: draft, <note id>: draft }
        var active = {};   // channel id -> key of the draft shown in the editor
        var saving = {};   // channel id -> true while its editor is being saved

        function channelDrafts(id) { return drafts[id] || (drafts[id] = {}); }
        function activeDraft() { return channelId && active[channelId] ? channelDrafts(channelId)[active[channelId]] : null; }
        function findNote(id) { return (notes || []).find(function (note) { return String(note.id) === String(id); }); }
        function card(id) {
            return Array.from(listEl.querySelectorAll('.chat-note-card')).find(function (el) { return el.dataset.noteId === String(id); });
        }
        function menuButton(id) { var el = card(id); return el && el.querySelector('[data-note-menu]'); }
        function focus(el) { if (el) el.focus(); }

        function renderEditor(error) {
            var draft = activeDraft();
            addBtn.hidden = Boolean(draft);
            editorEl.innerHTML = draft ? editorHtml(draft, Boolean(saving[channelId]), error) : '';
        }

        function openEditor(key, seed) {
            var store = channelDrafts(channelId);
            if (!store[key]) store[key] = seed;
            active[channelId] = key;
            renderEditor();
            var input = editorEl.querySelector('textarea');
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
            input.scrollIntoView({ block: 'nearest' });
        }

        // keepDraft: Escape hides the editor, «Скасувати» drops the text.
        function closeEditor(keepDraft) {
            var draft = activeDraft();
            if (!draft || saving[channelId]) return;
            if (!keepDraft || !draft.text.trim() || draft.text === draft.original) delete channelDrafts(channelId)[active[channelId]];
            delete active[channelId];
            renderEditor();
            focus((draft.noteId && menuButton(draft.noteId)) || addBtn);
        }

        function renderList() {
            var html;
            var focusedCard = listEl.contains(doc.activeElement) ? doc.activeElement.closest('.chat-note-card') : null;
            var focusedAction = focusedCard && doc.activeElement.dataset.noteAction;
            if (openMenuId && !findNote(openMenuId)) openMenuId = null;
            if (!notes.length) {
                listEl.innerHTML = stateHtml('Нотаток поки немає. Особисті нотатки з інших чатів відкриваються в тих чатах.');
            } else {
                html = '<ul class="chat-notes-cards">' + notes.map(function (note) {
                    return noteCardHtml(note, String(note.id) === String(openMenuId));
                }).join('') + '</ul>';
                // Replacing equal cards would swallow a click that is being made on them.
                if (html === cardsHtml && listEl.querySelector('.chat-notes-cards')) return;
                listEl.innerHTML = cardsHtml = html;
            }
            if (!focusedCard) return;
            // A live refresh must not throw the keyboard user out of the list.
            var same = card(focusedCard.dataset.noteId);
            focus((same && focusedAction && same.querySelector('[data-note-action="' + focusedAction + '"]')) || menuButton(focusedCard.dataset.noteId) || addBtn);
        }

        async function load(options) {
            var silent = Boolean(options && options.silent) && notes !== null;
            var id = deps.getChannelId();
            if (!id) return;
            if (String(id) !== String(channelId)) {
                channelId = String(id);
                notes = null;
                openMenuId = null;
                silent = false;
                renderEditor();
            }
            var mine = ++request;
            if (!silent) {
                notes = null;
                listEl.innerHTML = stateHtml('Завантаження…');
            }
            try {
                var loaded = await deps.api('GET', '/api/notes?channelId=' + encodeURIComponent(channelId));
                if (mine !== request) return;
                if (!Array.isArray(loaded)) throw new Error('notes_unavailable');
                notes = loaded;
                renderList();
            } catch (err) {
                if (mine !== request) return;
                var lostAccess = Boolean(err && err.status === 403);
                // A short network failure keeps what is already on screen; lost access does not.
                if (silent && !lostAccess) return;
                notes = null;
                listEl.innerHTML = lostAccess
                    ? stateHtml('Нотатки бачать лише учасники цього каналу.', false, true)
                    : stateHtml('Не вдалося завантажити нотатки.', true, true);
            }
        }

        async function save() {
            var id = channelId;
            var key = active[id];
            var draft = activeDraft();
            if (!draft || saving[id]) return;
            var problem = textError(draft.text);
            if (problem) {
                renderEditor(problem);
                focus(editorEl.querySelector('textarea'));
                return;
            }
            saving[id] = true;
            renderEditor();
            var body = { content: draft.text.trim(), is_shared: draft.scope === 'channel' };
            if (!draft.noteId) body.channel_id = Number(id);
            var failure = null;
            try {
                var saved = await deps.api(draft.noteId ? 'PUT' : 'POST', '/api/notes' + (draft.noteId ? '/' + draft.noteId : ''), body);
                if (!saved) failure = new Error('');
            } catch (err) {
                failure = err || new Error('');
            }
            delete saving[id];
            if (!failure) {
                delete channelDrafts(id)[key];
                delete active[id];
            }
            var message = failure ? 'Нотатку не збережено. ' +
                (failure.status && failure.message ? failure.message : 'Перевірте зв’язок і спробуйте ще раз.') : null;
            if (id === channelId) renderEditor(message);
            if (id !== channelId || !deps.isOpen()) {
                // The person has left this tab: the text waits here, the failure must still be seen.
                if (failure) deps.notify(message, 'error');
                return;
            }
            if (failure) { focus(editorEl.querySelector('textarea')); return; }
            focus(addBtn);
            deps.notify('Нотатку збережено', 'success');
            await load({ silent: true });
        }

        async function remove(note) {
            var fromChannel = channelId;
            if (!await deps.confirm(note.visibility === 'channel' ? 'Видалити нотатку для всіх учасників каналу?' : 'Видалити нотатку?')) return;
            try {
                await deps.api('DELETE', '/api/notes/' + note.id);
            } catch (err) {
                // Already gone (404): the list below is simply refreshed.
                if (!err || err.status !== 404) { deps.notify('Не вдалося видалити нотатку', 'error'); return; }
            }
            delete channelDrafts(fromChannel)[note.id];
            if (active[fromChannel] === String(note.id)) delete active[fromChannel];
            if (fromChannel !== channelId) return;
            renderEditor(null);
            focus(addBtn);
            await load({ silent: true });
        }

        function closeMenu(returnFocus) {
            if (!openMenuId) return false;
            var id = openMenuId;
            openMenuId = null;
            renderList();
            if (returnFocus) focus(menuButton(id));
            return true;
        }

        function toggleMenu(id) {
            if (openMenuId === id) { closeMenu(true); return; }
            openMenuId = id;
            renderList();
            var menu = listEl.querySelector('.chat-note-menu');
            menu.scrollIntoView({ block: 'nearest' });
            focus(menu.querySelector('button'));
        }

        rootEl.addEventListener('click', function (e) {
            if (e.target.closest('[data-note-add]')) {
                openEditor(NEW_NOTE, { noteId: null, text: '', original: '', scope: 'private' });
                return;
            }
            if (e.target.closest('[data-note-cancel]')) { closeEditor(false); return; }
            if (e.target.closest('[data-notes-retry]')) { load(); return; }
            var cardEl = e.target.closest('.chat-note-card');
            var note = cardEl && findNote(cardEl.dataset.noteId);
            if (!note) return;
            // Handled here: the outside-click listener below must not close the menu it has just opened.
            if (e.target.closest('[data-note-menu]')) { e.stopPropagation(); toggleMenu(String(note.id)); return; }
            var action = e.target.closest('[data-note-action]');
            if (!action) return;
            e.stopPropagation();
            closeMenu(true);
            if (action.dataset.noteAction === 'copy') deps.copy(note.text);
            if (action.dataset.noteAction === 'delete') remove(note);
            if (action.dataset.noteAction === 'edit' && !saving[channelId]) {
                openEditor(String(note.id), {
                    noteId: note.id, text: note.text, original: note.text,
                    scope: note.visibility === 'channel' ? 'channel' : 'private'
                });
            }
        });
        doc.addEventListener('click', function () { closeMenu(false); });

        editorEl.addEventListener('submit', function (e) { e.preventDefault(); save(); });
        editorEl.addEventListener('change', function (e) {
            if (e.target.name === 'chatNoteScope' && activeDraft()) activeDraft().scope = e.target.value;
        });
        editorEl.addEventListener('input', function (e) {
            var draft = activeDraft();
            if (!draft || e.target.id !== 'chatNoteText') return;
            draft.text = e.target.value;
            var tooLong = draft.text.trim().length > TEXT_MAX;
            editorEl.querySelector('#chatNoteCounter').textContent = counterText(draft.text);
            editorEl.querySelector('#chatNoteError').textContent = tooLong ? textError(draft.text) : '';
            if (tooLong) e.target.setAttribute('aria-invalid', 'true'); else e.target.removeAttribute('aria-invalid');
        });

        // The menu and the editor take Escape first; the page then closes the panel on the next one.
        rootEl.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') {
                var handled = closeMenu(true);
                if (!handled && e.target.closest('.chat-note-editor')) { closeEditor(true); handled = true; }
                if (handled) { e.preventDefault(); e.stopPropagation(); }
                return;
            }
            var menu = e.target.closest('.chat-note-menu');
            if (!menu) return;
            if (e.key === 'Tab') { closeMenu(true); return; }
            var items = Array.from(menu.querySelectorAll('button'));
            var index = items.indexOf(doc.activeElement);
            var next = { ArrowDown: index + 1, ArrowUp: index - 1 + items.length, Home: 0, End: items.length - 1 }[e.key];
            if (next === undefined) return;
            e.preventDefault();
            items[next % items.length].focus();
        });

        return {
            load: load,
            /** A shared note of a channel changed: only that channel's open tab is refreshed. */
            onNoteEvent: function (payload) {
                if (payload && deps.isOpen() && String(payload.channelId) === String(deps.getChannelId())) load({ silent: true });
            },
            refreshIfOpen: function () { if (deps.isOpen()) load({ silent: true }); }
        };
    }

    return {
        TEXT_MAX: TEXT_MAX,
        SCOPE_LABELS: SCOPE_LABELS,
        textError: textError,
        counterText: counterText,
        noteCardHtml: noteCardHtml,
        create: create
    };
}));
