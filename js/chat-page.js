/**
 * js/chat-page.js — Team messenger frontend logic v2.0
 * Telegram-inspired UX: channels, @mentions, reactions, reply-to, typing, sounds
 */
(function () {
    'use strict';

    var API_BASE = '/api/chat';
    var _currentChannel = null;
    var _pendingPushLookup = null;
    var _pushReceiver = null;
    var _pushDelivery = null;
    var _lastPushOrder = 0;
    var _channels = [];
    var _chatUsers = [];
    var _chatActionError = 'Чат ще завантажується. Дочекайтеся завершення.';
    var _chatContextEpoch = 0;
    var _chatScopeReady = false;
    function _chatScopeKey() {
        return typeof getCrmBusinessScope === 'function' ? JSON.stringify(getCrmBusinessScope()) : '';
    }
    var _chatBoundScope = _chatScopeKey();
    function _invalidateChatWorkspace(reload) {
        _resetChatMenus();
        _chatContextEpoch++;
        _forgetPushReceiver();
        _pendingPushLookup = null;
        clearTimeout(_channelListRefreshTimer);
        _channelListRefreshTimer = 0;
        _voiceAbort();
        _setChatActionError('Робочий простір змінився. Відкрийте чат знову.');
        _currentChannel = null;
        _channels = [];
        _chatUsers = [];
        ['chatMessages', 'chatChannelsList', 'chatChannelName', 'chatChannelDescription'].forEach(function (id) {
            var element = document.getElementById(id);
            if (element) element.replaceChildren();
        });
        if (typeof ChatPrivateUploads !== 'undefined') ChatPrivateUploads.clear();
        if (typeof ParkWS !== 'undefined') ParkWS.disconnect();
        if (reload) window.location.reload();
    }
    ['crmBusinessContextChanged', 'crmBusinessScopeChanged'].forEach(function (event) {
        window.addEventListener(event, function () {
            var key = _chatScopeKey();
            if (key === _chatBoundScope) return;
            _chatBoundScope = key;
            if (_chatScopeReady) _invalidateChatWorkspace(true);
        });
    });
    window.addEventListener('crm:auth-cleared', function () { _chatScopeReady = false; _voiceAbort(); _forgetOutboxUser(); _forgetHistoryCache(); _invalidateChatWorkspace(false); });
    var ASSISTANT_CHAT_RETURN_URL_KEY = 'eg_assistant_chat_return_url';
    var ASSISTANT_CHAT_RETURN_LABEL_KEY = 'eg_assistant_chat_return_label';
    var ASSISTANT_CHAT_REOPEN_KEY = 'eg_assistant_chat_reopen_panel';
    var ASSISTANT_CHAT_TRANSCRIPT_KEY = 'eg_assistant_chat_transcript_v1';
    var ASSISTANT_CHAT_SYNC_CHANNEL_KEY = 'eg_assistant_chat_synced_channel_id';
    var ASSISTANT_CHAT_SESSION_KEY = 'eg_crm_assistant_session_id';
    var _assistantReplyQueue = Promise.resolve();
    var _replyTo = null;
    var _editingMsg = null;
    var _preEditText = '';

    // ── Composer state per conversation (js/chat-composer.js) ─────────────
    // Each channel and each thread keeps its own draft, attachment, reply target,
    // edit mode and self-destruct mode. Switching saves the old one and restores
    // the new one, so nothing travels between chats.
    function _composerEmptyState() {
        return { text: '', file: null, missingFile: '', reply: null, edit: null, preEditText: '', selfDestruct: null };
    }
    var _composerSaveTimer = null;
    var _composerStore = (typeof window.ChatComposer !== 'undefined')
        ? window.ChatComposer.createStore({
            storage: (function () { try { return window.localStorage; } catch (e) { return null; } })(),
            getUserId: function () { return _currentUserId; },
            onChange: function () { _scheduleChannelsRender(); },
            session: (function () { try { return window.sessionStorage; } catch (e) { return null; } })()
        })
        : {
            channelKey: function (id) { return 'c:' + id; },
            threadKey: function (id) { return 't:' + id; },
            save: function () {}, clear: function () {}, clearAll: function () {},
            load: _composerEmptyState, resolve: _composerEmptyState, drafts: function () { return {}; },
            ownsStorageKey: function () { return false; }
        };

    function _composerKey(channel) {
        var target = channel || _currentChannel;
        return target ? _composerStore.channelKey(target.id) : '';
    }

    // ── Long messages: counter, error, «Не згортати», collapsing ──
    var MESSAGE_TEXT_MAX = 4000; // CHAT_TEXT_MAX in routes/chat.js
    var MESSAGE_TOO_LONG_TEXT = 'Повідомлення задовге: не більше ' + MESSAGE_TEXT_MAX + ' символів';
    // Longer than either limit, the bubble shows its first lines (css/chat.css .chat-long-collapsed).
    var LONG_MESSAGE_CHARS = 1200;
    var LONG_MESSAGE_LINES = 14;
    var _expandedLongMessages = new Set();

    function _rejectOversizeMessage(text) {
        if (text.trim().length <= MESSAGE_TEXT_MAX) return false;
        showNotification(MESSAGE_TOO_LONG_TEXT, 'error');
        return true;
    }

    function _isLongMessageText(text) {
        return text.length > LONG_MESSAGE_CHARS || text.split('\n').length > LONG_MESSAGE_LINES;
    }

    // Everything under the field that depends on its text. Runs after every change of the
    // text, the attached file or the edited message.
    function _composerRefresh() {
        var input = document.getElementById('chatInput');
        if (!input) return;
        _paintUrgentChoice(input.value);
        _paintShiftHint(input.value);
        var length = input.value.trim().length;
        var tooLong = length > MESSAGE_TEXT_MAX;
        var long = _isLongMessageText(input.value.trim());
        input.setAttribute('aria-invalid', tooLong ? 'true' : 'false');
        var row = document.getElementById('chatLongRow');
        if (!row) return;
        row.hidden = !long;
        row.classList.toggle('is-over', tooLong);
        document.getElementById('chatLongCounter').textContent = length + ' / ' + MESSAGE_TEXT_MAX;
        document.getElementById('chatLongError').textContent = tooLong ? MESSAGE_TOO_LONG_TEXT : '';
        // Only a new text message carries the choice: not a file caption, an edit or a vanishing message.
        var keepAllowed = long && !_pendingFile && !_editingMsg && !_selfDestructMode;
        document.getElementById('chatKeepExpandedLabel').hidden = !keepAllowed;
        if (!keepAllowed) document.getElementById('chatKeepExpanded').checked = false;
    }

    // «Терміново» is offered for a new text message that mentions a colleague, to those who may use it.
    function _paintUrgentChoice(text) {
        var row = document.getElementById('chatUrgentRow');
        if (!row) return;
        var logins = typeof ChatUiHelpers !== 'undefined' ? ChatUiHelpers.mentionedLogins(text) : [];
        var callsShift = typeof ChatUiHelpers !== 'undefined' && ChatUiHelpers.mentionsShift(text) && _shiftAudience() !== 0;
        var allowed = (logins.length > 0 || callsShift) && !_pendingFile && !_editingMsg && !_selfDestructMode
            && typeof canAccess === 'function' && canAccess('chat.mentions.urgent') === true
            && (callsShift || _chatUsers.some(function (u) { return logins.indexOf(u.username) !== -1; }));
        row.hidden = !allowed;
        if (!allowed) document.getElementById('chatUrgentMention').checked = false;
    }

    // «@зміна»: how many people it reaches, before it is sent. Null while the members are unknown.
    function _shiftAudience() {
        if (_shiftFailed || !_isMemberListKnown()) return null;
        return Object.keys(_shiftByUser).filter(function (id) {
            return _shiftByUser[id] === true && id !== String(_currentUserId) && _memberIds.ids.has(id);
        }).length;
    }

    function _shiftAudienceText() {
        var count = _shiftAudience();
        if (_shiftFailed) return 'не вдалося перевірити, хто зараз на зміні';
        if (count === null) return 'усі з цього чату, хто зараз на зміні';
        if (!count) return 'зараз на зміні нікого з цього чату';
        return count + ' ' + _pluralize(count, 'людина', 'людини', 'людей') + ' зараз на зміні';
    }

    function _paintShiftHint(text) {
        var hint = document.getElementById('chatShiftHint');
        if (!hint) return;
        var called = !_editingMsg && ChatUiHelpers.mentionsShift(text);
        if (called && hint.hidden) {
            // The count may be minutes old: ask again when somebody is about to rely on it.
            _shiftLoadedAt = 0;
            _refreshShifts();
        }
        hint.hidden = !called;
        if (!called) return;
        var count = _shiftAudience();
        hint.classList.toggle('is-empty', count === 0);
        var line = _shiftFailed ? 'Не вдалося перевірити, хто зараз на зміні. @зміна дійде тим, хто на зміні' : count === 0 ? 'Зараз на зміні нікого з цього чату: @зміна ніхто не отримає' : 'Хто отримає @зміна: ' + _shiftAudienceText();
        if (hint.textContent !== line) hint.textContent = line;
    }

    function _composerUrgentMention() {
        var box = document.getElementById('chatUrgentMention');
        return !!(box && box.checked);
    }

    function _composerKeepExpanded() {
        var box = document.getElementById('chatKeepExpanded');
        return !!(box && box.checked);
    }

    // Collapses a long text in its bubble, or removes the collapsing after an edit made it short.
    function _paintLongMessage(el, text) {
        var contentEl = el.querySelector('.chat-bubble-content');
        var toggle = el.querySelector('.chat-long-toggle');
        if (!contentEl || !text || el.dataset.keepExpanded === '1' || !_isLongMessageText(text)) {
            if (toggle) toggle.remove();
            if (contentEl) contentEl.classList.remove('chat-long-collapsed');
            return;
        }
        if (!toggle) {
            toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'chat-long-toggle';
            toggle.addEventListener('click', function (e) {
                e.stopPropagation();
                var id = el.dataset.messageId || el.dataset.clientMessageId;
                if (_expandedLongMessages.has(id)) _expandedLongMessages.delete(id);
                else _expandedLongMessages.add(id);
                _paintLongToggle(el);
            });
        }
        _textBlock(contentEl).after(toggle);
        _paintLongToggle(el);
    }

    // Keep the original time and receipt outside the text used for copy, edit and reply.
    function _packOwnContent(el, fileOnly) {
        var body = el.querySelector(fileOnly ? '.chat-file-attachment' : '.chat-bubble-content');
        var time = el.querySelector('.chat-bubble-header .chat-bubble-time');
        if (!body || !time) return;
        var line = document.createElement('div');
        line.className = fileOnly ? 'chat-own-file' : 'chat-own-line';
        var stamp = document.createElement('span');
        stamp.className = 'chat-own-stamp';
        var edited = el.querySelector('.chat-bubble-edited');
        if (edited) stamp.appendChild(edited);
        stamp.appendChild(time);
        body.replaceWith(line);
        line.append(body, stamp);
    }

    function _textBlock(contentEl) {
        return contentEl.closest('.chat-own-line') || contentEl;
    }

    function _paintLongToggle(el) {
        var toggle = el.querySelector('.chat-long-toggle');
        var contentEl = el.querySelector('.chat-bubble-content');
        if (!toggle || !contentEl) return;
        // Reactions and link previews are inserted right after the text: the button stays first.
        var block = _textBlock(contentEl);
        if (block.nextElementSibling !== toggle) block.after(toggle);
        var expanded = _expandedLongMessages.has(el.dataset.messageId || el.dataset.clientMessageId);
        contentEl.classList.toggle('chat-long-collapsed', !expanded);
        toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggle.textContent = expanded ? 'Згорнути' : 'Показати повністю';
    }

    function _composerThreadKey(threadId) {
        return _composerStore.threadKey(threadId);
    }

    function _composerSaveThread() {
        if (_currentThreadId && _threadInput) {
            var saved = _composerStore.save(_composerThreadKey(_currentThreadId), { text: _threadInput.value });
            if (saved && saved.adopted) { _threadInput.value = saved.adopted.text; _paintDraft(_threadInput); }
            _composerPaintConflict(_threadInput, _composerThreadKey(_currentThreadId), saved && saved.conflict);
        }
    }

    function _composerLiveState() {
        var input = document.getElementById('chatInput');
        return {
            text: input ? input.value : '',
            file: _pendingFile,
            missingFile: _missingFile,
            reply: _replyTo,
            edit: _editingMsg
                ? { id: _editingMsg.id, channelId: _editingMsg.channelId, previewText: _editingMsg.previewText || '' }
                : null,
            preEditText: _preEditText,
            selfDestruct: _selfDestructMode
        };
    }

    // Shows a draft that came from another tab. Never takes the focus: the person did not act here.
    function _composerShowDraft(state) {
        var input = document.getElementById('chatInput');
        _preEditText = state.preEditText || '';
        if (state.file !== _pendingFile || (state.missingFile || '') !== _missingFile) _composerShowFile(state.file, state.missingFile);
        _cancelReply();
        if (state.reply) _showReply(state.reply);
        if (input && input.value !== state.text) {
            input.value = state.text || '';
            _autoGrow(input);
        }
    }

    // Two tabs changed the same draft: both versions stay until the person picks one.
    function _composerPaintConflict(input, key, entry) {
        if (!input) return;
        var row = input.closest('.chat-input-row') || input.parentNode;
        var bar = row.parentNode.querySelector('.chat-draft-conflict');
        if (!entry) {
            if (bar) bar.remove();
            return;
        }
        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'chat-draft-conflict';
            bar.setAttribute('role', 'group');
            bar.setAttribute('aria-label', 'Різні чернетки у двох вкладках');
            bar.innerHTML = '<div class="chat-draft-conflict-title" role="status">В іншій вкладці ця чернетка інша:</div>' +
                '<div class="chat-draft-conflict-text"></div>' +
                '<div class="chat-draft-conflict-actions">' +
                '<button type="button" class="chat-draft-keep-mine">Залишити мою</button>' +
                '<button type="button" class="chat-draft-take-other">Взяти іншу</button></div>';
            row.parentNode.insertBefore(bar, row);
        }
        bar.querySelector('.chat-draft-conflict-text').textContent = entry.text ||
            (entry.fileName ? '📎 ' + entry.fileName : 'Без тексту, лише цитата');
        bar.querySelector('.chat-draft-keep-mine').onclick = function () { _composerResolve(input, key, 'mine'); };
        bar.querySelector('.chat-draft-take-other').onclick = function () { _composerResolve(input, key, 'other'); };
    }

    function _composerResolve(input, key, choice) {
        var isThread = input === _threadInput;
        var state = _composerStore.resolve(key, choice, isThread ? { text: input.value } : _composerLiveState());
        if (isThread) { input.value = state.text; _paintDraft(input); }
        else if (choice === 'other') _composerShowDraft(state);
        _composerPaintConflict(input, key, null);
        input.focus();
    }

    function _composerSaveCurrent() {
        clearTimeout(_composerSaveTimer);
        var key = _composerKey();
        if (key) {
            var saved = _composerStore.save(key, _composerLiveState());
            if (saved && saved.adopted) _composerShowDraft(saved.adopted);
            _composerPaintConflict(document.getElementById('chatInput'), key, saved && saved.conflict);
        }
        _composerSaveThread();
    }

    function _composerSaveSoon() {
        clearTimeout(_composerSaveTimer);
        _composerSaveTimer = setTimeout(_composerSaveCurrent, 400);
    }

    // `file` is one File or an album: { name, album: [File, …] } (js/chat-album.js).
    function _composerShowFile(file, missingFile) {
        _pendingFile = file || null;
        if (_pendingFile) _showFilePreview(_pendingFile);
        else if (missingFile) _showMissingFile(missingFile);
        else _hideFilePreview();
        _composerRefresh();
    }

    function _composerShowEdit(edit) {
        var editPreview = document.getElementById('chatEditPreview');
        var editContent = document.getElementById('chatEditContent');
        if (editPreview) editPreview.style.display = edit ? 'flex' : 'none';
        if (editContent) editContent.textContent = edit ? (edit.previewText || '') : '';
    }

    // Puts the state of the open conversation into the composer. Always applies every
    // field, empty ones included, so nothing of the previous chat is left behind.
    function _composerRestore() {
        var key = _composerKey();
        var state = key ? _composerStore.load(key) : _composerEmptyState();
        var input = document.getElementById('chatInput');
        _closeMentionPopup();
        _closeSlashPopup();
        _selfDestructMode = state.selfDestruct || null;
        _preEditText = state.preEditText || '';
        _editingMsg = state.edit
            ? { id: state.edit.id, el: null, channelId: state.edit.channelId, previewText: state.edit.previewText || '' }
            : null;
        _composerShowEdit(_editingMsg);
        _composerShowFile(state.file, state.missingFile);
        var keepExpanded = document.getElementById('chatKeepExpanded');
        if (keepExpanded) keepExpanded.checked = false; // the choice belongs to the text of the other chat
        var urgentMention = document.getElementById('chatUrgentMention');
        if (urgentMention) urgentMention.checked = false;
        _replyTo = null;
        _cancelReply();
        if (state.reply) _showReply(state.reply);
        if (input) {
            input.value = state.text || '';
            _autoGrow(input);
        }
        _composerPaintConflict(input, key, state.conflict);
    }

    // The edit survives a chat switch by id; the message element is new after a reload.
    function _composerBindEditElement() {
        if (!_editingMsg || _editingMsg.el) return;
        _editingMsg.el = document.querySelector('#chatMessages .chat-message[data-message-id="' + _editingMsg.id + '"]');
    }

    // A refused or failed text goes back to the chat it was written in.
    function _returnTextToChannel(channel, content) {
        if (!channel || !content) return;
        if (_currentChannel && String(_currentChannel.id) === String(channel.id)) {
            var input = document.getElementById('chatInput');
            if (!input) return;
            input.value = input.value ? content + '\n' + input.value : content;
            _autoGrow(input);
            _composerSaveSoon();
            return;
        }
        var key = _composerKey(channel);
        var state = _composerStore.load(key);
        state.text = state.text ? content + '\n' + state.text : content;
        _composerStore.save(key, state);
    }

    // A failed edit goes back into edit mode, so the next Enter saves the edit instead of posting
    // a new message. A message that can no longer be edited only gives its text back.
    function _resumeFailedEdit(channel, edit, content, err) {
        var status = Number(err && err.status || 0);
        if (!channel || status === 403 || status === 404) return _returnTextToChannel(channel, content);
        if (_currentChannel && String(_currentChannel.id) === String(channel.id)) {
            var input = document.getElementById('chatInput');
            // Another edit was started meanwhile: do not replace it.
            if (!input || _editingMsg) return _returnTextToChannel(channel, content);
            _preEditText = input.value;
            _editingMsg = { id: edit.id, el: null, channelId: channel.id, previewText: edit.previewText || '' };
            _composerBindEditElement();
            _composerShowEdit(_editingMsg);
            input.value = content;
            _autoGrow(input);
            _composerSaveSoon();
            return;
        }
        var key = _composerKey(channel);
        var state = _composerStore.load(key);
        if (state.edit) return _returnTextToChannel(channel, content);
        state.preEditText = state.text || '';
        state.edit = { id: edit.id, channelId: channel.id, previewText: edit.previewText || '' };
        state.text = content;
        _composerStore.save(key, state);
    }

    function _sameReply(a, b) {
        return !!a && !!b && String(a.id) === String(b.id) && (a.quote || '') === (b.quote || '');
    }

    // The text, its quote and its file are now in the outbox: drop exactly these from the draft of
    // their chat. Whatever the person typed, quoted or attached meanwhile stays.
    function _composerDropSentText(channel, content, reply, file) {
        if (!channel) return;
        if (_currentChannel && String(_currentChannel.id) === String(channel.id)) {
            var input = document.getElementById('chatInput');
            if (input && content && input.value.trim() === content) { input.value = ''; _autoGrow(input); }
            if (!_replyTo || _sameReply(_replyTo, reply)) _cancelReply();
            if (file && _pendingFile === file) _composerShowFile(null);
            _composerSaveSoon();
            return;
        }
        var key = _composerKey(channel);
        var state = _composerStore.load(key);
        if (content && (state.text || '').trim() === content) state.text = '';
        if (_sameReply(state.reply, reply)) state.reply = null;
        if (file && state.file === file) state.file = null;
        _composerStore.save(key, state);
    }

    function _composerResetLive() {
        var input = document.getElementById('chatInput');
        if (input) { input.value = ''; _autoGrow(input); }
        _editingMsg = null;
        _preEditText = '';
        _composerShowEdit(null);
        _composerShowFile(null);
        _replyTo = null;
        _cancelReply();
        _selfDestructMode = null;
        if (_threadInput) { _threadInput.value = ''; _paintDraft(_threadInput); }
        _composerPaintConflict(input, '', null);
        _composerPaintConflict(_threadInput, '', null);
    }

    // Another tab changed a draft: an untouched field follows it, an edited one asks.
    window.addEventListener('storage', function (event) {
        if (!_composerStore.ownsStorageKey(event.key)) return;
        _composerSaveCurrent();
        _scheduleChannelsRender();
    });
    window.addEventListener('crm:auth-cleared', function () {
        clearTimeout(_composerSaveTimer);
        _composerStore.clearAll();
        _composerResetLive();
    });
    window.addEventListener('pagehide', _composerSaveCurrent);
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') _composerSaveCurrent();
    });

    var _contextMsg = null;
    var _pinnedMessageIds = new Set();
    var _pinnedMessagesCache = [];
    var _isAdmin = false;
    var _oldestSeq = null;
    var _loadingMore = false;
    // Who is typing where: channel id -> Map(username -> timer).
    var _typing = new Map();
    var _currentUserId = null;
    var _currentUsername = null;
    // Reliable send (see RELIABLE SEND below and js/chat-outbox.js).
    var OUTBOX_AUTO_RETRY_MS = 15000;
    var OUTBOX_DRAIN_GAP_MS = 600;
    var OUTBOX_RESEND_MIN_MS = 60000;
    var OUTBOX_RESEND_MAX_MS = 900000;
    var SEND_TIMEOUT_MS = 30000;
    var UPLOAD_STALL_MS = 90000;
    var _outbox = null;
    var _outboxReady = Promise.resolve([]);
    var _outboxInflight = {};
    var _outboxTimers = {};
    var _outboxAfterSend = {};
    var _outboxProgress = {};
    var _outboxShim = null;
    var _sendInFlight = false;
    var _outboxDraining = false;
    var _outboxDrainAgain = false;
    var _stableSendKeys = {};
    var _chatFeatures = { pilot: false, features: {} };
    // Receive side: live feed for every conversation, catch-up after a gap,
    // the "new messages" pill and the offline history (js/chat-history-cache.js).
    var CATCH_UP_MIN_GAP_MS = 5000;
    var CATCH_UP_MAX_PAGES = 5;
    var NEAR_BOTTOM_PX = 120;
    var _changesCursor = null;
    var _catchUpRunning = null;
    var _catchUpAgain = false;
    var _lastCatchUpAt = 0;
    var OFFLINE_GRACE_MS = 5000; // a short break is only a reconnect
    var OFFLINE_POLL_MS = 12000;
    var _pollTimer = null;
    var _joinedChannelIds = new Map();
    var _channelListRefresh = null;
    var _channelListRefreshTimer = 0;
    var _pendingReadSeq = 0;
    // Set while a conversation is being opened: where it will stand is not known yet, so nothing is read.
    var _openingToken = null;
    // The last opening of a conversation, kept after it is loaded: see _sameChat().
    var _openedAs = null;
    // Every message up to this seq has reached this page; later ones that arrived live wait in the set.
    var _caughtUpSeq = 0;
    var _liveSeqs = new Set();
    var DELETED_TEXT = '<em class="chat-deleted-text">Повідомлення видалено</em>';
    var _newWhileAway = 0;
    var _newMessagesPillEl = null;
    var _historyMessages = [];
    var _historyCacheApi = null;
    var _historyCacheUser = null;
    var _historySaveTimer = 0;
    var _showingCachedHistory = false;
    var _soundsEnabled = true;
    var _emojiPanelOpen = false;
    var _emojiFrequent = [];
    var _channelMembers = [];
    // Who is in the open conversation: { channelId, ids }. Null while unknown.
    var _memberIds = null;
    var _taskOwnerCandidates = null;
    var CHAT_LAST_ACTIVE_CHANNEL_KEY = 'chatLastActiveChannelId';
    var _inboxFilter = 'all';
    var _unreadTabKeeps = new Set(); // chats opened in «Непрочитані» stay there after they were read, until the tab is changed

    // Emoji data (Telegram categories)
    var EMOJI_CATEGORIES = [
        { icon: '🫡', name: 'Реакції та недавні', key: 'frequent' },
        { icon: '\u{1F600}', name: 'Смайли', key: 'smileys' },
        { icon: '\u{1F44D}', name: 'Жести', key: 'gestures' },
        { icon: '\u{2764}\uFE0F', name: 'Символи', key: 'symbols' },
        { icon: '\u{1F436}', name: 'Тварини', key: 'animals' },
        { icon: '\u{1F34E}', name: 'Їжа', key: 'food' },
        { icon: '\u{26BD}', name: 'Активності', key: 'activities' }
    ];

    var EMOJI_DATA = {
        smileys: '😀 😃 😄 😁 😆 😅 😂 🤣 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 🙄 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 🥹 🫡 🫠 🫣 🥲 😮‍💨 🫢 🫥 🫨 🥸 😵‍💫'.split(' '),
        gestures: '👍 👎 👊 ✊ 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾 🦿 👈 👉 ☝️ 👆 🖕 👇 ✌️ 🤞 🖖 🤘 🤙 🖐️ ✋ 👋 👌 🤏 🤌 🤍 🧡 💛 💚 💙 💜 🖤 🤎 💔 ❤️ 💕 💖 💗 💘 💝 🫶 🫰 👀 🙋 🩵 🩷'.split(' '),
        symbols: '✅ ❌ ❓ ❗ 💯 🔥 ⭐ 🌟 💥 💢 💫 💦 💨 💣 🎉 🎊 🎯 🏆 🏅 🥇 🥈 🥉 ⚠️ 🚫 ♻️ 🔄 📌 📝 📋 📈 📉 📊 🔒 🔓 🔔 🔕 ✨ 🌈 💡 🚀 📍 ⏰ ⏳ 🆗 🕔'.split(' '),
        animals: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐒 🐔 🐧 🐦 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐚 🐞 🐜 🦗 🕷️ 🦂 🐢 🐍 🦎 🧦 🐾 🦖 🐣 🦥 😻 🙈'.split(' '),
        food: '🍎 🍏 🍊 🍋 🍌 🍉 🍇 🍓 🍈 🍒 🍑 🍍 🥥 🥝 🍅 🍆 🥑 🥕 🌽 🌶️ 🥔 🍠 🥐 🍞 🥖 🥨 🥯 🧀 🍖 🍗 🥩 🥓 🍔 🍟 🍕 🌭 🥪 🌮 🌯 🥙 ☕ 🎂 🍰 🧁 🍿 🍾'.split(' '),
        activities: '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🏓 🏸 🏒 🥌 🏑 🥍 ⛳ 🏋️ 🚴 🎮 🎲 🎭 🎨 🎵 🎶 🎤 🎧 🎸 🎹 🎺 🎈 🎁 🎙️ 🎡 🎢 🎪 🪩 🎀 🧸 💐 💃 🎬 🎟️ 🪄 🥁 🕺 📸 🔊'.split(' ')
    };


    // Six cells per WebP strip. A content hash in each URL keeps immutable caches valid.
    // The first four strips cover quick reactions, the first six cover the opening panel.
    // Optional column indices reuse intact artwork when some cells belong to earlier strips.
    var EMOJI_SHEETS = [
        ['dac52ed4bf94', '👍 👎 ❤️ 😂 🙂 🙏'],
        ['7c40f0f96d4d', '😮 😢 🤝 🎉 ✅ 🔥'],
        ['df2b679d0e47', '👀 😏 😒 😬 👏 🫡'],
        ['34dc8e202af8', '🚀 🪄 🏆 ☕ 👋 🎧'],
        ['ee1935a23f65', '😎 😘 😴 🧐 😱 😡'],
        ['6e2ea7459a31', '😍 😮‍💨 🥵 🤔 🥹 🫶'],
        ['d92b685901de', '🎂 🎤 ⏰ 💡 🕔 😃'],
        ['32b34dde8d01', '😄 😁 😆 😅 🤣'],
        ['ea24c58f4dcc', '🙃 😉 😊 😇 🥰 🤩'],
        ['613c2084759b', '😗 😚 😙 😋 😛 😜'],
        ['6012dcc8dd96', '🤪 😝 🤑 🤗 🤭 🤫'],
        ['1c5d81d666e8', '🤐 🤨 😐 😑 😶 🤥'],
        ['8369f9fced0d', '😌 😔 😪 🤤 😷 🤒'],
        ['445e04e60acf', '🤕 🤢 🤮 🤧 🥶 🥴'],
        ['82b0e07b5820', '😵 🤯 🤠 🥳 🤓 😕'],
        ['3e0b00c7bd5d', '😟 🙁 ☹️ 😯 😲', [0, 1, 2, 4, 5]],
        ['a6f987b6f552', '😳 🥺 😦 😧 😨 😰'],
        ['b184a14f93c7', '😥 😭 😖 😣 😞', [0, 2, 3, 4, 5]],
        ['27630f447b7a', '😓 😩 😫 🥱 😤 😠'],
        ['cb5e9ba13fb7', '🤬 😈 👿 💀 ☠️ 💩'],
        ['8cc10d319fd6', '🤡 👹 👺 👻 👽 👾'],
        ['fd4587c3485d', '🤖 🫠 🫣 🥲 🫢 🫥'],
        ['e5518b2a4938', '🫨 🥸 😵‍💫 🙄 👊 ✊'],
        ['9495826b7d0c', '🤛 🤜 🙌 👐 🤲'],
        ['f8f8f01a40d0', '✍️ 💅 🤳 💪 🦾 🦿'],
        ['f053e35c00c6', '👈 👉 ☝️ 👆 🖕 👇'],
        ['8af995385510', '✌️ 🤞 🖖 🤘 🤙 🖐️'],
        ['215a38b870a1', '✋ 👌 🤏 🤌 🤍 🧡'],
        ['668ee9c5af8d', '💛 💚 💙 💜 🖤 🤎'],
        ['bf2bbc785272', '💔 💕 💖 💗 💘 💝'],
        ['83e92852cbb0', '🫰 🙋 🩵 🩷 ❌ ❓'],
        ['6e6bb7fb26ec', '❗ 💯 ⭐ 🌟 💥 💢'],
        ['bc39389a0fbf', '💫 💦 💨 💣 🎊 🎯'],
        ['e7ed85add9ba', '🏅 🥇 🥈 🥉 ⚠️ 🚫'],
        ['b35156e78815', '♻️ 🔄 📌 📝 📋 📈'],
        ['439e6ecdd133', '📉 📊 🔒 🔓 🔔 🔕'],
        ['31ae68a3f240', '✨ 🌈 📍 ⏳ 🆗 🐱'],
        ['4a44ca48547c', '🐭 🐹 🐰 🦊 🐻 🐼'],
        ['73cd60ae21aa', '🐨 🐯 🦁 🐮 🐷 🐸'],
        ['0bbe87e9439c', '🐵 🐒 🐔 🐧 🐦 🦅'],
        ['88a66e18536d', '🦉 🦇 🐺 🐗 🐴 🦄'],
        ['4b9ca7f7498c', '🐝 🐛 🦋 🐌 🐚 🐞'],
        ['e48369fbb125', '🐜 🦗 🕷️ 🦂 🐢 🐍'],
        ['03031eb977e0', '🦎 🧦 🐾 🦖 🐣 🦥'],
        ['06e0706c141c', '😻 🙈 🍏 🍊 🍋 🍌'],
        ['2c5815e3ec8d', '🍉 🍇 🍓 🍈 🍒 🍑'],
        ['9ae7d2516e8f', '🍍 🥥 🥝 🍅 🍆 🥑'],
        ['6bfb08d4d734', '🥕 🌽 🌶️ 🥔 🍠 🥐'],
        ['a188d4d88443', '🍞 🥖 🥨 🥯 🧀 🍖'],
        ['21f642e112ef', '🍗 🥩 🥓 🍔 🍟 🍕'],
        ['8b47e9fbf298', '🌭 🥪 🌮 🌯 🥙 🍰'],
        ['f133bcf0d5b1', '🧁 🍿 🍾 🏀 🏈 ⚾'],
        ['b7e654babfda', '🥎 🎾 🏐 🏉 🥏 🎱'],
        ['88d8f5476596', '🏓 🏸 🏒 🥌 🏑 🥍'],
        ['5c2b4a100e52', '⛳ 🏋️ 🚴 🎮 🎲 🎭'],
        ['0b5c7fee2956', '🎨 🎵 🎶 🎸 🎹 🎺'],
        ['3d830872f10d', '🎈 🎁 🎙️ 🎡 🎢 🎪'],
        ['b62be498f321', '🪩 🎀 🧸 💐 💃 🎬'],
        ['7d7cc5a8b845', '🎟️ 🥁 🕺 📸 🔊'],
        ['18b1022dbfde', '😀 🐶 🍎 ⚽', [2, 3, 4, 5]]
    ];
    // Keep standard Unicode on the wire and in copied text.
    var FEATURED_EMOJI = {
        '😏': 'А я ж казав', '😂': 'Смішно', '😒': 'Ну звісно', '🥵': 'Аврал',
        '😬': 'Незручно', '👍': 'Подобається', '👎': 'Не подобається', '❤️': 'Люблю',
        '🔥': 'Вогонь', '👀': 'Дивлюся', '✅': 'Готово', '👏': 'Браво',
        '🎉': 'Вітаю', '🫡': 'Беру в роботу', '🚀': 'Вже біжу', '🪄': 'Магія',
        '🏆': 'Ви топ', '☕': 'Потрібна кава', '🙏': 'Дякую', '🤔': 'Думаю',
        '🥹': 'Зворушливо', '🫶': 'Підтримую', '👋': 'Привіт', '🎧': 'Музику',
        '😎': 'Круто', '😘': 'Цьом', '😴': 'На паузі', '🧐': 'Перевіряю',
        '😱': 'Я в шоці', '😡': 'Злюся', '😍': 'В захваті', '😮‍💨': 'Видихнули'
    };
    var QUICK_REACTIONS = '👍 👎 ❤️ 😂 🙂 🙏 😮 😢 🤝 🎉 ✅ 🔥 👀 😏 😒 😬 👏 🫡 🚀 🪄 🏆 ☕'.split(' ');
    // One row above the message on a long press; the last button opens all of them.
    var ROW_REACTIONS = QUICK_REACTIONS.slice(0, 6);
    var REACTION_LABELS = Object.assign({}, FEATURED_EMOJI, {
        '🙂': 'Усмішка', '😮': 'Здивування', '😢': 'Сум', '🤝': 'Домовились', '❤': 'Люблю (текстове серце)'
    });
    var _emojiCells = new Map();
    var _emojiRequests = new Set();
    EMOJI_SHEETS.forEach(function (row, sheet) {
        row[1].split(' ').forEach(function (emoji, i) {
            _emojiCells.set(emoji.replace(/\uFE0F/g, ''), { sheet: sheet, x: row[2] ? row[2][i] : i });
        });
    });

    function _loadEmojiSheet(sheet) {
        if (_emojiRequests.has(sheet) || !window.Image) return;
        _emojiRequests.add(sheet);
        var image = new Image();
        image.decoding = 'async';
        image.onload = function () {
            var style = document.documentElement.style;
            style.setProperty('--chat-sheet-' + sheet, 'url("' + image.src + '")');
            style.setProperty('--chat-ink-' + sheet, 'transparent');
            style.setProperty('--chat-size-' + sheet, '1em');
            style.setProperty('--chat-clip-' + sheet, 'hidden');
            style.setProperty('--chat-draft-' + sheet, 'visible');
        };
        image.onerror = function () { _emojiRequests.delete(sheet); };
        image.src = '/assets/chat-media/emoji/' + EMOJI_SHEETS[sheet][0] + '.webp';
    }

    // Preserve selectable Unicode, including during loading and on network failure.
    function _emojiHtml(emoji, deferredButton) {
        if (typeof emoji !== 'string') return '';
        var cell = _emojiCells.get(emoji.replace(/\uFE0F/g, ''));
        if (!cell) return _esc(emoji);
        if (deferredButton) deferredButton.dataset.emojiSheet = cell.sheet;
        else _loadEmojiSheet(cell.sheet);
        return '<span class="chat-emoji-art" style="background-image:var(--chat-sheet-' + cell.sheet +
            ');--emoji-size:var(--chat-size-' + cell.sheet + ');--emoji-clip:var(--chat-clip-' + cell.sheet +
            ');background-position:' + cell.x * 20 + '% 0;color:var(--chat-ink-' +
            cell.sheet + ',inherit)">' + _esc(emoji) + '</span>';
    }

    function _emojiButton(btn, emoji, label, observer) {
        btn.type = 'button';
        btn.setAttribute('aria-label', label || REACTION_LABELS[emoji] || emoji);
        if (REACTION_LABELS[emoji]) btn.title = label || REACTION_LABELS[emoji];
        btn.innerHTML = _emojiHtml(emoji, observer && btn);
        if (observer && btn.dataset.emojiSheet) observer.observe(btn);
    }

    var _graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
    var EMOJI_MARK = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;

    // The native textarea owns the text, selection, IME and caret. Mirror its
    // line boxes, painting only loaded sprite cells above their Unicode glyphs.
    const draftLayers = new WeakMap();
    function _paintDraft(input) {
        if (!input || !_graphemes || !input.parentElement || !window.ResizeObserver) return;
        var layer = draftLayers.get(input);
        if (!EMOJI_MARK.test(input.value) || input.value.length > MESSAGE_TEXT_MAX) {
            if (layer) { layer.hidden = true; layer.replaceChildren(); }
            return;
        }
        if (!layer) {
            layer = document.createElement('div');
            layer.className = 'chat-draft-art';
            layer.setAttribute('aria-hidden', 'true');
            input.parentElement.appendChild(layer);
            draftLayers.set(input, layer);
            var align = function () {
                if (layer.hidden) return;
                var css = window.getComputedStyle(input);
                Object.assign(layer.style, {
                    left: input.offsetLeft + input.clientLeft + 'px',
                    top: input.offsetTop + input.clientTop + 'px',
                    width: input.clientWidth + 'px', height: input.clientHeight + 'px',
                    font: css.font, lineHeight: css.lineHeight, padding: css.padding,
                    letterSpacing: css.letterSpacing, direction: css.direction,
                    textAlign: css.textAlign, tabSize: css.tabSize
                });
                layer.scrollTop = input.scrollTop;
            };
            new ResizeObserver(align).observe(input);
            input.addEventListener('scroll', align);
            input.addEventListener('focus', align);
            layer.alignDraft = align;
        }
        var content = document.createDocumentFragment();
        var start = 0;
        for (var part of _graphemes.segment(input.value)) {
            var cell = _emojiCells.get(part.segment.replace(/\uFE0F/g, ''));
            if (!cell) continue;
            _loadEmojiSheet(cell.sheet);
            content.append(input.value.slice(start, part.index));
            var mark = document.createElement('span');
            mark.textContent = part.segment;
            mark.style.setProperty('--draft-sheet', 'var(--chat-sheet-' + cell.sheet + ')');
            mark.style.setProperty('--draft-visible', 'var(--chat-draft-' + cell.sheet + ', hidden)');
            mark.style.setProperty('--draft-x', cell.x * 20 + '%');
            content.append(mark);
            start = part.index + part.segment.length;
        }
        content.append(input.value.slice(start) + '\n');
        layer.replaceChildren(content);
        layer.hidden = false;
        layer.alignDraft();
    }

    function _isOnlyEmoji(text) {
        if (!_graphemes || !EMOJI_MARK.test(text)) return false;
        var count = 0;
        for (var part of _graphemes.segment(text)) {
            if (!part.segment.trim()) continue;
            if (!EMOJI_MARK.test(part.segment) || ++count > 3) return false;
        }
        return count > 0;
    }

    function _formatEmoji(safe) {
        if (!_graphemes || !EMOJI_MARK.test(safe)) return safe;
        // Work only on escaped text runs. Never insert markup into hrefs or other attributes.
        return safe.replace(/<[^>]*>|[^<]+/g, function (run) {
            if (run[0] === '<' || !EMOJI_MARK.test(run)) return run;
            var result = '';
            for (var part of _graphemes.segment(run)) {
                result += EMOJI_MARK.test(part.segment) ? _emojiHtml(part.segment) : part.segment;
            }
            return result;
        });
    }

    // Color palette for avatars and usernames
    var COLORS = 8;
    function _colorIdx(id) {
        return (parseInt(id, 10) || 0) % COLORS;
    }
    function _channelColorIdx(idx) {
        return idx % 6;
    }

    // Sound preloading — legacy MP3 fallback (used if SoundEngine unavailable)
    var _sounds = {};
    function _preloadSounds() {
        // SoundEngine handles synthesis — MP3 fallback for legacy
        if (typeof SoundEngine !== 'undefined') {
            SoundEngine.init();
            return;
        }
        ['message-new', 'message-sent', 'mention', 'connect', 'error', 'task-new'].forEach(function (name) {
            try {
                _sounds[name] = new Audio('sounds/' + name + '.mp3');
                _sounds[name].volume = 0.5;
                _sounds[name].load();
            } catch (e) { /* ignore */ }
        });
    }

    // _shouldPlayNotification: true if sound should play for given channelId
    // FIX v28: plays when tab active but message is in a DIFFERENT channel
    function _shouldPlayNotification(channelId) {
        // Muted channels stay silent (mentions use _playSoundAlways and still sound).
        var target = (_channels || []).find(function (c) { return String(c.id) === String(channelId); });
        if (target && target.muted) return false;
        if (!document.hasFocus()) return true;           // tab not focused — always play
        if (!_currentChannel) return true;               // no active channel — play
        return String(channelId) !== String(_currentChannel.id); // different channel — play
    }

    // _playSound: for incoming messages — respects channel focus logic
    function _playSound(name, channelId) {
        if (!_soundsEnabled) return;
        // Use SoundEngine if available, fallback to MP3
        if (typeof SoundEngine !== 'undefined') {
            if (channelId !== undefined && !_shouldPlayNotification(channelId)) return;
            SoundEngine.play(name, channelId);
            return;
        }
        // Legacy MP3 path — original behaviour (only when tab not focused)
        if (channelId !== undefined && !_shouldPlayNotification(channelId)) return;
        if (document.hasFocus()) return;
        try {
            if (_sounds[name]) {
                var s = _sounds[name].cloneNode();
                s.volume = _sounds[name].volume;
                s.play().catch(function () {});
            }
        } catch (e) { /* ignore */ }
    }

    // Open on the page, whether or not the window has the focus.
    function _isOpenChannel(channelId) {
        return Boolean(_currentChannel && String(channelId) === String(_currentChannel.id));
    }

    // Theme «Призма»: SoundEngine/SoundPolicy decide (mapping, priority, dedupe).
    // The chat page only reports what happened and whether the conversation is on screen.
    function _isViewingChannel(channelId) {
        if (window.ChatSideFrame && !window.ChatSideFrame.isShown()) return false; // the column is closed
        return !!(_currentChannel && String(channelId) === String(_currentChannel.id)
            && document.hasFocus() && document.visibilityState === 'visible');
    }
    function _soundSent(key) {
        if (!_soundsEnabled || typeof SoundEngine === 'undefined' || !SoundEngine.emit) return;
        SoundEngine.emit('message-sent', { key: key ? 'sent:' + key : null });
    }
    function _soundIncoming(msg) {
        if (!_soundsEnabled || typeof SoundEngine === 'undefined' || !SoundEngine.incomingMessage) return;
        var ch = _findChannel(msg.channelId);
        var replyToMe = !!(_currentUsername && msg.replyUsername
            && String(msg.replyUsername).toLowerCase() === String(_currentUsername).toLowerCase());
        if (ChatUiHelpers.isSilentMessage(msg)) return;
        SoundEngine.incomingMessage({
            id: msg.id, channelId: msg.channelId, isDm: !!(ch && ch.isDm), isOwn: false,
            replyToMe: replyToMe, viewing: _isViewingChannel(msg.channelId), channelMuted: !!(ch && ch.muted)
        });
    }
    function _soundMention(payload) {
        if (!_soundsEnabled || typeof SoundEngine === 'undefined' || !SoundEngine.mentionEvent) return;
        var ch = _findChannel(payload && payload.channelId);
        SoundEngine.mentionEvent({
            id: payload && payload.messageId, channelId: payload && payload.channelId,
            viewing: _isViewingChannel(payload && payload.channelId), channelMuted: !!(ch && ch.muted)
        });
    }

    // _playSoundAlways: for own actions — always plays regardless of focus/channel
    function _playSoundAlways(name) {
        if (!_soundsEnabled) return;
        if (typeof SoundEngine !== 'undefined') {
            SoundEngine.play(name);
            return;
        }
        try {
            if (_sounds[name]) {
                var s = _sounds[name].cloneNode();
                s.volume = _sounds[name].volume;
                s.play().catch(function () {});
            }
        } catch (e) { /* ignore */ }
    }

    // ==========================================
    // AUTH HEADERS
    // ==========================================

    function _headers(withContentType) {
        if (typeof getAuthHeaders === 'function') return getAuthHeaders(withContentType !== false);
        var token = localStorage.getItem('pzp_token');
        var h = {};
        if (withContentType !== false) h['Content-Type'] = 'application/json';
        if (token) h['Authorization'] = 'Bearer ' + token;
        return h;
    }

    // The chat follows the global CRM theme (pzp_dark_mode); it has no theme toggle of its own.
    function _applyChatThemeFromStorage() {
        var savedDark = localStorage.getItem('pzp_dark_mode');
        var isDark = savedDark === 'true' || (savedDark !== 'false' && window.CRM_DEFAULT_DARK_MODE !== false);
        document.body.classList.toggle('dark-mode', isDark);
        document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
        if (typeof AppState !== 'undefined') AppState.darkMode = isDark;
        return isDark;
    }

    // A read that never ends would hold the page on "loading". Sending has its own timeout and
    // retry in the outbox; other changes wait for the server, so none is reported as failed after it was saved.
    async function _api(method, path, body) {
        if (String(method).toUpperCase() !== 'GET') return _apiRequest(method, path, body);
        var ctl = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = 0;
        var expired = new Promise(function (_, reject) {
            timer = setTimeout(function () {
                reject(new Error('Сервер довго не відповідає. Перевір зв’язок і спробуй ще раз.'));
                if (ctl) ctl.abort();
            }, 20000);
        });
        try { return await Promise.race([_apiRequest(method, path, body, ctl && ctl.signal), expired]); }
        finally { clearTimeout(timer); }
    }

    async function _apiRequest(method, path, body, signal) {
        if (_chatActionError && !['GET', 'HEAD'].includes(String(method).toUpperCase())) {
            throw new Error(_chatActionError);
        }
        // After «back» a browser takes answers from its memory without asking, and the chat would show yesterday's cards.
        var opts = { method: method, headers: _headers(), cache: 'no-cache' };
        var epoch = _chatContextEpoch;
        var scope = _chatScopeKey();
        var session = typeof captureApiAuthSessionSnapshot === 'function' ? captureApiAuthSessionSnapshot() : null;
        if (body) opts.body = JSON.stringify(body);
        if (signal) opts.signal = signal;
        var resp;
        // Chat paths are relative to API_BASE; an absolute /api/... path targets another CRM API.
        var url = /^\/api\//.test(path) ? path : API_BASE + path;
        try { resp = await (typeof safeFetch === 'function' ? safeFetch(url, opts) : fetch(url, opts)); }
        catch (error) {
            // safeFetch turns a refusal into an error and leaves the server's code in its payload.
            if (!error.code && error.payload) error.code = error.payload.code;
            if (['chat_not_migrated', 'chat_park_access_required', 'business_context_unavailable'].includes(error.code)) _setChatActionError(error.message);
            throw error;
        }
        if (!resp) return null;
        if (resp.status === 401) {
            localStorage.removeItem('pzp_token');
            if (typeof showLoginScreen === 'function') showLoginScreen();
            return null;
        }
        if (resp.status === 403) {
            // 403 from mute = not auth failure, just blocked
            var errData = await resp.json().catch(function () { return {}; });
            var denied = new Error(errData.error || 'Доступ заборонено');
            denied.status = 403;
            denied.code = errData.code;
            denied.status = 403;
            if (denied.code === 'chat_not_migrated') _setChatActionError(denied.message);
            throw denied;
        }
        if (!resp.ok) {
            var err = await resp.json().catch(function () { return {}; });
            var failure = new Error(err.error || 'API error');
            failure.status = resp.status;
            failure.code = err.code;
            failure.payload = err;
            throw failure;
        }
        var data = await resp.json();
        if (epoch !== _chatContextEpoch || scope !== _chatScopeKey()
            || (session && !isApiAuthSessionSnapshotCurrent(session))) throw new Error('Робочий простір змінився.');
        return data;
    }

    function _clampNumber(value, min, max) {
        return Math.max(min, Math.min(value, max));
    }

    // Every chat pop-up goes through here after it is shown (js/chat-popup-position.js).
    function _keepPopupInView(el, opts) {
        if (window.ChatPopups) window.ChatPopups.keepInView(el, opts);
    }

    // Below the message when there is room, else above it. Otherwise the message itself is lifted (`lift`)
    // and stays between the reactions and the menu; only one too tall for that goes under the menu.
    function _besideMessage(bubble, rowH, menuH, top, bottom) {
        if (bubble.bottom + 8 + menuH <= bottom && bubble.bottom >= top + rowH) {
            return { side: 'bottom', menuTop: bubble.bottom + 8, rowTop: Math.max(top, bubble.top - rowH) };
        }
        if (bubble.top - 8 - menuH - rowH >= top) {
            return { side: 'top', menuTop: bubble.top - 8 - menuH, rowTop: bubble.top - 8 - menuH - rowH };
        }
        var height = bubble.bottom - bubble.top;
        var highest = Math.max(top + rowH, _messagesEl.getBoundingClientRect().top + 4);
        var low = Math.min(menuH, bottom - highest - height - 8);
        if (low >= 180) {
            var place = bottom - low - 8 - height;
            return { side: 'clamped', menuTop: bottom - low, maxHeight: low < menuH ? low : 0, rowTop: place - rowH, lift: place - bubble.top };
        }
        var room = bottom - top - rowH;
        var menuTop = Math.max(top + rowH, bottom - menuH);
        return {
            side: 'clamped', menuTop: menuTop, maxHeight: menuH > room ? room : 0,
            rowTop: Math.max(top, Math.min(bubble.top, menuTop) - rowH)
        };
    }

    function _positionChatContextMenu(event, anchorEl) {
        if (!_contextMenu) return;
        var padding = 10;
        var viewportW = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0);
        var viewportH = Math.max(document.documentElement.clientHeight || 0, window.innerHeight || 0);
        var anchorRect = anchorEl && typeof anchorEl.getBoundingClientRect === 'function'
            ? anchorEl.getBoundingClientRect()
            : null;

        _contextMenu.style.position = 'fixed';
        _contextMenu.style.maxWidth = 'calc(100vw - ' + (padding * 2) + 'px)';
        _contextMenu.style.maxHeight = '';
        _contextMenu.style.left = '0px';
        _contextMenu.style.top = '0px';
        _contextMenu.style.display = 'block';
        _contextMenu.style.visibility = 'hidden';

        var menuRect = _contextMenu.getBoundingClientRect();
        // offsetWidth/Height ignore the chatPop scale(0.6) start frame that shrinks getBoundingClientRect.
        var menuW = Math.min(_contextMenu.offsetWidth || menuRect.width || 180, Math.max(140, viewportW - padding * 2));
        var menuH = Math.min(_contextMenu.offsetHeight || menuRect.height || 220, Math.max(80, viewportH - padding * 2));
        var preferredX = Number(event.clientX || 0);
        var preferredY = Number(event.clientY || 0);
        var placementX = 'right';
        var placementY = 'bottom';

        if (anchorRect && preferredX + menuW > viewportW - padding && anchorRect.left - menuW >= padding) {
            preferredX = anchorRect.right - menuW;
            placementX = 'left';
        } else if (preferredX + menuW > viewportW - padding) {
            preferredX = viewportW - menuW - padding;
            placementX = 'clamped';
        }

        if (anchorRect && preferredY + menuH > viewportH - padding && anchorRect.top - menuH >= padding) {
            preferredY = anchorRect.top - menuH;
            placementY = 'top';
        } else if (preferredY + menuH > viewportH - padding) {
            preferredY = viewportH - menuH - padding;
            placementY = 'clamped';
        }

        var rowH = _contextReactions && !_contextReactions.hidden ? _contextReactions.offsetHeight + 8 : 0;
        // A finger covers the place it pressed: the message stays visible between the reactions and the menu.
        if (event.beside && anchorEl) {
            var bubbleEl = anchorEl.querySelector('.chat-bubble') || anchorEl;
            bubbleEl.style.translate = '';
            var bubble = bubbleEl.getBoundingClientRect();
            var beside = _besideMessage(bubble, rowH, menuH, padding, viewportH - padding);
            preferredX = anchorEl.classList.contains('own') ? bubble.right - menuW : bubble.left;
            preferredY = beside.menuTop;
            if (beside.maxHeight) {
                menuH = beside.maxHeight;
                _contextMenu.style.maxHeight = menuH + 'px';
            }
            placementY = beside.side;
            if (beside.lift) bubbleEl.style.translate = '0 ' + beside.lift + 'px';
        } else {
            preferredY = Math.max(preferredY, padding + rowH);
            if (preferredY + menuH > viewportH - padding) {
                menuH = viewportH - padding - preferredY;
                _contextMenu.style.maxHeight = menuH + 'px';
            }
        }

        var maxX = Math.max(padding, viewportW - menuW - padding);
        var maxY = Math.max(padding, viewportH - menuH - padding);
        _contextMenu.style.left = _clampNumber(preferredX, padding, maxX) + 'px';
        var top = _clampNumber(preferredY, padding, maxY);
        _contextMenu.style.top = top + 'px';
        if (rowH) {
            var rowW = _contextReactions.offsetWidth;
            var rowX = event.beside && anchorEl.classList.contains('own') ? preferredX + menuW - rowW : preferredX;
            _contextReactions.style.left = _clampNumber(rowX, padding, Math.max(padding, viewportW - rowW - padding)) + 'px';
            _contextReactions.style.top = (event.beside ? beside.rowTop : top - rowH) + 'px';
        }
        _contextMenu.dataset.placementX = placementX;
        _contextMenu.dataset.placementY = placementY;
        _contextMenu.style.visibility = '';
    }

    function _isMessagePinned(messageId) {
        return _pinnedMessageIds.has(String(messageId));
    }

    function _syncPinnedMessageState(pinned) {
        _pinnedMessagesCache = Array.isArray(pinned) ? pinned : [];
        _pinnedMessageIds = new Set(_pinnedMessagesCache.map(function (msg) { return String(msg.id); }));
        document.querySelectorAll('.chat-message[data-message-id]').forEach(function (el) {
            el.classList.toggle('is-pinned', _isMessagePinned(el.dataset.messageId));
        });
    }

    function _setContextPinActionState(messageId) {
        if (!_contextMenu) return;
        var pinItem = _contextMenu.querySelector('[data-action="pin"]');
        if (!pinItem) return;
        var isPinned = _isMessagePinned(messageId);
        pinItem.classList.toggle('is-active', isPinned);
        pinItem.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
        pinItem.title = isPinned ? 'Відкріпити повідомлення' : 'Закріпити повідомлення';
        Array.prototype.some.call(pinItem.childNodes, function (node) {
            if (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim()) {
                node.nodeValue = isPinned ? ' Відкріпити' : ' Закріпити';
                return true;
            }
            return false;
        });
    }

    // Ask before an await, call the answer after it: is the same conversation still open, from the same opening?
    function _sameChat() {
        var channel = _currentChannel;
        var opened = _openedAs;
        return function () { return _currentChannel === channel && _openedAs === opened; };
    }

    // Moves the caught-up mark only while nothing is missing before it.
    function _noteSeq(seq) {
        var value = Number(seq);
        if (!(value > _caughtUpSeq)) return;
        _liveSeqs.add(value);
        while (_liveSeqs.delete(_caughtUpSeq + 1)) _caughtUpSeq++;
    }

    // The server has listed everything up to this seq.
    function _caughtUpTo(seq) {
        var value = Number(seq) || 0;
        if (value > _caughtUpSeq) _caughtUpSeq = value;
        _liveSeqs.forEach(function (live) { if (live <= _caughtUpSeq) _liveSeqs.delete(live); });
        while (_liveSeqs.delete(_caughtUpSeq + 1)) _caughtUpSeq++;
    }

    async function _refreshPinnedMessages() {
        if (!_currentChannel) {
            _syncPinnedMessageState([]);
            _renderPinnedSummary([]);
            return [];
        }
        var sameChat = _sameChat();
        var pinned = await _api('GET', '/channels/' + _currentChannel.id + '/pinned');
        if (!sameChat()) return _pinnedMessagesCache;
        _syncPinnedMessageState(pinned || []);
        _renderPinnedSummary(_pinnedMessagesCache);
        return _pinnedMessagesCache;
    }

    function _renderPinnedSummary(pinned) {
        var bar = document.getElementById('chatPinnedBar');
        if (!bar) {
            var header = document.querySelector('.chat-header');
            if (!header) return;
            bar = document.createElement('div');
            bar.className = 'chat-pinned-bar';
            bar.id = 'chatPinnedBar';
            bar.innerHTML =
                '<span class="chat-pinned-bar-icon" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3h6l-1 6 3 4H7l3-4z"/></svg></span>' +
                '<span class="chat-pinned-bar-content">' +
                    '<strong>Закріплено</strong>' +
                    '<span class="chat-pinned-bar-text" id="chatPinnedText"></span>' +
                '</span>' +
                '<button type="button" class="chat-pinned-bar-close" id="chatPinnedClose" aria-label="Сховати закріплене">×</button>';
            header.after(bar);
            bar.addEventListener('click', async function (e) {
                if (e.target.closest('.chat-pinned-bar-close')) return;
                if (!_currentChannel) return;
                await _toggleChatPanelAsync('pins', async function () {
                    _setInfoPanelTitle('Закріплені');
                    await _renderPinnedPanel();
                });
            });
            var close = bar.querySelector('.chat-pinned-bar-close');
            if (close) {
                close.addEventListener('click', function (e) {
                    e.stopPropagation();
                    bar.classList.remove('visible');
                });
            }
        }

        var latest = Array.isArray(pinned) && pinned.length ? pinned[0] : null;
        var textEl = document.getElementById('chatPinnedText');
        if (latest && textEl) {
            var author = _person({ id: latest.userId, username: latest.username, displayName: latest.displayName }).name || 'Користувач';
            textEl.textContent = author + ': ' + _truncate(_pinnedItemText(latest), 120);
            bar.classList.add('visible');
        } else {
            bar.classList.remove('visible');
        }
    }

    // ==========================================
    // AUTH + INIT (direct execution, kleshnya pattern)
    // ==========================================

    function _chatBootStep(label, extra) {
        if (extra !== undefined) console.info('[chat:boot] ' + label, extra);
        else console.info('[chat:boot] ' + label);
    }

    function _setChatActionError(message) {
        _chatActionError = message || null;
        ['chatNewChannel', 'chatNewChannelCreate'].forEach(function (id) {
            var button = document.getElementById(id);
            if (button) {
                button.disabled = Boolean(_chatActionError);
                button.title = _chatActionError || '';
            }
        });
        if (_chatActionError) _setChatComposerEnabled(false);
    }

    function _renderChatFatalError(err) {
        _setChatActionError(err && err.message || 'Чат тимчасово недоступний. Оновіть сторінку.');
        if (typeof renderStandaloneFatalError === 'function') {
            renderStandaloneFatalError({
                moduleName: 'chat',
                containerId: 'chatMessages',
                title: 'Не вдалося відкрити чат',
                message: 'Сторінка завантажилась, але один із кроків ініціалізації чату впав.',
                error: err
            });
        } else {
            var container = document.getElementById('chatMessages');
            if (container) {
                container.innerHTML = '<div class="page-fatal-error" role="alert"><h3>Не вдалося відкрити чат</h3><p>Сторінка завантажилась, але один із кроків ініціалізації чату впав.</p><pre>' + _esc(err && err.message || 'Unknown error') + '</pre></div>';
            }
        }
        var list = document.getElementById('chatChannelsList');
        if (list) list.innerHTML = '<div class="chat-empty">Помилка ініціалізації</div>';
    }

    function _handleChatInitError(err) {
        if (typeof handleStandaloneInitError === 'function') {
            handleStandaloneInitError('chat', err, _renderChatFatalError);
            return;
        }
        console.error('[chat:init] runtime failure', err);
        _renderChatFatalError(err);
    }

    function _toPositiveId(value) {
        var id = parseInt(value, 10);
        return Number.isFinite(id) && id > 0 ? id : null;
    }

    function _getUrlChannelId() {
        try {
            var params = new URLSearchParams(window.location.search);
            var fromUrl = _toPositiveId(params.get('channelId') || '');
            if (fromUrl) return fromUrl;
            if (params.get('assistantReturn') === '1') {
                return _toPositiveId(sessionStorage.getItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY) || '');
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    // The search of the CRM leads to one message. It leaves the address at once: a reload opens just the chat.
    function _takeUrlMessage() {
        try {
            var url = new URL(window.location.href);
            var hit = {
                id: _toPositiveId(url.searchParams.get('messageId')),
                channelId: _toPositiveId(url.searchParams.get('channelId')),
                seq: _toPositiveId(url.searchParams.get('seq')),
                threadRootId: _toPositiveId(url.searchParams.get('threadRootId'))
            };
            if (!hit.id) return null;
            ['messageId', 'seq', 'threadRootId'].forEach(function (name) { url.searchParams.delete(name); });
            window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
            return hit.channelId ? hit : null;
        } catch (e) {
            return null;
        }
    }

    // The address always names the open conversation, so a reload, a bookmark or a copied
    // address returns to it. The entry is replaced, not added: Back belongs to ChatLayers.
    var _urlFollowsChat = false;
    // The open channel went to the archive: the person is back at the list and picks the next chat.
    var _chatListShown = false;

    function _syncChatUrl() {
        if (!_chatListShown && (!_currentChannel || !_toPositiveId(_currentChannel.id))) return;
        _urlFollowsChat = true;
        try {
            var url = new URL(window.location.href);
            if (_chatListShown) {
                if (!url.searchParams.has('channelId')) return;
                url.searchParams.delete('channelId');
                window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
                return;
            }
            var id = String(_currentChannel.id);
            if (url.searchParams.get('channelId') === id) return;
            url.searchParams.set('channelId', id);
            window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        } catch (e) { /* the address stays as it was */ }
    }

    // Closing a panel steps back to a history entry that may still name an earlier conversation.
    window.addEventListener('popstate', _syncChatUrl);

    function _getLastActiveChannelId() {
        try {
            return _toPositiveId(localStorage.getItem(CHAT_LAST_ACTIVE_CHANNEL_KEY) || '');
        } catch (e) {
            return null;
        }
    }

    function _rememberPendingDialogOpen(channelId) {
        if (_toPositiveId(channelId)) _supersedePush();
        window.__chatPendingOpenChannelId = _toPositiveId(channelId);
    }

    function _findChannelById(channels, channelId) {
        var targetId = _toPositiveId(channelId);
        if (!targetId) return null;
        return (channels || []).find(function (channel) {
            return Number(channel && channel.id) === targetId;
        }) || null;
    }

    // The AI assistant dialog is not offered in the chat list until the assistant ships;
    // it still opens when the assistant itself sends the user here (assistantReturn=1).
    function _listedChannels(channels) {
        var list = channels || [];
        if (_isAssistantReturnRequest()) return list;
        // The server marks each chat with the same rule its unread counter uses.
        return list.filter(function (c) {
            return typeof c.listed === 'boolean' ? c.listed : !_isAssistantDialogChannel(c);
        });
    }

    function _channelSortTime(ch) {
        var time = new Date(ch.lastMessageAt || ch.createdAt || 0).getTime();
        return Number.isFinite(time) ? time : 0;
    }

    // Pinned chats on top, then the newest conversation. Equal rows keep their place.
    function _sortChannelList(channels) {
        return (channels || []).slice().sort(function (a, b) {
            return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || _channelSortTime(b) - _channelSortTime(a);
        });
    }

    function _resolveInitialChannelTarget(channels) {
        var list = channels || [];
        var urlChannelId = _getUrlChannelId();
        // An address the person came with opens that conversation or nothing at all.
        if (urlChannelId && !_urlFollowsChat) return _findChannelById(list, urlChannelId);
        var listed = _listedChannels(list);
        return _findChannelById(listed, window.__chatPendingOpenChannelId)
            || _findChannelById(list, urlChannelId)
            || _findChannelById(listed, _getLastActiveChannelId())
            || listed[0]
            || null;
    }

    function _getInitialDialogEmptyState(channels) {
        var urlChannelId = _getUrlChannelId();
        if (urlChannelId && !_urlFollowsChat) {
            return {
                title: 'Діалог не знайдено',
                hint: 'Розмову видалено або у вас немає до неї доступу. Виберіть іншу у списку.'
            };
        }
        if (!channels || channels.length === 0) {
            return {
                title: 'Немає доступних діалогів',
                hint: 'Після входу чат відкрився, але жоден діалог поки не доступний.'
            };
        }
        return {
            title: 'Діалог не знайдено',
            hint: 'Не вдалося відкрити очікуваний діалог. Оновіть список або виберіть канал зліва.'
        };
    }

    function _setChatComposerEnabled(enabled) {
        var input = document.getElementById('chatInput');
        var sendBtn = document.getElementById('chatSendBtn');
        if (input) input.disabled = !enabled || Boolean(_chatActionError);
        if (sendBtn) sendBtn.disabled = !enabled || Boolean(_chatActionError);
    }

    function _showDialogLoadingState(title, hint) {
        var state = document.getElementById('chatDialogState');
        var list = document.getElementById('chatMessages');
        if (state) {
            state.className = 'chat-dialog-state visible loading';
            state.innerHTML =
                '<div class="chat-dialog-state-card">' +
                    '<div class="chat-dialog-spinner" aria-hidden="true"></div>' +
                    '<div class="chat-dialog-title">' + _esc(title || 'Відкриваю діалог…') + '</div>' +
                    '<div class="chat-dialog-hint">' + _esc(hint || 'Підтягуємо канали та історію повідомлень') + '</div>' +
                '</div>';
        }
        if (list) {
            list.innerHTML = '';
            list.classList.remove('switching', 'active');
        }
        _setChatComposerEnabled(false);
    }

    function _renderDialogEmptyState(opts) {
        var state = document.getElementById('chatDialogState');
        var list = document.getElementById('chatMessages');
        var title = opts && opts.title ? opts.title : 'Діалог не знайдено';
        var hint = opts && opts.hint ? opts.hint : 'Спробуйте оновити список каналів або відкрити інший діалог.';
        if (list) {
            list.innerHTML = '';
            list.classList.remove('switching', 'active');
        }
        if (state) {
            state.className = 'chat-dialog-state visible empty';
            state.innerHTML = _renderStateCard({
                tone: opts && opts.tone ? opts.tone : 'neutral',
                kicker: opts && opts.kicker ? opts.kicker : '',
                title: title,
                text: hint,
                primary: opts && opts.primary ? opts.primary : { label: 'Оновити', action: 'refresh-channels' },
                secondary: opts && opts.secondary ? opts.secondary : { label: 'Новий канал', action: 'new-channel' }
            });
        }
        var headerName = document.getElementById('chatHeaderName');
        var headerDesc = document.getElementById('chatHeaderDesc');
        if (headerName) headerName.textContent = title;
        if (headerDesc) {
            headerDesc.classList.remove('is-typing');
            headerDesc.textContent = hint;
        }
        _headerRequest++;
        var emptyHeader = document.querySelector('.chat-header');
        if (emptyHeader) emptyHeader.removeAttribute('data-chat-kind');
        if (_currentChannel) _leaveChannelUnlessListed(_currentChannel.id);
        _resetChatMenus();
        _currentChannel = null;
        _pendingPushLookup = null;
        _setChatComposerEnabled(false);
    }

    // The archived channel leaves the screen, and no other conversation opens by itself:
    // it would be marked read, and the next words would go to the wrong people.
    function _showChatList(channel) {
        _supersedePush();
        var name = (channel && channel.name) || '';
        var focused = document.activeElement;
        if (focused && focused.id === 'chatInput') focused.blur(); // before the composer is disabled
        _composerSaveCurrent();
        _closeAllChatPanels();
        _closeThreadPanel();
        _closeSearchBar(false);
        _resetNewMessagesPill();
        _pendingReadSeq = 0;
        _openingToken = null;
        _channels = _channels.filter(function (c) { return Number(c.id) !== Number(channel && channel.id); });
        _renderDialogEmptyState({
            title: 'Виберіть чат',
            hint: 'Канал «' + name + '» тепер в архіві. Його можна відкрити й відновити в «Архіві».',
            primary: { label: 'Відкрити архів', action: 'open-archive' }
        });
        _syncPinnedMessageState([]);
        _renderPinnedSummary([]);
        _composerRestore();
        _voicePaint();
        _chatListShown = true;
        _syncChatUrl();
        _rememberPendingDialogOpen(null);
        try {
            if (_getLastActiveChannelId() === Number(channel && channel.id)) localStorage.removeItem(CHAT_LAST_ACTIVE_CHANNEL_KEY);
        } catch (e) { /* ignore storage errors */ }
        _renderChannels();
        if (_isPhoneLayout()) {
            if (_sidebar) _sidebar.classList.add('open');
            if (_overlay) _overlay.classList.add('visible');
        }
        // A list asked for before the archiving may still hold the channel: ask once more after it.
        return Promise.resolve(_channelListRefresh).then(_refreshChannelList);
    }

    function _hideDialogTransientStates() {
        var state = document.getElementById('chatDialogState');
        if (state) {
            state.className = 'chat-dialog-state hidden';
            state.innerHTML = '';
        }
    }

    // Channel creation is a management right (chat.channels.manage); the server enforces it, this only hides the entry points.
    function _canCreateChannels() {
        return typeof canAccess === 'function' && canAccess('chat.channels.manage') === true;
    }

    function _applyChannelCreateVisibility() {
        var allowed = _canCreateChannels();
        var btn = document.getElementById('chatNewChannel');
        if (btn) btn.style.display = allowed ? '' : 'none';
        document.querySelectorAll('[data-chat-action="new-channel"]').forEach(function (el) { el.style.display = allowed ? '' : 'none'; });
    }

    function _renderStateCard(opts) {
        opts = opts || {};
        var tone = opts.tone || 'neutral';
        var actions = '';
        if (opts.primary) {
            var retryAttr = opts.primary.action === 'refresh-channels' ? ' data-chat-dialog-retry' : '';
            actions += '<button type="button" class="chat-primary-btn" data-chat-action="' + _esc(opts.primary.action || '') + '"' + retryAttr + '>' + _esc(opts.primary.label || '') + '</button>';
        }
        if (opts.secondary && !(opts.secondary.action === 'new-channel' && !_canCreateChannels())) {
            actions += '<button type="button" class="chat-secondary-btn" data-chat-action="' + _esc(opts.secondary.action || '') + '">' + _esc(opts.secondary.label || '') + '</button>';
        }
        return '<div class="chat-state-card chat-state-card--' + _esc(tone) + '">' +
            (opts.kicker ? '<div class="chat-state-card-kicker">' + _esc(opts.kicker) + '</div>' : '') +
            '<div class="chat-state-card-title">' + _esc(opts.title || 'Стан не визначено') + '</div>' +
            '<div class="chat-state-card-text">' + _esc(opts.text || '') + '</div>' +
            (actions ? '<div class="chat-state-card-actions">' + actions + '</div>' : '') +
        '</div>';
    }

    // Old /chat?panel=accounts|channels|health links: channel setup lives on /omni.
    function _redirectLegacyOmniPanelLink() {
        var panel = '';
        var channel = '';
        try {
            var params = new URLSearchParams(window.location.search || '');
            panel = String(params.get('panel') || '').toLowerCase();
            channel = String(params.get('channel') || '').toLowerCase().trim();
        } catch {
            return false;
        }
        if (panel !== 'accounts' && panel !== 'channels' && panel !== 'health') return false;
        if (typeof canOpenWorkspacePage === 'function' && !canOpenWorkspacePage('/omni')) return false;
        var target = new URL('/omni', window.location.origin);
        target.searchParams.set('panel', panel === 'health' ? 'health' : 'accounts');
        if (channel) target.searchParams.set('channel', channel);
        window.location.replace(target.href);
        return true;
    }

    // Trial of ready tabs over the list: every chat is in exactly one of the three.
    function _chatTab(channel) {
        if (!channel) return '';
        if (channel.isDm || _isAssistantDialogChannel(channel)) return 'personal';
        return channel.type === 'booking' || channel.linkedEntityType === 'booking' ? 'events' : 'channels';
    }

    function _applyInboxFilters() {
        var q = '';
        var search = document.getElementById('chatSearchInput');
        if (search) q = search.value.toLowerCase().trim();
        var activeFilter = _inboxFilter || 'all';
        var visibleCount = 0;
        document.querySelectorAll('.chat-channel-item').forEach(function (el) {
            var text = el.textContent.toLowerCase();
            var hasUnread = el.classList.contains('has-unread');
            var id = el._ch && String(el._ch.id);
            var isOpen = Boolean(id && _currentChannel && String(_currentChannel.id) === id);
            if (activeFilter === 'unread' && isOpen && hasUnread) _unreadTabKeeps.add(id);
            var matchesFilter = activeFilter === 'all' || (activeFilter === 'unread' && (hasUnread || _unreadTabKeeps.has(id))) || _chatTab(el._ch) === activeFilter;
            var visible = (!q || text.includes(q)) && matchesFilter;
            el.style.display = visible ? '' : 'none';
            if (visible) visibleCount++;
        });
        document.querySelectorAll('.chat-section-label').forEach(function (label) {
            var node = label.nextElementSibling;
            var hasVisible = false;
            while (node && !node.classList.contains('chat-section-label')) {
                if (node.classList.contains('chat-channel-item') && node.style.display !== 'none') {
                    hasVisible = true;
                    break;
                }
                node = node.nextElementSibling;
            }
            label.style.display = hasVisible ? '' : 'none';
        });
        var list = document.getElementById('chatChannelsList');
        if (!list) return;
        var empty = document.getElementById('chatChannelsFilterEmpty');
        if (!empty) {
            empty = document.createElement('div');
            empty.id = 'chatChannelsFilterEmpty';
            empty.className = 'chat-list-empty';
            empty.textContent = 'За цим фільтром немає розмов.';
            list.appendChild(empty);
        }
        empty.style.display = _channels.length && visibleCount === 0 ? 'block' : 'none';
    }

    function _handleChatAction(action) {
        if (!action) return;
        if (action === 'new-dm') {
            var dmBtn = document.getElementById('chatNewDm');
            if (dmBtn) dmBtn.click();
            return;
        }
        if (action === 'new-channel') {
            if (!_canCreateChannels()) return;
            var channelBtn = document.getElementById('chatNewChannel');
            if (channelBtn) channelBtn.click();
            return;
        }
        if (action === 'open-archive') {
            var archiveOpenBtn = document.getElementById('chatArchiveBtn');
            if (archiveOpenBtn) archiveOpenBtn.click();
            return;
        }
        if (action === 'refresh-channels') return _loadChannels();
    }

    // An upright phone, or a phone on its side: the same sizes as the phone blocks of css/chat.css.
    var PHONE_ON_SIDE = '(min-width: 769px) and (max-width: 1100px) and (max-height: 500px)';

    function _isPhoneLayout() {
        return !!window.matchMedia && (window.matchMedia('(max-width: 768px)').matches || window.matchMedia(PHONE_ON_SIDE).matches);
    }

    function _isTouchScreen() {
        return !!window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    }

    // The CRM menu (js/components/sidebar.js) reads this class and becomes a drawer.
    function _syncPhoneLayout() {
        if (!window.matchMedia) return;
        var onSide = window.matchMedia(PHONE_ON_SIDE);
        var apply = function () {
            document.body.classList.toggle('chat-phone-layout', onSide.matches);
            // The menu checks whether it is a drawer on resize, which comes before this class changes.
            window.dispatchEvent(new Event('resize'));
        };
        onSide.addEventListener?.('change', apply);
        apply();
    }
    _syncPhoneLayout();

    // The shared CRM header changes height (it wraps on phones), so the chat
    // layout reads its real offset instead of assuming a fixed header height.
    function _syncChatViewportOffset() {
        var layout = document.querySelector('.chat-layout');
        if (!layout) return;
        var top = Math.max(0, Math.round(layout.getBoundingClientRect().top + (window.scrollY || 0)));
        document.documentElement.style.setProperty('--chat-header-height', top + 'px');
    }

    // The keyboard or a notice makes the message list shorter: whoever was reading the end keeps seeing
    // the end, whoever was a few lines above it keeps the same lines.
    function _keepLatestMessageInView() {
        var list = document.getElementById('chatMessages');
        if (!list || typeof ResizeObserver !== 'function') return;
        var height = list.clientHeight;
        new ResizeObserver(function () {
            var wasAtEnd = list.scrollHeight - list.scrollTop - height < NEAR_BOTTOM_PX;
            if (_heldJump) { height = list.clientHeight; _showHeldJump(); return; }
            if (list.clientHeight < height && wasAtEnd) list.scrollTop = _stayAtEnd ? list.scrollHeight : list.scrollTop + height - list.clientHeight;
            height = list.clientHeight;
        }).observe(list);
    }

    function _watchChatViewportOffset() {
        _syncChatViewportOffset();
        window.ViewportFrame?.onChange(_syncChatViewportOffset);
        _keepLatestMessageInView();
        var header = document.querySelector('.header');
        if (header && typeof ResizeObserver === 'function') {
            new ResizeObserver(_syncChatViewportOffset).observe(header);
        }
        // The «no connection» line (js/ws.js) comes and goes above the chat and moves it down.
        var layout = document.querySelector('.chat-layout');
        if (layout && typeof MutationObserver === 'function') {
            new MutationObserver(_syncChatViewportOffset).observe(layout.parentNode, { childList: true });
        }
    }

    function _initChatWorkspaceUI() {
        document.querySelectorAll('[data-chat-filter]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if (btn.dataset.chatFilter !== _inboxFilter) _unreadTabKeeps.clear();
                _inboxFilter = btn.dataset.chatFilter || 'all';
                document.querySelectorAll('[data-chat-filter]').forEach(function (other) {
                    var active = other === btn;
                    other.classList.toggle('active', active);
                    other.setAttribute('aria-pressed', active ? 'true' : 'false');
                });
                _applyInboxFilters();
                btn.scrollIntoView({ block: 'nearest', inline: 'center' });
            });
        });
        document.addEventListener('click', function (event) {
            var actionEl = event.target.closest('[data-chat-action]');
            if (actionEl) {
                event.preventDefault();
                _handleChatAction(actionEl.dataset.chatAction);
            }
        });
        _initChatMoreMenu();
    }

    // «Ще» menu: opens by tap/click (no hover), moves focus into the menu, supports
    // arrows/Home/End, closes on Escape / Tab / outside click and returns focus to «Ще».
    function _initChatMoreMenu() {
        var moreBtn = document.getElementById('chatMoreBtn');
        var moreMenu = document.getElementById('chatMoreMenu');
        if (!moreBtn || !moreMenu) return;
        var actionTargets = {
            mute: 'chatMuteBtn',
            wallpaper: 'chatWallpaperBtn'
        };
        function items() {
            return Array.prototype.filter.call(moreMenu.querySelectorAll('[role="menuitem"]'), function (el) {
                return el.getClientRects().length > 0;
            });
        }
        function isOpen() { return !moreMenu.hasAttribute('hidden'); }
        function openMenu(focusIndex) {
            var summaryItem = document.getElementById('chatMoreSummary');
            if (summaryItem) summaryItem.hidden = !_canGenerateSummary();
            var editItem = document.getElementById('chatMoreEdit');
            if (editItem) editItem.hidden = !(_currentChannel && _currentChannel.canManage === true && !_currentChannel.isDm);
            moreMenu.removeAttribute('hidden');
            _keepPopupInView(moreMenu, { shrink: true });
            moreBtn.setAttribute('aria-expanded', 'true');
            var list = items();
            if (list.length) {
                var idx = focusIndex === 'last' ? list.length - 1 : 0;
                list[idx].focus();
            }
        }
        function closeMenu(returnFocus) {
            if (!isOpen()) return false;
            moreMenu.setAttribute('hidden', '');
            moreBtn.setAttribute('aria-expanded', 'false');
            if (returnFocus) moreBtn.focus();
            return true;
        }
        _closeChatMoreMenu = closeMenu;
        moreBtn.addEventListener('click', function (event) {
            event.stopPropagation();
            if (isOpen()) closeMenu(true); else openMenu();
        });
        moreBtn.addEventListener('keydown', function (event) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!isOpen()) openMenu(event.key === 'ArrowUp' ? 'last' : 0);
            }
        });
        moreMenu.addEventListener('keydown', function (event) {
            var list = items();
            var idx = list.indexOf(document.activeElement);
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeMenu(true);
            } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (list.length) list[(idx + 1) % list.length].focus();
            } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (list.length) list[(idx - 1 + list.length) % list.length].focus();
            } else if (event.key === 'Home') {
                event.preventDefault();
                if (list.length) list[0].focus();
            } else if (event.key === 'End') {
                event.preventDefault();
                if (list.length) list[list.length - 1].focus();
            } else if (event.key === 'Tab') {
                closeMenu(false);
            }
        });
        moreMenu.addEventListener('click', function (event) {
            var btn = event.target.closest('[data-chat-more-action]');
            if (!btn) return;
            var target = document.getElementById(actionTargets[btn.dataset.chatMoreAction] || '');
            closeMenu(true);
            if (btn.dataset.chatMoreAction === 'edit') {
                if (_chatPanelState.active !== 'info') _infoBtn.click();
                else {
                    window._switchInfoTab('members');
                    document.getElementById('_infoPanelName')?.focus();
                }
                return;
            }
            if (btn.dataset.chatMoreAction === 'scheduled') {
                _openScheduledList();
                return;
            }
            if (btn.dataset.chatMoreAction === 'media') {
                _openMediaPanel();
                return;
            }
            if (btn.dataset.chatMoreAction === 'saved') {
                _openSavedPanel();
                return;
            }
            if (btn.dataset.chatMoreAction === 'summary') {
                _generateChatSummary();
                return;
            }
            if (target) target.click();
        });
        document.addEventListener('click', function (event) {
            if (isOpen() && !event.target.closest('.chat-more-wrapper')) closeMenu(false);
        });
    }

    function _isAssistantReturnRequest() {
        try {
            var params = new URLSearchParams(window.location.search || '');
            return params.get('assistantReturn') === '1';
        } catch {
            return false;
        }
    }

    function _hasStoredAssistantReturnContext() {
        try {
            var stored = sessionStorage.getItem(ASSISTANT_CHAT_RETURN_URL_KEY) || '';
            if (!stored) return false;
            var url = new URL(stored, window.location.origin);
            return url.origin === window.location.origin;
        } catch {
            return false;
        }
    }

    function _clearAssistantReturnBridgeContext() {
        try {
            sessionStorage.removeItem(ASSISTANT_CHAT_RETURN_URL_KEY);
            sessionStorage.removeItem(ASSISTANT_CHAT_RETURN_LABEL_KEY);
            sessionStorage.removeItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY);
        } catch {}
    }

    function _stripAssistantReturnParam() {
        try {
            var url = new URL(window.location.href);
            if (!url.searchParams.has('assistantReturn')) return;
            url.searchParams.delete('assistantReturn');
            window.history.replaceState(null, '', `${url.pathname || '/chat'}${url.search || ''}${url.hash || ''}`);
        } catch {}
    }

    function _hasAssistantReturnBridge() {
        var fromAssistant = _isAssistantReturnRequest();
        if (!fromAssistant) {
            _clearAssistantReturnBridgeContext();
            return false;
        }
        if (!_hasStoredAssistantReturnContext()) {
            _clearAssistantReturnBridgeContext();
            _stripAssistantReturnParam();
            return false;
        }
        return true;
    }

    function _assistantReturnUrl() {
        var fallback = '/dashboard';
        try {
            var stored = sessionStorage.getItem(ASSISTANT_CHAT_RETURN_URL_KEY) || fallback;
            var url = new URL(stored, window.location.origin);
            if (url.origin !== window.location.origin) return fallback;
            return `${url.pathname || fallback}${url.search || ''}${url.hash || ''}`;
        } catch {
            return fallback;
        }
    }

    function _safeAssistantBridgePayload() {
        try {
            var raw = sessionStorage.getItem(ASSISTANT_CHAT_TRANSCRIPT_KEY);
            if (!raw) return {};
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }

    function _assistantUserScope() {
        var raw = _currentUserId || '';
        if (!raw) {
            try {
                var saved = JSON.parse(localStorage.getItem('pzp_current_user') || 'null');
                raw = saved?.id || saved?.userId || saved?.username || '';
            } catch {}
        }
        return String(raw || 'local').toLowerCase().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'local';
    }

    function _assistantSessionIdFromBridge(bridge) {
        var payload = bridge && typeof bridge === 'object' ? bridge : _safeAssistantBridgePayload();
        if (payload.sessionId) return String(payload.sessionId).slice(0, 120);
        try {
            return String(sessionStorage.getItem(ASSISTANT_CHAT_SESSION_KEY + ':' + _assistantUserScope()) || sessionStorage.getItem(ASSISTANT_CHAT_SESSION_KEY) || '').slice(0, 120);
        } catch {
            return '';
        }
    }

    function _isOldAssistantSessionMessage(msg) {
        if (!_isAssistantDialogChannel(_currentChannel) || !msg?.metadata) return false;
        var messageSession = String(msg.metadata.assistantSessionId || msg.metadata.sessionId || '').trim();
        var currentSession = _assistantSessionIdFromBridge();
        return Boolean(messageSession && currentSession && messageSession !== currentSession);
    }

    async function _ensureAssistantDialogChannelFromBridge(channels) {
        if (!_isAssistantReturnRequest()) return null;
        var synced = _findChannelById(channels, sessionStorage.getItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY) || '');
        if (synced && _isAssistantDialogChannel(synced)) return synced;
        var bridge = _safeAssistantBridgePayload();
        try {
            var data = await _api('POST', '/assistant/transcript', {
                conversationId: bridge.conversationId || 'crm-assistant-user-' + _assistantUserScope(),
                sessionId: _assistantSessionIdFromBridge(bridge),
                pageTitle: bridge.pageTitle || document.title || 'CRM Chat: Помічник',
                page: bridge.page || 'chat',
                returnUrl: bridge.returnUrl || _assistantReturnUrl(),
                messages: Array.isArray(bridge.messages) ? bridge.messages : []
            });
            if (!data?.channel?.id) return null;
            try {
                sessionStorage.setItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY, String(data.channel.id));
            } catch {}
            var existing = _findChannelById(_channels, data.channel.id);
            if (!existing) {
                _channels.unshift(data.channel);
                _renderChannels();
                existing = _findChannelById(_channels, data.channel.id);
            }
            return existing || data.channel;
        } catch (err) {
            console.warn('[Chat] Unable to ensure assistant dialog channel:', err);
            return null;
        }
    }

    function _isAssistantDialogChannel(channel) {
        if (!channel) return false;
        try {
            var synced = _toPositiveId(sessionStorage.getItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY) || '');
            if (synced && Number(channel.id) === synced) return true;
        } catch {}
        var type = String(channel.type || '').toLowerCase();
        var entityType = String(channel.linkedEntityType || '').toLowerCase();
        var slug = String(channel.slug || '').toLowerCase();
        var name = String(channel.name || '').toLowerCase();
        return type === 'assistant'
            || entityType === 'assistant_dialog'
            || slug.indexOf('assistant-dialog-') === 0
            || name === 'помічник'
            || name.indexOf('openclaw') !== -1;
    }

    function _setAssistantDialogThinking(channel, active) {
        if (!_isAssistantDialogChannel(channel)) return;
        _setTyping(channel.id, 'openclaw', active, true);
    }

    function _syncAssistantTranscriptStorageFromChat(channel, userText, assistantText, bridge) {
        if (!_isAssistantDialogChannel(channel)) return;
        var payload = bridge && typeof bridge === 'object' ? { ...bridge } : {};
        var now = new Date().toISOString();
        payload.conversationId = String(payload.conversationId || 'assistant-chat-' + (_currentUserId || channel.id));
        payload.sessionId = payload.sessionId || _assistantSessionIdFromBridge(payload);
        payload.pageTitle = payload.pageTitle || 'CRM Chat: Помічник';
        payload.page = payload.page || 'chat';
        payload.returnUrl = payload.returnUrl || '/chat?assistantReturn=1&channelId=' + encodeURIComponent(channel.id);
        payload.messages = Array.isArray(payload.messages) ? payload.messages.slice(-78) : [];
        payload.messages.push({
            id: 'chat-user-' + Date.now(),
            role: 'user',
            text: String(userText || '').trim(),
            at: now,
            sessionId: payload.sessionId
        });
        payload.messages.push({
            id: 'chat-assistant-' + Date.now(),
            role: 'assistant',
            text: String(assistantText || '').trim(),
            at: now,
            sessionId: payload.sessionId
        });
        payload.messages = payload.messages.filter(function (item) { return item && String(item.text || '').trim(); }).slice(-80);
        try {
            sessionStorage.setItem(ASSISTANT_CHAT_TRANSCRIPT_KEY, JSON.stringify(payload));
            sessionStorage.setItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY, String(channel.id));
        } catch {}
    }

    async function _continueAssistantDialogFromChat(userText, clientMessageId, channel) {
        if (!_isAssistantDialogChannel(channel)) return;
        var bridge = _safeAssistantBridgePayload();
        _setAssistantDialogThinking(channel, true);
        try {
            var data = await _api('POST', '/assistant/reply', {
                channelId: channel.id,
                content: userText,
                clientMessageId: clientMessageId || '',
                conversationId: bridge.conversationId || 'assistant-chat-' + (_currentUserId || channel.id),
                sessionId: _assistantSessionIdFromBridge(bridge),
                pageTitle: bridge.pageTitle || document.title || 'CRM Chat: Помічник',
                page: bridge.page || 'chat',
                returnUrl: bridge.returnUrl || _assistantReturnUrl()
            });
            var assistantText = data?.reply?.summary || data?.reply?.text || data?.message?.content || '';
            if (_currentChannel && Number(_currentChannel.id) === Number(channel.id) && data?.message) {
                _appendMessage(data.message);
            }
            if (assistantText) _syncAssistantTranscriptStorageFromChat(channel, userText, assistantText, bridge);
        } catch (err) {
            console.error('[Chat] Assistant dialog reply failed:', err);
            if (_currentChannel && Number(_currentChannel.id) === Number(channel.id)) {
                _appendSystemMessage('Помічник не зміг відповісти в цьому чаті. Спробуй ще раз або повернись у вікно Помічника.');
            }
        } finally {
            _setAssistantDialogThinking(channel, false);
        }
    }

    function _queueAssistantDialogReply(userText, clientMessageId, channel) {
        if (!_isAssistantDialogChannel(channel)) return;
        _assistantReplyQueue = _assistantReplyQueue
            .catch(function () {})
            .then(function () {
                return _continueAssistantDialogFromChat(userText, clientMessageId, channel);
            });
    }

    function _initAssistantReturnBridge() {
        if (!_hasAssistantReturnBridge() || document.getElementById('chatAssistantReturnBridge')) return;
        var topbar = document.querySelector('.chat-topbar');
        if (!topbar) return;
        document.querySelector('.chat-layout')?.classList.add('has-assistant-return-bridge');
        var label = 'CRM';
        try {
            label = sessionStorage.getItem(ASSISTANT_CHAT_RETURN_LABEL_KEY) || label;
        } catch {}
        var syncedChannelId = null;
        try {
            syncedChannelId = _toPositiveId(sessionStorage.getItem(ASSISTANT_CHAT_SYNC_CHANNEL_KEY) || '');
        } catch {}
        var bridge = document.createElement('section');
        bridge.id = 'chatAssistantReturnBridge';
        bridge.className = 'chat-assistant-return-bridge';
        bridge.innerHTML = `
            <div class="chat-assistant-return-copy">
                <span>Відкрито з Помічника</span>
                <strong>${syncedChannelId ? 'Діалог Помічника синхронізовано' : 'Мої чати'}</strong>
                <small>${syncedChannelId ? 'Поточна розмова вже в чаті. ' : ''}Повернення: ${_esc(label)}</small>
            </div>
            <button type="button" id="chatAssistantReturnBtn">Назад до Помічника</button>
        `;
        topbar.insertAdjacentElement('afterend', bridge);
        document.getElementById('chatAssistantReturnBtn')?.addEventListener('click', function () {
            try {
                sessionStorage.setItem(ASSISTANT_CHAT_REOPEN_KEY, '1');
            } catch {}
            window.location.href = _assistantReturnUrl();
        });
    }

    // Like _api, but a request that never answers becomes an ordinary network failure. Only for
    // writes that are safe to repeat: they carry a clientMessageId or set the same value again.
    function _apiTimed(method, path, body) {
        var timer = null;
        var timeout = new Promise(function (resolve, reject) {
            timer = setTimeout(function () { reject(new Error('Сервер не відповідає')); }, SEND_TIMEOUT_MS);
        });
        return Promise.race([_api(method, path, body), timeout]).finally(function () { clearTimeout(timer); });
    }

    // The chat was opened without a network: it opens by itself once the session can be verified,
    // so unsent messages go without a tap on «Повторити».
    function _reopenWhenSessionAnswers(reopen) {
        var delay = 5000;
        var timer = null;
        var checking = false;
        function plan() {
            clearTimeout(timer);
            timer = setTimeout(check, delay);
            delay = Math.min(delay * 2, 60000);
        }
        async function check() {
            if (checking) return;
            if (navigator.onLine === false) return; // the 'online' event continues from here
            checking = true;
            var verified = null;
            try { verified = await apiVerifyToken(); } catch (_) { verified = null; }
            checking = false;
            if (verified) reopen();
            else plan();
        }
        window.addEventListener('online', function () { delay = 5000; check(); });
        plan();
    }

    async function _checkAuthAndInit() {
        _chatBootStep('auth:start');
        _preloadSounds();

        _applyChatThemeFromStorage();

        // apiVerifyToken owns refresh-only session recovery before chat connects.
        var verified = await apiVerifyToken();
        if (!verified) {
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload() })) {
                _reopenWhenSessionAnswers(function () { window.location.reload(); });
                return;
            }
            if (window.CrmChatApp?.active) {
                try {
                    const id = new URLSearchParams(location.search).get('channelId');
                    sessionStorage.setItem('crm:resume-chat', /^[1-9]\d*$/.test(id) ? id : 'inbox');
                } catch {}
            }
            if (window.ChatSideFrame) window.ChatSideFrame.signedOut();
            else window.location.href = '/';
            return;
        }
        _currentUserId = String(verified.id || verified.userId);
        _initOutbox(_currentUserId);
        _currentUsername = verified.username;
        window._chatUserRole = verified.role || '';
        _isAdmin = ['admin', 'creator', 'director'].includes(String(verified.role || '').toLowerCase());
        if (typeof AppState !== 'undefined') AppState.currentUser = verified;
        var userEl = document.getElementById('currentUser');
        if (userEl) userEl.textContent = verified.name || verified.username || '';
        _chatBootStep('auth:verified', { role: verified.role || '' });

        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
        _chatBootStep('shell:ready');
        _watchChatViewportOffset();
        _chatBoundScope = _chatScopeKey();
        _chatScopeReady = true;
        if (getPermissionLifecycle().status !== 'ready') await hydrateActionPermissions(verified);
        if (!_chatScopeReady || _chatBoundScope !== _chatScopeKey()) return;
        _applyChannelCreateVisibility();
        if (_redirectLegacyOmniPanelLink()) return;
        _initAssistantReturnBridge();
        await _registerPushReceiver(verified);
        if (!_chatScopeReady || _chatBoundScope !== _chatScopeKey()) return;

        // Connect WebSocket
        if (typeof ParkWS !== 'undefined') ParkWS.connect();
        _pollUntilLive();
        _chatBootStep('ws:start');

        // Load channels and messages
        var chatLoaded = _init().then(function () { _renderMyStatus(); _renderHeaderStatus(_currentChannel); }).catch(_handleChatInitError);
        // Saved messages from an earlier visit go once the chat can send again.
        Promise.all([chatLoaded, _loadChatFeatures()]).then(function () {
            if (!_chatActionError) _drainOutbox();
            _scheduleHistorySave();
            _openSharedToChat();
        });
    }

    // Photos, a file or text from the phone's «Поділитися» (js/chat-share-target.js) go through the same outbox.
    function _openSharedToChat() {
        if (typeof ChatShareTarget === 'undefined') return;
        ChatShareTarget.open({
            userId: _currentUserId,
            loadChannels: async function () { return _listedChannels(await _api('GET', '/channels')); },
            channelTime: _channelSortTime,
            tooBig: _uploadTooBigMessage,
            queue: _queueOutboxEntry,
            queueIsSaved: function () { return Boolean(_outbox) && _outboxStore() === _outbox && _outbox.backendKind() === 'indexeddb'; },
            isQueued: function (clientMessageId) { return Boolean(_outboxStore().get(clientMessageId)); },
            deliver: function (channel) {
                return _selectChannel(_findChannel(channel.id) || channel).catch(function (err) {
                    console.error('[Chat] Shared chat open error:', err);
                }).then(_drainOutbox);
            }
        });
    }

    if (typeof bindLogoutButton === 'function') bindLogoutButton();

    // Sidebar toggle (mobile)
    var _toggleBtn = document.getElementById('chatToggleSidebar');
    var _listBack = document.getElementById('chatListBack');
    var _sidebar = document.getElementById('chatSidebar');
    var _overlay = document.getElementById('chatSidebarOverlay');
    if (_toggleBtn) {
        _toggleBtn.addEventListener('click', function () {
            _sidebar.classList.toggle('open');
            _overlay.classList.toggle('visible');
            if (_sidebar.classList.contains('open') && _listBack) _listBack.focus({ preventScroll: true });
        });
    }
    function _closeConversationList() {
        if (_sidebar) _sidebar.classList.remove('open');
        if (_overlay) _overlay.classList.remove('visible');
        _focusOpener(_toggleBtn);
    }
    if (_listBack) _listBack.addEventListener('click', _closeConversationList);
    if (_overlay) _overlay.addEventListener('click', _closeConversationList);

    // Channel search
    var _searchInput = document.getElementById('chatSearchInput');
    if (_searchInput) {
        _searchInput.addEventListener('input', function () {
            _applyInboxFilters();
        });
    }

    var _closeChatMoreMenu = function () { return false; };
    _initChatWorkspaceUI();

    // Input handlers
    var _input = document.getElementById('chatInput');
    var _sendBtn = document.getElementById('chatSendBtn');

    if (_input) {
        _input.addEventListener('input', function () {
            _autoGrow(this);
            if (this.value.trim() && _currentChannel && typeof ParkWS !== 'undefined') {
                ParkWS.sendChatTyping(_currentChannel.id);
            }
            _handleMentionInput(this);
            _handleSlashCommand(this);
            _composerSaveSoon();
        });

        _input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                // With the @ list open, Enter picks the highlighted person, it does not send.
                var enterPopup = document.getElementById('chatMentionPopup');
                if (enterPopup && enterPopup.classList.contains('visible')) _selectMention();
                else if (_slashOpen()) _pickSlash();
                else _sendMessage();
            }
            // At the end of the text Delete has nothing to erase, so there it offers to delete the highlighted template.
            if (e.key === 'Delete' && _slashOpen() && e.target.selectionStart === e.target.value.length) {
                var slashDelete = _slashPopup.querySelector('.chat-slash-item.active .chat-slash-delete');
                if (slashDelete) { e.preventDefault(); slashDelete.click(); }
            }
            if (e.key === 'Escape') {
                // One step per press: close the @ list, then edit mode, then the reply.
                // Typed text is never erased. A press that closed something stops here;
                // otherwise it bubbles to the page handler that closes panels.
                var escPopup = document.getElementById('chatMentionPopup');
                var escHandled = true;
                if (escPopup && escPopup.classList.contains('visible')) _closeMentionPopup();
                else if (_slashOpen()) _closeSlashPopup();
                else if (_editingMsg) _cancelEdit();
                else if (_replyTo) _cancelReply();
                else escHandled = false;
                if (escHandled) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }
            if (e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing && _editLastMessage()) {
                e.preventDefault();
                return;
            }
            if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
                var popup = document.getElementById('chatMentionPopup');
                if (popup && popup.classList.contains('visible')) {
                    e.preventDefault();
                    _navigateMention(e.key === 'ArrowDown' ? 1 : -1);
                } else if (_slashOpen()) {
                    e.preventDefault();
                    _moveSlash(e.key === 'ArrowDown' ? 1 : -1);
                }
            }
            if (e.key === 'Tab') {
                var popup2 = document.getElementById('chatMentionPopup');
                if (popup2 && popup2.classList.contains('visible')) {
                    e.preventDefault();
                    _selectMention();
                } else if (_slashOpen()) {
                    e.preventDefault();
                    _pickSlash();
                }
            }
        });
    }

    // Holding «Надіслати» (a right click on a computer) offers how to send.
    function _openSendMenu() {
        var inputArea = document.querySelector('.chat-input-area');
        if (_sendBtn.disabled || !inputArea || !_currentChannel || _editingMsg || _selfDestructMode) return false;
        var popup = document.createElement('div');
        popup.className = 'chat-schedule-popup chat-send-menu';
        popup.setAttribute('aria-label', 'Як надіслати');
        var add = function (label, note, onPick) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chat-schedule-option';
            btn.innerHTML = label + '<span class="chat-schedule-time">' + note + '</span>';
            btn.addEventListener('click', function () { _closeSchedulePopup(true); onPick(); });
            popup.appendChild(btn);
        };
        if (!_composerUrgentMention()) add('Без звуку', 'телефон не дзвенить', function () { _sendMessage({ silent: true }); });
        // A file cannot wait: only a text can be sent later.
        if (!_pendingFile && _currentChannel.sendCapable === undefined) add('Пізніше', 'вибрати час', _showScheduleDialog);
        if (!popup.children.length) return false;
        _openSchedulePopup(popup, inputArea, document.getElementById('chatInput'));
        return true;
    }

    if (_sendBtn) {
        var _holdTimer = null;
        var _heldSend = false;
        var _holdFrom = null;
        _sendBtn.addEventListener('touchstart', function (e) {
            _heldSend = false;
            _holdFrom = e.touches[0];
            clearTimeout(_holdTimer);
            _holdTimer = setTimeout(function () { _heldSend = _openSendMenu(); }, 500);
        }, { passive: true });
        _sendBtn.addEventListener('touchmove', function (e) {
            var at = e.touches[0];
            if (_heldSend || !_holdFrom || Math.hypot(at.clientX - _holdFrom.clientX, at.clientY - _holdFrom.clientY) <= 10) return;
            clearTimeout(_holdTimer);
            _heldSend = true; // the finger slid away: neither the menu nor an ordinary message
        }, { passive: true });
        ['touchend', 'touchcancel'].forEach(function (name) {
            _sendBtn.addEventListener(name, function (e) {
                clearTimeout(_holdTimer);
                if (_heldSend && name === 'touchend') e.preventDefault(); // held or slid: lifting the finger sends nothing
            });
        });
        _sendBtn.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            clearTimeout(_holdTimer);
            if (!_heldSend) _heldSend = _openSendMenu() && e.pointerType === 'touch';
        });
        _sendBtn.addEventListener('click', _sendMessage);
    }

    // File upload
    var _fileBtn = document.getElementById('chatFileBtn');
    var _fileInput = document.getElementById('chatFileInput');
    var _filePreview = document.getElementById('chatFilePreview');
    var _filePreviewContent = document.getElementById('chatFilePreviewContent');
    var _filePreviewClose = document.getElementById('chatFilePreviewClose');
    var _pendingFile = null;
    var _missingFile = '';      // name of an attachment lost with the page: it has to be added again
    var _filePreviewToken = 0;  // a slow read paints only the preview it was started for
    var _queueingFiles = [];    // files on their way into the outbox

    if (_fileBtn && _fileInput) {
        _fileBtn.addEventListener('click', function () { _fileInput.click(); });
        var _fileMenuBtn = document.getElementById('chatFileMenuBtn');
        if (_fileMenuBtn) _fileMenuBtn.addEventListener('click', function () { _fileInput.click(); });
        _fileInput.addEventListener('change', function () {
            if (!_fileInput.files || !_fileInput.files[0]) return;
            // A copy: the list of the field empties together with it.
            var picked = Array.from(_fileInput.files);
            _fileInput.value = '';
            _composerAttach(picked);
        });
    }

    // Picked, dropped or pasted: one way into the composer, with the same size limit.
    // Several photos make an album, and photos join the photos that are already there.
    async function _composerAttach(files) {
        var picked = ChatAlbum.pick(_pendingFile, files, _uploadTooBigMessage);
        if (picked.notes.length) showNotification(picked.notes.join(' '), 'error');
        if (picked.pending === _pendingFile) return false;
        // An additional photo keeps the first selection. A different kind would replace it.
        var first = ChatAlbum.filesOf(_pendingFile)[0];
        if (ChatAlbum.isPhoto(first) && ChatAlbum.filesOf(picked.pending)[0] !== first) {
            var channel = _currentChannel;
            var previewToken = _filePreviewToken;
            var replace = await confirmModal('Замінити вибрані фото іншим файлом?', {
                okText: 'Замінити', cancelText: 'Залишити фото', safeDefault: true, initialFocus: '.confirm-cancel'
            });
            if (!replace || _currentChannel !== channel || _filePreviewToken !== previewToken) return false;
        }
        _composerShowFile(picked.pending);
        _composerSaveSoon();
        return true;
    }

    // Ctrl+V with a screenshot or a copied file. Copied text stays text, even when the
    // program that copied it (Word, Excel) adds a picture of it.
    function _pastedFiles(data) {
        if (!data || Array.prototype.indexOf.call(data.types || [], 'text/plain') !== -1) return [];
        if (data.files && data.files.length > 1) return Array.from(data.files);
        var file = _pastedFile(data);
        return file ? [file] : [];
    }

    function _pastedFile(data) {
        var file = data.files && data.files[0];
        if (!file) {
            var item = Array.prototype.find.call(data.items || [], function (one) { return one.kind === 'file'; });
            file = item ? item.getAsFile() : null;
        }
        if (!file) return null;
        // Every browser calls a screenshot "image.png": name it by its time instead.
        if (!/^image\//.test(file.type || '') || !/^(image\.\w+)?$/i.test(file.name || '')) return file;
        var now = new Date();
        var two = function (n) { return String(n).padStart(2, '0'); };
        var ext = file.type.slice(6).replace(/\W.*$/, '').replace('jpeg', 'jpg') || 'png';
        var stamp = now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate()) +
            ' ' + two(now.getHours()) + '-' + two(now.getMinutes()) + '-' + two(now.getSeconds());
        return new File([file], 'Знімок екрана ' + stamp + '.' + ext, { type: file.type });
    }

    document.addEventListener('paste', async function (e) {
        var input = document.getElementById('chatInput');
        var target = e.target;
        // Another field (search, a dialog, a thread) keeps its own paste.
        if (target !== input && target && target.closest && target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
        if (!_currentChannel || !input || input.disabled || input.offsetParent === null) return;
        var files = _pastedFiles(e.clipboardData);
        if (!files.length) return;
        e.preventDefault();
        if (await _composerAttach(files)) input.focus();
    });
    if (_filePreviewClose) {
        _filePreviewClose.addEventListener('click', function () {
            _composerShowFile(null);
            _composerSaveSoon();
        });
    }

    var FILE_PREVIEW_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>';

    function _hideFilePreview() {
        _filePreviewToken++;
        _releaseAlbumStrip();
        _missingFile = '';
        if (_filePreview) _filePreview.style.display = 'none';
        if (_filePreviewContent) _filePreviewContent.replaceChildren();
        if (_fileInput) _fileInput.value = '';
    }

    var _releaseAlbumStrip = function () {};

    function _showAlbumPreview(album) {
        _filePreviewToken++;
        _missingFile = '';
        _releaseAlbumStrip();
        if (!_filePreview || !_filePreviewContent) return;
        _releaseAlbumStrip = ChatAlbum.drawStrip(_filePreviewContent, album.album, {
            onAdd: function () { if (_fileInput) _fileInput.click(); },
            onRemove: function (index) {
                if (_pendingFile !== album) return;
                _composerShowFile(ChatAlbum.pack(album.album.filter(function (_, at) { return at !== index; })));
                _composerSaveSoon();
                var next = _filePreviewContent.querySelector('button');
                if (next) next.focus();
            }
        });
        _filePreview.style.display = 'flex';
    }

    // Icon, name cut at the end (a tap opens it in full), and a second line the caller fills.
    function _drawFilePreview(name) {
        _filePreviewContent.innerHTML = '<span class="chat-file-preview-icon">' + FILE_PREVIEW_ICON + '</span>' +
            '<span class="chat-file-preview-text">' +
            '<button type="button" class="chat-file-preview-name" aria-expanded="false"></button>' +
            '<span class="chat-file-preview-meta"></span></span>';
        var nameBtn = _filePreviewContent.querySelector('.chat-file-preview-name');
        nameBtn.textContent = name;
        nameBtn.title = name;
        nameBtn.addEventListener('click', function () {
            nameBtn.setAttribute('aria-expanded', nameBtn.getAttribute('aria-expanded') === 'true' ? 'false' : 'true');
        });
        _filePreview.style.display = 'flex';
        return _filePreviewContent.querySelector('.chat-file-preview-meta');
    }

    function _showFilePreview(file) {
        if (file.album) { _showAlbumPreview(file); return; }
        var token = ++_filePreviewToken;
        _missingFile = '';
        _releaseAlbumStrip();
        if (!_filePreview || !_filePreviewContent) return;
        var name = file.name || 'Файл';
        _drawFilePreview(name).textContent = _fileTypeLabel(name, file.type) + ' · ' + _formatFileSize(file.size);
        if (!/^image\//.test(file.type || '')) return;
        var reader = new FileReader();
        reader.onload = function (e) {
            // Cancelled, replaced or another chat meanwhile: this picture belongs to nobody now.
            if (token !== _filePreviewToken || _pendingFile !== file) return;
            var thumb = document.createElement('img');
            thumb.className = 'chat-file-preview-thumb';
            thumb.alt = '';
            thumb.src = e.target.result;
            _filePreviewContent.querySelector('.chat-file-preview-icon').replaceWith(thumb);
        };
        reader.readAsDataURL(file);
    }

    // The page was reloaded with an unsent attachment: the name is known, the bytes are gone.
    function _showMissingFile(name) {
        _filePreviewToken++;
        _missingFile = name;
        if (!_filePreview || !_filePreviewContent) return;
        var again = document.createElement('button');
        again.type = 'button';
        again.className = 'chat-file-preview-again';
        again.textContent = 'Додай файл повторно';
        again.addEventListener('click', function () { if (_fileInput) _fileInput.click(); });
        _drawFilePreview(name).appendChild(again);
    }

    function _fileTypeLabel(name, type) {
        return typeof ChatUiHelpers !== 'undefined' ? ChatUiHelpers.fileTypeLabel(name, type) : 'Файл';
    }

    function _formatFileSize(bytes) {
        // "0 Б" is only for an empty file; anything else below 1 KB is "< 1 КБ".
        if (typeof ChatUiHelpers !== 'undefined') return ChatUiHelpers.formatFileSize(bytes);
        if (bytes < 1024) return bytes ? '< 1 КБ' : '0 Б';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
        return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
    }

    // Same limits as services/chatUploadStorage.js: say it before a long upload, not after.
    var CHAT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
    var CHAT_VIDEO_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
    function _isVideoFile(file) {
        return /^video\/(mp4|quicktime)$/i.test(file && file.type || '') || /\.(mp4|mov)$/i.test(file && file.name || '');
    }
    function _uploadTooBigMessage(file) {
        var isVideo = _isVideoFile(file);
        var limit = isVideo ? CHAT_VIDEO_UPLOAD_MAX_BYTES : CHAT_UPLOAD_MAX_BYTES;
        if (!file || file.size <= limit) return '';
        return (isVideo ? 'Відео завелике' : 'Файл завеликий') + ': ' + _formatFileSize(file.size) +
            '. Можна до ' + Math.round(limit / (1024 * 1024)) + ' МБ.';
    }

    // Some pickers omit the PNG type. Only infer it from the saved bytes, never the name alone.
    async function _copyChatFile(source) {
        var bytes = await _readFileBytes(source);
        var type = source.type || '';
        if (!type && /\.png$/i.test(source.name)) {
            var invalid = new Error('Не вдалося перевірити PNG. Вибери інше зображення.');
            var view = new DataView(bytes);
            if (view.byteLength < 57 || view.byteLength > CHAT_UPLOAD_MAX_BYTES ||
                view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
                view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw invalid;
            var width = view.getUint32(16);
            var height = view.getUint32(20);
            // Bound decoded memory for the inference path. Require a complete, single PNG.
            if (!width || !height || width > 16384 || height > 16384 || width * height > 16777216 ||
                view.getUint32(bytes.byteLength - 12) !== 0 || view.getUint32(bytes.byteLength - 8) !== 0x49454e44 ||
                view.getUint32(bytes.byteLength - 4) !== 0xae426082) throw invalid;
            // Browsers can render PNGs with damaged ancillary chunks. Validate their CRCs too.
            var crcTable = new Uint32Array(256);
            for (var index = 0; index < 256; index++) {
                var value = index;
                for (var bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
                crcTable[index] = value;
            }
            var hasData = false;
            for (var pos = 8; pos < bytes.byteLength;) {
                if (pos + 12 > bytes.byteLength) throw invalid;
                var end = pos + 12 + view.getUint32(pos);
                var chunk = view.getUint32(pos + 4);
                if (end > bytes.byteLength || (chunk === 0x49454e44) !== (end === bytes.byteLength)) throw invalid;
                var crc = 0xffffffff;
                for (var at = pos + 4; at < end - 4; at++) crc = (crc >>> 8) ^ crcTable[(crc ^ view.getUint8(at)) & 255];
                if ((~crc >>> 0) !== view.getUint32(end - 4)) throw invalid;
                if (chunk === 0x49444154 && end > pos + 12) hasData = true;
                pos = end;
            }
            if (!hasData) throw invalid;
            var bitmap;
            try {
                bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'none' });
                if (bitmap.width !== width || bitmap.height !== height) throw invalid;
                type = 'image/png';
            } catch (_) {
                throw invalid;
            } finally {
                if (bitmap) bitmap.close();
            }
        }
        return new File([bytes], source.name || 'file', { type: type });
    }

    function _mediaError(channelId, message) {
        if (!_currentChannel || String(channelId) !== String(_currentChannel.id) || typeof showNotification !== 'function') return;
        var notice = showNotification(message, 'error', { eventKey: 'media-' + channelId + '-' + message });
        if (notice && notice.dataset) notice.dataset.mediaChannel = String(channelId);
    }

    window.addEventListener('chat:channel-selected', function () {
        document.querySelectorAll('[data-media-channel]').forEach(function (notice) {
            if (!_currentChannel || notice.dataset.mediaChannel !== String(_currentChannel.id)) notice.remove();
        });
    });

    // Files, photos, voice notes and uploaded GIFs go through the same outbox as text:
    // the file is saved before the composer is cleared and a failed upload keeps it.
    // The chat, the file, the text and the quote are fixed here, before anything asynchronous.
    async function _uploadFile(options) {
        var opts = options || {};
        var file = opts.file || _pendingFile;
        var channel = opts.channel || _currentChannel;
        if (!file || !channel || _queueingFiles.indexOf(file) !== -1) return;
        var reply = opts.replyTo !== undefined ? opts.replyTo : _replyTo;
        var tooBig = file.album ? '' : _uploadTooBigMessage(file); // photos of an album were checked one by one
        if (tooBig) {
            _mediaError(channel.id, tooBig);
            return;
        }
        var input = document.getElementById('chatInput');
        var caption = opts.caption != null ? String(opts.caption) : (input ? input.value.trim() : '');
        var fields = {};
        if (caption) fields.caption = caption;
        if (opts.duration != null) fields.duration = String(opts.duration);
        if (opts.silent) fields.silent = '1';
        if (reply) fields.replyTo = String(reply.id);
        if (reply && reply.quote) fields.replyQuote = reply.quote;
        var clientMessageId = _newClientMessageId(opts.prefix || (file.album ? 'album' : 'file'));

        var uploadEpoch = _chatContextEpoch;
        _queueingFiles.push(file);
        try {
            // Keep the bytes, not a link to the picked file: a phone may drop that file
            // as soon as the file field is cleared.
            var kept = [];
            var sources = ChatAlbum.filesOf(file);
            for (var i = 0; i < sources.length; i++) {
                try {
                    kept.push(await _copyChatFile(sources[i]));
                    if (uploadEpoch !== _chatContextEpoch) return;
                } catch (err) {
                    if (uploadEpoch !== _chatContextEpoch) return;
                    _mediaError(channel.id, (file.album ? '«' + sources[i].name + '»: ' : '') + err.message);
                    return;
                }
            }
            await _queueOutboxEntry(Object.assign({
                channelId: channel.id,
                clientMessageId: clientMessageId,
                fileName: file.name || 'file',
                fields: fields,
                preview: Object.assign({
                    content: opts.previewText || caption || ((file.album ? '📷 ' : '📎 ') + (file.name || 'Файл'))
                }, _replyPreview(reply))
            }, file.album ? { kind: 'album', files: kept } : { kind: 'upload', file: kept[0], fileType: kept[0].type }));
        } finally {
            _queueingFiles.splice(_queueingFiles.indexOf(file), 1);
        }

        // The file is safe in the outbox now: its own chat loses exactly what was sent, nothing newer.
        _composerDropSentText(channel, opts.file ? '' : caption, reply, file);
        _sendOutboxEntry(clientMessageId);
    }

    var UPLOAD_ERROR_TEXTS = {
        'File extension and MIME type do not match': 'Тип файлу не відповідає розширенню.',
        'Unsupported file type': 'Такий тип файлу не підтримується',
        'Empty upload': 'Файл порожній. Вибери інший.',
        'Not a member of this channel': 'У цей чат ти більше не можеш писати.',
        'Unexpected end of form': 'Файл не дійшов до сервера повністю. Надішли його ще раз.'
    };

    function _uploadErrorMessage(err) {
        var status = err && err.status;
        if (status === 409 && err.code === 'chat_upload_conflict') return err.message;
        var uploadMsg = err && (UPLOAD_ERROR_TEXTS[err.message] || err.message);
        if (uploadMsg && err.photoName) uploadMsg = 'Фото «' + err.photoName + '»: ' + uploadMsg;
        return uploadMsg && [400, 403, 413, 415].includes(status) ? uploadMsg : 'Файл не завантажено. Перевірте зʼєднання і спробуйте ще раз.';
    }

    // XHR rather than fetch: only XHR reports upload progress.
    function _xhrUpload(channelId, form, onProgress, path) {
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest();
            xhr.open('POST', API_BASE + '/channels/' + encodeURIComponent(channelId) + (path || '/upload'));
            var headers = _headers(false) || {};
            Object.keys(headers).forEach(function (name) { xhr.setRequestHeader(name, headers[name]); });
            xhr.setRequestHeader('Content-Type', form.contentType);
            // Counts silence, not the total time: a big file on a slow line may take as long as it needs.
            var stallTimer = null;
            function watch() {
                clearTimeout(stallTimer);
                stallTimer = setTimeout(function () {
                    reject(new Error('Upload timeout'));
                    xhr.abort();
                }, UPLOAD_STALL_MS);
            }
            xhr.upload.onprogress = function (e) {
                watch();
                if (e.lengthComputable && typeof onProgress === 'function') onProgress(Math.round((e.loaded / e.total) * 100));
            };
            xhr.onload = function () {
                clearTimeout(stallTimer);
                var body = null;
                try { body = JSON.parse(xhr.responseText); } catch (_) { body = null; }
                if (xhr.status >= 200 && xhr.status < 300) { resolve(body); return; }
                var uploadErr = new Error((body && body.error) || ('Upload failed: ' + xhr.status));
                uploadErr.status = xhr.status;
                uploadErr.code = body && body.code;
                reject(uploadErr);
            };
            xhr.onerror = function () { clearTimeout(stallTimer); reject(new Error('Upload network error')); };
            watch();
            xhr.send(form.body);
        });
    }

    // A status of 400 means "this file will never go": it returns to the composer with the reason.
    async function _readFileBytes(file) {
        var bytes = null;
        try { bytes = await ChatOutbox.readBytes(file); } catch (_) { bytes = null; }
        if (bytes && bytes.byteLength && bytes.byteLength === file.size) return bytes;
        var unread = new Error(file && file.size === 0 ? UPLOAD_ERROR_TEXTS['Empty upload'] : 'Файл не вдалося прочитати. Додай його ще раз.');
        unread.status = 400;
        throw unread;
    }

    async function _uploadForm(entry) {
        // The key goes first so the server reads it before the file body.
        var fields = Object.assign({ clientMessageId: entry.clientMessageId }, entry.fields);
        return ChatOutbox.multipartBody(fields, {
            name: entry.fileName || 'file',
            type: entry.fileType || entry.file.type,
            bytes: await _readFileBytes(entry.file)
        });
    }

    // The photos one by one, then the message; what arrived before a break is not sent again.
    function _deliverAlbum(entry, onProgress) {
        var total = entry.files.reduce(function (sum, file) { return sum + file.size; }, 0) || 1;
        var arrived = {};
        function report(index, bytes) {
            arrived[index] = bytes;
            var done = Object.keys(arrived).reduce(function (sum, key) { return sum + arrived[key]; }, 0);
            onProgress(Math.min(100, Math.round(done / total * 100)));
        }
        return ChatAlbum.deliver({
            count: entry.files.length,
            resumed: Number(entry.attempts) > 1,
            upload: async function (index) {
                var file = entry.files[index];
                try {
                    var form = ChatOutbox.multipartBody({ clientMessageId: entry.clientMessageId, index: index }, {
                        name: file.name, type: file.type, bytes: await _readFileBytes(file)
                    });
                    await _xhrUpload(entry.channelId, form, function (pct) { report(index, file.size * pct / 100); }, '/album-photos');
                    report(index, file.size);
                } catch (err) {
                    err.photoName = file.name;
                    throw err;
                }
            },
            commit: function () {
                return _apiTimed('POST', '/channels/' + entry.channelId + '/albums', Object.assign({}, entry.fields, {
                    clientMessageId: entry.clientMessageId,
                    files: entry.files.map(function (file) { return { name: file.name }; })
                }));
            }
        });
    }

    // One file, or all photos of an album: what goes back to the composer.
    function _outboxFile(entry) {
        return entry.kind === 'album' ? ChatAlbum.pack(entry.files) : entry.file;
    }

    function _isFileEntry(entry) { return entry.kind === 'upload' || entry.kind === 'album'; }

    // An unsent album shows its photos from this device.
    function _outboxPreview(entry) {
        if (entry.kind !== 'album') return entry.preview;
        return Object.assign({}, entry.preview, { contentType: 'image', metadata: ChatAlbum.localMetadata(entry.clientMessageId, entry.files) });
    }

    function _showUploadProgress() {
        var container = document.querySelector('.chat-input-area');
        if (!container) return null;
        var wrap = document.createElement('div');
        wrap.className = 'chat-upload-progress';
        wrap.innerHTML = '<div class="chat-upload-progress-track"><div class="chat-upload-progress-bar"></div></div><span class="chat-upload-progress-text">0%</span>';
        container.insertBefore(wrap, container.firstChild);
        return {
            el: wrap,
            bar: wrap.querySelector('.chat-upload-progress-bar'),
            text: wrap.querySelector('.chat-upload-progress-text')
        };
    }

    function _hideUploadProgress(pb) {
        if (pb && pb.el) {
            pb.bar.style.width = '100%';
            setTimeout(function () { pb.el.remove(); }, 500);
        }
    }

    // Drag & drop on chat messages area
    var _chatMain = document.querySelector('.chat-main');
    if (_chatMain) {
        _chatMain.addEventListener('dragover', function (e) {
            e.preventDefault();
            _chatMain.classList.add('drag-over');
        });
        _chatMain.addEventListener('dragleave', function () {
            _chatMain.classList.remove('drag-over');
        });
        _chatMain.addEventListener('drop', function (e) {
            e.preventDefault();
            _chatMain.classList.remove('drag-over');
            if (e.dataTransfer.files && e.dataTransfer.files[0]) _composerAttach(Array.from(e.dataTransfer.files));
        });
    }

    // Emoji panel toggle
    var _emojiToggle = document.getElementById('chatEmojiToggle');
    if (_emojiToggle) {
        _emojiToggle.addEventListener('click', function () {
            _toggleEmojiPanel();
        });
    }
    var _emojiMenuBtn = document.getElementById('chatEmojiMenuBtn');
    if (_emojiMenuBtn) _emojiMenuBtn.addEventListener('click', function () { _toggleEmojiPanel(); });

    function _loadEmojiFrequent() {
        try {
            _emojiFrequent = JSON.parse(localStorage.getItem('pzp_emoji_freq') || '[]')
                .filter(function (e) { return typeof e === 'string' && e.length <= 32; }).slice(0, 30);
        } catch (e) { _emojiFrequent = []; }
    }
    function _saveEmojiFrequent(emoji) {
        _emojiFrequent = _emojiFrequent.filter(function (e) { return e !== emoji; });
        _emojiFrequent.unshift(emoji);
        if (_emojiFrequent.length > 30) _emojiFrequent = _emojiFrequent.slice(0, 30);
        try { localStorage.setItem('pzp_emoji_freq', JSON.stringify(_emojiFrequent)); } catch (_) { /* memory only */ }
    }
    _loadEmojiFrequent();

    var _emojiGridObserver = null;

    function _disconnectEmojiGrid() {
        if (_emojiGridObserver) _emojiGridObserver.disconnect();
        _emojiGridObserver = null;
    }

    function _toggleEmojiPanel() {
        var panel = document.getElementById('chatEmojiPanel');
        if (!panel) return;
        if (!_emojiPanelOpen) _closeComposerPickers('emoji');
        _emojiPanelOpen = !_emojiPanelOpen;
        panel.style.display = _emojiPanelOpen ? 'flex' : 'none';
        if (_emojiToggle) {
            _emojiToggle.classList.toggle('active', _emojiPanelOpen);
            _emojiToggle.setAttribute('aria-expanded', String(_emojiPanelOpen));
        }
        if (_emojiPanelOpen) {
            _buildEmojiPanel(panel);
            _keepPopupInView(panel, { shrink: true, scroll: false, docked: true });
        } else _disconnectEmojiGrid();
    }

    function _buildEmojiPanel(panel) {
        var activeCategory = 'frequent';
        panel.innerHTML = '';

        // Tabs
        var tabs = document.createElement('div');
        tabs.className = 'chat-emoji-panel-tabs';
        EMOJI_CATEGORIES.forEach(function (cat) {
            var btn = document.createElement('button');
            btn.className = 'chat-emoji-panel-tab' + (cat.key === activeCategory ? ' active' : '');
            _emojiButton(btn, cat.icon, cat.name);
            btn.setAttribute('aria-pressed', String(cat.key === activeCategory));
            btn.title = cat.name;
            btn.addEventListener('click', function () {
                activeCategory = cat.key;
                tabs.querySelectorAll('.chat-emoji-panel-tab').forEach(function (t) { t.classList.remove('active'); t.setAttribute('aria-pressed', 'false'); });
                btn.classList.add('active');
                btn.setAttribute('aria-pressed', 'true');
                searchInput.value = '';
                _renderEmojiGrid(grid, cat.key, searchInput.value.trim());
            });
            tabs.appendChild(btn);
        });
        panel.appendChild(tabs);

        // Search
        var searchWrap = document.createElement('div');
        searchWrap.className = 'chat-emoji-panel-search';
        searchWrap.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
        var searchInput = document.createElement('input');
        searchInput.placeholder = 'Пошук емоджі';
        searchInput.type = 'search';
        searchInput.setAttribute('aria-label', 'Пошук емоджі');
        searchInput.addEventListener('input', _debounce(function () {
            _renderEmojiGrid(grid, activeCategory, searchInput.value.trim());
        }, 150));
        searchWrap.appendChild(searchInput);
        panel.appendChild(searchWrap);

        // Grid
        var grid = document.createElement('div');
        grid.className = 'chat-emoji-panel-grid';
        panel.appendChild(grid);
        _renderEmojiGrid(grid, activeCategory, '');
    }

    // Emoji search keywords map (emoji → Ukrainian/English keywords)
    var EMOJI_KEYWORDS = {
        '🥹': 'зворушливо сльози', '🫡': 'слухаю салют беру', '🫠': 'тану', '🫣': 'підглядаю', '🥲': 'сльози',
        '😮‍💨': 'зітхання видих', '🫢': 'ой', '🫥': 'зникаю', '🫨': 'шок', '🥸': 'маскування', '😵‍💫': 'запаморочення',
        '🫶': 'серце підтримка', '🫰': 'серце пальці', '👀': 'очі дивлюся', '🙋': 'я беру', '🩵': 'серце блакитне', '🩷': 'серце рожеве',
        '✨': 'блиск магія', '🌈': 'веселка', '📍': 'місце адреса', '⏳': 'чекаю час', '🆗': 'ок ok', '🕔': 'час годинник',
        '🐾': 'лапи', '🦖': 'динозавр', '🐣': 'курча', '🦥': 'лінивець', '😻': 'кіт любов', '🙈': 'мавпа ой',
        '🍰': 'торт десерт', '🧁': 'кекс десерт', '🍿': 'попкорн кіно', '🍾': 'напій свято',
        '🎙️': 'мікрофон', '🎡': 'колесо', '🎢': 'гірки', '🎪': 'цирк', '🪩': 'диско танці', '🎀': 'бант', '🧸': 'ведмедик',
        '💐': 'букет квіти', '💃': 'танці', '🎬': 'кіно', '🎟️': 'квиток', '🪄': 'магія', '🥁': 'барабан', '🕺': 'танці', '📸': 'фото', '🔊': 'звук',
        '\u{1F600}': 'smile усмішка', '\u{1F603}': 'smile happy щасливий', '\u{1F604}': 'grin радість',
        '\u{1F601}': 'grin радість', '\u{1F606}': 'laugh сміх', '\u{1F605}': 'sweat піт',
        '\u{1F602}': 'joy сльози радості lol', '\u{1F923}': 'rofl сміх lol', '\u{1F642}': 'slight smile',
        '\u{1F609}': 'wink підморгування', '\u{1F60A}': 'blush рум\'янець', '\u{1F607}': 'angel ангел',
        '\u{1F970}': 'love hearts кохання', '\u{1F60D}': 'heart eyes кохання love',
        '\u{1F618}': 'kiss поцілунок', '\u{1F60B}': 'yummy смачно', '\u{1F914}': 'think думати hmm',
        '\u{1F610}': 'neutral нейтральний', '\u{1F612}': 'unamused незадоволений',
        '\u{1F644}': 'rolling eyes очі знову? закочую смайли меми', '\u{1F60C}': 'relieved полегшення',
        '\u{1F634}': 'sleep сон zzz', '\u{1F637}': 'mask маска', '\u{1F912}': 'sick хворий',
        '\u{1F922}': 'nausea нудота', '\u{1F927}': 'sneeze чхання', '\u{1F60E}': 'cool круто sunglasses',
        '\u{1F913}': 'nerd ботан', '\u{1F615}': 'confused збентежений', '\u{1F622}': 'cry плакати',
        '\u{1F62D}': 'sob плакати cry', '\u{1F631}': 'scream крик', '\u{1F621}': 'angry злий',
        '\u{1F620}': 'angry злий', '\u{1F608}': 'devil диявол', '\u{1F480}': 'skull череп',
        '\u{1F4A9}': 'poop какашка', '\u{1F921}': 'clown клоун', '\u{1F47B}': 'ghost привид',
        '\u{1F47D}': 'alien інопланетянин', '\u{1F916}': 'robot робот',
        '\u{1F44D}': 'thumbs up лайк like ok', '\u{1F44E}': 'thumbs down не лайк дизлайк dislike',
        '\u{1F44A}': 'fist кулак', '\u{1F44F}': 'clap аплодисменти bravo',
        '\u{1F64C}': 'raise hands руки hooray', '\u{1F64F}': 'pray молитва please',
        '\u{1F4AA}': 'muscle м\'язи strong сила', '\u{270C}\uFE0F': 'peace мир victory',
        '\u{1F918}': 'rock рок', '\u{1F44B}': 'wave привіт hello hi',
        '\u{1F44C}': 'ok добре perfect', '\u{2764}\uFE0F': 'heart серце love кохання',
        '\u{1F494}': 'broken heart розбите серце', '\u{1F495}': 'two hearts серця',
        '\u{2705}': 'check done готово', '\u{274C}': 'cross ні no', '\u{2753}': 'question питання',
        '\u{2757}': 'exclamation важливо', '\u{1F4AF}': 'hundred 100 percent',
        '\u{1F525}': 'fire вогонь hot гаряче', '\u{2B50}': 'star зірка',
        '\u{1F4A5}': 'boom вибух', '\u{1F389}': 'party свято tada', '\u{1F38A}': 'confetti конфетті',
        '\u{1F3AF}': 'bullseye ціль target', '\u{1F3C6}': 'trophy кубок winner',
        '\u{1F436}': 'dog собака пес', '\u{1F431}': 'cat кіт кішка',
        '\u{1F42D}': 'mouse миша', '\u{1F430}': 'rabbit кролик', '\u{1F43B}': 'bear ведмідь',
        '\u{1F43C}': 'panda панда', '\u{1F428}': 'koala коала', '\u{1F42F}': 'tiger тигр',
        '\u{1F981}': 'lion лев', '\u{1F984}': 'unicorn єдиноріг',
        '\u{1F34E}': 'apple яблуко', '\u{1F349}': 'watermelon кавун', '\u{1F353}': 'strawberry полуниця',
        '\u{1F34C}': 'banana банан', '\u{1F352}': 'cherry вишня', '\u{1F355}': 'pizza піца',
        '\u{1F354}': 'burger бургер', '\u{1F35F}': 'fries картопля', '\u{1F32D}': 'hotdog хотдог',
        '\u{26BD}': 'football soccer футбол', '\u{1F3C0}': 'basketball баскетбол',
        '\u{1F3AE}': 'game гра', '\u{1F3B5}': 'music музика', '\u{1F3A4}': 'mic мікрофон karaoke'
    };

    // Synonym search needs the media catalog JSON; it loads once, and `onReady` repaints the grid.
    var _emojiSynonymIndex = null;
    function _emojiSynonymMatches(query, onReady) {
        if (!_mediaPickerEnabled()) return [];
        if (_emojiSynonymIndex) return _emojiSynonymIndex.searchEmoji(query);
        window.ChatMediaPicker.load().then(function (data) {
            _emojiSynonymIndex = data.search;
            onReady();
        }).catch(function () { /* search keeps working with the built-in keywords */ });
        return [];
    }

    function _renderEmojiGrid(grid, category, search) {
        // Ignore delayed search results for a closed or replaced panel.
        if (!_emojiPanelOpen || !grid.isConnected) return;
        _disconnectEmojiGrid();
        grid.innerHTML = '';
        grid.scrollTop = 0;
        grid.dataset.search = search;
        var emojis = [];
        if (category === 'frequent') {
            if (!search) {
                if (_emojiFrequent.length) _appendEmojiRow(grid, _emojiFrequent.slice(0, 6), 'Недавні');
                _appendEmojiRow(grid, Object.keys(FEATURED_EMOJI), 'Смайли Event Genix');
                return;
            }
        } else {
            emojis = EMOJI_DATA[category] || [];
        }
        if (search) {
            var q = search.toLowerCase();
            emojis = [];
            Object.keys(EMOJI_DATA).forEach(function (k) {
                EMOJI_DATA[k].forEach(function (e) {
                    var kw = (EMOJI_KEYWORDS[e] || '') + (FEATURED_EMOJI[e] ? ' смайли меми ' + FEATURED_EMOJI[e] : '');
                    if (kw.toLowerCase().indexOf(q) !== -1 || e === q) {
                        emojis.push(e);
                    }
                });
            });
            // Pilot picker: Ukrainian synonyms from emoji-uk.json (торт, дякую, кулька …) add to the old matches.
            _emojiSynonymMatches(search, function () { if (grid.dataset.search === search) _renderEmojiGrid(grid, category, search); }).forEach(function (e) {
                if (emojis.indexOf(e) === -1) emojis.push(e);
            });
            if (emojis.length === 0) {
                grid.innerHTML = '<div class="chat-emoji-panel-empty">Нічого не знайдено</div>';
                return;
            }
        }
        // Fetch the next two rows as the user scrolls through longer categories.
        if (emojis.length > 36 && window.IntersectionObserver) {
            _emojiGridObserver = new IntersectionObserver(function (entries, observer) {
                if (observer !== _emojiGridObserver) return;
                entries.forEach(function (entry) {
                    if (!entry.isIntersecting) return;
                    _loadEmojiSheet(Number(entry.target.dataset.emojiSheet));
                    observer.unobserve(entry.target);
                });
            }, { root: grid, rootMargin: '88px 0px' });
        }
        _appendEmojiRow(grid, emojis);
    }

    function _appendEmojiRow(grid, emojis, title) {
        if (title) {
            var heading = document.createElement('h3');
            heading.className = 'chat-emoji-heading';
            heading.textContent = title;
            grid.appendChild(heading);
        }
        var row = document.createElement('div');
        row.className = 'chat-emoji-panel-row' + (title ? ' featured' : '');
        emojis.forEach(function (e) {
            var btn = document.createElement('button');
            btn.className = 'chat-emoji-panel-btn';
            _emojiButton(btn, e, null, _emojiGridObserver);
            btn.addEventListener('click', function () {
                _insertEmojiIntoInput(e);
                _saveEmojiFrequent(e);
            });
            row.appendChild(btn);
        });
        grid.appendChild(row);
    }

    function _insertEmojiIntoInput(emoji) {
        var input = document.getElementById('chatInput');
        if (!input) return;
        var start = input.selectionStart;
        var before = input.value.substring(0, start);
        var after = input.value.substring(input.selectionEnd);
        input.value = before + emoji + after;
        var newPos = start + emoji.length;
        input.setSelectionRange(newPos, newPos);
        input.focus();
        _autoGrow(input);
        _composerSaveSoon();
    }

    // Reply close
    var _replyCloseBtn = document.getElementById('chatReplyClose');
    if (_replyCloseBtn) {
        _replyCloseBtn.addEventListener('click', _cancelReply);
    }

    // Edit close
    var _editCloseBtn = document.getElementById('chatEditClose');
    if (_editCloseBtn) {
        _editCloseBtn.addEventListener('click', _cancelEdit);
    }

    // Create channel modal
    var _newChannelBtn = document.getElementById('chatNewChannel');
    var _newChannelOverlay = document.getElementById('chatNewChannelOverlay');
    var _newChannelCancel = document.getElementById('chatNewChannelCancel');
    var _newChannelCreate = document.getElementById('chatNewChannelCreate');
    var _newChannelName = document.getElementById('chatNewChannelName');
    var _newChannelDesc = document.getElementById('chatNewChannelDesc');

    // v33.10.0: Member selection for new channel
    // Selection of people: one list with check marks, shared by the new-channel form and «Учасники».
    // It only collects a choice; every person is still added through the usual member route.
    function _isPickablePerson(user) {
        return String(user.id) !== String(_currentUserId) && user.username !== 'guardian' && user.username !== 'openclaw';
    }

    function _createMemberPicker(opts) {
        var people = [];
        var departments = null;
        var departmentsOpen = false;
        var loadSeq = 0;
        var failed = false;
        var selected = new Set();

        opts.tools.innerHTML =
            '<div class="chat-member-tools">' +
                '<button type="button" class="chat-member-tool" data-pick="all">Додати всіх</button>' +
                '<button type="button" class="chat-member-tool" data-pick="departments" aria-expanded="false">Додати відділ</button>' +
            '</div>' +
            '<div class="chat-member-departments" hidden></div>' +
            '<div class="chat-member-summary" hidden><span role="status"></span><button type="button" data-pick="clear">Зняти вибір</button></div>';
        var departmentsBtn = opts.tools.querySelector('[data-pick="departments"]');
        var departmentsEl = opts.tools.querySelector('.chat-member-departments');
        var summaryEl = opts.tools.querySelector('.chat-member-summary');

        function changed() {
            renderList();
            summaryEl.hidden = selected.size === 0;
            summaryEl.querySelector('span').textContent = selected.size ? 'Вибрано: ' + selected.size : '';
            if (opts.onChange) opts.onChange(selected.size);
        }

        function renderList() {
            var query = opts.search.value.trim().toLowerCase();
            var found = people.filter(function (u) {
                return !query || String(u.username || '').toLowerCase().includes(query) || String(u.displayName || '').toLowerCase().includes(query);
            });
            opts.list.innerHTML = '';
            if (!found.length) {
                var empty = document.createElement('div');
                empty.className = 'chat-member-empty';
                empty.textContent = failed ? 'Не вдалося завантажити людей. Відкрий вікно ще раз' : (query ? 'Нікого не знайдено' : 'Всі вже додані');
                opts.list.appendChild(empty);
                return;
            }
            found.forEach(function (u) {
                var name = u.displayName || u.username;
                var row = document.createElement('button');
                row.type = 'button';
                row.className = 'chat-member-option';
                row.dataset.userId = u.id;
                row.setAttribute('role', 'checkbox');
                row.setAttribute('aria-checked', selected.has(String(u.id)) ? 'true' : 'false');
                row.innerHTML = '<span class="chat-dm-user-item-avatar chat-avatar-color-' + _colorIdx(u.id || 0) + '">' + renderPersonAvatar(u.avatarUrl, name) + '</span>' +
                    '<span class="chat-member-option-name">' + _esc(name) + '</span>' +
                    '<span class="chat-member-check" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>';
                opts.list.appendChild(row);
            });
        }

        function available(userIds) {
            var ids = new Set(userIds.map(String));
            return people.filter(function (u) { return ids.has(String(u.id)); });
        }

        function showDepartments(open) {
            departmentsOpen = open;
            departmentsEl.hidden = !open;
            departmentsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (!open) return;
            departmentsEl.innerHTML = '';
            var shown = (departments || []).filter(function (d) { return available(d.userIds).length; });
            if (!shown.length) {
                departmentsEl.textContent = departments ? 'Немає відділів, з яких можна когось додати' : 'Завантажуємо відділи…';
                return;
            }
            shown.forEach(function (d) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'chat-member-department' + (d.parentKey ? ' is-sub' : '');
                btn.dataset.department = d.key;
                btn.textContent = d.label + ' · ' + available(d.userIds).length;
                departmentsEl.appendChild(btn);
            });
        }

        opts.search.addEventListener('input', renderList);
        opts.list.addEventListener('click', function (e) {
            var row = e.target.closest('.chat-member-option');
            if (!row) return;
            var id = row.dataset.userId;
            if (selected.has(id)) selected.delete(id); else selected.add(id);
            row.setAttribute('aria-checked', selected.has(id) ? 'true' : 'false');
            var scroll = opts.list.scrollTop;
            changed();
            opts.list.scrollTop = scroll;
            var same = opts.list.querySelector('.chat-member-option[data-user-id="' + id + '"]');
            if (same) same.focus({ preventScroll: true });
        });
        opts.tools.addEventListener('click', async function (e) {
            var department = e.target.closest('[data-department]');
            if (department) {
                var chosen = departments.find(function (d) { return d.key === department.dataset.department; });
                available(chosen.userIds).forEach(function (u) { selected.add(String(u.id)); });
                showDepartments(false);
                departmentsBtn.focus();
                changed();
                return;
            }
            var action = e.target.closest('[data-pick]');
            if (!action) return;
            if (action.dataset.pick === 'all') {
                people.forEach(function (u) { selected.add(String(u.id)); });
                changed();
            } else if (action.dataset.pick === 'clear') {
                selected.clear();
                changed();
            } else {
                showDepartments(!departmentsOpen);
                if (departments || !departmentsOpen) return;
                try {
                    departments = await _api('GET', '/departments') || [];
                    if (departmentsOpen) showDepartments(true);
                } catch (err) {
                    console.error('[Chat] Departments error:', err);
                    if (departmentsOpen) departmentsEl.textContent = 'Не вдалося завантажити відділи. Спробуй ще раз';
                }
            }
        });

        return {
            // excludedIds: people who are in the channel already.
            open: async function (excludedIds) {
                var seq = ++loadSeq;
                var excluded = new Set((excludedIds || []).map(String));
                opts.search.value = '';
                selected.clear();
                people = [];
                failed = false;
                showDepartments(false);
                changed();
                opts.list.textContent = '';
                try {
                    var users = await _api('GET', '/users') || [];
                    if (seq !== loadSeq) return;
                    people = users.filter(function (u) { return _isPickablePerson(u) && !excluded.has(String(u.id)); });
                } catch (err) {
                    if (seq !== loadSeq) return;
                    console.error('[Chat] Member list error:', err);
                    failed = true;
                }
                renderList();
            },
            selectedUsers: function () { return people.filter(function (u) { return selected.has(String(u.id)); }); }
        };
    }

    // Adds people one by one and returns those the server accepted.
    async function _addPeopleToChannel(channelId, users, onProgress) {
        var added = [];
        for (var i = 0; i < users.length; i++) {
            if (onProgress) onProgress(i + 1, users.length);
            try {
                await _api('POST', '/channels/' + channelId + '/members', { userId: users[i].id });
                added.push(users[i]);
                _noteMemberAdded(channelId, users[i].id);
            } catch (err) {
                console.error('[Chat] Add member error:', err);
            }
        }
        var missed = users.length - added.length;
        if (missed) showNotification('Не вдалося додати людей: ' + missed + ' з ' + users.length, 'error');
        return added;
    }

    // Counter «12 з 40» and the hint under a channel name field.
    function _bindChannelNameField(input, count, hint) {
        function update() {
            count.textContent = input.value.length + ' з ' + input.maxLength;
            if (input.value.trim()) setHint('');
        }
        function setHint(text) {
            hint.textContent = text;
            input.setAttribute('aria-invalid', text ? 'true' : 'false');
        }
        input.addEventListener('input', update);
        update();
        return {
            reset: function () { input.value = ''; setHint(''); update(); },
            // The trimmed name, or '' after showing the hint.
            require: function () {
                var name = input.value.trim();
                if (!name) { setHint('Введи назву каналу'); input.focus(); }
                return name;
            }
        };
    }

    var _newChannelNameField = _newChannelName && _bindChannelNameField(_newChannelName,
        document.getElementById('chatNewChannelNameCount'), document.getElementById('chatNewChannelNameHint'));
    var _newChannelPicker = _newChannelOverlay && _createMemberPicker({
        tools: document.getElementById('chatNewChannelMembers'),
        search: document.getElementById('chatNewChannelMemberSearch'),
        list: document.getElementById('chatNewChannelMemberList')
    });

    if (_newChannelBtn) {
        _newChannelBtn.addEventListener('click', async function () {
            if (_chatActionError) return;
            _closeChatTransientPanels();
            _newChannelOverlay.style.display = 'flex';
            _newChannelNameField.reset();
            _newChannelDesc.value = '';
            _newChannelName.focus();
            await _newChannelPicker.open();
        });
    }
    if (_newChannelCancel) {
        _newChannelCancel.addEventListener('click', function () {
            _newChannelOverlay.style.display = 'none';
        });
    }
    if (_newChannelOverlay) {
        _newChannelOverlay.addEventListener('click', function (e) {
            if (e.target === _newChannelOverlay) _newChannelOverlay.style.display = 'none';
        });
    }
    if (_newChannelCreate) {
        _newChannelCreate.addEventListener('click', async function () {
            if (_newChannelCreate.disabled) return;
            var name = _newChannelNameField.require();
            if (!name) return;
            var people = _newChannelPicker.selectedUsers();
            _newChannelCreate.disabled = true;
            try {
                var channel = await _api('POST', '/channels', { name: name, description: _newChannelDesc.value.trim() });
                if (channel) {
                    await _addPeopleToChannel(channel.id, people, function (done, total) {
                        _newChannelCreate.textContent = 'Додаємо ' + done + ' з ' + total;
                    });
                    _channels.unshift(channel);
                    _renderChannels();
                    _rememberPendingDialogOpen(channel.id);
                    await _selectChannel(channel);
                    _newChannelOverlay.style.display = 'none';
                }
            } catch (err) {
                if (typeof showNotification === 'function') showNotification(err.message || 'Помилка створення каналу', 'error');
            } finally {
                _newChannelCreate.disabled = Boolean(_chatActionError);
                _newChannelCreate.textContent = 'Створити';
            }
        });
    }
    if (_newChannelName) {
        _newChannelName.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') _newChannelCreate.click();
        });
    }

    // ==========================================
    // DM MODAL
    // ==========================================
    var _dmBtn = document.getElementById('chatNewDm');
    var _dmOverlay = document.getElementById('chatDmOverlay');
    var _dmCancel = document.getElementById('chatDmCancel');
    var _dmSearch = document.getElementById('chatDmSearch');
    var _dmUserList = document.getElementById('chatDmUserList');

    if (_dmBtn) {
        _dmBtn.addEventListener('click', function () {
            _closeChatTransientPanels();
            _dmOverlay.style.display = 'flex';
            _dmSearch.value = '';
            _renderDmUserList('');
            _dmSearch.focus();
        });
    }
    if (_dmCancel) {
        _dmCancel.addEventListener('click', function () { _dmOverlay.style.display = 'none'; });
    }
    if (_dmOverlay) {
        _dmOverlay.addEventListener('click', function (e) { if (e.target === _dmOverlay) _dmOverlay.style.display = 'none'; });
    }
    if (_dmSearch) {
        _dmSearch.addEventListener('input', function () { _renderDmUserList(this.value.trim()); });
    }

    function _renderDmUserList(query) {
        if (!_dmUserList) return;
        var q = query.toLowerCase();
        var filtered = _chatUsers.filter(function (u) {
            if (String(u.id) === _currentUserId) return false;
            if (!q) return true;
            return (u.username || '').toLowerCase().includes(q) || (u.displayName || '').toLowerCase().includes(q);
        });
        _dmUserList.innerHTML = '';
        filtered.forEach(function (u) {
            var colorClass = 'chat-avatar-color-' + _colorIdx(u.id || 0);
            var item = document.createElement('div');
            item.className = 'chat-dm-user-item';
            item.innerHTML =
                '<div class="chat-dm-user-item-avatar ' + colorClass + '">' + renderPersonAvatar(u.avatarUrl, u.displayName || u.username) + '</div>' +
                '<div class="chat-dm-user-item-info">' +
                    '<div class="chat-dm-user-item-name">' + _esc(u.displayName || u.username) + '</div>' +
                    '<div class="chat-dm-user-item-role">' + _esc(_jobLabel(u)) + '</div>' +
                '</div>';
            item.addEventListener('click', function () {
                _startDm(u.id);
                _dmOverlay.style.display = 'none';
            });
            _dmUserList.appendChild(item);
        });
        if (filtered.length === 0) {
            _dmUserList.innerHTML = '<div style="padding:16px;text-align:center;color:var(--gray-400);font-size:13px">Нікого не знайдено</div>';
        }
    }

    async function _startDm(targetUserId) {
        try {
            var channel = await _api('POST', '/dm', { targetUserId: targetUserId });
            if (channel) {
                // Check if already in channels list
                var exists = _channels.find(function (c) { return c.id === channel.id; });
                if (!exists) {
                    _channels.unshift(channel);
                }
                _renderChannels();
                _rememberPendingDialogOpen(channel.id);
                await _selectChannel(channel);
            }
        } catch (err) {
            console.error('[Chat] DM error:', err);
        }
    }

    // Statuses saved by the old picker may start with decorative emoji; show plain text only.
    var _STATUS_LEADING_DECOR = /^(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}‍️⃣]|\s)+/u;
    function _plainStatusText(status) {
        return String(status == null ? '' : status).replace(_STATUS_LEADING_DECOR, '').trim();
    }

    function _chatUserStatus(userId) {
        var id = String(userId);
        var user = (_chatUsers || []).find(function (u) { return String(u.id) === id; });
        return user && ChatUiHelpers.isStatusLive(user.chatStatusUntil, new Date()) ? _plainStatusText(user.chatStatus) : '';
    }

    // The same with its end: «Перерва · до 14:30».
    function _chatUserStatusLabel(userId) {
        var user = (_chatUsers || []).find(function (u) { return String(u.id) === String(userId); });
        return user ? ChatUiHelpers.statusLabel(_plainStatusText(user.chatStatus), user.chatStatusUntil, new Date()) : '';
    }

    function _paintUserStatus(userId) {
        var label = _chatUserStatusLabel(userId);
        document.querySelectorAll('[data-user-id="' + userId + '"] .chat-peer-status, .chat-peer-status[data-user-id="' + userId + '"]').forEach(function (el) {
            el.textContent = label;
        });
        if (String(userId) === String(_currentUserId)) _renderMyStatus();
    }

    // A device can miss user:status while it is asleep or disconnected. Only
    // reconcile the status fields. New events and local saves beat a late GET.
    var _statusChangesDuringRefresh = null;
    async function _refreshUserStatuses() {
        if (!_chatUsers.length) return;
        var changed = _statusChangesDuringRefresh = new Set();
        try {
            var fresh = await _api('GET', '/users');
            if (changed !== _statusChangesDuringRefresh || !Array.isArray(fresh)) return;
            var known = new Map(_chatUsers.map(function (user) { return [String(user.id), user]; }));
            fresh.forEach(function (next) {
                var id = String(next.id);
                var user = known.get(id);
                if (!user || changed.has(id) || !Object.hasOwn(next, 'chatStatus')) return;
                if (user.chatStatus === next.chatStatus && user.chatStatusUntil === next.chatStatusUntil &&
                    user.chatStatusEmoji === next.chatStatusEmoji) return;
                user.chatStatus = next.chatStatus;
                user.chatStatusEmoji = next.chatStatusEmoji || null;
                user.chatStatusUntil = next.chatStatusUntil || null;
                _paintUserStatus(user.id);
            });
            _watchStatusExpiry();
        } catch (_) {
            // Keep the last known state until a live event or the next reconnect.
        } finally {
            if (_statusChangesDuringRefresh === changed) _statusChangesDuringRefresh = null;
        }
    }

    // Temporary statuses leave the page by themselves when their time is over.
    var _statusExpiryTimer = null;
    function _watchStatusExpiry() {
        clearTimeout(_statusExpiryTimer);
        // A time that has just passed still counts: its label may have been painted a moment before.
        var ends = (_chatUsers || []).map(function (u) { return u.chatStatusUntil ? new Date(u.chatStatusUntil).getTime() : 0; })
            .filter(function (end) { return end > 0; });
        if (!ends.length) return;
        var next = Math.min.apply(null, ends);
        // A browser timer cannot be longer than about 24 days.
        _statusExpiryTimer = setTimeout(function () {
            (_chatUsers || []).forEach(function (u) {
                if (u.chatStatusUntil && !ChatUiHelpers.isStatusLive(u.chatStatusUntil, new Date())) {
                    u.chatStatus = u.chatStatusEmoji = u.chatStatusUntil = null;
                    _paintUserStatus(u.id);
                }
            });
            _watchStatusExpiry();
        }, Math.min(Math.max(next - Date.now(), 0) + 50, 86400000));
    }

    function _renderMyStatus() {
        var indicator = document.getElementById('chatMyStatus');
        if (!indicator || !_currentUserId) return;
        var status = _chatUserStatus(_currentUserId);
        indicator.textContent = _chatUserStatusLabel(_currentUserId) || 'Статус не встановлено';
        var button = document.getElementById('chatStatusBtn');
        if (button) {
            var me = (_chatUsers || []).find(function (u) { return String(u.id) === String(_currentUserId); });
            button.innerHTML = renderPersonAvatar(me && me.avatarUrl, me && (me.displayName || me.username));
            button.setAttribute('aria-label', status ? 'Ваш статус: ' + status + '. Змінити' : 'Встановити свій статус');
        }
        document.querySelectorAll('#chatStatusPicker [role="menuitemradio"]:not([data-status-for])').forEach(function (option) {
            option.setAttribute('aria-checked', String(option.textContent.trim() === status));
        });
        _watchStatusExpiry();
    }

    // How a person is shown where there is no room for the full name: «Сергій К.», the job title
    // and the photo. A login is only the last resort. `who`: { id, username, displayName, ... }.
    function _person(who) {
        var ref = who || {};
        var login = String(ref.username || '').toLowerCase();
        var user = _chatUsers.find(function (u) {
            return ref.id != null ? String(u.id) === String(ref.id)
                : (login && String(u.username || '').toLowerCase() === login) || (ref.displayName && u.displayName === ref.displayName);
        }) || {};
        login = login || String(user.username || '').toLowerCase();
        var bot = login === 'guardian' ? 'Модерація' : login === 'openclaw' ? 'Помічник' : '';
        return {
            id: ref.id != null ? ref.id : user.id,
            listName: bot || ref.displayName || user.displayName,
            name: bot || ref.shortName || user.shortName ||
                ChatUiHelpers.shortPersonName(user.displayName || ref.displayName || ref.username || user.username),
            job: bot ? '' : ref.position || user.position || '',
            avatarUrl: ref.avatarUrl || user.avatarUrl || null
        };
    }

    // Two people can both be «Іра К.»: then the job title tells them apart.
    function _namesakeHtml(person) {
        var same = person.id != null && person.job && _chatUsers.some(function (u) {
            return String(u.id) !== String(person.id) &&
                (u.shortName || ChatUiHelpers.shortPersonName(u.displayName || u.username)) === person.name;
        });
        return same ? ' <small class="chat-name-job">' + _esc(person.job) + '</small>' : '';
    }

    // The list has room for the full name. Keep the compact header and bot aliases.
    function _channelNameHtml(ch, inList) {
        if (!ch.isDm || ch.dmOtherUserId == null) return _esc(ch.name || '');
        var person = _person({ id: ch.dmOtherUserId, displayName: ch.name });
        return _esc((inList && person.listName) || person.name) + _namesakeHtml(person);
    }

    // «@Сергій К.» for a login in a text; empty when nobody has such a login.
    function _mentionName(login) {
        var lower = String(login).toLowerCase();
        var known = _chatUsers.some(function (u) { return String(u.username || '').toLowerCase() === lower; });
        return known ? _person({ username: login }).name : '';
    }

    function _mentionNameHtml(login) { return _esc(_mentionName(login)); }

    function _personNameHtml(person, jobClass) {
        return _esc(person.name) + (person.job ? ' <span class="' + jobClass + '">' + _esc(person.job) + '</span>' : '');
    }

    // The chat shows positions; the access level belongs to the access screens.
    function _jobLabel(user) {
        return user.position || 'Користувач';
    }

    // ==========================================
    // ADD MEMBER MODAL
    // ==========================================
    var _addMemberOverlay = document.getElementById('chatAddMemberOverlay');
    var _addMemberCancel = document.getElementById('chatAddMemberCancel');
    var _addMemberSearch = document.getElementById('chatAddMemberSearch');
    var _addMemberList = document.getElementById('chatAddMemberList');

    if (_addMemberCancel) {
        _addMemberCancel.addEventListener('click', function () { _addMemberOverlay.style.display = 'none'; });
    }
    if (_addMemberOverlay) {
        _addMemberOverlay.addEventListener('click', function (e) { if (e.target === _addMemberOverlay) _addMemberOverlay.style.display = 'none'; });
    }
    var _addMemberSubmit = document.getElementById('chatAddMemberSubmit');
    var _addMemberPicker = _addMemberOverlay && _createMemberPicker({
        tools: document.getElementById('chatAddMemberPicker'),
        search: _addMemberSearch,
        list: _addMemberList,
        onChange: function (count) {
            document.getElementById('chatAddMemberSubmit').disabled = count === 0;
            document.getElementById('chatAddMemberSubmit').textContent = count ? 'Додати: ' + count : 'Додати';
        }
    });
    if (_addMemberSubmit) {
        _addMemberSubmit.addEventListener('click', async function () {
            var channel = _currentChannel;
            var people = _addMemberPicker.selectedUsers();
            if (!channel || !people.length || _addMemberSubmit.disabled) return;
            _addMemberSubmit.disabled = true;
            await _addPeopleToChannel(channel.id, people, function (done, total) {
                _addMemberSubmit.textContent = 'Додаємо ' + done + ' з ' + total;
            });
            _addMemberOverlay.style.display = 'none';
            if (_currentChannel && String(_currentChannel.id) === String(channel.id)) _renderInfoPanel(true);
        });
    }

    async function _openAddMemberModal() {
        if (!_addMemberOverlay) return;
        _closeChatTransientPanels();
        _addMemberOverlay.style.display = 'flex';
        _addMemberSearch.focus();
        await _addMemberPicker.open(_channelMembers.map(function (m) { return m.id; }));
    }

    // ==========================================
    // USER PROFILE PANEL
    // ==========================================
    function _setInfoPanelTitle(title) {
        var el = document.getElementById('chatInfoPanelTitle');
        if (el) el.textContent = title || 'Канал';
    }

    var _chatPanelState = { active: null };
    var _panelOpener = null;
    // Safari does not focus a clicked button, so document.activeElement alone does not name the opener.
    var _lastPressed = null;
    document.addEventListener('click', function (e) {
        _lastPressed = e.target.closest ? e.target.closest('button, a[href], [role="button"]') : null;
    }, true);

    // Counts every panel change, so a panel that was still loading does not open over a newer one.
    var _panelEpoch = 0;

    // One right-hand panel at a time: the info panel and the thread never share the screen.
    function _closeAllChatPanels() {
        _closeInfoPanel();
        if (_currentThreadId != null) {
            _closeThreadPanel();
            _flushPendingRead();
        }
    }

    function _closeInfoPanel() {
        _panelEpoch++;
        _chatPanelState.active = null;

        var infoPanel = document.getElementById('chatInfoPanel');
        if (infoPanel) infoPanel.classList.remove('open');

        ['chatInfoBtn', 'chatPinBtn'].forEach(function (id) {
            var btn = document.getElementById(id);
            if (btn) btn.classList.remove('active');
        });
    }

    function _activateChatPanel(panelName) {
        _chatPanelState.active = panelName;
        var infoPanelEl = document.getElementById('chatInfoPanel');
        var focused = document.activeElement;
        if (!focused || focused === document.body) focused = _lastPressed;
        if (focused && !(infoPanelEl && infoPanelEl.contains(focused))) {
            _panelOpener = focused;
        }
        var closeEl = document.getElementById('chatInfoPanelClose');
        if (closeEl) setTimeout(function () { if (_chatPanelState.active === panelName) closeEl.focus(); }, 0);

        var infoPanel = document.getElementById('chatInfoPanel');
        if (infoPanel) {
            infoPanel.classList.add('open');
            // The Учасники / Нотатки tabs belong to the channel info panel only.
            infoPanel.classList.toggle('chat-info-panel--solo', panelName !== 'info');
        }
        // Every panel renders into the members tab; a tab left on Нотатки must not hide it.
        if (typeof window._switchInfoTab === 'function') window._switchInfoTab('members');
        if (panelName === 'info') document.getElementById('chatInfoBtn')?.classList.add('active');
        if (panelName === 'pins') document.getElementById('chatPinBtn')?.classList.add('active');
    }

    // Closing a panel by the user (close button, Escape) puts focus back on what opened it.
    function _closeChatPanelsFromUser() {
        var opener = _panelOpener;
        _panelOpener = null;
        _closeAllChatPanels();
        _focusOpener(opener);
    }

    // On a phone the button itself may live inside «Ще».
    function _focusOpener(opener) {
        if (opener && opener.isConnected && opener.getClientRects().length) {
            opener.focus();
        } else {
            var fallback = document.getElementById('chatMoreBtn');
            if (fallback) fallback.focus();
        }
    }

    function _toggleChatPanel(panelName, renderFn) {
        var samePanel = _chatPanelState.active === panelName;
        _closeAllChatPanels();
        if (samePanel) return false;
        if (typeof renderFn === 'function') renderFn();
        _activateChatPanel(panelName);
        return true;
    }

    async function _toggleChatPanelAsync(panelName, renderFn) {
        var samePanel = _chatPanelState.active === panelName;
        _closeAllChatPanels();
        if (samePanel) return false;
        var epoch = _panelEpoch;
        if (typeof renderFn === 'function') await renderFn();
        if (epoch !== _panelEpoch) return false;
        _activateChatPanel(panelName);
        return true;
    }

    // In the chat app the buttons that lead to CRM pages exist only in its CRM mode.
    function _syncCrmPageButtons() {
        document.querySelectorAll('#chatInfoPanelBody [data-crm-page]').forEach(function (btn) {
            btn.hidden = !canOpenCrmPage();
        });
    }
    window.addEventListener('crm:chat-app-mode', _syncCrmPageButtons);

    async function _showUserProfile(userId) {
        if (!_infoPanel) return;
        var epoch = _panelEpoch;
        try {
            var profile = await _api('GET', '/users/' + userId + '/profile');
            if (!profile || epoch !== _panelEpoch) return;
            _closeAllChatPanels();
            _setInfoPanelTitle('Профіль');
            var body = document.getElementById('chatInfoPanelBody');
            var isProfileBot = profile.username === 'openclaw';
            var isProfileGuardian = profile.username === 'guardian';
            var profileAvatar = renderPersonAvatar(profile.avatarUrl, profile.displayName || profile.username, {
                fallback: isProfileGuardian ? 'М' : isProfileBot ? 'П' : ''
            });
            var avatarStyle = /^#[0-9a-f]{3,8}$/i.test(profile.avatarColor || '') ? 'background:' + profile.avatarColor : '';
            var colorClass = isProfileGuardian ? 'chat-avatar-guardian' : isProfileBot ? 'chat-avatar-bot' : (avatarStyle ? '' : 'chat-avatar-color-' + _colorIdx(profile.id));
            var jobLabel = isProfileGuardian ? 'Модерація' : isProfileBot ? 'Помічник' : _jobLabel(profile);
            var isOwnProfile = String(profile.id) === _currentUserId;
            var profileStatus = _chatUserStatusLabel(profile.id);
            var hasWorkProfile = !isOwnProfile && !isProfileBot && !isProfileGuardian;

            var fields = '';
            if (profile.department) {
                fields += '<div class="chat-profile-field"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><div><span class="chat-profile-field-label">Відділ</span>' + _esc(profile.department) + '</div></div>';
            }
            if (profile.phone) {
                fields += '<div class="chat-profile-field"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72"/></svg><div><span class="chat-profile-field-label">Телефон</span>' + _esc(profile.phone) + '</div></div>';
            }
            if (profile.telegram) {
                fields += '<div class="chat-profile-field"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><div><span class="chat-profile-field-label">Telegram</span>@' + _esc(profile.telegram) + '</div></div>';
            }
            var joinDate = new Date(profile.joinedAt).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' });
            fields += '<div class="chat-profile-field"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><div><span class="chat-profile-field-label">В системі з</span>' + joinDate + '</div></div>';

            var avatarEditBtn = isOwnProfile ? '<a class="chat-profile-avatar-edit" href="/profile?tab=settings" title="Змінити аватар" aria-label="Змінити аватар"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></a>' : '';

            // Last seen / online status
            var presenceHtml = '';
            if (!isOwnProfile) {
                var isOnline = _onlineUsers[String(profile.id)];
                if (isOnline) {
                    presenceHtml = '<div class="chat-profile-presence online">онлайн</div>';
                } else if (profile.lastSeenAt) {
                    presenceHtml = '<div class="chat-profile-presence">' + _formatLastSeen(profile.lastSeenAt) + '</div>';
                }
            }

            body.innerHTML =
                '<div class="chat-profile-card">' +
                    '<div class="chat-profile-avatar-wrap">' +
                        '<div class="chat-profile-avatar ' + colorClass + '"' + (avatarStyle ? ' style="' + avatarStyle + '"' : '') + '>' + profileAvatar + '</div>' +
                        avatarEditBtn +
                    '</div>' +
                    '<div class="chat-profile-name">' + _esc(profile.displayName) + '</div>' +
                    presenceHtml +
                    '<div class="chat-shift-mark" data-shift-user="' + _esc(String(profile.id)) + '" hidden></div>' +
                    (profileStatus ? '<div class="chat-peer-status chat-profile-status" data-user-id="' + _esc(String(profile.id)) + '">' + _esc(profileStatus) + '</div>' : '') +
                    '<div class="chat-profile-role-badge">' + _esc(jobLabel) + '</div>' +
                    '<div class="chat-profile-fields">' + fields + '</div>' +
                    '<div class="chat-profile-actions">' +
                        '<button class="chat-profile-action-btn" data-dm-user="' + _esc(String(profile.id)) + '"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg> Написати</button>' +
                        '<button class="chat-profile-action-btn" data-crm-page data-tasks-user="' + _esc(profile.username) + '"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg> Задачі</button>' +
                        (hasWorkProfile ? '<button class="chat-profile-action-btn" data-crm-page data-profile-user="' + _esc(String(profile.id)) + '"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="7" r="4"/></svg> Профіль</button>' : '') +
                    '</div>' +
                '</div>';

            // DM button handler
            var dmBtn = body.querySelector('[data-dm-user]');
            if (dmBtn) {
                dmBtn.addEventListener('click', function () {
                    _startDm(parseInt(dmBtn.dataset.dmUser, 10));
                    _closeAllChatPanels();
                });
            }
            // Tasks button handler
            var tasksBtn = body.querySelector('[data-tasks-user]');
            if (tasksBtn) {
                tasksBtn.addEventListener('click', function () {
                    openCrmPage('/tasks?assignee=' + encodeURIComponent(tasksBtn.dataset.tasksUser));
                });
            }
            var profileBtn = body.querySelector('[data-profile-user]');
            if (profileBtn) {
                profileBtn.addEventListener('click', function () { openStaffProfile(profileBtn.dataset.profileUser); });
            }
            _syncCrmPageButtons();
            _renderShiftMarks();

            _activateChatPanel('profile');
        } catch (err) {
            console.error('[Chat] Profile error:', err);
            if (epoch === _panelEpoch) showNotification('Не вдалося відкрити профіль. Спробуйте ще раз.', 'error');
        }
    }

    // «Хто прочитав» for one message in a channel. Only the author can request the list.
    function _readerListHtml(title, people, emptyText) {
        var html = '<h4 class="chat-readers-title">' + _esc(title) + ' (' + people.length + ')</h4>';
        if (!people.length) return html + '<div class="chat-pinned-empty">' + _esc(emptyText) + '</div>';
        html += '<ul class="chat-readers-list" role="list">';
        people.forEach(function (p) {
            html += '<li class="chat-readers-item">' + _esc(p.displayName || p.username || '') + '</li>';
        });
        return html + '</ul>';
    }

    async function _showMessageReaders(messageId) {
        if (!_infoPanel || !_currentChannel || _currentChannel.isDm) return;
        try {
            var epoch = _panelEpoch;
            var data = await _api('GET', '/messages/' + encodeURIComponent(messageId) + '/readers');
            if (!data || epoch !== _panelEpoch) return;
            _closeAllChatPanels();
            _setInfoPanelTitle('Хто прочитав');
            var body = document.getElementById('chatInfoPanelBody');
            body.innerHTML = '<div class="chat-readers">' +
                _readerListHtml('Прочитали', data.readBy || [], 'Поки ніхто не прочитав') +
                '</div>';
            _activateChatPanel('readers');
        } catch (err) {
            console.error('[Chat] Readers error:', err);
            if (typeof showNotification === 'function') {
                showNotification(err && err.status === 403 ? 'Список доступний лише автору повідомлення' : 'Не вдалося завантажити список', 'error');
            }
        }
    }

    // In channels the author taps the double checkmark to see who read the message.
    (function _bindReadCheckTap() {
        var container = document.getElementById('chatMessages');
        if (!container) return;
        container.addEventListener('click', function (e) {
            var check = e.target.closest && e.target.closest('.chat-read-check');
            if (!check || !_currentChannel || _currentChannel.isDm) return;
            var msgEl = check.closest('.chat-message.own');
            if (!msgEl || !msgEl.dataset.messageId || msgEl.dataset.messageId === 'null') return;
            if (check.classList.contains('failed') || check.classList.contains('pending')) return;
            _showMessageReaders(msgEl.dataset.messageId);
        });
    })();

    // Pin button — show pinned messages in right panel
    var _pinBtn = document.getElementById('chatPinBtn');
    if (_pinBtn) {
        _pinBtn.addEventListener('click', async function () {
            if (!_currentChannel) return;
            await _toggleChatPanelAsync('pins', async function () {
                _setInfoPanelTitle('Закріплені');
                await _renderPinnedPanel();
            });
        });
    }

    function _pinnedItemText(msg) {
        var text = _quoteText(String(msg.content || ''), 100).trim();
        if (text) return text;
        var file = msg.metadata && msg.metadata.file;
        if (file && file.name) return '\uD83D\uDCCE ' + file.name;
        return 'Повідомлення без тексту';
    }

    // Jump to a message. If it is older than what is on screen, page back until it appears.
    async function _jumpToMessage(messageId, seq) {
        var container = document.getElementById('chatMessages');
        if (!container) return false;
        var find = function () {
            return container.querySelector('.chat-message[data-message-id="' + String(messageId).replace(/"/g, '') + '"]');
        };
        var el = find();
        var guard = 0;
        var sameChat = _sameChat();
        while (!el && guard < 40 && _currentChannel && sameChat() && _oldestSeq > 1 && (!seq || _oldestSeq > seq)) {
            if (_loadingMore) { await new Promise(function (r) { setTimeout(r, 80); }); guard++; continue; }
            var before = _oldestSeq;
            await _loadOlderMessages();
            guard++;
            el = find();
            if (_oldestSeq === before) break;
        }
        if (!el || !sameChat()) return false;
        document.querySelectorAll('.chat-message.search-highlight').forEach(function (m) { m.classList.remove('search-highlight'); });
        el.classList.add('search-highlight');
        _holdJump(messageId);
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(function () { el.classList.remove('search-highlight'); }, 3500);
        return true;
    }

    async function _unpinFromPanel(messageId) {
        if (!_currentChannel) return;
        try {
            await _api('DELETE', '/channels/' + _currentChannel.id + '/pinned/' + messageId);
            await _refreshPinnedMessages();
            if (_chatPanelState.active === 'pins') await _renderPinnedPanel();
        } catch (err) {
            console.error('[Chat] Unpin error:', err);
            if (typeof showNotification === 'function') {
                showNotification(err && err.status === 403 ? 'Немає прав відкріпити це повідомлення' : 'Не вдалося відкріпити повідомлення', 'error');
            }
        }
    }

    function _pinnedListHtml(pinned) {
        var chat = _messageMenuChat();
        var html = '<ul class="chat-pinned-list" role="list">';
        pinned.forEach(function (msg) {
            var time = _chatDateText(msg.createdAt, { day: 'numeric', month: 'short' });
            html += '<li class="chat-pinned-item" data-message-id="' + _esc(String(msg.id)) + '" data-seq="' + _esc(String(msg.seq || '')) + '"' +
                (msg.threadRootId ? ' data-thread-root="' + _esc(String(msg.threadRootId)) + '"' : '') + '>' +
                '<button type="button" class="chat-pinned-jump" data-pinned-jump aria-label="Перейти до повідомлення">' +
                    '<span class="chat-pinned-author">' + _esc(msg.displayName || msg.username || '') + ' <span class="chat-pinned-date">' + _esc(time) + '</span></span>' +
                    '<span class="chat-pinned-text">' + _esc(_pinnedItemText(msg)) + '</span>' +
                '</button>' +
                (ChatUiHelpers.canPinMessage(String(msg.userId) === String(_currentUserId), chat)
                    ? '<button type="button" class="chat-pinned-unpin" data-pinned-unpin aria-label="Відкріпити повідомлення">Відкріпити</button>' : '') +
            '</li>';
        });
        return html + '</ul>';
    }

    async function _renderPinnedPanel() {
        var body = document.getElementById('chatInfoPanelBody');
        if (!body || !_currentChannel) return;
        body.innerHTML = '<div class="chat-pinned-empty">Завантаження...</div>';
        try {
            var pinned = await _refreshPinnedMessages();
            if (!pinned || pinned.length === 0) {
                body.innerHTML = '<div class="chat-pinned-empty">Немає закріплених повідомлень</div>';
                return;
            }
            body.innerHTML = _pinnedListHtml(pinned);
        } catch (err) {
            body.innerHTML = '<div class="chat-pinned-empty chat-pinned-error">Помилка завантаження</div>';
        }
    }

    (function _bindPinnedPanelActions() {
        var onClick = async function (e) {
            var item = e.target.closest && e.target.closest('.chat-pinned-item');
            if (!item) return;
            var id = item.dataset.messageId;
            if (e.target.closest('[data-pinned-unpin]')) {
                await _unpinFromPanel(id);
                return;
            }
            if (e.target.closest('[data-pinned-jump]')) {
                if (item.dataset.threadRoot) {
                    // A pinned reply is read in its thread, which takes the place of this panel.
                    await _openSearchHit({ id: id, channelId: _currentChannel.id, threadRootId: item.dataset.threadRoot });
                    return;
                }
                var ok = await _jumpToMessage(id, parseInt(item.dataset.seq, 10) || 0);
                if (!ok && typeof showNotification === 'function') showNotification('Повідомлення не знайдено в історії', 'error');
                // On a phone the panel covers the chat: close it so the jump is visible.
                if (ok && _chatPanelState.active && _isPhoneLayout()) _closeChatPanelsFromUser();
            }
        };
        var el = document.getElementById('chatInfoPanelBody');
        if (el) el.addEventListener('click', onClick);
    })();

    document.addEventListener('chat:unpin', function (e) {
        if (e && e.detail) _unpinFromPanel(e.detail.messageId);
    });

    // Wallpaper: every chat has its own. It is picked automatically from the chat name and type
    // (so a chat is recognisable at a glance); a manual choice is kept on this device for that chat only.
    var CHAT_WALLPAPERS = [
        { id: 'default', label: 'Без фону' },
        { id: 'calm', label: 'Спокійний' },
        { id: 'park', label: 'Парк' },
        { id: 'party', label: 'Свято' },
        { id: 'animators', label: 'Аніматори' },
        { id: 'play', label: 'Програми' },
        { id: 'kitchen', label: 'Кухня' },
        { id: 'schedule', label: 'Графік' },
        { id: 'rooms', label: 'Зали' },
        { id: 'admin', label: 'Адміни' },
        { id: 'money', label: 'Фінанси' },
        { id: 'decor', label: 'Декор' },
        { id: 'supply', label: 'Склад' },
        { id: 'tech', label: 'Звук і світло' }
    ];
    // Themes handed out by name hash to chats that match no topic.
    var CHAT_WALLPAPER_POOL = ['park', 'party', 'animators', 'play', 'kitchen', 'schedule', 'rooms', 'admin', 'money', 'decor', 'supply', 'tech'];
    // First match wins; the text is the chat name plus slug, lower-cased.
    var CHAT_WALLPAPER_TOPICS = [
        [/кух|кафе|їдал|меню|піц|торт|кондит/, 'kitchen'],
        [/аніматор|ведуч|шоу|сценар/, 'animators'],
        [/графік|змін|розклад|чергув/, 'schedule'],
        [/адмін|ресеп|рецеп|прийом|гост/, 'admin'],
        [/каса|фінанс|бухгал|оплат|зарплат|гроші|виручк/, 'money'],
        [/склад|закуп|постач|товар|доставк/, 'supply'],
        [/декор|реквізит|(^|\s)арт|дизайн|оформл|кулі|(^|\s)шари/, 'decor'],
        [/звук|світл|техні|діджей|\bdj\b|сцен/, 'tech'],
        [/програм|квест|квіз|(^|\s)гра(\s|$)|ігр|атракц/, 'play'],
        [/свят|день народ|випуск|вечірк|подія|event-|birthday/, 'party'],
        [/зал|кімнат|room|простір|лофт/, 'rooms'],
        [/парк|двір|вулиц|загальн|general|команда|новин/, 'park']
    ];
    var CHAT_WALLPAPER_CH_PREFIX = 'chat_wallpaper_ch_';
    var _wallpaperBtn = document.getElementById('chatWallpaperBtn');
    var _wallpaperPopup = null;
    var _userPrefs = null;

    // Older builds saved other ids; map them to the closest current theme.
    function _normalizeWallpaper(id) {
        var value = String(id || '').trim();
        var legacy = { dino: 'park', space: 'calm', sea: 'calm', sweets: 'kitchen', genix: 'calm', dots: 'calm', grid: 'calm', tint: 'calm', geometric: 'calm' };
        if (legacy[value]) value = legacy[value];
        return CHAT_WALLPAPERS.some(function (wp) { return wp.id === value; }) ? value : '';
    }

    function _wallpaperHash(text) {
        var h = 2166136261;
        for (var i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
        return (h >>> 0);
    }

    // Deterministic: the same chat always gets the same theme, on every device.
    function _autoWallpaper(channel) {
        if (!channel) return 'calm';
        if (_isAssistantDialogChannel(channel) || channel.isDm) return 'calm';
        var type = String(channel.type || '').toLowerCase();
        var text = (String(channel.name || '') + ' ' + String(channel.slug || '')).toLowerCase();
        if (type === 'booking') return 'party';
        if (type === 'room') return 'rooms';
        for (var i = 0; i < CHAT_WALLPAPER_TOPICS.length; i++) {
            if (CHAT_WALLPAPER_TOPICS[i][0].test(text)) return CHAT_WALLPAPER_TOPICS[i][1];
        }
        var key = String(channel.slug || channel.id || channel.name || '');
        return CHAT_WALLPAPER_POOL[_wallpaperHash(key) % CHAT_WALLPAPER_POOL.length];
    }

    function _wallpaperOverride(channel) {
        if (!channel || channel.id == null) return '';
        try { return _normalizeWallpaper(localStorage.getItem(CHAT_WALLPAPER_CH_PREFIX + channel.id)); } catch (e) { return ''; }
    }

    function _getWallpaper(channel) {
        var ch = channel || _currentChannel;
        return _wallpaperOverride(ch) || _autoWallpaper(ch);
    }

    // The old single wallpaper applied to every chat; drop it so each chat can have its own.
    function _migrateLegacyWallpaperStorage() {
        try {
            var stale = [];
            for (var i = 0; i < localStorage.length; i++) {
                var key = localStorage.key(i);
                if (key === 'chatWallpaper' || key === 'chat_wallpaper' || key === 'chat_send_effect' || (key && key.indexOf('chatWallpaper_ch_') === 0)) stale.push(key);
            }
            stale.forEach(function (key) { localStorage.removeItem(key); });
        } catch (e) { /* storage unavailable */ }
    }

    function _applyWallpaper() {
        var layer = document.getElementById('chatWallpaper');
        if (layer) layer.setAttribute('data-wallpaper', _getWallpaper());
    }

    // id 'auto' clears this chat's manual choice.
    function _setWallpaper(id) {
        if (!_currentChannel || _currentChannel.id == null) return;
        var wp = id === 'auto' ? '' : _normalizeWallpaper(id);
        try {
            if (wp) localStorage.setItem(CHAT_WALLPAPER_CH_PREFIX + _currentChannel.id, wp);
            else localStorage.removeItem(CHAT_WALLPAPER_CH_PREFIX + _currentChannel.id);
        } catch (e) { /* storage unavailable */ }
        _applyWallpaper();
    }

    function _closeWallpaperPicker() {
        if (!_wallpaperPopup) return false;
        _wallpaperPopup.remove();
        _wallpaperPopup = null;
        if (_wallpaperBtn) _wallpaperBtn.setAttribute('aria-expanded', 'false');
        return true;
    }

    function _toggleWallpaperPicker() {
        if (_closeWallpaperPicker()) return;
        var override = _wallpaperOverride(_currentChannel);
        var current = override || 'auto';
        var picks = [{ id: 'auto', label: 'Авто' }].concat(CHAT_WALLPAPERS);
        _wallpaperPopup = document.createElement('div');
        _wallpaperPopup.className = 'chat-wallpaper-popup';
        _wallpaperPopup.setAttribute('role', 'dialog');
        _wallpaperPopup.setAttribute('aria-label', 'Фон чату');
        _wallpaperPopup.innerHTML =
            '<div class="chat-wallpaper-popup-title">Фон чату</div>' +
            '<div class="chat-wallpaper-picker">' +
                picks.map(function (wp) {
                    var swatchId = wp.id === 'auto' ? _autoWallpaper(_currentChannel) : wp.id;
                    return '<button type="button" class="chat-wallpaper-option' + (wp.id === current ? ' active' : '') + '" data-wp="' + wp.id + '" aria-pressed="' + (wp.id === current) + '">' +
                        '<span class="chat-wallpaper-swatch" data-wallpaper="' + swatchId + '" aria-hidden="true"></span>' +
                        '<span class="chat-wallpaper-label">' + _esc(wp.label) + '</span>' +
                    '</button>';
                }).join('') +
            '</div>';

        if (_wallpaperBtn) {
            // On narrow screens the button lives in the "more" menu; anchor to that menu button instead.
            var anchor = _wallpaperBtn.getClientRects().length ? _wallpaperBtn : (document.getElementById('chatMoreBtn') || _wallpaperBtn);
            var rect = anchor.getBoundingClientRect();
            _wallpaperPopup.style.top = (rect.bottom + 8) + 'px';
            _wallpaperPopup.style.right = Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - 308)) + 'px';
            _wallpaperBtn.setAttribute('aria-expanded', 'true');
        }
        document.body.appendChild(_wallpaperPopup);
        _keepPopupInView(_wallpaperPopup, { shrink: true });

        _wallpaperPopup.querySelectorAll('.chat-wallpaper-option').forEach(function (opt) {
            opt.addEventListener('click', function () {
                var wp = opt.dataset.wp;
                _setWallpaper(wp);
                _wallpaperPopup.querySelectorAll('.chat-wallpaper-option').forEach(function (o) {
                    var active = o.dataset.wp === wp;
                    o.classList.toggle('active', active);
                    o.setAttribute('aria-pressed', String(active));
                });
            });
        });

        setTimeout(function () {
            document.addEventListener('click', function closeWp(e) {
                if (_wallpaperPopup && !_wallpaperPopup.contains(e.target) && e.target !== _wallpaperBtn) {
                    _closeWallpaperPicker();
                    document.removeEventListener('click', closeWp);
                }
            });
        }, 100);
    }

    if (_wallpaperBtn) {
        _wallpaperBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            _toggleWallpaperPicker();
        });
    }

    async function _loadMyPreferences() {
        try {
            var data = await _api('GET', '/preferences');
            _userPrefs = data.preferences || {};
            if (_userPrefs.accent_color) {
                document.documentElement.style.setProperty('--chat-accent', _userPrefs.accent_color);
            }
        } catch (e) { /* preferences are optional */ }
    }

    _migrateLegacyWallpaperStorage();
    _applyWallpaper();
    setTimeout(_loadMyPreferences, 500);

    // The response belongs to the requested channel, even if another chat is now open.
    async function _setChannelMuted(channelId, muted, period) {
        var result = await _api('PUT', '/channels/' + channelId + '/mute', period ? { muted: muted, period: period } : { muted: muted });
        if (!result || typeof result.muted !== 'boolean') throw new Error('Missing channel mute state');
        var listed = _findChannel(channelId);
        [listed, _isOpenChannel(channelId) ? _currentChannel : null].forEach(function (ch) {
            if (ch) { ch.muted = result.muted; ch.mutedUntil = result.mutedUntil || null; }
        });
        if (_isOpenChannel(channelId)) _paintMuteState();
        _renderChannels();
        return result;
    }

    // A silence for a time ends on the page at the same moment as on the server.
    var _unmuteTimer = null;
    function _watchTimedMutes() {
        clearTimeout(_unmuteTimer);
        var next = Infinity;
        (_channels || []).concat(_currentChannel || []).forEach(function (ch) {
            if (!ch.muted || !ch.mutedUntil) return;
            var ends = new Date(ch.mutedUntil).getTime();
            if (ends > Date.now()) { next = Math.min(next, ends); return; }
            ch.muted = false;
            ch.mutedUntil = null;
            if (_isOpenChannel(ch.id)) _paintMuteState();
        });
        // A timer longer than about 24 days would fire at once.
        if (next < Infinity) _unmuteTimer = setTimeout(_watchTimedMutes, Math.min(next - Date.now() + 500, 86400000));
    }
    document.addEventListener('visibilitychange', _watchTimedMutes); // a sleeping phone stops timers

    // How long to be silent. `onDone` runs after a choice was saved.
    function _muteChoices(channel, onDone) {
        var box = document.createElement('div');
        box.className = 'chat-mute-choices';
        var add = function (period, label, note) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chat-schedule-option';
            btn.dataset.period = period;
            btn.innerHTML = label + '<span class="chat-schedule-time">' + _esc(note || '') + '</span>';
            btn.addEventListener('click', async function () {
                if (btn.getAttribute('aria-disabled') === 'true') { showNotification(btn.dataset.why, 'info'); return; }
                try {
                    var result = await _setChannelMuted(channel.id, true, period === 'always' ? null : period);
                    onDone();
                    showNotification(result.mutedUntil ? 'Без звуку до ' + _kyivShort(new Date(result.mutedUntil)) : 'Звук цього чату вимкнено', 'success');
                } catch (err) {
                    console.error('[Chat] Mute error:', err);
                    showNotification(err && err.code === 'no_next_shift' ? err.message : 'Не вдалося змінити сповіщення. Спробуйте ще раз', 'error');
                }
            });
            box.appendChild(btn);
            return btn;
        };
        add('hour', 'На годину');
        add('tomorrow', 'До завтра');
        var shift = add('shift', 'До моєї зміни');
        add('always', 'Без строку');
        _api('GET', '/mute-times').then(function (times) {
            Object.keys(times || {}).forEach(function (period) {
                var note = box.querySelector('[data-period="' + period + '"] .chat-schedule-time');
                if (note && times[period]) note.textContent = 'до ' + _kyivShort(new Date(times[period]));
            });
            if (!times || times.shift) return;
            shift.setAttribute('aria-disabled', 'true');
            shift.dataset.why = 'У графіку немає твоєї наступної зміни. Вибери інший строк.';
            shift.querySelector('.chat-schedule-time').textContent = 'у графіку немає';
        }).catch(function () { /* the choices work without the times */ });
        return box;
    }

    function _openMutePopup() {
        var moreBtn = document.getElementById('chatMoreBtn');
        var host = moreBtn && moreBtn.closest('.chat-more-wrapper');
        if (!_currentChannel || !host) return;
        var popup = document.createElement('div');
        popup.className = 'chat-scheduled-popup chat-mute-popup';
        popup.setAttribute('aria-label', 'На який час вимкнути звук чату');
        popup.innerHTML = '<div class="chat-schedule-header">Вимкнути звук чату. Згадки приходитимуть</div>';
        popup.appendChild(_muteChoices(_currentChannel, function () { _closeSchedulePopup(true); }));
        _openSchedulePopup(popup, host, moreBtn);
    }

    async function _toggleChannelPinned(ch, button) {
        var sameChat = _sameChat();
        var startedFocused = document.activeElement === button;
        var pinned = !ch.pinned;
        try {
            var result = await _api('PUT', '/channels/' + ch.id + '/list-pin', { pinned: pinned });
            var listed = _channels.find(function (c) { return String(c.id) === String(ch.id); });
            if (listed) listed.pinned = !!(result && result.pinned);
            // Restore focus only if this redraw displaced the original button.
            var restoreFocus = startedFocused && sameChat() && document.activeElement === button;
            _renderChannels();
            if (!restoreFocus || document.activeElement !== document.body) return;
            var pinBtn = document.querySelector('#chatChannelsList .chat-channel-item[data-channel-id="' + ch.id + '"] .chat-channel-pin');
            if (pinBtn) pinBtn.focus();
        } catch (err) {
            console.error('[Chat] Pin channel error:', err);
            showNotification(pinned ? 'Не вдалося закріпити чат' : 'Не вдалося відкріпити чат', 'error');
        }
    }

    // Mute button
    var _muteBtn = document.getElementById('chatMuteBtn');

    // One place for the mute state of the open chat: the crossed-out bell in the header
    // (shown only while muted) and the «Ще» entry, which always names what it will do.
    function _paintMuteState() {
        var muted = Boolean(_currentChannel && _currentChannel.muted);
        var until = muted && _currentChannel.mutedUntil ? ' до ' + _kyivShort(new Date(_currentChannel.mutedUntil)) : '';
        var label = muted ? 'Увімкнути сповіщення для цього чату' : 'Вимкнути сповіщення для цього чату';
        if (_muteBtn) {
            _muteBtn.classList.toggle('active', !!muted);
            _muteBtn.classList.toggle('muted-bell', !!muted);
            _muteBtn.title = muted ? 'Сповіщення вимкнено' + until + '. ' + label : label;
            _muteBtn.setAttribute('aria-label', _muteBtn.title);
        }
        var menuItem = document.getElementById('chatMoreMute');
        if (menuItem) menuItem.textContent = label;
        var toggle = document.getElementById('_infoPanelMute');
        if (toggle) toggle.checked = !muted;
        var note = document.getElementById('_infoPanelMuteNote');
        if (note) note.textContent = until ? 'Без звуку' + until : '';
    }
    if (_muteBtn) {
        _muteBtn.addEventListener('click', async function () {
            if (!_currentChannel) return;
            if (!_currentChannel.muted) { _openMutePopup(); return; }
            try {
                await _setChannelMuted(_currentChannel.id, false);
            } catch (err) {
                console.error('[Chat] Mute error:', err);
                if (typeof showNotification === 'function') showNotification('Не вдалося змінити сповіщення. Спробуйте ще раз', 'error');
            }
        });
    }

    // Context menu (right-click on messages)
    var _contextMenu = document.getElementById('chatContextMenu');
    var _contextReactions = document.getElementById('chatContextReactions');
    // One owner for the quick bar, message menu and reaction picker. A hover
    // never takes a history entry. A tap or keyboard opening participates in ChatLayers.
    var _messageSurface = null;
    var _cancelMessagePress = function () {};
    var _returningToMessage = false;
    var _extra = document.getElementById('chatContextExtra');
    var _moreActions = document.getElementById('chatContextMore');

    function _validMessage(el) {
        return el && el.isConnected && _currentChannel && el.dataset.messageId && el.dataset.messageId !== 'null' &&
            !el.matches('.is-pending,.is-failed,.is-deleted') &&
            (!el.dataset.messageChannel || el.dataset.messageChannel === String(_currentChannel.id));
    }

    function _closeMessageSurface(restore) {
        _cancelMessagePress();
        if (!_messageSurface && !_reactionDetailTimeout && !_activeReactionDetail) return;
        clearTimeout(_reactionDetailTimeout);
        _reactionDetailTimeout = null;
        if (_activeReactionDetail) _activeReactionDetail.remove();
        _activeReactionDetail = null;
        var current = _messageSurface;
        if (!current) return;
        _messageSurface = null;
        current.el.classList.remove('show-actions');
        if (current.node === _contextMenu) {
            _contextMenu.style.display = 'none';
            _contextReactions.hidden = true;
            _messagesEl.classList.remove('has-message-menu');
            current.el.classList.remove('has-menu');
            current.el.querySelector('.chat-bubble').style.translate = '';
            _extra.hidden = true;
            _moreActions.setAttribute('aria-expanded', 'false');
            var trigger = current.el.querySelector('.chat-msg-actions [data-action="more"]');
            if (trigger) trigger.setAttribute('aria-expanded', 'false');
        } else if (current.node.classList.contains('chat-emoji-picker')) current.node.remove();
        else if (current.node.classList.contains('chat-quote-picker')) {
            _growMessage(current.el, function () {
                current.node.remove();
                current.el.classList.remove('is-picking-quote');
            });
        }
        if (!current.hover && current.node.classList.contains('chat-msg-actions') && _chatLayers) {
            setTimeout(_chatLayers.sync, 0);
        }
        if (restore && _validMessage(current.el)) {
            _returningToMessage = true;
            current.el.focus({ preventScroll: true });
            _returningToMessage = false;
        }
    }

    // A queued scroll can arrive after opening, even before the first paint.
    // Ignore it only for a known source with unchanged offsets and anchor.
    function _menuScrollGuard(anchor) {
        var rect = anchor.getBoundingClientRect();
        var offsets = new Map();
        [anchor, _messagesEl, channelsList].forEach(function (el) {
            for (; el && !offsets.has(el); el = el.parentElement) {
                offsets.set(el, { x: el.scrollLeft, y: el.scrollTop });
            }
        });
        return function (target) {
            var source = target === document ? document.scrollingElement || document.documentElement : target;
            var start = offsets.get(source);
            if (!start || !anchor.isConnected || start.x !== source.scrollLeft || start.y !== source.scrollTop) return false;
            var now = anchor.getBoundingClientRect();
            return now.left === rect.left && now.top === rect.top;
        };
    }

    function _claimMessage(el, node, hover) {
        _closeMessageSurface(false);
        if (!hover) {
            _closeChatMoreMenu(false);
            _closeStatusPicker(false);
            _closeWallpaperPicker();
            _closeSchedulePopup(false);
            _closeComposerPickers();
            _closeMentionPopup();
            _closeSlashPopup();
        }
        _messageSurface = { el: el, node: node, hover: hover, id: el.dataset.messageId, sameScroll: _menuScrollGuard(el) };
    }

    function _inMessageSurface(target) {
        return _messageSurface.node.contains(target) ||
            (_messageSurface.node === _contextMenu && _contextReactions.contains(target));
    }

    function _messageOutside(e) {
        var current = _messageSurface;
        if (!current || _inMessageSurface(e.target)) return;
        if (current.node.classList.contains('chat-msg-actions') && current.el === e.target) return;
        _closeMessageSurface(false);
    }
    ['pointerdown', 'click', 'focusin'].forEach(function (name) {
        document.addEventListener(name, _messageOutside, true);
    });
    function _dismissMessage() { _closeMessageSurface(false); }
    function _resetChatMenus(feedOnly) {
        _dismissMessage();
        // «Ще» hangs on the header: the feed moving under it (photos of an album load) is no reason to close it.
        if (feedOnly !== true) _closeChatMoreMenu(false);
        _closeStatusPicker(false);
        _closeWallpaperPicker();
        _closePlusMenu(false);
    }
    window.addEventListener('scroll', function (e) {
        if (_messageSurface && _inMessageSurface(e.target)) return;
        if (e.target !== document && e.target !== document.body && e.target !== document.documentElement &&
            !(e.target.closest && e.target.closest('#chatMessages,#chatChannelsList,.chat-layout'))) return;
        if (e.target.closest && e.target.closest('#chatMoreMenu,#chatStatusPicker,.chat-wallpaper-popup,#chatPlusMenu')) return;
        if (_messageSurface && _messageSurface.sameScroll(e.target)) return;
        if (_plusScrollGuard && _plusScrollGuard(e.target)) return;
        _resetChatMenus(e.target === _messagesEl);
    }, true);
    ['resize', 'orientationchange', 'pagehide', 'chat:channel-selected'].forEach(function (name) {
        window.addEventListener(name, _resetChatMenus);
    });
    document.addEventListener('visibilitychange', function () { if (document.hidden) _resetChatMenus(); });
    document.addEventListener('pointerdown', function (e) {
        if (!e.target.closest('.chat-more-wrapper')) _closeChatMoreMenu(false);
        if (!e.target.closest('#chatStatusPicker,#chatStatusBtn')) _closeStatusPicker(false);
        if (!e.target.closest('.chat-wallpaper-popup,#chatWallpaperBtn')) _closeWallpaperPicker();
        if (!e.target.closest('#chatPlusMenu,#chatPlusBtn')) _closePlusMenu(false);
    }, true);

    // The buttons sit above the message (CSS); where the feed has no room there, they go under it.
    function _placeQuickActions(el, bar) {
        bar.classList.remove('is-below', 'is-over');
        var feed = _messagesEl.getBoundingClientRect();
        var bubble = el.querySelector('.chat-bubble').getBoundingClientRect();
        var room = bar.offsetHeight + 4;
        if (bubble.top - feed.top >= room) return;
        bar.classList.add(feed.bottom - bubble.bottom >= room ? 'is-below' : 'is-over');
    }

    function _showQuickActions(el, hover) {
        if (!_validMessage(el) || _returningToMessage || _isSelecting()) return;
        if (_messageSurface && (_messageSurface.el === el || (hover && !_messageSurface.hover))) return;
        if (hover && (_plusMenuIsOpen() || !document.getElementById('chatMoreMenu').hidden ||
            _isElementVisible(_statusPicker) || _wallpaperPopup || _emojiPanelOpen || _stickerPanelOpen || _gifPanelOpen ||
            document.querySelector('.chat-schedule-popup,.chat-scheduled-popup,.chat-mention-popup.visible') || _slashOpen())) return;
        var bar = el.querySelector('.chat-msg-actions');
        if (!bar) return;
        _claimMessage(el, bar, hover);
        el.classList.add('show-actions');
        _placeQuickActions(el, bar);
        _keepPopupInView(bar, { maxDrop: 30, avoid: _scrollBottomBtn });
        if (!hover && _chatLayers) _chatLayers.sync();
    }


    document.addEventListener('contextmenu', function (e) {
        var msgEl = e.target && e.target.closest ? e.target.closest('.chat-message') : null;
        if (!msgEl || !_currentChannel || !_contextMenu) return;
        // A deleted message has no actions: the browser's own menu may open instead.
        if (!_validMessage(msgEl)) { _dismissMessage(); return; }
        e.preventDefault();
        // Android asks for the menu itself, sometimes before our own long press.
        _openMessageContextMenu(msgEl, { clientX: e.clientX, clientY: e.clientY, beside: e.pointerType === 'touch', photo: e.target });
    });

    // Touch screens have no right click (iOS Safari never fires contextmenu):
    // a long press on a message opens the same menu.
    (function _watchMessageLongPress() {
        var container = document.getElementById('chatMessages');
        if (!container) return;
        var timer = null, startX = 0, startY = 0, suppressClick = false;
        function cancel() { if (timer) { clearTimeout(timer); timer = null; } }
        _cancelMessagePress = cancel;
        container.addEventListener('touchstart', function (e) {
            suppressClick = false;
            if (!e.touches || e.touches.length !== 1) return cancel();
            var target = e.target && e.target.closest ? e.target : null;
            var msgEl = target ? target.closest('.chat-message') : null;
            if (!msgEl || !msgEl.dataset.messageId || msgEl.dataset.messageId === 'null') return;
            if (msgEl.classList.contains('is-deleted')) return;
            if (target.closest('a, button, input, .chat-voice-player')) return;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            cancel();
            timer = setTimeout(function () {
                timer = null;
                if (!_validMessage(msgEl)) return;
                suppressClick = true;
                if (navigator.vibrate) { try { navigator.vibrate(10); } catch (_) {} }
                _openMessageContextMenu(msgEl, { clientX: startX, clientY: startY, beside: true, photo: target });
            }, 450);
        }, { passive: true });
        container.addEventListener('touchmove', function (e) {
            if (!timer || !e.touches || !e.touches[0]) return;
            if (Math.abs(e.touches[0].clientX - startX) > 10 || Math.abs(e.touches[0].clientY - startY) > 10) cancel();
        }, { passive: true });
        container.addEventListener('touchend', function (e) {
            cancel();
            // A synthetic click can land on the newly opened menu instead of the bubble.
            // Consume only the release of this completed long press, never the next tap.
            if (!suppressClick) return;
            if (e.cancelable) e.preventDefault();
            setTimeout(function () { suppressClick = false; }, 350);
        }, { passive: false });
        container.addEventListener('touchcancel', cancel, { passive: true });
        // The click that ends a long press must not close the menu or open a photo.
        container.addEventListener('click', function (e) {
            if (!suppressClick) return;
            suppressClick = false;
            e.preventDefault();
            e.stopPropagation();
        }, true);
    })();

    // What the open chat allows this person, for the message menu and the pinned list.
    function _messageMenuChat() {
        var channel = _currentChannel || {};
        return {
            isDm: !!channel.isDm,
            canPurchase: typeof canAccess === 'function' && canAccess('warehouse.procurement.manage') && getLegacyBusinessSurfaceAvailability('contractors_procurement').available,
            readOnly: channel.type === 'crm',
            canModerate: typeof canAccess === 'function' && canAccess('chat.messages.moderate'),
            writeBlocked: _ownMuteUntil[channel.id] > Date.now(),
            canDelegate: _canDelegate
        };
    }

    // «Доручити агенту» (js/agent-delegate.js) is offered only after the server has said that agents are on for this person.
    var _canDelegate = false;
    window.addEventListener('chat:channel-selected', function () {
        if (window.AgentWork) window.AgentWork.available('chat_message').then(function (ready) { _canDelegate = ready; });
    });

    function _messageActions(msgEl) {
        return ChatUiHelpers.messageMenuActions({
            kind: msgEl.classList.contains('media-sticker') ? 'sticker' : msgEl.classList.contains('media-gif') ? 'gif' : msgEl.classList.contains('has-poll') ? 'poll' : msgEl.dataset.request === '1' ? 'request' : '',
            isOwn: msgEl.classList.contains('own'),
            isDeleted: msgEl.classList.contains('is-deleted'),
            isForwarded: msgEl.dataset.forwarded === '1',
            hasThread: !!msgEl.querySelector('.chat-thread-badge'),
            fitsBooking: typeof ChatToBooking !== 'undefined' && ChatToBooking.fits(msgEl)
        }, _messageMenuChat());
    }

    function _openMessageContextMenu(msgEl, e) {
        if (!msgEl || !_currentChannel || !_contextMenu || _isSelecting()) return;
        var msgId = msgEl.dataset.messageId;
        if (!msgId || msgId === 'null') return; // pending/failed local bubble: nothing to act on yet
        var msgUserId = msgEl.dataset.userId;
        var isOwn = msgEl.classList.contains('own');
        var hasThread = !!msgEl.querySelector('.chat-thread-badge');
        var actions = _messageActions(msgEl);
        if (!actions.length || !_validMessage(msgEl)) { _dismissMessage(); return; }
        var canReact = actions.indexOf('react') !== -1;
        // Direct entry (right-click / long press) has no quick bar. Keep fallbacks there.
        if (e.fromQuick) {
            var quick = { reply: 'reply', forward: 'forward', 'create-task': 'ai-task' };
            actions = actions.filter(function (name) {
                if (!quick[name]) return true;
                var button = msgEl.querySelector('.chat-msg-actions [data-action="' + quick[name] + '"]');
                return !button || button.disabled || !button.getClientRects().length;
            });
        }
        _claimMessage(msgEl, _contextMenu, false);
        var opener = msgEl.querySelector('.chat-msg-actions [data-action="more"]');
        if (opener) opener.setAttribute('aria-expanded', 'true');
        _contextMsg = { id: msgId, isOwn: isOwn, el: msgEl, userId: msgUserId };
        _contextMenu.querySelectorAll('[data-action]').forEach(function (item) {
            item.style.display = actions.indexOf(item.dataset.action) === -1 ? 'none' : 'flex';
        });
        _paintQuoteAction(msgEl, actions.indexOf('reply') !== -1);
        // The menu was opened on one photo of an album: that photo can go by itself.
        var photo = e.photo && e.photo.closest && e.photo.closest('[data-album-photo]');
        if (photo && actions.indexOf('delete') !== -1) {
            _contextMsg.photo = photo;
            _contextMenu.querySelector('[data-action="delete-photo"]').style.display = 'flex';
        }
        // A divider belongs to the item below it.
        _contextMenu.querySelectorAll('.chat-context-divider').forEach(function (divider) {
            var next = divider.nextElementSibling;
            divider.style.display = next && next.style.display !== 'none' ? '' : 'none';
        });
        var threadLabel = _contextMenu.querySelector('[data-action="thread"] span');
        if (threadLabel) threadLabel.textContent = hasThread ? 'Відкрити тред' : 'Почати тред';

        _setContextPinActionState(msgId);
        _extra.hidden = true;
        _moreActions.style.display = Array.from(_extra.children).some(function (item) {
            return item.style.display !== 'none';
        }) ? 'flex' : 'none';
        _messageSurface.point = { clientX: e.clientX, clientY: e.clientY, beside: e.beside === true };
        _paintMenuReactions(msgEl, canReact);
        _messagesEl.classList.add('has-message-menu');
        msgEl.classList.add('has-menu');
        _positionChatContextMenu(e, msgEl);
        _contextMenu.scrollTop = 0;
        _contextItems()[0].focus({ preventScroll: true });
    }

    // The person's own reactions are pressed: another tap takes one off.
    function _paintMenuReactions(msgEl, canReact) {
        _contextReactions.hidden = !canReact;
        _contextReactions.replaceChildren();
        if (!canReact) return;
        var own = Array.from(msgEl.querySelectorAll('.chat-reaction-chip.own')).map(function (chip) { return chip.dataset.emoji; });
        ROW_REACTIONS.forEach(function (emoji) {
            var btn = document.createElement('button');
            btn.className = 'chat-emoji-btn';
            _emojiButton(btn, emoji);
            btn.setAttribute('aria-pressed', String(own.indexOf(emoji) !== -1));
            btn.addEventListener('click', function () {
                _closeMessageSurface(true);
                _toggleReaction(msgEl.dataset.messageId, emoji);
            });
            _contextReactions.appendChild(btn);
        });
        var all = document.createElement('button');
        all.type = 'button';
        all.className = 'chat-emoji-btn chat-context-all';
        all.dataset.action = 'react';
        all.title = 'Усі реакції';
        all.setAttribute('aria-label', 'Усі реакції');
        all.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
        all.addEventListener('click', function () {
            _closeMessageSurface(true);
            _reactFromContext();
        });
        _contextReactions.appendChild(all);
    }
    if (_contextReactions) _contextReactions.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        var next = document.activeElement[e.key === 'ArrowRight' ? 'nextElementSibling' : 'previousElementSibling'];
        e.preventDefault();
        if (next) next.focus();
    });

    function _contextItems() {
        return Array.from(_contextMenu.querySelectorAll('button')).filter(function (item) {
            return item.style.display !== 'none' && !item.closest('[hidden]');
        });
    }

    // Context menu action handlers
    if (_contextMenu) {
        _contextMenu.addEventListener('click', function (e) {
            var btn = e.target.closest('.chat-context-item');
            if (!btn || !_contextMsg || !_messageSurface || _messageSurface.node !== _contextMenu) return;
            if (!_validMessage(_contextMsg.el) || _contextMsg.id !== _contextMsg.el.dataset.messageId) return _dismissMessage();
            if (btn === _moreActions) {
                _extra.hidden = !_extra.hidden;
                btn.setAttribute('aria-expanded', String(!_extra.hidden));
                _positionChatContextMenu(_messageSurface.point, _contextMsg.el);
                if (!_extra.hidden) _contextItems()[_contextItems().indexOf(btn) + 1].focus();
                return;
            }
            var action = btn.dataset.action;
            _closeMessageSurface(true);

            switch (action) {
                case 'copy':
                    if (_contextMsg) {
                        var contentEl = _contextMsg.el.querySelector('.chat-bubble-content');
                        var text = _plainMessageText(_contextMsg.el, contentEl).trim();
                        if (text) {
                            navigator.clipboard.writeText(text).then(function() {
                                if (typeof showNotification === 'function') showNotification('Скопійовано', 'success');
                            }).catch(function() {
                                // Fallback
                                var ta = document.createElement('textarea');
                                ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
                                document.body.appendChild(ta); ta.select();
                                try { document.execCommand('copy'); if (typeof showNotification === 'function') showNotification('Скопійовано', 'success'); } catch {}
                                document.body.removeChild(ta);
                            });
                        }
                    }
                    break;
                case 'reply':
                    _startReplyFromContext();
                    break;
                case 'quote-part':
                    _quotePartFromContext();
                    break;
                case 'edit':
                    _startEdit();
                    break;
                case 'pin':
                    _pinFromContext();
                    break;
                case 'delete':
                    _deleteFromContext();
                    break;
                case 'delete-photo':
                    if (_contextMsg.photo) _deleteAlbumPhoto(_contextMsg.photo);
                    break;
                case 'profile':
                    if (_contextMsg && _contextMsg.userId) {
                        _showUserProfile(parseInt(_contextMsg.userId, 10));
                    }
                    break;
                case 'dm':
                    if (_contextMsg && _contextMsg.userId) {
                        _startDm(parseInt(_contextMsg.userId, 10));
                    }
                    break;
                case 'thread':
                    _openThreadFromContext();
                    break;
                case 'forward':
                    _forwardFromContext();
                    break;
                case 'bookmark':
                    _bookmarkFromContext();
                    break;
                case 'readers':
                    _showMessageReaders(_contextMsg.id);
                    break;
                case 'purchase-need':
                    if (_contextMsg) window.location.assign('/warehouse#needs/message-' + _contextMsg.id);
                    break;
                case 'create-task':
                    if (_contextMsg) _createAITaskFromMsg(_contextMsg, _contextMsg.el);
                    break;
                case 'to-booking':
                    ChatToBooking.open(_contextMsg.id, _contextMsg.el);
                    break;
                case 'delegate-agent':
                    if (_contextMsg) void window.AgentWork.openDelegate({ source: { kind: 'chat_message', id: String(_contextMsg.id) } });
                    break;
                case 'select':
                    if (_selection) _selection.start(_contextMsg.el);
                    break;
                case 'remind':
                    _remindFromContext();
                    break;
                case 'mark-important':
                    _markImportant();
                    break;
            }
        });
        _contextMenu.addEventListener('keydown', function (e) {
            var items = _contextItems();
            var i = items.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') i = (i + 1) % items.length;
            else if (e.key === 'ArrowUp') i = (i + items.length - 1) % items.length;
            else if (e.key === 'Home') i = 0;
            else if (e.key === 'End') i = items.length - 1;
            else return;
            e.preventDefault();
            items[i].focus();
        });
    }

    function _startReplyFromContext() {
        if (_contextMsg) _replyToBubble(_contextMsg.el);
    }

    // The menu and the swipe answer a message through here. A deleted message has nothing to answer.
    // ==========================================
    // QUOTE A PART OF A MESSAGE
    // ==========================================

    function _messageRawText(el) {
        var contentEl = el.querySelector('.chat-bubble-content');
        return contentEl ? _plainMessageText(el, contentEl) : '';
    }

    // Text marked with the mouse inside this very message.
    function _selectedPart(el) {
        var selection = window.getSelection && window.getSelection();
        var contentEl = el.querySelector('.chat-bubble-content');
        if (!selection || !contentEl || !contentEl.contains(selection.anchorNode) || !contentEl.contains(selection.focusNode)) return '';
        return ChatUiHelpers.quotedPart(_messageRawText(el), selection.toString());
    }

    function _paintQuoteAction(el, canReply) {
        var item = _contextMenu.querySelector('[data-action="quote-part"]');
        _contextMsg.quote = canReply ? _selectedPart(el) : '';
        item.style.display = _contextMsg.quote || (canReply && ChatUiHelpers.textParts(_messageRawText(el)).length > 1) ? 'flex' : 'none';
        item.querySelector('span').textContent = _contextMsg.quote ? 'Цитувати виділене' : 'Цитувати частину';
    }

    function _quotePartFromContext() {
        if (!_contextMsg) return;
        if (_contextMsg.quote) _replyToBubble(_contextMsg.el, _contextMsg.quote);
        else _pickQuotePart(_contextMsg.el);
    }

    // The message turns into its sentences: a tap on one quotes it.
    function _pickQuotePart(el) {
        var contentEl = _validMessage(el) && el.querySelector('.chat-bubble-content');
        if (!contentEl) return;
        var picker = document.createElement('div');
        picker.className = 'chat-quote-picker';
        picker.setAttribute('role', 'group');
        picker.setAttribute('aria-label', 'Вибери речення для цитати');
        picker.innerHTML = '<div class="chat-quote-title" aria-hidden="true">Вибери речення</div>';
        ChatUiHelpers.textParts(_messageRawText(el)).forEach(function (part) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chat-quote-part';
            btn.textContent = ChatUiHelpers.nameMentions(_clean(part), _mentionName);
            btn.addEventListener('click', function () {
                _closeMessageSurface(false);
                _replyToBubble(el, ChatUiHelpers.quotedPart(_messageRawText(el), part));
            });
            picker.appendChild(btn);
        });
        var cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'chat-quote-cancel';
        cancel.textContent = 'Скасувати';
        cancel.addEventListener('click', function () { _closeMessageSurface(true); });
        picker.appendChild(cancel);

        _closeMessageSurface(false);
        _growMessage(el, function () {
            el.classList.add('is-picking-quote');
            _textBlock(contentEl).before(picker);
        });
        picker.scrollIntoView({ block: 'nearest' });
        _claimMessage(el, picker, false); // after the scroll: a later one closes the list
        picker.querySelector('button').focus({ preventScroll: true });
    }

    function _replyToBubble(el, quote) {
        if (!el.dataset.messageId || el.classList.contains('is-deleted')) return;
        var contentEl = el.querySelector('.chat-bubble-content');
        var usernameEl = el.querySelector('.chat-bubble-username');
        var name = usernameEl ? usernameEl.textContent : '';
        _startReply({
            id: el.dataset.messageId,
            userId: el.dataset.userId,
            // A photo or a sticker has no text block: the stored stand-in («📷 Фото») names it.
            content: contentEl ? contentEl.textContent : (el._rawText || el.dataset.fileName || ''),
            quote: quote || '',
            displayName: name,
            username: name
        });
    }

    // Thread support
    var _threadPanel = document.getElementById('chatThreadPanel');
    var _threadRoot = document.getElementById('chatThreadRoot');
    var _threadMessages = document.getElementById('chatThreadMessages');
    var _threadInput = document.getElementById('chatThreadInput');
    var _threadSendBtn = document.getElementById('chatThreadSendBtn');
    var _threadClose = document.getElementById('chatThreadClose');
    var _threadBack = document.getElementById('chatThreadBack');
    var _threadLayout = _threadPanel && _threadPanel.closest('.chat-layout');
    var _currentThreadId = null;

    async function _openThreadFromContext() {
        if (!_contextMsg) return;
        _openThread(_contextMsg.id, _contextMsg.el);
    }

    function _threadCountLabel(count) {
        return count + ' ' + _pluralize(count, 'відповідь', 'відповіді', 'відповідей');
    }

    function _threadBadgeHtml(messageId, count) {
        return '<button type="button" class="chat-thread-badge" data-thread-id="' + _esc(String(messageId)) + '" data-count="' + count + '">' +
            _threadCountLabel(count) + '</button>';
    }

    // The counter under a message: added with the first reply, gone with the last one.
    function _setThreadCount(rootId, count) {
        var rootEl = _bubbleById(rootId);
        if (!rootEl) return;
        var badge = rootEl.querySelector('.chat-thread-badge');
        if (!(count > 0)) {
            if (badge) badge.remove();
            return;
        }
        if (badge) {
            badge.dataset.count = count;
            badge.textContent = _threadCountLabel(count);
            return;
        }
        var insertPoint = rootEl.querySelector('.chat-reactions') || rootEl.querySelector('.chat-msg-actions');
        if (!insertPoint) return;
        insertPoint.insertAdjacentHTML('beforebegin', _threadBadgeHtml(rootId, count));
        _bindThreadBadge(rootEl);
    }

    function _bindThreadBadge(msgEl) {
        var badge = msgEl.querySelector('.chat-thread-badge');
        if (badge) badge.addEventListener('click', function () { _openThread(msgEl.dataset.messageId, msgEl); });
    }

    function _bubbleById(messageId) {
        return document.querySelector('.chat-message[data-message-id="' + String(messageId).replace(/"/g, '') + '"]');
    }

    // One reply in the panel. It can arrive from the request and from the socket: shown once.
    function _appendThreadMessage(reply) {
        if (!_threadMessages || !reply) return;
        var shown = Array.prototype.some.call(_threadMessages.children, function (node) {
            return node.dataset.threadMessageId === String(reply.id);
        });
        if (shown) return;
        var div = document.createElement('div');
        div.className = 'chat-thread-msg' + (String(reply.userId) === String(_currentUserId) ? ' own' : '');
        div.dataset.threadMessageId = reply.id;
        div.innerHTML = '<span class="chat-thread-msg-user">' + _esc(reply.displayName || reply.username) + '</span> ' +
            '<span class="chat-thread-msg-text">' + (reply.deletedAt ? DELETED_TEXT : _formatContent(reply.content)) + '</span>' +
            '<span class="chat-thread-msg-time">' + _chatDateText(reply.createdAt, { hour: '2-digit', minute: '2-digit' }) + '</span>';
        _threadMessages.appendChild(div);
        _threadMessages.scrollTop = _threadMessages.scrollHeight;
    }

    function _showThreadState(text, retry) {
        if (!_threadMessages) return;
        var old = _threadMessages.querySelector('.chat-thread-state');
        if (old) old.remove();
        if (!text) return;
        var state = document.createElement('div');
        state.className = 'chat-thread-state';
        state.setAttribute('role', 'status');
        state.textContent = text;
        if (retry) {
            var button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Спробувати ще раз';
            button.addEventListener('click', retry);
            state.appendChild(button);
        }
        _threadMessages.appendChild(state);
    }

    // Resolves to true once the replies are on screen.
    async function _openThread(messageId, msgEl) {
        if (!_threadPanel) return false;
        _resetChatMenus();
        _closeInfoPanel();
        // Each thread keeps its own unfinished reply.
        _composerSaveThread();
        _currentThreadId = messageId;
        if (_threadInput) {
            var threadDraft = _composerStore.load(_composerThreadKey(messageId));
            _threadInput.value = threadDraft ? threadDraft.text : '';
            _paintDraft(_threadInput);
            _composerPaintConflict(_threadInput, _composerThreadKey(messageId), threadDraft && threadDraft.conflict);
        }

        // Show root message
        if (_threadRoot && msgEl) {
            var contentEl = msgEl.querySelector('.chat-bubble-content');
            var userEl = msgEl.querySelector('.chat-bubble-username');
            _threadRoot.innerHTML = '<div class="chat-thread-root-user">' + _esc(userEl ? userEl.textContent : '') + '</div>' +
                '<div class="chat-thread-root-text">' + (contentEl ? contentEl.innerHTML : _esc(msgEl.dataset.fileName || 'Вкладення')) + '</div>';
        }
        if (_threadMessages) _threadMessages.innerHTML = '';
        _threadPanel.style.display = 'flex';
        if (_threadLayout) _threadLayout.classList.add('chat-thread-open');
        // On a phone a focused field would bring the keyboard up over the thread the person came to read.
        (_threadInput && !_isTouchScreen() ? _threadInput : _threadPanel).focus({ preventScroll: true });
        return _loadThreadReplies(messageId);
    }

    async function _loadThreadReplies(messageId) {
        _showThreadState('Завантаження…');
        var replies;
        try {
            replies = await _api('GET', '/messages/' + messageId + '/thread');
        } catch (err) {
            console.error('[Chat] Thread load error:', err);
            if (String(_currentThreadId) !== String(messageId)) return false;
            _showThreadState('Не вдалося завантажити відповіді.', function () { _loadThreadReplies(messageId); });
            return false;
        }
        // Another thread may be open by the time this one answers.
        if (String(_currentThreadId) !== String(messageId) || !_threadMessages) return false;
        _showThreadState(null);
        // Replies that came over the socket meanwhile are newer than this answer.
        var early = Array.prototype.slice.call(_threadMessages.children);
        _threadMessages.innerHTML = '';
        (replies || []).forEach(_appendThreadMessage);
        early.forEach(function (node) {
            var known = Array.prototype.some.call(_threadMessages.children, function (other) {
                return other.dataset.threadMessageId === node.dataset.threadMessageId;
            });
            if (!known) _threadMessages.appendChild(node);
        });
        _threadMessages.scrollTop = _threadMessages.scrollHeight;
        _checkMentionsSoon();
        return true;
    }

    // Scrolls the open thread to one reply and marks it, like a jump in the main list.
    function _showThreadReply(replyId) {
        var reply = Array.prototype.find.call(_threadMessages.children, function (node) {
            return node.dataset.threadMessageId === String(replyId);
        });
        if (!reply) return false;
        _threadMessages.querySelectorAll('.search-highlight').forEach(function (node) { node.classList.remove('search-highlight'); });
        reply.classList.add('search-highlight');
        reply.scrollIntoView({ block: 'center' });
        reply.tabIndex = -1;
        reply.focus({ preventScroll: true });
        setTimeout(function () { reply.classList.remove('search-highlight'); }, 3500);
        return true;
    }

    // Hides the thread panel but keeps its unfinished reply for the next time.
    function _closeThreadPanel() {
        _composerSaveThread();
        if (_threadPanel) _threadPanel.style.display = 'none';
        if (_threadLayout) _threadLayout.classList.remove('chat-thread-open');
        _currentThreadId = null;
        if (_threadInput) { _threadInput.value = ''; _paintDraft(_threadInput); }
        _composerPaintConflict(_threadInput, '', null);
    }

    // The person leaves the thread: back to the message it belongs to, with the focus on it.
    function _returnFromThread() {
        var msgEl = _currentThreadId == null ? null : _bubbleById(_currentThreadId);
        _closeThreadPanel();
        if (msgEl) {
            msgEl.scrollIntoView({ block: 'nearest' });
            var target = msgEl.querySelector('.chat-thread-badge');
            if (!target) {
                target = msgEl;
                target.tabIndex = -1;
            }
            target.focus({ preventScroll: true });
        }
        _flushPendingRead();
    }

    if (_threadClose) _threadClose.addEventListener('click', _returnFromThread);
    if (_threadBack) _threadBack.addEventListener('click', _returnFromThread);
    if (_threadInput) {
        _threadInput.addEventListener('input', function () { _paintDraft(this); _composerSaveSoon(); });
    }

    if (_threadSendBtn && _threadInput) {
        _threadSendBtn.addEventListener('click', _sendThreadReply);
        _threadInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                _sendThreadReply();
            }
        });
    }

    async function _sendThreadReply() {
        if (!_currentThreadId || !_threadInput) return;
        var draftText = _threadInput.value;
        var content = draftText.trim();
        if (!content || _rejectOversizeMessage(content)) return;
        var threadId = _currentThreadId;
        var threadKeyText = threadId + '\n' + content;
        // Sending the same text to the same thread again reuses its key, so it is stored once.
        var threadKey = _stableSendKey('thread', threadKeyText);

        try {
            var reply = await _apiTimed('POST', '/messages/' + threadId + '/thread', { content: content, clientMessageId: threadKey });
            if (!reply) throw new Error('Немає відповіді від сервера');
            _forgetStableSendKey('thread', threadKeyText);
            // The next draft may already be in the field or saved when the panel closed.
            if (String(_currentThreadId) === String(threadId)) {
                if (_threadInput.value === draftText) {
                    _threadInput.value = '';
                    _paintDraft(_threadInput);
                }
                _composerSaveThread();
                _appendThreadMessage(reply);
            } else {
                var key = _composerThreadKey(threadId);
                if (_composerStore.load(key).text === draftText) _composerStore.clear(key);
            }
        } catch (err) {
            console.error('[Chat] Thread reply error:', err);
            var threadFailure = _classifySendFailure(err);
            if (threadFailure === 'rejected') _forgetStableSendKey('thread', threadKeyText);
            if (typeof showNotification === 'function') {
                showNotification(threadFailure === 'retry'
                    ? 'Відповідь не надіслано. Текст лишився в полі, спробуйте ще раз.'
                    : (err.message || 'Відповідь не надіслано.'), 'error');
            }
        }
    }

    // Forward message: choose a chat, then «Надіслати». Choosing alone sends nothing.
    var _forwardState = null;
    var FORWARD_RECENT = 5;

    function _closeForward() {
        var overlay = document.getElementById('chatForwardOverlay');
        var opener = _forwardState && _forwardState.opener;
        _forwardState = null;
        if (overlay) overlay.style.display = 'none';
        if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    }

    function _forwardFromContext() {
        return _contextMsg ? _openForward([{ id: _contextMsg.id, el: _contextMsg.el }]) : undefined;
    }

    function _forwardPreviewText(el) {
        var contentEl = el && el.querySelector('.chat-bubble-content');
        var text = contentEl ? _previewPrefix(contentEl.textContent, 200) : '';
        var fileName = el && el.dataset.hasFile === '1' ? (el.dataset.fileName || 'Файл') : '';
        return fileName ? '📎 ' + fileName + (text && text.indexOf(fileName) === -1 ? ' — ' + text : '') : text;
    }

    // One window for one message and for many. The server reads the messages itself, so only their numbers leave the page.
    // `messages`: { id, el, name, text }; `onDone` runs when nothing is left to send.
    async function _openForward(messages, onDone) {
        var overlay = document.getElementById('chatForwardOverlay');
        var list = document.getElementById('chatForwardChannelList');
        var preview = document.getElementById('chatForwardPreview');
        var search = document.getElementById('chatForwardSearch');
        if (!overlay || !list || !messages.length) return;

        var state = _forwardState = {
            opener: document.activeElement,
            messageIds: messages.map(function (message) { return Number(message.id); }),
            total: messages.length,
            fromChannelId: _currentChannel ? _currentChannel.id : null,
            onDone: onDone || null,
            channels: null,
            failed: false,
            targetId: null,
            sending: false
        };
        // Pressing «Надіслати» again, also for what was left, belongs to the same attempt.
        state.keyText = state.messageIds.join(',');

        if (preview) {
            var one = messages.length === 1 && messages[0];
            var userEl = one && one.el && one.el.querySelector('.chat-bubble-username');
            preview.innerHTML = one
                ? '<div class="chat-forward-from">Повідомлення від <b>' + _esc(userEl ? userEl.textContent : '?') + '</b>:</div>' +
                    '<div class="chat-forward-quote">' + _esc(_forwardPreviewText(one.el)) + '</div>'
                : '<div class="chat-forward-from"><b>' + ChatSelection.messagesText(messages.length) + '</b>, у тому самому порядку</div>' +
                    '<div class="chat-forward-quote">' + messages.slice(0, 3).map(function (message) {
                        return _esc(message.name + ': ' + _previewPrefix((_forwardPreviewText(message.el) || message.text || 'стікер').replace(/\s+/g, ' '), 60));
                    }).join('<br>') + (messages.length > 3 ? '<br>…' : '') + '</div>';
        }
        if (search) search.value = '';
        _drawForwardTargets();
        overlay.style.display = 'flex';
        // A phone keyboard would cover the recent chats, so it opens only when the person taps the search.
        if (search && !_isTouchScreen()) search.focus();
        else document.getElementById('chatForwardCancel')?.focus();

        try {
            var channels = await _api('GET', '/channels');
            if (!channels) throw new Error('Немає відповіді від сервера');
            state.channels = _listedChannels(channels).filter(function (ch) { return ch.type !== 'crm' && String(ch.id) !== String(state.fromChannelId); });
        } catch (err) {
            console.error('[Chat] Forward list error:', err);
            state.failed = true;
        }
        if (_forwardState === state) _drawForwardTargets();
    }

    function _forwardTargetName(ch) {
        return String(ch.name || '').replace(/^#/, '');
    }

    function _drawForwardTargets() {
        var state = _forwardState;
        var list = document.getElementById('chatForwardChannelList');
        var send = document.getElementById('chatForwardSend');
        if (!state || !list) return;
        if (send) send.disabled = state.targetId == null || state.sending;
        if (!state.channels) {
            list.innerHTML = '<div class="chat-forward-note">' + (state.failed ? 'Не вдалося завантажити чати. Закрийте вікно і спробуйте ще раз.' : 'Завантаження...') + '</div>';
            return;
        }
        var query = (document.getElementById('chatForwardSearch')?.value || '').trim().toLocaleLowerCase('uk');
        var group = function (title, channels) {
            if (!channels.length) return '';
            return '<div class="chat-forward-group" role="group" aria-label="' + title + '"><div class="chat-forward-heading" aria-hidden="true">' + title + '</div>' +
                channels.map(function (ch) {
                    var name = _forwardTargetName(ch);
                    var chosen = String(ch.id) === String(state.targetId);
                    return '<button type="button" class="chat-forward-item" data-forward-to="' + _esc(String(ch.id)) + '" aria-pressed="' + chosen + '"' +
                        (ch.isDm ? '' : ' aria-label="Канал ' + _esc(name) + '"') + '>' + _esc((ch.isDm ? '' : '# ') + name) + '</button>';
                }).join('') + '</div>';
        };
        var byTime = state.channels.slice().sort(function (a, b) { return _channelSortTime(b) - _channelSortTime(a); });
        var byName = function (a, b) { return _forwardTargetName(a).localeCompare(_forwardTargetName(b), 'uk'); };
        var html;
        if (query) {
            html = group('Знайдені чати', byTime.filter(function (ch) {
                return _forwardTargetName(ch).toLocaleLowerCase('uk').indexOf(query) !== -1;
            }));
        } else {
            html = group('Недавні', byTime.slice(0, FORWARD_RECENT)) + group('Усі чати', byTime.slice(FORWARD_RECENT).sort(byName));
        }
        list.innerHTML = html || '<div class="chat-forward-note">' + (query ? 'Нічого не знайдено' : 'Немає інших чатів') + '</div>';
    }

    async function _sendForward() {
        var state = _forwardState;
        if (!state || state.sending || state.targetId == null) return;
        var target = state.channels.find(function (ch) { return String(ch.id) === String(state.targetId); });
        if (!target) return;
        // One key per chosen chat: pressing «Надіслати» again after a lost answer makes no second copy.
        var keyText = target.id + '\n' + state.keyText;
        state.sending = true;
        _drawForwardTargets();
        try {
            var result = await _apiTimed('POST', '/messages/forward', {
                channelId: Number(target.id),
                messageIds: state.messageIds,
                clientMessageId: _stableSendKey('fwd', keyText)
            });
            // safeFetch resolves to null on a network failure instead of throwing.
            if (!result) throw new Error('Немає відповіді від сервера');
            _afterForward(state, target, keyText, result);
        } catch (err) {
            console.error('[Chat] Forward error:', err);
            if (_classifySendFailure(err) !== 'retry') _forgetStableSendKey('fwd', keyText);
            _notifyChat(err && err.status === 403 ? 'Немає прав писати в цей чат' : 'Не вдалося переслати', 'error');
        } finally {
            state.sending = false;
            if (_forwardState === state) _drawForwardTargets();
        }
    }

    function _afterForward(state, target, keyText, result) {
        var name = _forwardTargetName(target);
        var waiting = result.failed.filter(function (item) { return item.code === 'rate_limited' || item.code === 'failed'; });
        var lost = result.failed.filter(function (item) { return waiting.indexOf(item) === -1; });
        if (waiting.length) {
            // The window stays; the messages that have already arrived are recognized by their keys.
            _notifyChat((state.total > 1 ? 'Переслано ' + result.sent.length + ' з ' + state.total + '. ' : 'Не вдалося переслати. ') +
                (waiting[0].code === 'rate_limited' ? 'Забагато повідомлень за хвилину: решту надішліть трохи згодом.' : 'Натисніть «Надіслати» ще раз.'), 'error');
            return;
        }
        _forgetStableSendKey('fwd', keyText);
        var why = !lost.length ? '' : lost[0].code === 'file_not_forwardable'
            ? 'Цей файл не можна переслати: він надто старий. Завантажте його знову.'
            : lost[0].code === 'not_found' ? 'Повідомлення вже видалено.' : 'Це повідомлення не можна переслати.';
        if (!result.sent.length) { _notifyChat(why, 'error'); return; }
        if (_forwardState === state) _closeForward();
        if (lost.length) _notifyChat('Переслано в ' + name + ' ' + result.sent.length + ' з ' + state.total + '. ' + why, 'error');
        else _notifyChat('Переслано в ' + name + (state.total > 1 ? ': ' + ChatSelection.messagesText(state.total) : ''), 'success');
        if (state.onDone) state.onDone();
    }

    (function _bindForwardDialog() {
        var overlay = document.getElementById('chatForwardOverlay');
        if (!overlay) return;
        overlay.addEventListener('click', function (e) {
            if (e.target === overlay || e.target.closest('#chatForwardCancel')) { _closeForward(); return; }
            if (e.target.closest('#chatForwardSend')) { _sendForward(); return; }
            var item = e.target.closest('[data-forward-to]');
            if (!item || !_forwardState || _forwardState.sending) return;
            _forwardState.targetId = item.dataset.forwardTo;
            overlay.querySelectorAll('[data-forward-to]').forEach(function (other) {
                other.setAttribute('aria-pressed', other === item ? 'true' : 'false');
            });
            document.getElementById('chatForwardSend').disabled = false;
        });
        overlay.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); _closeForward(); }
        });
        document.getElementById('chatForwardSearch')?.addEventListener('input', function () {
            // A chat that the search hides must not stay chosen unseen.
            if (_forwardState) _forwardState.targetId = null;
            _drawForwardTargets();
        });
    })();

    // Bookmark message
    async function _bookmarkFromContext() {
        if (!_contextMsg) return;
        try {
            await _api('POST', '/bookmarks', { messageId: parseInt(_contextMsg.id, 10) });
            if (typeof showNotification === 'function') showNotification('Збережено. Знайти: «Ще» → «Збережені»', 'success');
            if (_chatPanelState.active === 'saved') _renderSavedPanel();
        } catch (err) {
            console.error('[Chat] Bookmark error:', err);
            if (typeof showNotification === 'function') showNotification('Не вдалося зберегти повідомлення', 'error');
        }
    }

    // «Ще» → «Збережені»: the person's own saved messages from all their chats.
    function _openSavedPanel() {
        return _toggleChatPanelAsync('saved', function () {
            _setInfoPanelTitle('Збережені');
            return _renderSavedPanel();
        });
    }

    async function _renderSavedPanel() {
        var body = document.getElementById('chatInfoPanelBody');
        if (!body) return;
        var epoch = _panelEpoch;
        var html;
        try {
            var saved = await _api('GET', '/bookmarks');
            html = saved && saved.length ? '<ul class="chat-pinned-list" role="list">' + saved.map(function (item) {
                var author = item.displayName || item.username || '';
                // The list of chats knows how a direct chat is called for this person; the stored name is technical.
                var chatName = (_findChannel(item.channelId) || {}).name || '';
                return '<li class="chat-pinned-item" data-bookmark-id="' + _esc(String(item.id)) + '" data-message-id="' + _esc(String(item.messageId)) +
                    '" data-channel-id="' + _esc(String(item.channelId)) + '" data-seq="' + _esc(String(item.seq || '')) + '"' +
                    (item.threadRootId ? ' data-thread-root="' + _esc(String(item.threadRootId)) + '"' : '') + '>' +
                    '<button type="button" class="chat-pinned-jump" data-saved-jump>' +
                        '<span class="chat-pinned-author">' + _esc(author) + ' <span class="chat-pinned-date">' +
                            _esc((chatName && chatName !== author ? chatName + ' · ' : '') + _chatDateText(item.messageDate, { day: 'numeric', month: 'short' })) + '</span></span>' +
                        '<span class="chat-pinned-text">' + _esc(_pinnedItemText(item)) + '</span>' +
                    '</button>' +
                    '<button type="button" class="chat-pinned-unpin" data-saved-remove aria-label="Прибрати зі збережених">Прибрати</button>' +
                '</li>';
            }).join('') + '</ul>' : '<div class="chat-pinned-empty">Немає збережених повідомлень</div>';
        } catch (err) {
            console.error('[Chat] Saved list error:', err);
            html = '<div class="chat-pinned-empty chat-pinned-error">Помилка завантаження</div>';
        }
        // Another panel may have taken the place while the list was loading.
        if (epoch === _panelEpoch) body.innerHTML = html;
    }

    document.getElementById('chatInfoPanelBody')?.addEventListener('click', async function (e) {
        var item = e.target.closest && e.target.closest('[data-bookmark-id]');
        if (!item) return;
        if (e.target.closest('[data-saved-remove]')) {
            try {
                await _api('DELETE', '/bookmarks/' + item.dataset.bookmarkId);
                await _renderSavedPanel();
                if (_chatPanelState.active === 'saved') document.getElementById('chatInfoPanelClose')?.focus();
            } catch (err) {
                console.error('[Chat] Saved remove error:', err);
                if (typeof showNotification === 'function') showNotification('Не вдалося прибрати зі збережених', 'error');
            }
        } else if (e.target.closest('[data-saved-jump]')) {
            // On a phone the panel covers the chat: close it so the message is visible.
            if (_isPhoneLayout()) _closeChatPanelsFromUser();
            await _openSearchHit({
                id: item.dataset.messageId,
                channelId: item.dataset.channelId,
                seq: parseInt(item.dataset.seq, 10) || null,
                threadRootId: item.dataset.threadRoot || null
            });
        }
    });

    // v33.7.0: Remind from context menu
    function _remindFromContext() {
        if (!_contextMsg) return;
        var old = document.getElementById('chatRemindPicker');
        if (old) old.remove();
        var picker = document.createElement('div');
        picker.id = 'chatRemindPicker';
        picker.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;z-index:10000';
        picker.innerHTML =
            '<div style="background:var(--card-bg,#fff);border-radius:16px;padding:20px;min-width:280px;max-width:340px;box-shadow:0 8px 32px rgba(0,0,0,0.18)">' +
            '<h4 style="margin:0 0 14px;font-size:15px">⏰ Нагадати про повідомлення</h4>' +
            '<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px">' +
            '<button class="chat-modal-btn" onclick="_doRemind(\'1h\')">Через 1 годину</button>' +
            '<button class="chat-modal-btn" onclick="_doRemind(\'3h\')">Через 3 години</button>' +
            '<button class="chat-modal-btn" onclick="_doRemind(\'tomorrow\')">Завтра вранці (9:00)</button>' +
            '<button class="chat-modal-btn" onclick="_doRemind(\'week\')">За тиждень, на початок роботи</button>' +
            '</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px">' +
            '<label for="remindCustomTime" style="font-size:11px;color:var(--gray-400);flex-basis:100%">Свій час (за київським часом)</label>' +
            '<input type="datetime-local" id="remindCustomTime" style="flex:1;padding:7px 10px;border:1px solid var(--border-color);border-radius:8px;font-size:13px">' +
            '<button class="chat-modal-btn chat-modal-btn-primary" onclick="_doRemind(\'custom\')">✓</button>' +
            '</div>' +
            '<button onclick="document.getElementById(\'chatRemindPicker\')?.remove()" style="width:100%;padding:7px;border:1px solid var(--border-color);border-radius:8px;background:none;cursor:pointer;font-size:13px">Скасувати</button>' +
            '</div>';
        document.body.appendChild(picker);
        var remindInput = picker.querySelector('#remindCustomTime');
        if (remindInput) {
            remindInput.min = _kyivWall(new Date(Date.now() + 60000));
            remindInput.value = _kyivWall(new Date(Date.now() + 3600000));
        }
        picker.addEventListener('click', function(e) { if (e.target === picker) picker.remove(); });
        window._remindMsgId = _contextMsg.id;
    }

    window._doRemind = async function(type) {
        var remindAt;
        var now = new Date();
        if (type === '1h') remindAt = new Date(now.getTime() + 3600000);
        else if (type === '3h') remindAt = new Date(now.getTime() + 10800000);
        else if (type === 'tomorrow') {
            remindAt = _kyivTomorrowAt(9);
        }
        else if (type === 'custom') {
            var val = document.getElementById('remindCustomTime')?.value;
            if (!val) { if (typeof showNotification === 'function') showNotification('Оберіть час', 'error'); return; }
            remindAt = _kyivWallToDate(val);
            if (!remindAt || remindAt.getTime() <= Date.now()) {
                if (typeof showNotification === 'function') showNotification('Оберіть майбутній час за київським часом', 'error');
                return;
            }
        }
        // «За тиждень»: the server knows when the company opens on that day.
        if (type !== 'week' && (!remindAt || isNaN(remindAt.getTime()))) return;
        try {
            var saved = await _api('POST', '/messages/' + window._remindMsgId + '/remind',
                type === 'week' ? { when: 'week' } : { remindAt: remindAt.toISOString() });
            if (!saved) return;
            remindAt = new Date(saved.remindAt);
            _refreshReminders();
            var picker = document.getElementById('chatRemindPicker');
            if (picker) picker.remove();
            if (typeof showNotification === 'function') showNotification('⏰ ' + _kyivShort(remindAt) + ' (Київ)', 'success');
        } catch (e) {
            if (typeof showNotification === 'function') showNotification('Помилка: ' + e.message, 'error');
        }
    };

    // ---- The person's own reminders in the open chat: a private bar under the header ----
    var _remindersDueShown = {};

    async function _refreshReminders() {
        var channel = _currentChannel;
        var reminders = [];
        try {
            if (channel) reminders = await _api('GET', '/channels/' + channel.id + '/reminders');
        } catch (e) {
            console.warn('[chat] reminders were not loaded', e);
            return;
        }
        if (_currentChannel === channel) _renderReminders(Array.isArray(reminders) ? reminders : []);
    }

    function _renderReminders(reminders) {
        var bar = document.getElementById('chatRemindersBar');
        if (!reminders.length) {
            if (bar) bar.remove();
            return;
        }
        if (!bar) {
            var header = document.querySelector('.chat-header');
            if (!header) return;
            bar = document.createElement('details');
            bar.id = 'chatRemindersBar';
            bar.className = 'chat-reminders-bar';
            header.after(bar);
        }
        var due = reminders.filter(function (item) { return new Date(item.remindAt).getTime() <= Date.now(); });
        // Opens by itself once for each reminder whose time has come.
        if (due.some(function (item) { return !_remindersDueShown[item.taskId]; })) bar.open = true;
        due.forEach(function (item) { _remindersDueShown[item.taskId] = true; });
        bar.classList.toggle('is-due', due.length > 0);
        bar.innerHTML = '<summary>⏰ Нагадування: ' + reminders.length + ' · ' +
            (due.length ? 'час настав' : 'найближче ' + _esc(_kyivShort(new Date(reminders[0].remindAt)))) + '</summary>' +
            '<ul class="chat-reminders-list">' + reminders.map(function (item) {
                var text = item.available ? (_clean(item.text).trim() || 'Повідомлення без тексту') : 'Повідомлення видалено';
                return '<li><button type="button" class="chat-reminder-jump" data-message-id="' + Number(item.messageId) + '" data-seq="' + (Number(item.seq) || 0) + '"' +
                    (item.available ? '' : ' disabled') + '><time>' + _esc(_kyivShort(new Date(item.remindAt))) + '</time><span>' + _esc(text) + '</span></button>' +
                    '<button type="button" class="chat-reminder-done" data-task-id="' + Number(item.taskId) + '" aria-label="Готово: ' + _esc(text) + '">Готово</button></li>';
            }).join('') + '</ul>';
        bar.onclick = _onRemindersClick;
    }

    async function _onRemindersClick(event) {
        var jump = event.target.closest('.chat-reminder-jump');
        var done = event.target.closest('.chat-reminder-done');
        if (jump && !await _jumpToMessage(Number(jump.dataset.messageId), Number(jump.dataset.seq))) {
            _notifyChat('Повідомлення не знайдено в історії', 'error');
        }
        if (!done) return;
        done.disabled = true;
        try {
            await _api('POST', '/api/tasks/' + done.dataset.taskId + '/complete', { sourceSurface: 'chat' });
        } catch (e) {
            done.disabled = false;
            _notifyChat('Не вдалося закрити нагадування: ' + e.message, 'error');
            return;
        }
        _refreshReminders();
    }

    window.addEventListener('chat:channel-selected', function () { _renderReminders([]); _refreshReminders(); });
    window.addEventListener('ws:reconnected', _refreshReminders);
    window.addEventListener('ws:task', function (event) {
        if (event.detail && event.detail.eventType === 'task:reminder') _refreshReminders();
    });

    // v33.7.0: Mark message as important
    async function _markImportant() {
        if (!_contextMsg) return;
        var target = _contextMsg;
        var isCurrentlyImportant = target.el.classList.contains('important');
        try {
            await _api('PATCH', '/messages/' + target.id + '/important', { important: !isCurrentlyImportant });
            target.el.classList.toggle('important', !isCurrentlyImportant);
        } catch (e) {
            if (typeof showNotification === 'function') showNotification('Помилка', 'error');
        }
    }

    async function _loadTaskOwnerCandidates(force) {
        if (_taskOwnerCandidates && !force) return _taskOwnerCandidates;
        try {
            var resp = await fetch('/api/tasks/owners', { headers: _headers(false) });
            if (!resp.ok) throw new Error('owners API error');
            var data = await resp.json();
            _taskOwnerCandidates = data.users || [];
        } catch (err) {
            console.error('[Chat] Task owners load error:', err);
            _taskOwnerCandidates = [];
        }
        return _taskOwnerCandidates;
    }

    function _taskOwnerId(owner) {
        return owner ? (owner.id || owner.user_id || owner.userId || owner.ownerUserId || '') : '';
    }

    function _normalizeTaskOwnerLookup(value) {
        return String(value || '').replace(/^@+/, '').trim().toLowerCase();
    }

    function _findTaskOwnerForMessageAuthor(owners, msg, fallbackAuthor) {
        if (!Array.isArray(owners) || !owners.length || !msg) return null;
        var messageUserId = Number(msg.userId || msg.user_id || 0);
        var username = _normalizeTaskOwnerLookup(msg.username || msg.senderUsername || '');
        var displayName = _normalizeTaskOwnerLookup(msg.displayName || msg.display_name || fallbackAuthor || '');

        return owners.find(function (owner) {
            var ownerId = Number(owner.id || owner.user_id || owner.userId || owner.ownerUserId || 0);
            var ownerUsername = _normalizeTaskOwnerLookup(owner.username || '');
            var ownerName = _normalizeTaskOwnerLookup(owner.name || owner.label || '');
            if (messageUserId && ownerId && messageUserId === ownerId) return true;
            if (username && ownerUsername && username === ownerUsername) return true;
            if (displayName && ownerName && displayName === ownerName) return true;
            return false;
        }) || null;
    }

    var _taskFromMsgBusy = {};

    // The server keeps one task per message and creator. Here we only
    // stop a second press while the check runs and tell the person when the task already exists.
    async function _existingTaskForMessage(msg) {
        if (!msg || !msg.id) return null;
        try {
            var info = await _api('GET', '/messages/' + encodeURIComponent(msg.id) + '/task-source');
            return info && info.task ? info.task : null;
        } catch (_) {
            return null;
        }
    }

    async function _createAITaskFromMsg(msg, element, together) {
        if (msg && msg.id) {
            if (_taskFromMsgBusy[msg.id]) return;
            _taskFromMsgBusy[msg.id] = true;
            try {
                var existing = await _existingTaskForMessage(msg);
                if (existing) {
                    var who = existing.ownerName ? ' · ' + existing.ownerName : '';
                    if (typeof showNotification === 'function') showNotification('Задачу з цього повідомлення вже створено' + who, 'info');
                    return;
                }
                await _openTaskComposerFromMsg(msg, element, together);
            } finally {
                delete _taskFromMsgBusy[msg.id];
            }
            return;
        }
        return _openTaskComposerFromMsg(msg, element);
    }

    // `together`: the text of all chosen messages; the first of them is the source of the task.
    async function _openTaskComposerFromMsg(msg, element, together) {
        const content = element?.querySelector('.chat-bubble-content')?.textContent.trim() || msg.content || '';
        const author = msg.displayName || msg.username || '';
        const owners = await _loadTaskOwnerCandidates();
        const owner = together ? null : _findTaskOwnerForMessageAuthor(owners, msg, author);
        await openManualTaskComposer({
            title: content.slice(0, 100),
            description: together || content,
            ownerUserId: _taskOwnerId(owner),
            category: 'operational',
            kind: 'followup',
            sourceType: msg.id ? 'chat_message' : 'chat_channel',
            sourceId: msg.id || _currentChannel?.id,
            sourceEntityType: 'chat',
            sourceEntityId: _currentChannel?.id,
            sourceLabel: 'Чат'
        });
    }

    // The text as it was typed: the bubble shows names for logins and has lost the line breaks.
    // Texts of the assistant hold HTML tags, so they are taken as shown.
    function _plainMessageText(el, contentEl) {
        var shown = contentEl ? contentEl.textContent : '';
        return contentEl && !el.classList.contains('bot') && !el.classList.contains('guardian') ? (el._rawText || shown) : shown;
    }

    function _startEdit() {
        if (!_contextMsg || !_contextMsg.isOwn) return;
        var contentEl = _contextMsg.el.querySelector('.chat-bubble-content');
        if (!contentEl) return;
        var input = document.getElementById('chatInput');
        // Remember what was typed before, so cancelling the edit gives it back.
        if (!_editingMsg) _preEditText = input ? input.value : '';
        _editingMsg = { id: _contextMsg.id, el: _contextMsg.el, channelId: _currentChannel ? _currentChannel.id : null, previewText: _truncate(contentEl.textContent, 80) };
        _composerShowEdit(_editingMsg);
        if (input) {
            input.value = _plainMessageText(_contextMsg.el, contentEl);
            input.focus();
            _autoGrow(input);
        }
    }

    // Arrow up in an empty field: the person's last message that can be edited. False leaves the key alone.
    function _editLastMessage() {
        var input = document.getElementById('chatInput');
        if (!input || input.value || _editingMsg || _replyTo || _pendingFile || _missingFile || _selfDestructMode || _slashOpen()) return false;
        var own = Array.from(document.querySelectorAll('#chatMessages .chat-message.own')).reverse().find(function (el) {
            return _validMessage(el) && el.querySelector('.chat-bubble-content') && _messageActions(el).indexOf('edit') !== -1;
        });
        if (!own) return false;
        _contextMsg = { id: own.dataset.messageId, isOwn: true, el: own, userId: own.dataset.userId };
        _startEdit();
        own.scrollIntoView({ block: 'nearest' });
        return true;
    }

    // Leaves edit mode. The textarea gets back the draft from before the edit;
    // outside edit mode it is never touched (Escape must not erase typed text).
    function _cancelEdit() {
        var wasEditing = !!_editingMsg;
        _editingMsg = null;
        _composerShowEdit(null);
        var input = document.getElementById('chatInput');
        if (wasEditing && input) {
            input.value = _preEditText;
            _autoGrow(input);
        }
        _preEditText = '';
        _composerSaveSoon();
    }

    async function _pinFromContext() {
        if (!_contextMsg || !_currentChannel) return;
        var messageId = parseInt(_contextMsg.id, 10);
        if (!Number.isFinite(messageId)) return;
        try {
            if (_isMessagePinned(messageId)) {
                await _api('DELETE', '/channels/' + _currentChannel.id + '/pinned/' + messageId);
            } else {
                await _api('POST', '/channels/' + _currentChannel.id + '/pinned', { messageId: messageId });
            }
            await _refreshPinnedMessages();
            if (_chatPanelState.active === 'pins') await _renderPinnedPanel();
        } catch (err) {
            console.error('[Chat] Pin error:', err);
            if (typeof showNotification === 'function') showNotification(err && err.status && err.message ? err.message : 'Не вдалося змінити закріплення', 'error');
        }
    }

    function _reactFromContext() {
        if (!_contextMsg) return;
        var bubble = _contextMsg.el.querySelector('.chat-bubble');
        if (bubble) {
            _showEmojiPicker({ id: _contextMsg.id }, bubble);
        }
    }

    async function _deleteFromContext() {
        if (!_contextMsg) return;
        var target = _contextMsg;
        if (!await confirmModal('Видалити повідомлення?', { type: 'danger', okText: 'Видалити' })) return;
        if (!_validMessage(target.el) || target.el.dataset.messageId !== target.id) return;
        try {
            await _api('DELETE', '/messages/' + target.id);
            _applyMessageDeleted(target.id, new Date().toISOString());
        } catch (err) {
            console.error('[Chat] Delete error:', err);
            if (typeof showNotification === 'function') {
                showNotification(err && err.message ? 'Не вдалося видалити: ' + err.message : 'Не вдалося видалити повідомлення', 'error');
            }
        }
    }

    // Works for text, photos, stickers, voice and files alike: the old code
    // only rewrote the text, so a deleted photo or sticker stayed on screen.
    function _showMessageDeleted(msgEl) {
        if (!msgEl) return;
        msgEl.classList.remove('has-poll', 'has-media', 'media-only', 'emoji-only', 'media-image', 'media-album', 'media-gif', 'media-sticker', 'media-voice', 'media-file', 'media-video', 'has-event-card');
        msgEl.classList.add('is-deleted');
        var bubble = msgEl.querySelector('.chat-bubble');
        if (!bubble) return;
        var mediaTime = bubble.querySelector('.chat-voice-stamp time, .chat-own-file time');
        if (mediaTime) bubble.querySelector('.chat-bubble-header').appendChild(mediaTime);
        var fileLine = bubble.querySelector('.chat-own-file');
        if (fileLine) fileLine.remove();
        var edited = bubble.querySelector('.chat-bubble-edited');
        if (edited) edited.remove();
        bubble.querySelectorAll('.chat-poll, .chat-album, .chat-file-attachment, .chat-gif-message, .chat-sticker-message, .chat-voice-player, .chat-video-attachment, .chat-link-preview, .chat-event-card, .chat-reactions, .chat-msg-actions, .chat-forwarded-badge, .chat-reply-block').forEach(function (node) {
            node.remove();
        });
        var contentEl = bubble.querySelector('.chat-bubble-content');
        if (!contentEl) {
            contentEl = document.createElement('div');
            contentEl.className = 'chat-bubble-content';
            bubble.appendChild(contentEl);
        }
        contentEl.innerHTML = DELETED_TEXT;
        if (msgEl.matches('.own:not(.bot)')) _packOwnContent(msgEl);
        _paintLongMessage(msgEl, '');
        var check = msgEl.querySelector('.chat-read-check');
        if (check) check.remove();
    }

    // The message is gone everywhere it is shown: its bubble, quotes of it, the open thread
    // and the history kept for offline use.
    function _applyMessageDeleted(messageId, deletedAt) {
        var id = String(messageId);
        _historyMessages.forEach(function (msg) {
            if (String(msg.id) === id) msg.deletedAt = deletedAt;
            if (msg.replyTo != null && String(msg.replyTo) === id) {
                msg.replyDeleted = true;
                msg.replyContent = null;
                if (msg.metadata && msg.metadata.quote) msg.metadata = Object.assign({}, msg.metadata, { quote: null });
                msg.replyUsername = null;
            }
        });
        _scheduleHistorySave();
        _dropDeletedReply(id);
        _showMessageDeleted(_bubbleById(id));
        if (_isSelecting()) _selection.drop(id);
        document.querySelectorAll('#chatMessages .chat-reply-block').forEach(function (quote) {
            if (quote.dataset.replyTo === id) quote.outerHTML = _quoteHtml({ replyTo: id, replyDeleted: true });
        });
        if (_threadMessages) {
            Array.prototype.forEach.call(_threadMessages.children, function (node) {
                if (node.dataset.threadMessageId === id) node.querySelector('.chat-thread-msg-text').innerHTML = DELETED_TEXT;
            });
        }
        var rootText = _threadRoot && String(_currentThreadId) === id && _threadRoot.querySelector('.chat-thread-root-text');
        if (rootText) rootText.innerHTML = DELETED_TEXT;
    }

    function _quoteText(text, max) {
        return _truncate(ChatUiHelpers.nameMentions(_clean(text), _mentionName), max);
    }

    // The quoted piece while the original still has it, otherwise the original as it reads now.
    function _paintQuoteText(block, content) {
        var part = ChatUiHelpers.quotedPart(content, block.dataset.part);
        var snippet = _quoteText(part || content, part ? 300 : 60);
        block.classList.toggle('is-part', Boolean(part));
        block.querySelector('.chat-reply-block-text').textContent = snippet;
        block.setAttribute('aria-label', 'Перейти до повідомлення. ' + block.title + '. ' + snippet);
    }

    // The original was edited: every quote of it on the screen and in the saved history follows.
    function _repaintQuotes(id, content) {
        _historyMessages.forEach(function (msg) {
            if (String(msg.replyTo) === id && !msg.replyDeleted) msg.replyContent = content;
        });
        document.querySelectorAll('#chatMessages button.chat-reply-block').forEach(function (block) {
            if (block.dataset.replyTo !== id) return;
            _growMessage(block.closest('.chat-message'), function () { _paintQuoteText(block, content); });
        });
    }

    // The quoted message above a reply. Works for every kind of message, files included.
    function _quoteHtml(msg) {
        if (msg.deletedAt || !msg.replyTo || !(msg.replyContent || msg.replyDeleted)) return '';
        var author = _person({
            id: msg.replyUserId, username: msg.replyUsername, displayName: msg.replyUsername,
            shortName: msg.replyShortName, position: msg.replyPosition, avatarUrl: msg.replyAvatarUrl
        });
        var target = _esc(String(msg.replyTo));
        if (msg.replyDeleted) {
            return '<div class="chat-reply-block is-deleted" data-reply-to="' + target + '">' +
                '<div class="chat-reply-block-text">Повідомлення видалено</div></div>';
        }
        var who = author.name + (author.job ? ', ' + author.job : '');
        var quoted = msg.metadata && msg.metadata.quote && msg.metadata.quote.text || '';
        var part = ChatUiHelpers.quotedPart(msg.replyContent, quoted);
        var snippet = _quoteText(part || msg.replyContent, part ? 300 : 60);
        return '<button type="button" class="chat-reply-block' + (part ? ' is-part' : '') + '" data-reply-to="' + target +
            (quoted ? '" data-part="' + _esc(quoted) : '') +
            '" title="' + _esc(who) + '" aria-label="Перейти до повідомлення. ' + _esc(who + '. ' + snippet) + '">' +
            '<span aria-hidden="true" class="chat-reply-block-avatar chat-avatar-color-' + _colorIdx(author.id || 0) + '">' + renderPersonAvatar(author.avatarUrl, author.name) + '</span>' +
            '<span class="chat-reply-block-body"><span class="chat-reply-block-user">' + _personNameHtml(author, 'chat-reply-job') + '</span>' +
            '<span class="chat-reply-block-text">' + _esc(snippet) + '</span></span></button>';
    }

    // Search messages button
    var _searchMsgBtn = document.getElementById('chatSearchMsgBtn');
    var _searchBar = document.getElementById('chatSearchBar');
    var _searchMsgInput = document.getElementById('chatSearchMsgInput');
    var _searchMsgClose = document.getElementById('chatSearchMsgClose');
    var _searchMsgCount = document.getElementById('chatSearchMsgCount');
    var _searchResults = document.getElementById('chatSearchResults');
    var SEARCH_MIN_LENGTH = 2;
    var SEARCH_SERVER_LIMIT = 50;
    // Every new question makes the answers to the previous ones stale.
    var _searchRequest = 0;
    // false: only this conversation; true: every chat the person can read, asked for explicitly.
    var _searchEverywhere = false;

    if (_searchMsgBtn) {
        _searchMsgBtn.addEventListener('click', function () {
            if (!_currentChannel) return;
            if (_searchIsOpen()) {
                _closeSearchBar(true);
            } else {
                _searchBar.style.display = 'flex';
                if (_searchFilters) _searchFilters.show(_searchPeople);
                _searchMsgBtn.classList.add('active');
                _searchMsgBtn.setAttribute('aria-expanded', 'true');
                _searchMsgInput.focus();
            }
        });
    }
    if (_searchMsgClose) {
        _searchMsgClose.addEventListener('click', function () { _closeSearchBar(true); });
    }
    if (_searchMsgInput) {
        var _searchSoon = _debounce(function () { if (_searchIsOpen()) _searchMessages(); }, 300);
        _searchMsgInput.addEventListener('input', function () {
            _searchRequest++;
            _searchSoon();
        });
        _searchMsgInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                _searchMessages();
            }
        });
        // A chosen result hides the list; coming back to the field shows it again.
        _searchMsgInput.addEventListener('click', function () {
            if (_searchResults && _searchResults.childElementCount) _searchResults.hidden = false;
        });
    }

    // «Від кого» і «Коли» narrow the same search; with one of them the words are not needed.
    var _searchFilters = window.ChatSearchFilters ? window.ChatSearchFilters.create({
        root: document.getElementById('chatSearchFilters'),
        onChange: function () { if (_searchIsOpen()) _searchMessages(); }
    }) : null;

    async function _searchPeople() {
        var people = _searchEverywhere ? _chatUsers : await _api('GET', '/channels/' + _currentChannel.id + '/members');
        return (people || []).filter(function (user) { return user.username; }).map(function (user) {
            return { username: user.username, name: _person({ id: user.userId || user.id, username: user.username, displayName: user.displayName || user.name }).name };
        });
    }

    function _searchIsOpen() {
        return Boolean(_searchBar && _searchBar.style.display !== 'none');
    }

    function _closeSearchBar(returnFocus) {
        if (!_searchIsOpen()) return false;
        _searchRequest++;
        _searchEverywhere = false;
        _searchBar.style.display = 'none';
        if (_searchMsgBtn) {
            _searchMsgBtn.classList.remove('active');
            _searchMsgBtn.setAttribute('aria-expanded', 'false');
        }
        if (_searchMsgInput) _searchMsgInput.value = '';
        if (_searchFilters) _searchFilters.reset();
        _clearSearchResults();
        if (returnFocus) _focusOpener(_searchMsgBtn);
        return true;
    }

    function _clearSearchResults() {
        if (_searchMsgCount) _searchMsgCount.textContent = '';
        if (!_searchResults) return;
        _searchResults.hidden = true;
        _searchResults.innerHTML = '';
    }

    function _searchAction(label, onClick) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-search-action';
        btn.textContent = label;
        btn.addEventListener('click', onClick);
        return btn;
    }

    // status: one line that screen readers announce; hits: found messages, if any.
    function _renderSearchResults(status, hits, query, failed) {
        if (!_searchResults) return;
        var line = _searchResults.querySelector('.chat-search-status');
        if (!line) {
            line = document.createElement('p');
            line.className = 'chat-search-status';
            line.setAttribute('role', 'status');
            _searchResults.appendChild(line);
        }
        while (line.nextSibling) line.nextSibling.remove();
        _searchResults.hidden = false;
        _searchResults.scrollTop = 0;
        line.textContent = status;

        if (hits && hits.length) {
            var list = document.createElement('ul');
            list.className = 'chat-search-list';
            hits.forEach(function (hit) {
                var row = document.createElement('li');
                row.appendChild(_createSearchHit(hit, query));
                list.appendChild(row);
            });
            _searchResults.appendChild(list);
        }
        var actions = document.createElement('div');
        actions.className = 'chat-search-actions';
        if (failed) {
            actions.appendChild(_searchAction('Повторити', function () {
                _searchMsgInput.focus();
                _searchMessages();
            }));
        }
        actions.appendChild(_searchAction(_searchEverywhere ? 'Шукати лише в цій розмові' : 'Шукати в усіх моїх чатах', function () {
            _searchEverywhere = !_searchEverywhere;
            if (_searchFilters) _searchFilters.show(_searchPeople);
            _searchMsgInput.focus();
            _searchMessages();
        }));
        _searchResults.appendChild(actions);
    }

    // A long message is cut around the match, otherwise the match may not be seen at all.
    function _searchExcerptHtml(content, query) {
        var text = String(content || '').replace(/\s+/g, ' ');
        var folded = text.toLowerCase();
        var needle = query ? query.toLowerCase() : '';
        var at = needle ? folded.indexOf(needle) : -1;
        if (at < 0) return _esc(_previewPrefix(text, 120));
        // A lowercase match can have different UTF-16 offsets (İ becomes i + combining dot).
        var expanded = folded.length !== text.length;
        var start = _previewBoundary(text, at, false, expanded);
        var end = _previewBoundary(text, at + needle.length, true, expanded);
        var from = _previewBoundary(text, Math.max(0, start - 20));
        return (from ? '…' : '') + _esc(text.slice(from, start)) +
            '<mark>' + _esc(text.slice(start, end)) + '</mark>' +
            _esc(_previewPrefix(text.slice(end), 100));
    }

    function _createSearchHit(hit, query) {
        var meta = [hit.displayName || hit.username || '', _kyivShort(new Date(hit.createdAt))];
        if (_searchEverywhere) {
            var chat = _findChannel(hit.channelId);
            meta.unshift((chat && chat.name) || hit.channelName || '');
        }
        if (hit.threadRootId) meta.push('відповідь у гілці');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-search-result-item';
        btn.innerHTML = '<span class="chat-search-result-meta">' + _esc(meta.filter(Boolean).join(' · ')) + '</span>' +
            '<span class="chat-search-result-text">' + _searchExcerptHtml(hit.content, query) + '</span>';
        btn.addEventListener('click', function () { _openSearchHit(hit); });
        return btn;
    }

    async function _openSearchHit(hit) {
        var tell = function (text) { if (typeof showNotification === 'function') showNotification(text, 'error'); };
        var stillHere = function () { return _currentChannel && String(_currentChannel.id) === String(hit.channelId); };
        if (stillHere()) {
            _searchResults.hidden = true;
        } else {
            var chat = _findChannel(hit.channelId);
            if (!chat) { tell('Цей чат зараз недоступний'); return; }
            _rememberPendingDialogOpen(chat.id);
            await _selectChannel(chat);
        }
        if (!stillHere()) return;
        // A reply in a thread is not in the main list: go to the message the thread belongs to.
        var targetId = hit.threadRootId || hit.id;
        var targetSeq = hit.threadRootId ? null : hit.seq;
        var found = await _jumpToMessage(targetId, targetSeq);
        // One jump reads a limited number of old pages; a very old hit needs several.
        for (var round = 0; !found && round < 10 && stillHere() && _oldestSeq > 1; round++) {
            var before = _oldestSeq;
            found = await _jumpToMessage(targetId, targetSeq);
            if (_oldestSeq === before) break;
        }
        if (!stillHere()) return;
        var msgEl = found ? _bubbleById(targetId) : null;
        if (!msgEl) {
            tell('Не вдалося показати це повідомлення в історії');
            if (_searchIsOpen()) { _searchResults.hidden = false; _searchMsgInput.focus(); }
            return;
        }
        if (hit.threadRootId) {
            var opened = await _openThread(hit.threadRootId, msgEl);
            if (opened && !_showThreadReply(hit.id)) tell('Не вдалося показати цю відповідь у треді');
            return;
        }
        msgEl.tabIndex = -1;
        msgEl.focus({ preventScroll: true });
    }

    async function _searchMessages() {
        var query = _searchMsgInput.value.trim();
        var request = ++_searchRequest;
        var filters = _searchFilters ? _searchFilters.query() : '';
        if ((!query && !filters) || !_currentChannel) { _clearSearchResults(); return; }
        if (_searchMsgCount) _searchMsgCount.textContent = '';
        if (query.length < SEARCH_MIN_LENGTH && (query || !filters)) {
            _renderSearchResults('Введіть щонайменше 2 символи.', null, query);
            return;
        }
        _renderSearchResults('Шукаємо…', null, query);
        var hits;
        try {
            hits = await _api('GET', '/search?q=' + encodeURIComponent(query) +
                (_searchEverywhere ? '' : '&channel_id=' + encodeURIComponent(_currentChannel.id)) + filters);
        } catch (err) {
            if (request !== _searchRequest) return;
            console.error('[Chat] Search error:', err);
            _renderSearchResults('Не вдалося виконати пошук. Перевірте зв’язок і повторіть.', null, query, true);
            return;
        }
        if (request !== _searchRequest) return;
        hits = Array.isArray(hits) ? hits : [];
        var where = _searchEverywhere ? 'У всіх ваших чатах' : 'У цій розмові';
        var full = hits.length >= SEARCH_SERVER_LIMIT;
        if (_searchMsgCount) _searchMsgCount.textContent = hits.length ? hits.length + (full ? '+' : '') : '';
        var status = where + ' нічого не знайдено.';
        if (full) status = where + ': показано ' + SEARCH_SERVER_LIMIT + ' найновіших збігів. Уточніть запит, щоб знайти давніші.';
        else if (hits.length) status = where + ': ' + hits.length + ' ' + _pluralize(hits.length, 'збіг', 'збіги', 'збігів') + '.';
        _renderSearchResults(status, hits, query);
    }

    // Channel info panel button
    var _infoBtn = document.getElementById('chatInfoBtn');
    var _infoPanel = document.getElementById('chatInfoPanel');
    var _infoPanelClose = document.getElementById('chatInfoPanelClose');

    if (_infoBtn) {
        _infoBtn.addEventListener('click', function () {
            if (!_currentChannel) return;
            _toggleChatPanel('info', function () {
                _setInfoPanelTitle(_currentChannel ? _currentChannel.name : 'Канал');
                _renderInfoPanel();
            });
        });
    }
    var _profileBtn = document.getElementById('chatProfileBtn');
    if (_profileBtn) {
        _profileBtn.addEventListener('click', function () {
            if (!_currentChannel || !_currentChannel.isDm || _currentChannel.dmOtherUserId == null) return;
            _showUserProfile(_currentChannel.dmOtherUserId);
        });
    }
    if (_infoPanelClose) {
        _infoPanelClose.addEventListener('click', function () {
            _closeChatPanelsFromUser();
        });
    }

    // keepPlace: the open panel is refreshed after a change to its member list. The old
    // list stays until the new one is ready: an empty panel would scroll back to the top.
    async function _renderInfoPanel(keepPlace) {
        var body = document.getElementById('chatInfoPanelBody');
        if (!body || !_currentChannel) return;
        if (!keepPlace) body.innerHTML = '<div style="padding:16px;text-align:center;color:var(--gray-400);font-size:13px">Завантаження...</div>';

        // AC-19: the server decides who manages a channel (chat.channels.manage
        // or channel creator) and sends it as channel.canManage.
        var isAdmin = _currentChannel.canManage === true;
        var isDm = _currentChannel.isDm;
        var infoChannel = _currentChannel;
        var membersFailed = false;

        try {
            var members = await _api('GET', '/channels/' + infoChannel.id + '/members');
            if (_currentChannel !== infoChannel) return;
            _channelMembers = members || [];
            _rememberMembers(infoChannel.id, _channelMembers);
            if (!isDm) _setHeaderMemberCount(infoChannel, _channelMembers.length);
        } catch (err) {
            if (_currentChannel !== infoChannel) return;
            // Nobody may look like a member, or like already added, when the list is unknown.
            _channelMembers = [];
            membersFailed = true;
        }

        var html = '';

        // ─── Edit section (admin only, not DM) ───
        if (isAdmin && !isDm) {
            html += '<div class="chat-info-edit-section">' +
                '<div class="chat-photo-row">' +
                    '<span id="chatAvatarPreview" aria-hidden="true"></span>' +
                    '<input id="chatAvatarInput" type="file" accept="image/jpeg,image/png,image/webp" hidden>' +
                    '<button type="button" id="chatAvatarPick" aria-describedby="chatAvatarHint">Вибрати фото</button>' +
                    '<button type="button" id="chatAvatarRemove">Прибрати</button>' +
                '</div>' +
                '<div id="chatAvatarHint">JPG, PNG або WebP до 5 МБ · квадрат по центру</div>' +
                '<div id="chatEditStatus" role="alert"></div>' +
                '<div class="chat-info-field"><label for="_infoPanelName">Назва</label>' +
                    '<input type="text" id="_infoPanelName" value="' + _esc((_currentChannel.name || '').replace(/^#/, '')) + '" maxlength="40" aria-describedby="_infoPanelNameHint _infoPanelNameCount">' +
                    '<div class="chat-name-meta"><span class="chat-name-hint" id="_infoPanelNameHint" role="alert"></span><span class="chat-name-count" id="_infoPanelNameCount"></span></div>' +
                '</div>' +
                '<div class="chat-info-field"><label for="_infoPanelDesc">Опис</label>' +
                    '<input type="text" id="_infoPanelDesc" value="' + _esc(_currentChannel.description || '') + '" maxlength="200">' +
                '</div>' +
                '<button class="chat-info-save-btn" id="_infoPanelSave">Зберегти</button>' +
            '</div>';
        }

        // ─── Mute toggle ───
        var isMuted = _currentChannel.muted || false;
        html += '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border-color);">' +
            '<span>Сповіщення<small class="chat-mute-note" id="_infoPanelMuteNote"></small></span>' +
            '<label class="chat-mute-toggle">' +
                '<input type="checkbox" id="_infoPanelMute" aria-label="Сповіщення цього чату"' + (isMuted ? '' : ' checked') + '>' +
                '<span class="chat-mute-slider"></span>' +
            '</label>' +
        '</div>';

        if (window.ChatTaskOutcomes) html += window.ChatTaskOutcomes.rowHtml(infoChannel);
        if (_eventCards) html += _eventCards.rulesHtml(infoChannel);
        if (_dailyCards) html += _dailyCards.rulesHtml(infoChannel);

        // ─── Members ───
        var count = _channelMembers.length;
        html += '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px 8px">' +
            '<div class="chat-info-section-label" style="padding:0;font-weight:600">' + (membersFailed ? 'Учасники' : count + ' ' + _pluralize(count, 'учасник', 'учасники', 'учасників')) + '</div>' +
            (isAdmin && !membersFailed ? '<button class="chat-sidebar-action-btn" id="chatAddMemberBtn" title="Додати учасника"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>' : '') +
            '</div>';
        if (membersFailed) {
            html += '<div class="chat-info-inline-status is-error" role="alert">Не вдалося завантажити учасників. Відкрий інформацію ще раз.</div>';
        }
        _channelMembers.forEach(function (u) {
            var isGuardianUser = u.username === 'guardian';
            var isOpenclawUser = u.username === 'openclaw';
            var memberAvatar = renderPersonAvatar(u.avatarUrl, u.displayName || u.username, {
                fallback: isGuardianUser ? 'М' : isOpenclawUser ? 'П' : ''
            });
            var colorClass = isGuardianUser ? 'chat-avatar-guardian' : isOpenclawUser ? 'chat-avatar-bot' : 'chat-avatar-color-' + _colorIdx(u.id || 0);
            var avatarStyle = '';
            var badgeHtml = isGuardianUser ? '<span class="chat-bot-badge guardian-badge">модерація</span>' : isOpenclawUser ? '<span class="chat-bot-badge">помічник</span>' : '';
            var removeBtn = isAdmin && String(u.id || u.userId) !== _currentUserId && !isGuardianUser && !isOpenclawUser
                ? '<button class="chat-info-member-remove" data-remove-uid="' + (u.id || u.userId) + '" title="Видалити">✕</button>'
                : '';
            html += '<div class="chat-info-member" data-user-id="' + (u.id || u.userId) + '" style="cursor:pointer;padding:4px 16px;">' +
                '<div class="chat-info-member-avatar ' + colorClass + '"' + (avatarStyle ? ' style="' + avatarStyle + '"' : '') + '>' + memberAvatar + '</div>' +
                '<div style="flex:1">' +
                    '<div class="chat-info-member-name">' + _esc(u.displayName || u.username) + badgeHtml + '</div>' +
                    '<div class="chat-shift-mark" data-shift-user="' + (u.id || u.userId) + '" hidden></div>' +
                    '<div class="chat-info-member-role">' + _esc(_jobLabel(u)) + '</div>' +
                    '<div class="chat-peer-status chat-info-member-status">' + _esc(_chatUserStatusLabel(u.id || u.userId)) + '</div>' +
                '</div>' +
                removeBtn +
            '</div>';
        });

        // ─── Danger zone (admin only, not DM) ───
        if (isAdmin && !isDm) {
            html += '<div class="chat-info-danger">' +
                '<button class="chat-info-danger-btn" id="_infoPanelArchive" aria-describedby="_infoPanelArchiveHint">Архівувати</button>' +
                '<p class="chat-info-danger-hint" id="_infoPanelArchiveHint">Канал зникне зі списку. Повернути його можна кнопкою «Архів» під списком чатів.</p>' +
            '</div>';
        }

        body.innerHTML = html;
        _renderShiftMarks();

        // ─── Event listeners ───
        // Save channel
        var saveBtn = body.querySelector('#_infoPanelSave');
        if (saveBtn) {
            var nameField = _bindChannelNameField(body.querySelector('#_infoPanelName'),
                body.querySelector('#_infoPanelNameCount'), body.querySelector('#_infoPanelNameHint'));
            var picker = body.querySelector('#chatAvatarPick');
            var input = body.querySelector('#chatAvatarInput');
            var remove = body.querySelector('#chatAvatarRemove');
            var preview = body.querySelector('#chatAvatarPreview');
            var status = body.querySelector('#chatEditStatus');
            var nameInput = body.querySelector('#_infoPanelName');
            var descInput = body.querySelector('#_infoPanelDesc');
            var photo, revision = 0;
            function stillHere() { return _currentChannel === infoChannel && body.contains(saveBtn); }
            function paintPhoto() {
                var img = _channelPhoto(photo === undefined ? infoChannel.avatarUrl : photo);
                preview.innerHTML = img || _esc(_channelInitial(nameInput.value));
                picker.textContent = img ? 'Замінити фото' : 'Вибрати фото';
                remove.hidden = !img;
                remove.textContent = 'Прибрати';
            }
            paintPhoto();
            nameInput.addEventListener('input', function () { if (!saveBtn.disabled) paintPhoto(); });
            picker.addEventListener('click', function () { input.click(); });
            input.addEventListener('change', async function () {
                var file = input.files[0];
                if (!file) return;
                input.value = '';
                var token = ++revision;
                saveBtn.disabled = true;
                status.textContent = 'Готуємо фото…';
                try {
                    var url = await _prepareChannelPhoto(file);
                    if (token !== revision || !stillHere()) return;
                    photo = url;
                    paintPhoto();
                    status.textContent = '';
                    saveBtn.disabled = false;
                } catch (_) {
                    if (token !== revision || !stillHere()) return;
                    status.textContent = 'Не вдалося відкрити фото. Виберіть інше або скасуйте вибір.';
                    remove.hidden = false;
                    remove.textContent = 'Скасувати';
                }
            });
            remove.addEventListener('click', function () {
                ++revision;
                photo = saveBtn.disabled ? undefined : null;
                status.textContent = '';
                saveBtn.disabled = false;
                paintPhoto();
                picker.focus();
            });
            saveBtn.addEventListener('click', async function() {
                if (!stillHere() || saveBtn.disabled) return;
                var newName = nameField.require();
                if (!newName) return;
                var changes = {};
                if (newName.trim() !== (infoChannel.name || '').replace(/^#/, '')) changes.name = '#' + newName.trim();
                if (descInput.value.trim() !== (infoChannel.description || '')) changes.description = descInput.value.trim();
                if (photo !== undefined) changes.avatarUrl = photo;
                if (!Object.keys(changes).length) return;
                var controls = [saveBtn, picker, remove, nameInput, descInput];
                controls.forEach(function (control) { control.disabled = true; });
                status.textContent = '';
                try {
                    var saved = await _api('PATCH', '/channels/' + infoChannel.id, changes);
                    if (!saved || String(saved.id) !== String(infoChannel.id)) throw new Error('channel');
                    var listed = _channels.find(function (c) { return String(c.id) === String(infoChannel.id); });
                    Object.keys(changes).forEach(function (field) {
                        infoChannel[field] = saved[field];
                        if (listed) listed[field] = saved[field];
                    });
                    _renderChannels();
                    if (!stillHere()) return;
                    photo = undefined;
                    paintPhoto();
                    _renderChatHeader(infoChannel);
                    _setInfoPanelTitle(infoChannel.name);
                    if (typeof showNotification === 'function') showNotification('Зміни збережено', 'success');
                } catch(e) {
                    if (stillHere()) status.textContent = 'Не вдалося зберегти зміни. Спробуйте ще раз.';
                } finally {
                    controls.forEach(function (control) { control.disabled = false; });
                }
            });
        }

        // Mute toggle
        var muteEl = body.querySelector('#_infoPanelMute');
        if (muteEl) {
            _paintMuteState();
            var muteRow = muteEl.closest('.chat-mute-toggle').parentNode;
            muteEl.addEventListener('change', async function() {
                var opened = muteRow.nextElementSibling && muteRow.nextElementSibling.matches('.chat-mute-choices') ? muteRow.nextElementSibling : null;
                if (opened) opened.remove();
                if (!muteEl.checked) {
                    // Still on until a time is chosen.
                    muteEl.checked = true;
                    if (!opened) {
                        var choices = _muteChoices(infoChannel, function () { choices.remove(); });
                        muteRow.after(choices);
                    }
                    return;
                }
                try {
                    await _setChannelMuted(infoChannel.id, false);
                } catch(e) {
                    console.error('[Chat] Mute error:', e);
                    muteEl.checked = !muteEl.checked;
                }
            });
        }

        if (_eventCards) _eventCards.bindRules(body);
        if (_dailyCards) _dailyCards.bindRules(body, infoChannel);
        if (window.ChatTaskOutcomes) window.ChatTaskOutcomes.bind(body, infoChannel, {
            api: _api,
            notify: function (text, type) { if (typeof showNotification === 'function') showNotification(text, type); }
        });

        // Add member button
        var addBtn = body.querySelector('#chatAddMemberBtn');
        if (addBtn) {
            addBtn.addEventListener('click', function () { _openAddMemberModal(); });
        }

        // Remove member buttons
        body.querySelectorAll('.chat-info-member-remove').forEach(function(btn) {
            btn.addEventListener('click', async function(e) {
                e.stopPropagation();
                var uid = btn.dataset.removeUid;
                var member = _channelMembers.find(function (m) { return String(m.id) === String(uid); }) || {};
                // The dialog names the person, and Enter pressed by accident cancels.
                if (!await confirmModal('Прибрати ' + (member.displayName || member.username || 'учасника') + ' з каналу?', {
                    type: 'danger', okText: 'Прибрати', safeDefault: true, initialFocus: '.confirm-cancel'
                })) return;
                try {
                    await _api('DELETE', '/channels/' + infoChannel.id + '/members/' + uid);
                    if (_isOpenChannel(infoChannel.id)) _renderInfoPanel(true);
                } catch(e2) { if (typeof showNotification === 'function') showNotification('Помилка видалення', 'error'); }
            });
        });

        // Archive channel
        var archiveBtn = body.querySelector('#_infoPanelArchive');
        if (archiveBtn) {
            archiveBtn.addEventListener('click', async function() {
                var channel = _currentChannel;
                if (!channel) return;
                if (!await confirmModal('Архівувати канал "' + channel.name + '"? Він перейде в «Архів»: повідомлення, файли й учасники збережуться, канал можна буде відновити.', { type: 'warning', okText: 'Архівувати' })) return;
                _archivingChannelId = channel.id;
                try {
                    await _api('PATCH', '/channels/' + channel.id, { isArchived: true });
                    if (_isOpenChannel(channel.id)) _showChatList(channel);
                    else _refreshChannelList();
                    if (typeof showNotification === 'function') showNotification('Канал архівовано', 'success');
                } catch(e) { _archivingChannelId = null; if (typeof showNotification === 'function') showNotification('Помилка архівування', 'error'); }
            });
        }

        // Click member → profile
        body.querySelectorAll('.chat-info-member[data-user-id]').forEach(function (el) {
            el.addEventListener('click', function (ev) {
                if (ev.target.closest('.chat-info-member-remove')) return;
                _showUserProfile(parseInt(el.dataset.userId, 10));
            });
        });
    }

    // ---- «@»: mentions nobody has looked at yet (js/chat-mention-marks.js) ----
    var _mentionJump = document.getElementById('chatMentionJump');
    var _mentionMarks = window.ChatMentionMarks ? window.ChatMentionMarks.createStore({
        storage: (function () { try { return window.localStorage; } catch (e) { return null; } })(),
        getUserId: function () { return _currentUserId; }
    }) : { list: function () { return []; }, add: function () {}, keepUnseen: function () {}, see: function () {} };

    function _openMentions() {
        var channel = _currentChannel && (_findChannel(_currentChannel.id) || _currentChannel);
        return channel ? _mentionMarks.list(channel) : [];
    }

    function _paintMentionJump() {
        if (!_mentionJump) return;
        var count = _openMentions().length;
        _mentionJump.hidden = !count;
        _mentionJump.lastElementChild.textContent = count > 1 ? count : '';
        _mentionJump.setAttribute('aria-label', 'Перейти до згадки. Непрочитаних згадок: ' + count);
    }

    // A mention is read when its message is on screen; one in a thread, when that thread shows it.
    function _checkMentions() {
        var open = _openMentions();
        if (open.length && _isConversationInView(_currentChannel.id)) {
            var area = _messagesEl.getBoundingClientRect();
            var seen = open.filter(function (item) {
                if (item.root) {
                    return String(_currentThreadId) === String(item.root) &&
                        Boolean(document.querySelector('.chat-thread-msg[data-thread-message-id="' + Number(item.id) + '"]'));
                }
                var el = _bubbleById(item.id);
                var box = el && el.getBoundingClientRect();
                return Boolean(box) && box.top < area.bottom - 20 && box.bottom > area.top + 20;
            });
            if (seen.length) _mentionsSeen(seen.map(function (item) { return item.id; }));
        }
        _paintMentionJump();
    }

    function _mentionsSeen(ids) {
        _mentionMarks.see(ids);
        _paintMentionJump();
        _scheduleChannelsRender();
    }

    var _mentionCheckRaf = 0;
    function _checkMentionsSoon() {
        if (_mentionCheckRaf) return;
        _mentionCheckRaf = requestAnimationFrame(function () { _mentionCheckRaf = 0; _checkMentions(); });
    }

    async function _jumpToMention() {
        var next = _openMentions()[0];
        if (!next) return _paintMentionJump();
        var sameChat = _sameChat();
        var found = await _jumpToMessage(next.root || next.id, 0);
        if (!sameChat()) return;
        if (found && next.root) found = await _openThread(next.root, _bubbleById(next.root));
        if (!sameChat()) return;
        // Found or gone, this one is dealt with: the next press goes on to the next mention.
        _mentionsSeen([next.id]);
        if (!found) showNotification('Не вдалося знайти повідомлення зі згадкою', 'warning');
    }
    if (_mentionJump) _mentionJump.addEventListener('click', _jumpToMention);
    window.addEventListener('focus', _checkMentionsSoon);
    document.addEventListener('visibilitychange', _checkMentionsSoon);
    window.addEventListener('chat:channel-selected', _paintMentionJump);

    // Scroll to bottom button
    var _scrollBottomBtn = document.getElementById('chatScrollBottom');
    var _messagesEl = document.getElementById('chatMessages');
    if (_scrollBottomBtn && _messagesEl) {
        _scrollBottomBtn.addEventListener('click', function () {
            _releaseJump();
            _messagesEl.scrollTop = _messagesEl.scrollHeight;
            _scrollBottomBtn.classList.remove('visible');
        });
    }

    // WebSocket chat events
    window.addEventListener('ws:chat', function (e) {
        _handleChatEvent(e.detail);
    });

    // Infinite scroll + scroll-to-bottom visibility
    if (_messagesEl) {
        _messagesEl.addEventListener('scroll', _checkMentionsSoon, { passive: true });
        _messagesEl.addEventListener('scroll', function () {
            // Infinite scroll up
            // After a failure only the button in the feed asks again, or every scroll would repeat it.
            if (this.scrollTop < 100 && !_loadingMore && _currentChannel && _oldestSeq > 1
                && !document.getElementById('chatOlderState')) {
                _loadOlderMessages();
            }
            // Show/hide scroll-to-bottom button
            var distFromBottom = this.scrollHeight - this.scrollTop - this.clientHeight;
            if (_scrollBottomBtn) {
                _scrollBottomBtn.classList.toggle('visible', distFromBottom > 200);
            }
        });
    }

    // Reconnect: send the outbox, then catch up on everything missed meanwhile.
    window.addEventListener('wsStatusChange', function (e) {
        if (e.detail && e.detail.connected) {
            _stopPolling();
            _drainOutbox();
            _syncChannelSubscriptions();
            _refreshUserStatuses();
            _catchUp();
        } else _pollUntilLive();
    });
    window.addEventListener('online', function () { _refreshUserStatuses(); _catchUp(); });
    // Back in the window: what arrived meanwhile is read now. A touch covers phones that skip the focus event.
    window.addEventListener('focus', function () { _flushPendingRead(); });
    document.addEventListener('visibilitychange', function () { _flushPendingRead(); });
    document.addEventListener('pointerdown', function () { _flushPendingRead(); }, { capture: true, passive: true });
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible') return;
        if (Date.now() - _lastCatchUpAt > CATCH_UP_MIN_GAP_MS) {
            _refreshUserStatuses();
            _catchUp();
        } else _scheduleChannelListRefresh();
    });

    // Init
    if (window.__EVENT_GENIX_CHAT_RENDER_TEST__) {
        window.__chatRenderSafetyHooks = Object.freeze({
            formatContent: _formatContent,
            channelPreviewText: _channelPreviewText,
            formatFileSize: _formatFileSize,
            formatBotContent: _formatBotContent,
            renderFileAttachment: _renderFileAttachment,
            renderLinkPreview: _renderLinkPreview,
            createMessageEl: _createMessageEl,
            showUserProfile: _showUserProfile,
            reminders: Object.freeze({
                openChannel: function (channel) { _chatActionError = ''; _currentChannel = channel; return _refreshReminders(); },
                remind: function (messageId, type) { window._remindMsgId = messageId; return window._doRemind(type); }
            }),
            plainStatusText: _plainStatusText,
            recentGifs: Object.freeze({
                setUser: function (userId) { _currentUserId = String(userId); },
                remember: _rememberSentGif,
                load: _loadRecentGifs
            }),
            reliableSend: Object.freeze({
                setSession: function (userId, channel, features) {
                    _chatActionError = '';
                    _currentUserId = String(userId);
                    _currentChannel = channel;
                    _chatFeatures = features || { pilot: false, features: {} };
                    _initOutbox(_currentUserId);
                    return _outboxReady;
                },
                sendMessage: _sendMessage,
                startEdit: function (msg) { _contextMsg = msg; _startEdit(); },
                cancelEdit: _cancelEdit,
                uploadFile: _uploadFile,
                retry: _retryOutboxEntry,
                drain: _drainOutbox,
                forward: function (msg) { _contextMsg = msg; return _forwardFromContext(); },
                reopenWhenSessionAnswers: _reopenWhenSessionAnswers,
                appendMessage: _appendMessage,
                forgetUser: _forgetOutboxUser,
                entries: function () { return _outboxStore().list(); }
            }),
            receive: Object.freeze({
                setChannels: function (list) { _channels = list; },
                channels: function () { return _channels; },
                setUsers: function (list) { _chatUsers = list; },
                setAdmin: function (value) { _isAdmin = value; },
                currentChannel: function () { return _currentChannel; },
                selectChannel: _selectChannel,
                handleChatEvent: _handleChatEvent,
                catchUp: _catchUp,
                refreshChannelList: _refreshChannelList,
                saveHistory: _saveHistoryNow,
                openCachedChat: _openCachedChat,
                historyCache: _historyCache,
                newWhileAway: function () { return _newWhileAway; },
                pendingReadSeq: function () { return _pendingReadSeq; },
                changesCursor: function () { return _changesCursor; }
            }),
            feed: Object.freeze({
                init: _init,
                loadChannels: _loadChannels,
                rememberPendingOpen: _rememberPendingDialogOpen,
                pinnedListHtml: _pinnedListHtml,
                forwardMessage: function (id) { _contextMsg = { id: id, el: _bubbleById(id) }; return _forwardFromContext(); },
                openSaved: _openSavedPanel,
                loadOlder: _loadOlderMessages,
                reply: function (id) { _replyToBubble(_bubbleById(id)); },
                edit: function (id) { _contextMsg = { id: id, el: _bubbleById(id), isOwn: true }; _startEdit(); },
                bookmarkMessage: function (id) { _contextMsg = { id: id, el: _bubbleById(id) }; return _bookmarkFromContext(); }
            })
        });
    } else {
        try {
            _checkAuthAndInit();
        } catch (err) {
            _handleChatInitError(err);
        }
    }

    // ==========================================
    // SIDEBAR FOOTER PANELS (status picker)
    // ==========================================
    function _setElementDisplay(el, visible, displayValue) {
        if (!el) return false;
        var wasVisible = el.style.display !== 'none' && el.style.display !== '';
        el.style.display = visible ? (displayValue || 'block') : 'none';
        return wasVisible !== visible;
    }

    function _isElementVisible(el) {
        return Boolean(el && el.style.display !== 'none' && el.style.display !== '');
    }

    function _closeChatTransientPanels() {
        var closed = false;
        if (_closeStatusPicker(false)) closed = true;
        if (_closeWallpaperPicker()) closed = true;
        if (_sidebar && _sidebar.classList.contains('open')) {
            _sidebar.classList.remove('open');
            if (_overlay) _overlay.classList.remove('visible');
            closed = true;
        }
        return closed;
    }

    // Own status: the avatar above the chat list opens the menu.
    var _statusBtn = document.getElementById('chatStatusBtn');
    var _statusPicker = document.getElementById('chatStatusPicker');

    function _statusItems() {
        return Array.prototype.slice.call(_statusPicker.querySelectorAll('.chat-status-option'));
    }

    // For how long the next chosen status stays; every opening of the menu starts from «без обмеження».
    var _statusFor = '';
    function _pickStatusFor(choice) {
        _statusFor = choice === 'always' ? '' : choice;
        _statusPicker.querySelectorAll('[data-status-for]').forEach(function (item) {
            item.setAttribute('aria-checked', String(item.dataset.statusFor === (_statusFor || 'always')));
        });
    }

    function _closeStatusPicker(returnFocus) {
        if (!_isElementVisible(_statusPicker)) return false;
        _setElementDisplay(_statusPicker, false);
        if (_statusBtn) _statusBtn.setAttribute('aria-expanded', 'false');
        if (returnFocus) _focusOpener(_statusBtn);
        return true;
    }

    function _openStatusPicker(last) {
        _pickStatusFor('');
        _statusPicker.style.display = 'grid';
        _keepPopupInView(_statusPicker, { shrink: true });
        _statusBtn.setAttribute('aria-expanded', 'true');
        var list = _statusItems();
        var current = list.find(function (item) { return !item.dataset.statusFor && item.getAttribute('aria-checked') === 'true'; });
        (last ? list[list.length - 1] : current || list[0]).focus();
    }

    if (_statusBtn && _statusPicker) {
        _statusBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            if (!_closeStatusPicker(true)) _openStatusPicker();
        });
        _statusBtn.addEventListener('keydown', function (e) {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            _openStatusPicker(e.key === 'ArrowUp');
        });
        _statusPicker.addEventListener('keydown', function (e) {
            // Focus goes back to the avatar first, so Tab continues from there.
            if (e.key === 'Tab') { _closeStatusPicker(true); return; }
            var list = _statusItems();
            var idx = list.indexOf(document.activeElement);
            var next = { ArrowDown: idx + 1, ArrowUp: idx - 1 + list.length, Home: 0, End: list.length - 1 }[e.key];
            if (next === undefined) return;
            e.preventDefault();
            list[next % list.length].focus();
        });
        _statusPicker.addEventListener('click', function (e) {
            var item = e.target.closest('[data-status-for]');
            if (item) _pickStatusFor(item.dataset.statusFor);
        });
        document.addEventListener('click', function (e) {
            if (!_statusPicker.contains(e.target)) _closeStatusPicker(false);
        });
    }
    // `endsIn` is for a status that is short by nature; a time chosen in the menu wins over it.
    window._setUserStatus = async function(emoji, text, endsIn) {
        try {
            var until = text ? ChatUiHelpers.statusUntil(_statusFor || endsIn, new Date()) : null;
            await _api('PATCH', '/users/me/status', { status: text || null, emoji: emoji || null, until: until ? until.toISOString() : null });
            var me = (_chatUsers || []).find(function (u) { return String(u.id) === String(_currentUserId); });
            if (_statusChangesDuringRefresh) _statusChangesDuringRefresh.add(String(_currentUserId));
            if (me) { me.chatStatus = text || null; me.chatStatusEmoji = emoji || null; me.chatStatusUntil = until; }
            _renderMyStatus();
            _closeStatusPicker(true);
            if (typeof showNotification === 'function') showNotification(text ? ('Статус: ' + ChatUiHelpers.statusLabel(text, until, new Date())) : 'Статус очищено', 'success');
        } catch (e) {
            if (typeof showNotification === 'function') showNotification('Помилка: ' + e.message, 'error');
        }
    };

    // v33.12.0: Info panel tabs (members/pinned/notes)
    window._switchInfoTab = function(tabName) {
        document.querySelectorAll('.chat-info-tab').forEach(function(t) {
            t.classList.toggle('active', t.dataset.tab === tabName);
        });
        document.querySelectorAll('.chat-info-tab-content').forEach(function(c) {
            c.style.display = c.id === 'infoTab-' + tabName ? '' : 'none';
        });
        if (tabName === 'notes' && _notes) _notes.load();
        if (tabName === 'media' && _media) _media.load();
    };

    // «Медіа» lives in js/chat-media-panel.js: a tab of the channel panel, and a panel of its own from «Ще».
    var _mediaRoot = document.getElementById('infoTab-media');
    var _media = _mediaRoot && window.ChatMediaPanel ? window.ChatMediaPanel.create({
        root: _mediaRoot,
        getChannelId: function () { return _currentChannel && _currentChannel.id; },
        api: _api,
        safeUrl: _safeUrl,
        fileSize: _formatFileSize,
        jump: function (hit) {
            if (window.matchMedia('(max-width: 768px)').matches) _closeAllChatPanels();
            _openSearchHit(hit);
        }
    }) : null;

    function _openMediaPanel() {
        if (!_currentChannel || !_media) return;
        if (!_toggleChatPanel('media', function () { _setInfoPanelTitle('Медіа й файли'); })) return;
        window._switchInfoTab('media');
    }

    // «Нотатки» live in js/chat-notes.js; the page only supplies its own helpers.
    var _notesRoot = document.getElementById('infoTab-notes');
    var _notes = _notesRoot && window.ChatNotes ? window.ChatNotes.create({
        root: _notesRoot,
        getChannelId: function () { return _currentChannel && _currentChannel.id; },
        isOpen: function () { return _chatPanelState.active === 'info' && _notesRoot.style.display !== 'none'; },
        api: _api,
        notify: _notifyChat,
        confirm: function (text) { return confirmModal(text, { type: 'danger', okText: 'Видалити' }); },
        copy: _copyChatText
    }) : null;
    window.addEventListener('ws:reconnected', function () { if (_notes) _notes.refreshIfOpen(); });

    // Polls live in js/chat-polls.js: the card inside a message and the window that creates one.
    var _pollOverlay = document.getElementById('chatPollOverlay');
    var _polls = _pollOverlay && window.ChatPolls ? window.ChatPolls.create({
        overlay: _pollOverlay,
        getUserId: function () { return _currentUserId; },
        api: _api,
        notify: _notifyChat,
        confirm: function (text) { return confirmModal(text, { type: 'danger', okText: 'Закрити' }); },
        onCreated: function (msg) {
            if (_currentChannel && String(_currentChannel.id) === String(msg.channelId)) _appendMessage(msg);
            else _noteChannelLastMessage(msg);
        },
        onChange: function (poll) { _updateHistoryMessage(poll.messageId, { poll: poll }); },
        focusBack: function () { _focusOpener(document.getElementById('chatPlusBtn')); }
    }) : null;
    document.getElementById('chatPollBtn')?.addEventListener('click', function () {
        if (_polls && _currentChannel) _polls.openForm(_currentChannel.id);
    });

    // «+» → «Прохання»: the window that sends a message with «Беру» under it.
    var _requestOverlay = document.getElementById('chatRequestOverlay');
    var _requestForm = _requestOverlay && window.ChatRequestForm ? window.ChatRequestForm.create({
        overlay: _requestOverlay,
        api: _apiTimed,
        newKey: function () { return _newClientMessageId('request'); },
        onCreated: function (msg) {
            if (_currentChannel && String(_currentChannel.id) === String(msg.channelId)) _appendMessage(msg);
            else _noteChannelLastMessage(msg);
        },
        focusBack: function () { _focusOpener(document.getElementById('chatPlusBtn')); }
    }) : null;
    document.getElementById('chatRequestBtn')?.addEventListener('click', function () {
        if (_requestForm && _currentChannel) _requestForm.open(_currentChannel.id);
    });

    // «Вибрати» in the menu of a message: several messages at once, see js/chat-selection.js.
    var TASK_TEXT_MAX = 5000;
    var _selectionBar = document.getElementById('chatSelectionBar');
    var _selection = _selectionBar && window.ChatSelection ? window.ChatSelection.create({
        feed: _messagesEl,
        bar: _selectionBar,
        describe: function (el) {
            if (!_validMessage(el)) return null;
            var actions = _messageActions(el);
            if (actions.indexOf('select') === -1) return null;
            var name = el.querySelector('.chat-bubble-username');
            return {
                id: el.dataset.messageId,
                seq: Number(el.dataset.seq) || 0,
                name: name ? name.title || name.textContent : '',
                time: _chatDateText(el.dataset.createdAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
                text: actions.indexOf('copy') === -1 ? '' : _messageRawText(el).trim(),
                canTask: actions.indexOf('create-task') !== -1,
                canDelete: actions.indexOf('delete') !== -1
            };
        },
        actions: {
            forward: function (items) {
                _openForward(items.map(function (item) { return { id: item.id, el: _bubbleById(item.id), name: item.name, text: item.text }; }), _selection.stop);
            },
            copy: function (items) { _copyChatText(ChatSelection.joinTexts(items)); _selection.stop(); },
            task: _taskFromSelection,
            delete: _deleteSelection
        },
        notify: _notifyChat,
        focusBack: function (message) {
            if (message && message.isConnected) message.focus({ preventScroll: true });
            else if (!_isTouchScreen()) document.getElementById('chatInput').focus();
        }
    }) : null;
    window.addEventListener('chat:channel-selected', function () { if (_selection) _selection.stop(); });

    function _isSelecting() { return Boolean(_selection && _selection.isOn()); }

    // A request has its own task, so its words do not go into another one.
    async function _taskFromSelection(items) {
        var sources = items.filter(function (item) { return item.canTask; });
        var el = _bubbleById(sources[0].id);
        var msg = { id: sources[0].id, userId: el && el.dataset.userId, content: sources[0].text };
        var together = sources.length > 1 ? ChatSelection.joinTexts(sources) : '';
        if (together.length > TASK_TEXT_MAX) together = together.slice(0, TASK_TEXT_MAX - 1).trimEnd() + '…';
        _selection.stop();
        await _createAITaskFromMsg(msg, el, together);
    }

    var _deletingSelection = false;
    async function _deleteSelection(items) {
        if (_deletingSelection) return;
        var mine = items.filter(function (item) { return item.canDelete; });
        var question = mine.length === items.length ? 'Видалити ' + ChatSelection.messagesText(mine.length) + '?'
            : 'Видалити ' + mine.length + ' з ' + items.length + '? Чужі повідомлення залишаться.';
        var gone = function (item) { _applyMessageDeleted(item.id, new Date().toISOString()); };
        _deletingSelection = true;
        try {
            if (!await confirmModal(question, { type: 'danger', okText: 'Видалити' })) return;
            var done = 0;
            for (var i = 0; i < mine.length; i += 1) {
                try {
                    // safeFetch resolves to null when there is no connection.
                    if (!await _api('DELETE', '/messages/' + mine[i].id)) break;
                    done += 1;
                    gone(mine[i]);
                } catch (err) {
                    // Somebody was faster: the message is gone all the same.
                    if (err && err.status === 404) { done += 1; gone(mine[i]); continue; }
                    console.error('[Chat] Delete error:', err);
                    if (!err || !err.status) break;
                }
            }
            if (done === mine.length) {
                _selection.stop();
                _notifyChat('Видалено ' + ChatSelection.messagesText(done), 'success');
            } else _notifyChat('Видалено ' + done + ' з ' + mine.length + '. Решта ще вибрана, спробуйте ще раз.', 'error');
        } finally {
            _deletingSelection = false;
        }
    }

    // The event behind a chat: header, sheet and live cards, see js/chat-event-cards.js.
    var _eventCards = window.ChatEventCards ? window.ChatEventCards.create({
        api: _api,
        notify: _notifyChat,
        grow: _growMessage,
        header: document.getElementById('chatEventHeader'),
        messages: _messagesEl,
        confirm: function (text) { return confirmModal(text, { okText: 'Увімкнути' }); },
        canSetRules: function () { return typeof canAccess === 'function' && canAccess('manage_settings') === true; }
    }) : null;

    // The personal «CRM» conversation: its cards and announcements, see js/chat-personal-cards.js.
    var _canPublishAnnouncements = function () { return typeof canAccess === 'function' && canAccess(window.TeamAnnouncements.PUBLISH_ACTION) === true; };
    var _announcements = window.TeamAnnouncements ? window.TeamAnnouncements.create({ api: _api, notify: _notifyChat, canPublish: _canPublishAnnouncements }) : null;
    var _personalCards = window.ChatPersonalCards && _announcements ? window.ChatPersonalCards.create({
        api: _api,
        grow: _growMessage,
        bar: document.getElementById('chatPersonalBar'),
        messages: _messagesEl,
        announcements: _announcements,
        canPublish: _canPublishAnnouncements
    }) : null;

    // Shared cards of the day: the morning summary and the handover of the shift, see js/chat-daily-cards.js.
    var _dailyCards = window.ChatDailyCards ? window.ChatDailyCards.create({
        api: _api,
        notify: _notifyChat,
        grow: _growMessage,
        messages: _messagesEl,
        canSetRules: function () { return typeof canAccess === 'function' && canAccess('manage_settings') === true; }
    }) : null;

    // Guests of an event chat: a separate conversation, see js/chat-guests.js.
    var _guests = window.ChatGuests ? window.ChatGuests.create({ api: _api }) : null;

    // «Архів»: the server lists archived channels and checks the right to restore them.
    var _archivingChannelId = null;
    var _archive = window.ChatArchive ? window.ChatArchive.create({
        api: _api,
        notify: _notifyChat,
        onRestored: async function (channelId) {
            await _loadChannels({ showLoading: false, reselect: false });
            var channel = _findChannelById(_channels, channelId);
            if (channel) await _selectChannel(channel);
            else _archive.refresh();
        }
    }) : null;
    document.getElementById('chatArchiveBtn')?.addEventListener('click', function () {
        if (!_archive) return;
        _toggleChatPanel('archive', function () {
            _setInfoPanelTitle('Архів каналів');
            _archive.open(document.getElementById('chatInfoPanelBody'));
        });
        // On a phone the list of chats is a drawer over the panel.
        if (_sidebar) _sidebar.classList.remove('open');
        if (_overlay) _overlay.classList.remove('visible');
    });

    function _onChannelArchiveChange(channelId, archived) {
        // The person who archives is already served by the button handler.
        var own = archived && Number(channelId) === Number(_archivingChannelId);
        if (!archived && Number(channelId) === Number(_archivingChannelId)) _archivingChannelId = null;
        if (_archive && _chatPanelState.active === 'archive') _archive.refresh();
        if (own) return;
        var isOpen = archived && _currentChannel && Number(_currentChannel.id) === Number(channelId);
        if (isOpen) {
            _notifyChat('Канал «' + _currentChannel.name + '» перенесено в архів', 'info');
            _showChatList(_currentChannel);
            return;
        }
        _loadChannels({ showLoading: false, reselect: false });
    }

    function _notifyChat(text, type) {
        if (typeof showNotification === 'function') showNotification(text, type);
    }

    // ==========================================
    // INITIALIZATION
    // ==========================================

    async function _init() {
        var openingChannel = _currentChannel;
        _startShiftRefresh();
        try {
            _setChatActionError('Чат ще завантажується. Дочекайтеся завершення.');
            _showDialogLoadingState();
            var results = await Promise.all([
                _api('GET', '/channels'),
                _api('GET', '/users')
            ]);
            _channels = results[0] || [];
            _chatUsers = results[1] || [];
            _scheduleHistorySave();
            _setChatActionError(null);
            _chatBootStep('channels:loaded', { channels: _channels.length, users: _chatUsers.length });

            _renderChannels();
            _syncChannelSubscriptions();

            var assistantChannel = await _ensureAssistantDialogChannelFromBridge(_channels);
            // A click or manual selection may have won while the list was loading.
            if (_currentChannel !== openingChannel || _pendingPushLookup) return;
            if (_pushDelivery && _pushDelivery.expires <= Date.now()) _endPush('cancel');
            if (_pushDelivery) {
                await _openPushedChannel(_pushDelivery.channelId, _pushDelivery);
                return;
            }
            var initialChannel = assistantChannel || _resolveInitialChannelTarget(_channels);
            if (initialChannel) {
                var linked = _takeUrlMessage();
                await _selectChannel(initialChannel);
                // A tap while history loaded may already have opened another chat.
                if (linked && _isOpenChannel(linked.channelId) && String(linked.channelId) === String(initialChannel.id)) {
                    await _openSearchHit(linked);
                }
            } else {
                _renderDialogEmptyState(_getInitialDialogEmptyState(_channels));
            }
            _chatBootStep('render:done');
        } catch (err) {
            console.error('[Chat] Init error:', err);
            if (await _openCachedChat()) return;
            throw err;
        }
    }

    async function _loadChannels(options) {
        options = options || {};
        try {
            if (options.showLoading !== false) {
                _showDialogLoadingState('Оновлюю діалоги…', 'Перевіряємо доступні канали та останню активну розмову');
            }
            _channels = await _api('GET', '/channels') || [];
            _setChatActionError(null);
            _renderChannels();
            _syncChannelSubscriptions();
            _scheduleHistorySave();
            if (options.reselect !== false) {
                var assistantChannel = await _ensureAssistantDialogChannelFromBridge(_channels);
                var target = assistantChannel || _resolveInitialChannelTarget(_channels);
                if (target) {
                    await _selectChannel(target);
                } else {
                    _renderDialogEmptyState(_getInitialDialogEmptyState(_channels));
                }
            }
        } catch (err) {
            console.error('[Chat] Load channels error:', err);
            if (await _openCachedChat()) return;
            _renderDialogEmptyState({
                title: 'Не вдалося відкрити діалог',
                hint: err && err.message ? err.message : 'Помилка завантаження каналів'
            });
        }
    }

    // ==========================================
    // CHANNELS
    // ==========================================

    function _renderChannels() {
        _watchTimedMutes();
        var list = document.getElementById('chatChannelsList');
        if (!list) return;

        // One list: pinned chats first, then the newest conversation, whatever its kind.
        var shownChannels = _sortChannelList(_listedChannels(_channels));
        var pinnedChannels = shownChannels.filter(function (c) { return c.pinned; });
        var otherChannels = shownChannels.filter(function (c) { return !c.pinned; });

        _rowDrafts = _composerStore.drafts();
        // Rows that did not change stay the same elements: the list redraws on every chat event.
        var rows = new Map();
        var labels = new Map();
        Array.prototype.forEach.call(list.children, function (node) {
            if (node._ch) rows.set(String(node._ch.id), node);
            else if (node.classList.contains('chat-section-label')) labels.set(node.textContent, node);
        });
        var next = [];

        function addSection(label) {
            var lbl = labels.get(label);
            if (!lbl) {
                lbl = document.createElement('div');
                lbl.className = 'chat-section-label';
                lbl.textContent = label;
            }
            next.push(lbl);
        }
        function addChannel(ch, idx) { next.push(_createChannelEl(ch, idx, rows.get(String(ch.id)))); }

        if (pinnedChannels.length) {
            addSection('Закріплені');
            pinnedChannels.forEach(addChannel);
            if (otherChannels.length) addSection('Усі чати');
        }
        otherChannels.forEach(addChannel);
        var keep = new Set(next);
        Array.prototype.slice.call(list.children).forEach(function (node) { if (!keep.has(node)) node.remove(); });
        var place = list.firstElementChild;
        next.forEach(function (node) {
            if (node === place) place = place.nextElementSibling;
            else list.insertBefore(node, place);
        });
        if (!shownChannels.length) {
            list.innerHTML = '<div class="chat-list-empty">Доступних розмов поки немає.</div>';
        }
        _applyInboxFilters();
    }

    // First visible letter of a channel name. Skips "#", spaces and emoji and
    // never splits a surrogate pair (charAt(1) used to draw "�" or nothing).
    function _channelPhoto(url) {
        return typeof url === 'string' && url.length <= 65536 && /^data:image\/(?:webp|jpeg);base64,[a-z0-9+/]+=*$/i.test(url)
            ? '<img class="chat-channel-photo" alt="" src="' + url + '">' : '';
    }

    async function _prepareChannelPhoto(file) {
        if (!/^image\/(jpeg|png|webp)$/.test(file.type) || !file.size || file.size > 5 * 1024 * 1024) throw new Error('file');
        var bitmap = await createImageBitmap(file);
        try {
            var canvas = document.createElement('canvas');
            canvas.width = canvas.height = 128;
            var side = Math.min(bitmap.width, bitmap.height);
            canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 128, 128);
            var url = canvas.toDataURL('image/webp', 0.82);
            if (!_channelPhoto(url)) url = canvas.toDataURL('image/jpeg', 0.84);
            if (!_channelPhoto(url)) throw new Error('format');
            return url;
        } finally { bitmap.close(); }
    }

    function _channelInitial(name) {
        var chars = Array.from(String(name || ''));
        for (var i = 0; i < chars.length; i++) {
            if (/[\p{L}\p{N}]/u.test(chars[i])) return chars[i].toUpperCase();
        }
        return '#';
    }

    // «Чернетка: …» in place of the last message. The open chat shows its draft in the field itself;
    // on a phone the list covers that field.
    var _rowDrafts = {};
    function _channelDraftHtml(ch, isActive) {
        var draft = _rowDrafts[_composerStore.channelKey(ch.id)];
        if (!draft || (isActive && !_isPhoneLayout())) return '';
        var text = ChatUiHelpers.nameMentions(draft.text.replace(/\s+/g, ' '), _mentionName);
        return '<div class="chat-channel-preview is-draft"><b>Чернетка:</b> ' + _esc(_truncate(text || '📎 ' + draft.fileName, 35)) + '</div>';
    }

    function _channelPreviewText(ch) {
        var content = ChatUiHelpers.nameMentions(_clean(ch.lastMessageContent || ''), _mentionName);
        var type = ch.lastMessageContentType || '';
        var text = content;
        if (type === 'gif' || /^https:\/\/media\d*\.giphy\.com\//i.test(content)) text = 'GIF';
        else if (type === 'sticker' && (/^https?:/i.test(content) || /^Стікер «/.test(content))) text = 'Стікер';
        else if (type === 'poll') text = '📊 ' + content;
        if (!text) {
            if (!ch.lastMessageAt) return ch.description || 'Ще немає повідомлень';
            text = 'Повідомлення';
        }
        var own = ch.lastMessageUserId != null && String(ch.lastMessageUserId) === String(_currentUserId);
        // DMs name only our own side ("Ви: …"); channels name every author.
        var author = own ? 'Ви' : (ch.isDm || ch.type === 'crm' || !(ch.lastMessageDisplayName || ch.lastMessageUsername) ? '' :
            _person({ id: ch.lastMessageUserId, username: ch.lastMessageUsername, displayName: ch.lastMessageDisplayName }).name);
        return (author ? author + ': ' : '') + text;
    }

    // Keep the conversation list in step with every message we show or receive,
    // including the open conversation and our own sends.
    var _channelsRenderRaf = 0;
    function _noteChannelLastMessage(msg) {
        if (!msg || msg.channelId == null || !msg.createdAt) return null;
        var ch = _channels.find(function (c) { return String(c.id) === String(msg.channelId); });
        if (!ch) return null;
        if (ch.lastMessageAt && new Date(msg.createdAt) < new Date(ch.lastMessageAt)) return ch;
        ch.lastMessageContent = msg.content;
        ch.lastMessageContentType = msg.contentType || 'text';
        ch.lastMessageUsername = msg.username;
        ch.lastMessageDisplayName = msg.displayName || msg.username;
        ch.lastMessageUserId = msg.userId;
        ch.lastMessageAt = msg.createdAt;
        _channels = _sortChannelList(_channels);
        _scheduleChannelsRender();
        return ch;
    }

    // Mark read, then let the sidebar badges recount (js/ws.js listens).
    function _markChannelRead(channelId, seq) {
        var readChannel = _findChannel(channelId);
        if (readChannel) _mentionMarks.keepUnseen(readChannel);
        if (readChannel && seq != null && !(Number(readChannel.lastReadSeq) >= Number(seq))) readChannel.lastReadSeq = Number(seq);
        return Promise.resolve(_api('PUT', '/channels/' + channelId + '/read', { seq: seq }))
            .then(function () {
                try { window.dispatchEvent(new CustomEvent('chat:unread-refresh')); } catch (_) { /* ignore */ }
            })
            .catch(function () { _scheduleChannelListRefresh(); });
    }

    function _scheduleChannelsRender() {
        if (_channelsRenderRaf) return;
        _channelsRenderRaf = requestAnimationFrame(function () {
            _channelsRenderRaf = 0;
            _renderChannels();
        });
    }

    // `old` is this chat's row from the last redraw; it comes back when nothing on it changed.
    function _createChannelEl(ch, idx, old) {
        var isActive = _currentChannel && _currentChannel.id === ch.id;
        var hasUnread = ch.unreadCount > 0;
        var className = 'chat-channel-item' + (isActive ? ' active' : '') + (hasUnread ? ' has-unread' : '') + (ch.pinned ? ' is-pinned' : '');

        var isDm = ch.isDm || false;
        var colorClass = isDm ? 'chat-avatar-color-' + _colorIdx(ch.dmOtherUserId || idx) : 'chat-channel-color-' + _channelColorIdx(parseInt(ch.id, 10) || idx); // by id: colours stay put when the list reorders
        var iconClass = isDm ? 'chat-channel-dm-icon' : 'chat-channel-icon';
        var dmUser = isDm && _chatUsers.find(user => String(user.id) === String(ch.dmOtherUserId));
        var icon = isDm
            ? renderPersonAvatar(dmUser?.avatarUrl, dmUser?.displayName || ch.name)
            : _channelPhoto(ch.avatarUrl) || _esc(_channelInitial(ch.name));
        var preview = _channelPreviewText(ch);
        var unsentVoice = _voiceStaysIn(ch.id);
        var draft = _channelDraftHtml(ch, isActive);
        var mentioned = _mentionMarks.list(ch).length > 0;

        var timeStr = '';
        if (ch.lastMessageAt) {
            timeStr = _chatDayKey(ch.lastMessageAt) === _chatDayKey(new Date())
                ? _chatDateText(ch.lastMessageAt, { hour: '2-digit', minute: '2-digit' })
                : _chatDateText(ch.lastMessageAt, { day: 'numeric', month: 'short' });
        }

        var dmOnlineDot = isDm && ch.dmOtherUserId ? '<span class="chat-online-dot sidebar-dot' + (_onlineUsers && _onlineUsers[String(ch.dmOtherUserId)] ? ' online' : '') + '" data-user-id="' + ch.dmOtherUserId + '"></span>' : '';

        var html =
            '<div class="' + iconClass + ' ' + colorClass + '">' + icon + dmOnlineDot + '</div>' +
            '<div class="chat-channel-info" role="button" tabindex="0">' +
                '<div class="chat-channel-name-row">' +
                    '<div class="chat-channel-name"' + (isDm ? ' title="' + _esc(ch.name) + '"' : '') + '>' + _channelNameHtml(ch, true) + '</div>' +
                    (ch.muted ? '<span class="chat-channel-muted-icon" title="Сповіщення вимкнено" aria-label="Сповіщення вимкнено"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M13.73 21a2 2 0 0 1-3.46 0"/><path d="M18.63 13A17.9 17.9 0 0 1 18 8"/><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M18 8a6 6 0 0 0-9.33-5"/><line x1="1" y1="1" x2="23" y2="23"/></svg></span>' : '') +
                '</div>' +
                (isDm && ch.dmOtherUserId ? '<span class="chat-peer-status" data-user-id="' + _esc(String(ch.dmOtherUserId)) + '">' + _esc(_chatUserStatusLabel(ch.dmOtherUserId)) + '</span>' : '') +
                '<div class="chat-channel-preview-row">' +
                    (unsentVoice
                        ? '<div class="chat-channel-preview is-unsent-voice">Голосове не надіслано</div>'
                        : draft || '<div class="chat-channel-preview">' + _esc(_truncate(preview, 35)) + '</div>') +
                    (timeStr ? '<span class="chat-channel-time">' + timeStr + '</span>' : '') +
                    (mentioned ? '<span class="chat-channel-mention" role="img" aria-label="Вас згадали" title="Вас згадали">@</span>' : '') +
                    (hasUnread ? '<div class="chat-channel-badge' + (ch.muted ? ' is-muted' : '') + '">' + ch.unreadCount + '</div>' : '') +
                '</div>' +
            '</div>' +
            '<button type="button" class="chat-channel-pin" aria-pressed="' + (ch.pinned ? 'true' : 'false') + '" title="' + (ch.pinned ? 'Відкріпити чат' : 'Закріпити чат зверху') + '" aria-label="' + _esc((ch.pinned ? 'Відкріпити чат ' : 'Закріпити чат зверху: ') + ch.name) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg></button>';

        if (old && old._ch === ch && old._html === html) {
            if (old.className !== className) old.className = className;
            _paintRowTyping(old);
            return old;
        }
        var el = document.createElement('div');
        el.className = className;
        el.dataset.channelId = ch.id;
        el._ch = ch;
        el._html = html;
        el.innerHTML = html;

        el.querySelector('.chat-channel-pin').addEventListener('click', function (e) {
            e.stopPropagation();
            _toggleChannelPinned(ch, e.currentTarget);
        });
        el.addEventListener('click', function () {
            _rememberPendingDialogOpen(ch.id);
            _selectChannel(ch);
        });
        _paintRowTyping(el);
        return el;
    }

    // DM header: name, presence/status, search, profile. Channel header: name, member
    // count, search, pinned, members. Everything else sits under «Ще» (see chat.css).
    var _headerRequest = 0;

    function _dmPresenceText(channel) {
        var otherId = channel && channel.dmOtherUserId != null ? String(channel.dmOtherUserId) : '';
        if (!otherId) return '';
        return _onlineUsers[otherId] ? 'у мережі' : '';
    }

    // The person's own status stands beside the name; the line below the name is presence only.
    function _renderHeaderStatus(channel) {
        var el = document.getElementById('chatHeaderStatus');
        if (!el) return;
        var otherId = channel && channel.isDm && channel.dmOtherUserId != null ? String(channel.dmOtherUserId) : '';
        if (otherId) el.dataset.userId = otherId; else delete el.dataset.userId;
        el.textContent = otherId ? _chatUserStatusLabel(otherId) : '';
    }

    function _setHeaderDescText(text, title) {
        var desc = document.getElementById('chatHeaderDesc');
        if (!desc) return;
        desc.dataset.text = text || '';
        if (title) desc.title = title; else desc.removeAttribute('title');
        _paintHeaderDesc();
    }

    // «друкує» takes the place of the line under the name; the line comes back afterwards.
    function _paintHeaderDesc() {
        var desc = document.getElementById('chatHeaderDesc');
        if (!desc) return;
        var typing = _typingLabel(_currentChannel);
        desc.classList.toggle('is-typing', Boolean(typing));
        if (typing) desc.innerHTML = _typingHtml(typing);
        else desc.textContent = _withHeaderShift(desc.dataset.text || '');
    }

    function _renderChatHeader(channel) {
        var header = document.querySelector('.chat-header');
        var nameEl = document.getElementById('chatHeaderName');
        if (_guests) _guests.watch(channel);
        if (!channel) {
            if (header) header.removeAttribute('data-chat-kind');
            return;
        }
        var request = ++_headerRequest;
        var isDm = Boolean(channel.isDm);
        if (header) header.setAttribute('data-chat-kind', isDm ? 'dm' : 'channel');
        if (nameEl) {
            nameEl.innerHTML = (isDm ? '' : _channelPhoto(channel.avatarUrl)) + _channelNameHtml(channel);
            nameEl.title = channel.name || '';
        }
        _renderHeaderStatus(channel);
        var isCurrent = function () {
            return request === _headerRequest && _currentChannel && String(_currentChannel.id) === String(channel.id);
        };
        if (isDm) {
            _setHeaderDescText(_dmPresenceText(channel));
            var otherId = channel.dmOtherUserId;
            if (otherId != null && !_onlineUsers[String(otherId)]) {
                _api('GET', '/users/' + otherId + '/profile').then(function (profile) {
                    if (!isCurrent() || !profile || !profile.lastSeenAt || _onlineUsers[String(otherId)]) return;
                    _setHeaderDescText(_formatLastSeen(profile.lastSeenAt));
                }).catch(function () { /* presence is optional */ });
            }
            return;
        }
        _setHeaderDescText(channel.description || '', channel.description || '');
        if (channel.type === 'crm') return; // one person, nothing to count
        _api('GET', '/channels/' + channel.id + '/members').then(function (members) {
            if (!Array.isArray(members)) return;
            if (_isOpenChannel(channel.id) && !_isMemberListKnown()) _rememberMembers(channel.id, members);
            if (!isCurrent()) return;
            _setHeaderMemberCount(channel, members.length);
        }).catch(function () { /* the count is optional */ });
    }

    function _rememberMembers(channelId, members) {
        _memberIds = { channelId: String(channelId), ids: new Set(members.map(function (m) { return String(m.id); })) };
    }

    function _noteMemberAdded(channelId, userId) {
        if (_memberIds && _memberIds.channelId === String(channelId)) _memberIds.ids.add(String(userId));
    }

    function _isMemberListKnown() {
        return Boolean(_memberIds && _currentChannel && _memberIds.channelId === String(_currentChannel.id));
    }

    // True or false for the open conversation, null while its member list is unknown.
    function _isMember(user) {
        if (!_currentChannel) return null;
        if (_currentChannel.isDm) {
            if (_currentChannel.dmOtherUserId == null) return null;
            return String(user.id) === String(_currentChannel.dmOtherUserId) || String(user.id) === String(_currentUserId);
        }
        return _isMemberListKnown() ? _memberIds.ids.has(String(user.id)) : null;
    }

    function _setHeaderMemberCount(channel, count) {
        if (!_currentChannel || String(_currentChannel.id) !== String(channel.id)) return;
        _headerRequest++; // an older answer still on its way must not bring the old number back
        var label = count + ' ' + _pluralize(count, 'учасник', 'учасники', 'учасників');
        _setHeaderDescText(label + (channel.description ? ' · ' + channel.description : ''), channel.description || '');
    }

    async function _selectChannel(channel, delivery) {
        if (!channel) return;
        if (_pushDelivery && _pushDelivery !== delivery) _endPush('cancel');
        _pendingPushLookup = null;
        // Keep the unfinished draft, attachment, reply and edit of the chat we leave.
        _composerSaveCurrent();
        // Listed conversations stay on the live feed; only one that left the list leaves it.
        if (_currentChannel && String(_currentChannel.id) !== String(channel.id)) _leaveChannelUnlessListed(_currentChannel.id);

        _currentChannel = channel;
        _chatListShown = false;
        _syncChatUrl();
        try { window.dispatchEvent(new CustomEvent('chat:channel-selected', { detail: { id: channel.id, isDm: !!channel.isDm, type: channel.type } })); } catch (_) { /* ignore */ }
        var openReadSeq = channel.lastReadSeq;
        var openUnread = Number(channel.unreadCount) || 0;
        if (_inboxFilter === 'unread' && openUnread) _unreadTabKeeps.add(String(channel.id));
        var openingToken = {};
        _openingToken = openingToken;
        _openedAs = openingToken;
        var sameOpening = _sameChat();
        // Session replacement can race a pending history/read-boundary fetch.
        function sameChat() {
            return sameOpening() && (!delivery || (delivery === _pushDelivery &&
                _pushReceiver?.generation === _pushGeneration()));
        }
        _oldestSeq = 0; // nothing older to ask for until this history is on screen
        _loadingMore = false;
        _changesCursor = null;
        _pendingReadSeq = 0;
        _historyMessages = [];
        _resetNewMessagesPill();
        _closeThreadPanel();
        _closeSearchBar(false);
        _composerRestore();
        _voicePaint();
        try {
            localStorage.setItem(CHAT_LAST_ACTIVE_CHANNEL_KEY, String(channel.id));
        } catch (e) { /* ignore storage errors */ }

        // Update header
        _renderChatHeader(channel);

        // Apply wallpaper
        _applyWallpaper();

        // Close active info/guardian surface on channel switch.
        _closeAllChatPanels();
        _dropMuteOverlay();

        // Set mute button state from channel data
        _paintMuteState();

        // Enable input only when the selected conversation can safely send.
        var inputEl = document.getElementById('chatInput');
        var sendBtnEl = document.getElementById('chatSendBtn');
        var sendBlocked = channel.sendCapable === false;
        var sendBlockedText = channel.sendReadiness === 'send_capable'
            ? ''
            : 'Відправка з цього каналу ще не підтверджена. Відкрийте Канали → Viber Personal Bridge.';
        if (inputEl) {
            inputEl.disabled = sendBlocked;
            inputEl.placeholder = sendBlocked ? sendBlockedText : 'Написати повідомлення...';
        }
        if (sendBtnEl) {
            sendBtnEl.disabled = sendBlocked;
            sendBtnEl.title = sendBlocked ? sendBlockedText : '';
        }

        // Mark active in sidebar
        document.querySelectorAll('.chat-channel-item').forEach(function (el) {
            el.classList.toggle('active', Number(el.dataset.channelId) === Number(channel.id));
        });

        // Close mobile sidebar
        if (_sidebar) _sidebar.classList.remove('open');
        if (_overlay) _overlay.classList.remove('visible');

        // Join WS channel
        _joinChannelFeed(channel.id);

        // Animate channel switch
        var container = document.getElementById('chatMessages');
        _showDialogLoadingState('Відкриваю діалог…', 'Завантажуємо історію повідомлень');
        if (container) {
            container.classList.add('switching');
        }

        // Load messages
        try {
            var messages = await _api('GET', '/channels/' + channel.id + '/messages');
            if (sameChat() && _chatFeatureOn('openAtFirstUnread')) messages = await _withFirstUnread(channel.id, messages, openReadSeq, openUnread);
            if (!sameChat()) return;
            _showingCachedHistory = false;
            _renderMessages(messages || []);
            _oldestSeq = messages && messages.length ? messages[0].seq : 0;
            _caughtUpSeq = messages && messages.length ? Number(messages[messages.length - 1].seq) || 0 : 0;
            _liveSeqs.clear();
            _historyMessages = (messages || []).slice();
            _dropReplyDeletedMeanwhile(_historyMessages);
            var unreadDivider = _chatFeatureOn('openAtFirstUnread')
                ? _placeUnreadDivider(messages || [], openReadSeq, openUnread)
                : null;
            _composerBindEditElement();
            try {
                await _refreshPinnedMessages();
            } catch (pinErr) {
                console.warn('[Chat] Pinned messages refresh failed:', pinErr);
                if (!sameChat()) return;
                _syncPinnedMessageState([]);
                _renderPinnedSummary([]);
            }
            if (!sameChat()) return;
            _hideDialogTransientStates();
            _rememberPendingDialogOpen(null);
            _setChatComposerEnabled(true);
            if (unreadDivider) _scrollToUnreadDivider(unreadDivider);
            if (_openingToken === openingToken) _openingToken = null;
            // Animate in
            if (container) {
                requestAnimationFrame(function () {
                    container.classList.add('active');
                    setTimeout(function () {
                        container.classList.remove('switching', 'active');
                    }, 250);
                });
            }

            // Mark as read + load read receipts
            if (messages && messages.length > 0) {
                var maxSeq = messages[messages.length - 1].seq;
                // Opened at the first unread: the rest is read once the person scrolls down to it.
                _readUpTo(channel.id, maxSeq);

                // Load read receipts and mark own messages
                _loadReadReceipts(channel.id);

                // The badge goes only when the messages are read, not when they are opened higher up.
                if (!_pendingReadSeq) channel.unreadCount = 0;
                _renderChannels();
            }
            if (delivery && delivery === _pushDelivery && sameChat()) _endPush('opened');
            _checkMentionsSoon();
            _scheduleHistorySave();
            // Anything sent between the page load and now, plus the cursor for later catch-ups.
            _catchUp({ channels: false });
        } catch (err) {
            console.error('[Chat] Load messages error:', err);
            if (!sameChat()) return;
            if (_openingToken === openingToken) _openingToken = null;
            if (await _openCachedChannel(channel)) return;
            if (!sameChat()) return;
            _renderDialogEmptyState({
                title: 'Не вдалося відкрити діалог',
                hint: err && err.message ? err.message : 'Помилка завантаження повідомлень'
            });
            return;
        }

        // Focus input. On a touch screen it would open the keyboard over the messages: the person taps the box.
        // Beside a working page it would take the keyboard from the form there.
        if (!window.ChatSideFrame || window.ChatSideFrame.wantsFocus()) {
            if (inputEl && !_isTouchScreen()) inputEl.focus();
        }

        // Check if user has active mute in this channel (covers page reload)
        _checkAndShowMuteOverlay();
    }

    // ==========================================
    // MESSAGES RENDERING
    // ==========================================

    // A reply in a thread lives in its thread; the feed shows only «N відповідей» under the root.
    function _isFeedMessage(msg) {
        return !(msg && msg.threadRootId);
    }

    function _renderMessages(messages) {
        var container = document.getElementById('chatMessages');
        if (!container) return;
        container.innerHTML = '';
        messages = messages.filter(_isFeedMessage);

        if (messages.length === 0) {
            container.innerHTML = _renderStateCard({
                tone: 'neutral',
                kicker: _currentChannel ? _currentChannel.name : '',
                title: 'Повідомлень ще немає',
                text: _currentChannel && _currentChannel.type === 'crm' ? 'Важливе для тебе зʼявиться тут.' : _currentChannel && _currentChannel.isDm ? 'Напишіть перше повідомлення' : 'Напишіть перше повідомлення в цьому каналі.'
            });
            _showOutboxForChannel();
            return;
        }

        var lastDate = null;
        var lastUserId = null;
        var lastCreatedAt = null;
        messages.forEach(function (msg) {
            var msgDate = _chatDayKey(msg.createdAt);
            if (msgDate !== lastDate) {
                lastDate = msgDate;
                lastUserId = null; // Reset grouping on new date
                container.appendChild(_createDateDivider(msg.createdAt));
            }

            // Message grouping: same user within a few minutes
            var isGrouped = _isGroupedWith(lastUserId, lastCreatedAt, msg);
            lastUserId = String(msg.userId);
            lastCreatedAt = msg.createdAt;

            container.appendChild(_createMessageEl(msg, isGrouped));
        });

        _showOutboxForChannel();

        // Scroll to bottom
        _releaseJump();
        container.scrollTop = container.scrollHeight;
        _feedTop = container.scrollTop;
        _stayAtEnd = true;
    }

    // A photo gets its height only once it has loaded. Whoever was at the end stays there; whoever
    // scrolled up, even a little, is left alone.
    var _stayAtEnd = true;
    var _feedTop = 0;
    function _keepEndWhileMediaLoads(list) {
        list.addEventListener('scroll', function () {
            if (_watchHeldJump()) { _feedTop = list.scrollTop; return; }
            if (list.scrollHeight - list.scrollTop - list.clientHeight < 8) _stayAtEnd = true;
            else if (list.scrollTop < _feedTop - 1) _stayAtEnd = false;
            _feedTop = list.scrollTop;
        }, { passive: true });
        ['load', 'loadedmetadata', 'error'].forEach(function (name) {
            list.addEventListener(name, function () {
                if (_showHeldJump()) return;
                if (_stayAtEnd) list.scrollTop = list.scrollHeight;
            }, true);
        });
        // The person moves the list: from now on it is theirs.
        ['wheel', 'touchmove'].forEach(function (name) { list.addEventListener(name, _releaseJump, { passive: true }); });
        list.addEventListener('mousedown', function (e) { if (e.target === list || e.button === 1) _releaseJump(); });
        document.addEventListener('keydown', function (e) {
            if (_heldJump && SCROLL_KEYS.indexOf(e.key) >= 0 && !e.target.closest('input,textarea,select,[contenteditable="true"]')) _releaseJump();
        });
    }

    // The message somebody jumped to (search, a link, a quote, a pinned one, a mention) stays in the middle while photos
    // around it get their height, until the person scrolls or the list goes to its end for another reason.
    var _heldJump = null; // { id, settled, size }
    var SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];
    function _holdJump(messageId) {
        _heldJump = { id: messageId, settled: false, size: '' };
        _stayAtEnd = false;
    }
    function _releaseJump() {
        if (!_heldJump) return;
        // Only the start of a smooth jump may still be at the end: that is not staying there.
        _stayAtEnd = _heldJump.settled && _messagesEl.scrollHeight - _messagesEl.scrollTop - _messagesEl.clientHeight < 8;
        _heldJump = null;
    }
    // Where the list stands with that message in the middle; null when it is not in the list any more.
    function _heldJumpTop() {
        var el = _messagesEl.querySelector('.chat-message[data-message-id="' + String(_heldJump.id).replace(/"/g, '') + '"]');
        if (!el) return null;
        var box = el.getBoundingClientRect();
        var top = _messagesEl.scrollTop + box.top - _messagesEl.getBoundingClientRect().top - _messagesEl.clientTop - (_messagesEl.clientHeight - box.height) / 2;
        return Math.max(0, Math.min(top, _messagesEl.scrollHeight - _messagesEl.clientHeight));
    }
    function _showHeldJump() {
        var top = _heldJump ? _heldJumpTop() : null;
        if (top === null) { _releaseJump(); return false; }
        // `instant` also ends a smooth scroll that aims at the old place.
        _messagesEl.scrollTo({ top: top, behavior: 'instant' });
        return true;
    }
    // A scroll of the list. Once the message was reached, a move with nothing resized is the person's, however they made it
    // (a screen reader sends no wheel and no touch).
    function _watchHeldJump() {
        var top = _heldJump ? _heldJumpTop() : null;
        if (top === null) { _releaseJump(); return false; }
        var size = _messagesEl.scrollHeight + 'x' + _messagesEl.clientHeight;
        if (Math.abs(_messagesEl.scrollTop - top) <= 2) _heldJump.settled = true;
        else if (_heldJump.settled && size === _heldJump.size) { _releaseJump(); return false; }
        else if (size !== _heldJump.size) _heldJump.settled = false;
        _heldJump.size = size;
        return true;
    }
    if (_messagesEl) _keepEndWhileMediaLoads(_messagesEl);

    // The same for a message that grew on the spot: a reaction, a longer text after an edit.
    // Above the visible part it must not move what the person reads. Safari does not hold the place itself.
    function _growMessage(el, change) {
        var list = _messagesEl;
        var before = list && el ? el.getBoundingClientRect() : null;
        var above = Boolean(before) && !_stayAtEnd && before.bottom <= list.getBoundingClientRect().top;
        change();
        if (_showHeldJump()) return;
        if (list && _stayAtEnd) list.scrollTop = list.scrollHeight;
        else if (above) {
            var moved = el.getBoundingClientRect().bottom - before.bottom;
            if (moved) list.scrollTop += moved;
        }
    }

    // A message joins the previous bubble group only when the same person wrote
    // it within a few minutes; a longer pause starts a new group.
    var GROUP_WINDOW_MS = 5 * 60 * 1000;
    function _isGroupedWith(prevUserId, prevCreatedAt, msg) {
        if (!prevUserId || !msg || msg.replyTo || String(prevUserId) !== String(msg.userId)) return false;
        var prev = new Date(prevCreatedAt).getTime();
        var cur = new Date(msg.createdAt).getTime();
        if (isNaN(prev) || isNaN(cur)) return false;
        return Math.abs(cur - prev) <= GROUP_WINDOW_MS;
    }

    // The feed and the pinned list show message dates in Kyiv time, as search does:
    // a device set to another time zone must not move a message to the day before.
    function _chatDateText(value, options) {
        var d = new Date(value);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleString('uk-UA', Object.assign({ timeZone: 'Europe/Kyiv' }, options));
    }

    function _fullMessageTime(value) {
        return _chatDateText(value, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    // ---- Date dividers (one per calendar day, Telegram-style labels) ----
    function _chatDayKey(value) {
        var d = new Date(value);
        if (isNaN(d.getTime())) d = new Date();
        return _kyivWall(d).slice(0, 10);
    }

    function _chatDayLabel(value) {
        var key = _chatDayKey(value);
        var today = _chatDayKey(new Date());
        if (key === today) return 'Сьогодні';
        var yesterday = new Date(today + 'T12:00:00Z');
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        if (key === yesterday.toISOString().slice(0, 10)) return 'Вчора';
        var opts = { day: 'numeric', month: 'long', timeZone: 'UTC' };
        if (key.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
        return new Date(key + 'T12:00:00Z').toLocaleDateString('uk-UA', opts);
    }

    function _createDateDivider(value) {
        var divider = document.createElement('div');
        divider.className = 'chat-date-divider';
        divider.dataset.day = _chatDayKey(value);
        divider.innerHTML = '<span>' + _esc(_chatDayLabel(value)) + '</span>';
        return divider;
    }

    function _createMessageEl(msg, isGrouped) {
        var isOwn = String(msg.userId) === _currentUserId;
        var isBot = msg.isBot || msg.username === 'openclaw';
        var isGuardian = msg.isBot && msg.username === 'guardian' || msg.username === 'guardian';
        if (isGuardian) isBot = true;
        var oldAssistantSession = _isOldAssistantSessionMessage(msg);
        var mediaKind = msg.deletedAt ? '' : _chatMediaKind(msg);
        var hideContent = !!mediaKind && _isAttachmentPlaceholderContent(msg, mediaKind);
        var hasPoll = Boolean(_polls && msg.poll && !msg.deletedAt);
        if (hasPoll) hideContent = true;
        var emojiOnly = !msg.deletedAt && !mediaKind && !hasPoll && msg.content && _isOnlyEmoji(msg.content);

        // Role-based class
        var roleClass = '';
        if (msg.role === 'admin' || msg.role === 'owner') roleClass = ' role-admin-msg';
        else if (msg.role === 'animator') roleClass = ' role-animator-msg';
        else if (msg.role === 'cashier') roleClass = ' role-cashier-msg';

        var el = document.createElement('div');
        el.className = 'chat-message' + (isOwn ? ' own' : '') + (isGrouped ? ' grouped' : '') + (emojiOnly ? ' emoji-only' : '') + (msg.deletedAt ? ' is-deleted' : '') +
            (mediaKind ? ' has-media media-' + mediaKind : '') + (mediaKind === 'image' && ChatAlbum.photosOf(msg.metadata).length ? ' media-album' : '') + (mediaKind && hideContent && mediaKind !== 'file' && mediaKind !== 'voice' ? ' media-only' : '') + (hasPoll ? ' has-poll' : '') + (isBot ? ' bot' : '') + (isGuardian ? ' guardian' : '') + (oldAssistantSession ? ' assistant-old-session' : '') + roleClass;
        if (!isOwn && !isBot && _currentChannel && !_currentChannel.isDm) {
            el.dataset.authorColor = _colorIdx(msg.userId);
        }
        el.dataset.messageId = msg.id;
        if (msg.channelId != null) el.dataset.messageChannel = msg.channelId;
        if (msg.id != null && !msg.deletedAt) el.tabIndex = 0;
        el.dataset.seq = msg.seq;
        el.dataset.userId = msg.userId;
        el.dataset.createdAt = msg.createdAt || '';
        el._rawText = msg.deletedAt ? '' : (msg.content || '');
        if (!msg.deletedAt && msg.metadata && msg.metadata.file && typeof msg.metadata.file === 'object') {
            // The forward dialog needs to know this is a file message and what to call it.
            el.dataset.hasFile = '1';
            el.dataset.fileName = _attachmentName(msg.metadata);
        }
        if (msg.metadata && msg.metadata.forwarded) el.dataset.forwarded = '1';
        var isRequest = Boolean(msg.metadata && msg.metadata.recordCard && msg.metadata.recordCard.kind === 'request');
        if (isRequest) el.dataset.request = '1';
        var catalogMediaRef = msg.deletedAt ? null : _catalogMediaRef(msg);
        if (catalogMediaRef) { el.dataset.catalogMedia = catalogMediaRef.id; el.dataset.catalogKind = catalogMediaRef.kind; }
        if (_isMessagePinned(msg.id)) el.classList.add('is-pinned');

        var messagePhoto = msg.avatarUrl || _chatUsers.find(user => String(user.id) === String(msg.userId))?.avatarUrl;
        var messageAvatar = renderPersonAvatar(messagePhoto, msg.displayName || msg.username, {
            fallback: isGuardian ? 'М' : msg.metadata && (msg.metadata.personalCard || msg.metadata.dailyCard) ? 'C' : isBot ? 'П' : ''
        });
        var time = _chatDateText(msg.createdAt, { hour: '2-digit', minute: '2-digit' });
        var content = msg.deletedAt ? DELETED_TEXT : (isBot ? _formatBotContent(msg.content) : _formatContent(msg.content));
        var editedHtml = msg.editedAt && !msg.deletedAt ? '<span class="chat-bubble-edited">(ред.)</span>' : '';
        var readCheckHtml = '';
        if (isOwn && !msg.deletedAt) {
            readCheckHtml = '<span class="chat-read-check sent" role="img" aria-label="Відправлено" title="Відправлено">✓</span>';
        }

        var avatarColorClass = isGuardian ? 'chat-avatar-guardian' : isBot ? 'chat-avatar-bot' : 'chat-avatar-color-' + _colorIdx(msg.userId);
        var usernameColorClass = isGuardian ? 'chat-username-guardian' : isBot ? 'chat-username-bot' : 'chat-username-color-' + _colorIdx(msg.userId);

        var replyHtml = _quoteHtml(msg);

        var reactionsHtml = _renderReactions(msg);

        // Role badge HTML
        var roleBadgeHtml = '';
        if (!isBot && !isGuardian && msg.role) {
            if (msg.role === 'admin' || msg.role === 'owner') roleBadgeHtml = '<span class="chat-role-badge admin">адмін</span>';
            else if (msg.role === 'animator') roleBadgeHtml = '<span class="chat-role-badge animator">аніматор</span>';
            else if (msg.role === 'cashier') roleBadgeHtml = '<span class="chat-role-badge cashier">касир</span>';
        }

        // Role-based username class
        var roleUsernameClass = '';
        if (!isBot && !isGuardian && msg.role) {
            if (msg.role === 'admin' || msg.role === 'owner') roleUsernameClass = ' role-admin';
            else if (msg.role === 'animator') roleUsernameClass = ' role-animator';
            else if (msg.role === 'cashier') roleUsernameClass = ' role-cashier';
        }

        // Online dot
        var onlineDotHtml = '<span class="chat-online-dot" data-user-id="' + _esc(String(msg.userId)) + '"></span>';

        // Stream D: KPI reminder card. The open link re-reads the task state on the target page
        // (a finished task shows «Вже виконано», never a repeated button).
        var taskReminderHtml = '';
        if (msg.metadata && msg.metadata.taskReminder && !msg.deletedAt) {
            var tr = msg.metadata.taskReminder;
            var trUrl = typeof tr.url === 'string' && tr.url.indexOf('/profile?') === 0 ? tr.url : '';
            taskReminderHtml =
                '<div class="chat-task-reminder">' +
                (trUrl ? '<a class="chat-task-reminder-open" href="' + _esc(trUrl) + '">' + (tr.kind === 'outcome' ? 'Відкрити задачу' : 'Відкрити чек-лист') + '</a>' : '') +
                '</div>';
        }

        // v33.7.0: Important message class
        var importantClass = msg.isImportant ? ' important' : '';

        el.className += importantClass;

        var author = isBot || isGuardian ? null : _person({ id: msg.userId, username: msg.username, displayName: msg.displayName });
        var authorName = author ? author.name : (msg.displayName || msg.username);
        var voiceTime = mediaKind === 'voice';
        var stampHtml = editedHtml +
            '<time class="chat-bubble-time" datetime="' + _esc(msg.createdAt || '') + '" title="' + _esc(_fullMessageTime(msg.createdAt)) + '">' + time + readCheckHtml + '</time>';

        el.innerHTML =
            '<div class="chat-avatar ' + avatarColorClass + '">' + messageAvatar + onlineDotHtml + '</div>' +
            '<div class="chat-bubble">' +
                '<div class="chat-bubble-header">' +
                    '<span class="chat-bubble-username ' + usernameColorClass + roleUsernameClass + '" title="' + _esc(msg.displayName || msg.username || '') + '">' + _esc(authorName) + '</span>' +
                    (author ? _namesakeHtml(author) : '') +
                    (isGuardian ? '<span class="chat-bot-badge guardian-badge">модерація</span>' : (isBot ? '<span class="chat-bot-badge">помічник</span>' : roleBadgeHtml)) +
                    (oldAssistantSession ? '<span class="chat-old-session-badge">стара сесія</span>' : '') +
                    (msg.isImportant ? '<span class="chat-important-badge">Важливо</span>' : '') +
                    (msg.metadata && msg.metadata.urgentMention === true ? '<span class="chat-important-badge">Терміново</span>' : '') +
                    (voiceTime ? '' : stampHtml) +
                '</div>' +
                replyHtml +
                _renderForwardedBadge(msg) +
                _renderFileAttachment(msg, voiceTime ? stampHtml : '') +
                (hasPoll ? '<div class="chat-poll"></div>' : '') +
                (hideContent ? '' : '<div class="chat-bubble-content">' + content + '</div>') +
                taskReminderHtml +
                (_eventCards ? _eventCards.messageHtml(msg) : '') +
                (_personalCards ? _personalCards.messageHtml(msg) : '') +
                (_dailyCards ? _dailyCards.messageHtml(msg) : '') +
                _renderLinkPreview(msg) +
                _renderGuardianActions(msg) +
                (msg.threadReplyCount > 0 ? _threadBadgeHtml(msg.id, Number(msg.threadReplyCount)) : '') +
                reactionsHtml +
                (msg.deletedAt ? '' : '<div class="chat-msg-actions">' +
                    '<button class="chat-msg-action-btn" data-action="reply" title="Відповісти" aria-label="Відповісти"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg></button>' +
                    (mediaKind === 'sticker' ? '' : '<button class="chat-msg-action-btn" data-action="react" title="Реакція" aria-label="Реакція"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg></button>' +
                    (isRequest ? '' : '<button class="chat-msg-action-btn" data-action="ai-task" title="Створити задачу" aria-label="Створити задачу"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg></button>')) +
                    (isOwn && !msg.deletedAt && msg.id != null
                        ? '<button class="chat-msg-action-btn chat-msg-action-btn--danger" data-action="delete" title="Видалити" aria-label="Видалити повідомлення"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>'
                        : '') +
                    '<button class="chat-msg-action-btn" data-action="more" title="Ще дії" aria-label="Ще дії" aria-controls="chatContextMenu" aria-expanded="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>' +
                '</div>') +
            '</div>' +
            '<span class="chat-swipe-reply-icon" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg></span>';

        if (isOwn && !isBot && !emojiOnly && !voiceTime && (!hideContent || mediaKind === 'file')) {
            _packOwnContent(el, hideContent);
        }
        if (_eventCards) _eventCards.mount(el);
        if (_personalCards) _personalCards.mount(el);
        if (_dailyCards) _dailyCards.mount(el);
        if (hasPoll) _polls.mount(el.querySelector('.chat-poll'), msg.poll);
        if (msg.metadata && msg.metadata.keepExpanded === true) el.dataset.keepExpanded = '1';
        _paintLongMessage(el, msg.deletedAt ? '' : String(msg.content || ''));

        // Action handlers
        var replyBtn = el.querySelector('[data-action="reply"]');
        if (replyBtn) {
            replyBtn.addEventListener('click', function () {
                _startReply(msg);
            });
        }
        var reactBtn = el.querySelector('[data-action="react"]');
        if (reactBtn) {
            reactBtn.addEventListener('click', function (e) {
                _showEmojiPicker(msg, e.target);
            });
        }

        var moreBtn = el.querySelector('[data-action="more"]');
        if (moreBtn) {
            moreBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                var r = moreBtn.getBoundingClientRect();
                _openMessageContextMenu(el, { clientX: r.left, clientY: r.bottom + 4, fromQuick: true });
            });
        }

        var deleteBtn = el.querySelector('.chat-msg-actions [data-action="delete"]');
        if (deleteBtn) {
            deleteBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                if (!el.dataset.messageId || el.dataset.messageId === 'null') return;
                _closeMessageSurface(true);
                _contextMsg = { id: el.dataset.messageId, isOwn: true, el: el, userId: el.dataset.userId };
                _deleteFromContext();
            });
        }

        var aiTaskBtn = el.querySelector('[data-action="ai-task"]');
        if (aiTaskBtn) {
            aiTaskBtn.addEventListener('click', function () {
                _createAITaskFromMsg(msg, el);
            });
        }

        // Reaction chip clicks
        el.querySelectorAll('.chat-reaction-chip').forEach(function (chip) {
            chip.addEventListener('click', function () {
                _toggleReaction(msg.id, chip.dataset.emoji);
            });
        });

        // Thread badge click
        _bindThreadBadge(el);

        // Avatar click → profile
        var avatarEl = el.querySelector('.chat-avatar');
        if (avatarEl && !isOwn) {
            avatarEl.style.cursor = 'pointer';
            avatarEl.addEventListener('click', function () {
                _showUserProfile(msg.userId);
            });
        }

        // Username click → profile
        var usernameEl = el.querySelector('.chat-bubble-username');
        if (usernameEl && !isOwn) {
            usernameEl.style.cursor = 'pointer';
            usernameEl.addEventListener('click', function () {
                _showUserProfile(msg.userId);
            });
        }

        // Guardian action button clicks (admin only)
        el.querySelectorAll('.guardian-action-btn').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var action = btn.dataset.guardianAction;
                var payload = {
                    action: action,
                    channelId: parseInt(btn.dataset.channel) || null,
                    userId: parseInt(btn.dataset.user) || null,
                    username: btn.dataset.username || null,
                    actionToken: btn.dataset.actionToken || null
                };
                var label = btn.textContent;
                btn.disabled = true;
                btn.textContent = '⏳...';
                fetch('/api/guardian/action', {
                    method: 'POST',
                    headers: Object.assign({ 'Content-Type': 'application/json' }, _headers()),
                    body: JSON.stringify(payload)
                }).then(function (r) {
                    return r.json().catch(function () { return {}; }).then(function (data) {
                        if (r.ok && data.success) return data;
                        var refusal = new Error('refused');
                        refusal.reason = data.error || data.message;
                        throw refusal;
                    });
                }).then(function (data) {
                    btn.textContent = '✅';
                    // Replace all action buttons with response text
                    var container = btn.closest('.guardian-action-buttons');
                    if (container && data.message) {
                        container.innerHTML = '<div class="guardian-action-result">' + _esc(data.message) + '</div>';
                    }
                }).catch(function (err) {
                    btn.textContent = label;
                    btn.disabled = false;
                    showNotification(err.reason || 'Не вдалося виконати дію. Перевірте зв’язок і спробуйте ще раз.', 'error');
                });
            });
        });

        // Check for ephemeral (self-destruct) messages
        _checkEphemeralMessage(msg, el);

        return el;
    }

    function _attachmentName(metadata) {
        var album = ChatAlbum.photosOf(metadata);
        return album.length ? ChatAlbum.title(album.length) : String(metadata.file.name || '');
    }

    // image | gif | sticker | voice | video | file | '' — drives the Telegram-like media bubble.
    function _chatMediaKind(msg) {
        var catalogRef = _catalogMediaRef(msg);
        if (catalogRef) return catalogRef.kind;
        if (msg.contentType === 'gif' && msg.content && /^https?:/.test(msg.content)) return 'gif';
        if (msg.contentType === 'sticker') return 'sticker';
        var f = msg.metadata && msg.metadata.file;
        if (!f) return '';
        if (ChatAlbum.photosOf(msg.metadata).length) return 'image';
        if (f.type === 'image') return /\.gif$/i.test(f.name || '') || f.mimeType === 'image/gif' ? 'gif' : 'image';
        if (f.type === 'video' || /\.(mp4|mov)$/i.test(f.name || '')) return 'video';
        if (/\.(webm|ogg|mp3|wav|m4a)$/i.test(f.name || '')) return 'voice';
        return 'file';
    }

    // The server stores a text stand-in for attachments ("📷 Фото", "📎 name",
    // "Голосове повідомлення (N с)") so lists have a preview. Under the media itself it is noise.
    function _isAttachmentPlaceholderContent(msg, kind) {
        var text = String(msg.content || '').trim();
        if (!text) return true;
        if (kind === 'gif' || kind === 'sticker') return msg.contentType === 'gif' || msg.contentType === 'sticker' || /^📷\s*Фото$/.test(text);
        if (kind === 'image') return ChatAlbum.isPlaceholder(text);
        if (kind === 'voice') return /^Голосове повідомлення \(\d+ с\)$/.test(text);
        if (kind === 'video' && /^🎬\s*Відео$/.test(text)) return true;
        var name = msg.metadata && msg.metadata.file && msg.metadata.file.name;
        return !!name && text === '📎 ' + name;
    }

    function _renderReactions(msg) {
        if (!msg.reactions || msg.reactions.length === 0) return '';

        var groups = Object.create(null);
        msg.reactions.forEach(function (r) {
            if (!groups[r.emoji]) groups[r.emoji] = [];
            groups[r.emoji].push(r);
        });

        var html = '<div class="chat-reactions">';
        for (var emoji in groups) {
            var count = groups[emoji].length;
            var isOwn = groups[emoji].some(function (r) { return String(r.userId) === _currentUserId; });
            var names = groups[emoji].map(function (r) { return _person({ id: r.userId, username: r.username }).name; }).join(', ');
            var action = (isOwn ? 'Зняти реакцію ' : 'Додати реакцію ') + (REACTION_LABELS[emoji] || emoji) + ', ' + count;
            html += '<button type="button" aria-pressed="' + isOwn + '" aria-label="' + _esc(action) + '" class="chat-reaction-chip' + (isOwn ? ' own' : '') + '" data-emoji="' + _esc(emoji) + '" title="' + _esc(names) + '">' +
                _emojiHtml(emoji) + ' <span class="chat-reaction-count">' + count + '</span></button>';
        }
        html += '</div>';
        return html;
    }

    function _formatContent(text) {
        text = _clean(text);
        // v33.7.0: Extract checklist items BEFORE escaping
        var _clMap = {};
        var _clIdx = 0;
        var _processed = text.replace(/^(- \[[ xXхХ]\] .+)$/gm, function(line) {
            var checked = /\[[xXхХ]\]/.test(line);
            var itemRaw = line.replace(/^- \[[ xXхХ]\] /, '');
            var ph = '___CL' + (_clIdx++) + '___';
            _clMap[ph] =
                '<label class="chat-check-item" onclick="event.stopPropagation()">' +
                '<input type="checkbox"' + (checked ? ' checked' : '') +
                ' onchange="window._chatToggleCheck(this)">' +
                '<span class="chat-check-text' + (checked ? ' chat-check-done' : '') + '">' +
                _esc(itemRaw) + '</span></label>';
            return ph;
        });

        var safe = _esc(_processed);

        // --- Markdown formatting ---
        safe = safe.replace(/```(\w*)\n?([\s\S]*?)```/g, function(_, lang, code) {
            return '<pre class="chat-codeblock" data-lang="' + (lang || '') + '"><code>' + code.replace(/\n$/, '') + '</code></pre>';
        });
        safe = safe.replace(/`([^`\n]+)`/g, '<code class="chat-inline-code">$1</code>');
        safe = safe.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
        safe = safe.replace(/\*(.+?)\*/g, '<em>$1</em>');
        safe = safe.replace(/~~(.+?)~~/g, '<del>$1</del>');
        safe = safe.replace(/(?:^|(?<=\n))&gt; ?(.+)/g, '<blockquote class="chat-blockquote">$1</blockquote>');
        if (typeof ChatUiHelpers !== 'undefined') safe = ChatUiHelpers.highlightMentions(safe, _mentionNameHtml);
        safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:var(--primary-dark);text-decoration:underline">$1</a>');
        safe = safe.replace(/\n/g, '<br>');
        safe = _formatEmoji(safe);

        // Restore checklist placeholders
        Object.keys(_clMap).forEach(function(ph) {
            safe = safe.split(ph).join(_clMap[ph]);
        });
        return safe;
    }

    // v33.7.0: Checklist toggle handler
    window._chatToggleCheck = async function(checkbox) {
        var msgEl = checkbox.closest('[data-message-id]');
        if (!msgEl) return;
        var msgId = msgEl.dataset.messageId;
        if (!msgId) return;
        var items = msgEl.querySelectorAll('.chat-check-item');
        var lines = [];
        items.forEach(function(item) {
            var cb = item.querySelector('input[type=checkbox]');
            var span = item.querySelector('.chat-check-text');
            if (cb && span) lines.push('- [' + (cb.checked ? 'x' : ' ') + '] ' + span.textContent);
        });
        if (!lines.length) return;
        try {
            await _api('PUT', '/messages/' + msgId, { content: lines.join('\n') });
            items.forEach(function(item) {
                var cb = item.querySelector('input[type=checkbox]');
                var span = item.querySelector('.chat-check-text');
                if (cb && span) span.classList.toggle('chat-check-done', cb.checked);
            });
        } catch (e) {
            checkbox.checked = !checkbox.checked;
            if (typeof showNotification === 'function') showNotification(e && e.status === 403 ? e.message : 'Помилка збереження', 'error');
        }
    };

    /** Render file/image attachment from metadata */
    function _renderFileAttachment(msg, voiceStamp) {
        // Built-in catalog sticker / GIF: rendered from its stored ID, for every viewer.
        if (_catalogMediaRef(msg)) return window.ChatMediaPicker.messageHtml(msg);
        // GIF content type
        if (msg.contentType === 'gif' && msg.content && msg.content.startsWith('http')) {
            var gifUrl = _safeUrl(msg.content, { allowRelative: false });
            return gifUrl ? '<div class="chat-gif-message"><img src="' + _esc(gifUrl) + '" alt="GIF" class="chat-attached-gif" loading="lazy"></div>' : '';
        }
        // Sticker content type
        if (msg.contentType === 'sticker') {
            if (msg.content && msg.content.startsWith('http')) {
                var stickerUrl = _safeUrl(msg.content, { allowRelative: false });
                return stickerUrl ? '<div class="chat-sticker-message"><img loading="lazy" src="' + _esc(stickerUrl) + '" alt="Стікер" class="chat-sticker-image"></div>' : '';
            }
            return '<div class="chat-sticker-message"><span class="chat-sticker-emoji">' + _emojiHtml(msg.content) + '</span></div>';
        }
        var meta = msg.metadata;
        if (!meta || !meta.file) return '';
        var album = ChatAlbum.photosOf(meta);
        if (album.length) {
            return ChatAlbum.gridHtml(album, { esc: _esc, safeUrl: _safeUrl, isPrivate: function (url) {
                return typeof ChatPrivateUploads !== 'undefined' && Boolean(ChatPrivateUploads.apiPath(url));
            } });
        }
        var f = meta.file;
        if (f.type === 'image') {
            var imageUrl = _safeUrl(f.url);
            var privateImage = typeof ChatPrivateUploads !== 'undefined' && ChatPrivateUploads.apiPath(imageUrl);
            return '<div class="chat-file-attachment chat-image-attachment">' +
                '<img ' + (privateImage ? 'data-chat-private-src' : 'src') + '="' + _esc(imageUrl) + '" alt="' + _esc(f.name) + '" class="chat-attached-image" loading="lazy" style="cursor:zoom-in">' +
            '</div>';
        }
        // Video: a tap-to-play card; the file loads only when asked.
        if (f.type === 'video' || /\.(mp4|mov)$/i.test(f.name || '')) {
            var videoUrl = _safeUrl(f.url);
            var videoSize = f.size ? _formatFileSize(f.size) : '';
            return '<div class="chat-video-attachment" data-video-url="' + _esc(videoUrl) + '">' +
                '<button type="button" class="chat-video-play" aria-label="Відтворити відео ' + _esc(f.name || '') + '">' +
                    '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>' +
                '</button>' +
                '<span class="chat-video-meta">Відео' + (videoSize ? ' · ' + _esc(videoSize) : '') + '</span>' +
            '</div>';
        }
        // Voice note or another sound file: one big button, the progress line and the time under it.
        if (/\.(webm|ogg|mp3|wav|m4a)$/i.test(f.name)) {
            var vmId = _esc(String(msg.id));
            var vmDuration = (msg.metadata && msg.metadata.duration) ? msg.metadata.duration : ((meta.file && meta.file.duration) ? meta.file.duration : 0);
            vmDuration = Number(vmDuration) || 0;
            var vmDurStr = window.ChatVoicePlayer ? window.ChatVoicePlayer.durationLabel(vmDuration, vmId) : 'Голосове';
            var vmProgress = window.ChatVoicePlayer ? window.ChatVoicePlayer.progress(vmDuration, vmId) : 0;
            var voiceUrl = _safeUrl(f.url);
            return '<div class="chat-voice-player" data-voice-url="' + _esc(voiceUrl) + '" data-voice-duration="' + vmDuration + '" data-voice-id="' + vmId + '">' +
                '<button type="button" class="chat-voice-play-btn" data-voice-id="' + vmId + '" aria-label="Відтворити голосове"></button>' +
                '<div class="chat-voice-body">' +
                    '<div class="chat-voice-track" style="--voice-progress:' + vmProgress.toFixed(2) + '%">' +
                        '<input type="range" class="chat-voice-seek" min="0" max="' + (vmDuration || 1) + '" step="0.5" value="' + (vmProgress * vmDuration / 100) + '"' +
                            ' aria-label="Перемотати голосове" aria-valuetext="' + _esc(vmDurStr) + '"' + (vmDuration ? '' : ' disabled') + '>' +
                    '</div>' +
                    (window.ChatVoicePlayer ? '<button type="button" class="chat-voice-speed" title="Швидкість" aria-label="' + window.ChatVoicePlayer.rateName() + '">' +
                        window.ChatVoicePlayer.rateLabel() + '</button>' : '') +
                    '<span class="chat-voice-title"></span>' +
                    '<div class="chat-voice-meta">' +
                        '<span class="chat-voice-duration">' + _esc(vmDurStr) + '</span>' +
                        '<button type="button" class="chat-voice-transcribe" title="Розшифрувати" aria-label="Розшифрувати">' +
                            '<svg aria-hidden="true" width="22" height="18" viewBox="0 0 24 18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
                                '<path d="M1.5 9H10M6.5 5.5L10 9l-3.5 3.5M11.5 15l5-12h1l5 12M13.5 11h7"/>' +
                            '</svg>' +
                        '</button>' +
                        (voiceStamp ? '<span class="chat-voice-stamp">' + voiceStamp + '</span>' : '') +
                    '</div>' +
                '</div>' +
            '</div>';
        }
        // File attachment
        var icon = 'FILE';
        if (/\.pdf$/i.test(f.name)) icon = 'PDF';
        else if (/\.(doc|docx)$/i.test(f.name)) icon = 'DOC';
        else if (/\.(xls|xlsx)$/i.test(f.name)) icon = 'XLS';
        else if (/\.(zip|rar|7z)$/i.test(f.name)) icon = 'ZIP';
        else if (/\.(mp3|wav|ogg)$/i.test(f.name)) icon = 'AUDIO';
        else if (/\.(mp4|webm)$/i.test(f.name)) icon = 'VIDEO';

        var sizeStr = f.size != null && f.size !== '' ? _formatFileSize(f.size) : '';
        var fileUrl = _safeUrl(f.url);
        var privateFile = typeof ChatPrivateUploads !== 'undefined' && ChatPrivateUploads.apiPath(fileUrl);
        return '<a class="chat-file-attachment" href="' + _esc(fileUrl) + '"' +
            (privateFile ? ' data-chat-private-url="' + _esc(fileUrl) + '" data-chat-filename="' + _esc(f.name) + '"' : ' target="_blank"') + ' rel="noopener" download>' +
            '<span class="chat-file-icon">' + icon + '</span>' +
            '<div class="chat-file-info">' +
                '<div class="chat-file-name" title="' + _esc(f.name) + '">' + _esc(f.name) + '</div>' +
                (sizeStr ? '<div class="chat-file-size">' + _esc(sizeStr) + '</div>' : '') +
            '</div>' +
        '</a>';
    }

    /** Render link preview card from metadata */
    function _renderLinkPreview(msg) {
        var meta = msg.metadata;
        if (!meta || !meta.linkPreview) return '';
        var lp = meta.linkPreview;
        if (!lp.title && !lp.description) return '';

        var previewUrl = _safeUrl(lp.url, { allowRelative: false });
        if (!previewUrl) return '';
        var previewImageUrl = _safeUrl(lp.image, { allowRelative: false });
        var imageHtml = previewImageUrl ? '<img class="chat-link-preview-img" src="' + _esc(previewImageUrl) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">' : '';
        return '<a class="chat-link-preview" href="' + _esc(previewUrl) + '" target="_blank" rel="noopener">' +
            imageHtml +
            '<div class="chat-link-preview-text">' +
                '<div class="chat-link-preview-site">' + _esc(lp.siteName || '') + '</div>' +
                '<div class="chat-link-preview-title">' + _esc(lp.title || '') + '</div>' +
                (lp.description ? '<div class="chat-link-preview-desc">' + _esc(lp.description) + '</div>' : '') +
            '</div>' +
        '</a>';
    }

    /**
     * Render inline action buttons for Guardian DM alerts.
     * Only shown for admin users on messages with metadata.actions.
     */
    function _renderGuardianActions(msg) {
        if (!_isAdmin) return '';
        var meta = msg.metadata;
        if (!meta || !meta.actions || !Array.isArray(meta.actions) || meta.actions.length === 0) return '';

        var html = '<div class="guardian-action-buttons">';
        meta.actions.forEach(function (act) {
            html += '<button class="guardian-action-btn" data-guardian-action="' + _esc(act.action) + '"' +
                (act.channelId ? ' data-channel="' + _esc(String(act.channelId)) + '"' : '') +
                (act.userId ? ' data-user="' + _esc(String(act.userId)) + '"' : '') +
                (act.username ? ' data-username="' + _esc(act.username) + '"' : '') +
                (act.actionToken ? ' data-action-token="' + _esc(act.actionToken) + '"' : '') +
                '>' + _esc(act.label) + '</button>';
        });
        html += '</div>';
        return html;
    }

    /** Format bot messages — allow safe HTML tags (<b>, <i>, <br>, <li>, <ul>) */
    function _formatBotContent(text) {
        if (!text) return '';
        // First escape everything
        var safe = _esc(text);
        // Then restore safe HTML tags that bots use
        safe = safe.replace(/&lt;b&gt;/g, '<b>').replace(/&lt;\/b&gt;/g, '</b>');
        safe = safe.replace(/&lt;i&gt;/g, '<i>').replace(/&lt;\/i&gt;/g, '</i>');
        safe = safe.replace(/&lt;br\s*\/?&gt;/g, '<br>');
        safe = safe.replace(/&lt;li&gt;/g, '<li>').replace(/&lt;\/li&gt;/g, '</li>');
        safe = safe.replace(/&lt;ul&gt;/g, '<ul>').replace(/&lt;\/ul&gt;/g, '</ul>');
        safe = safe.replace(/&lt;em&gt;/g, '<em>').replace(/&lt;\/em&gt;/g, '</em>');
        // Format @mentions
        if (typeof ChatUiHelpers !== 'undefined') safe = ChatUiHelpers.highlightMentions(safe, _mentionNameHtml);
        // Format URLs
        safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:var(--primary-dark);text-decoration:underline">$1</a>');
        // Newlines to <br>
        safe = safe.replace(/\n/g, '<br>');
        // Wrap emojis
        safe = _formatEmoji(safe);
        return safe;
    }

    // ==========================================
    // SEND MESSAGE
    // ==========================================

    async function _sendMessage(options) {
        var silent = Boolean(options && options.silent === true); // the button passes its click here
        var typedInput = document.getElementById('chatInput');
        if (typedInput && _rejectOversizeMessage(typedInput.value)) return;
        // If there's a pending file, upload it instead
        if (_pendingFile) {
            await _uploadFile({ silent: silent });
            return;
        }
        if (_missingFile) {
            showNotification('Додай файл повторно або прибери його, щоб надіслати лише текст', 'warning');
            return;
        }

        var input = document.getElementById('chatInput');
        if (!input) return;
        var content = input.value.trim();
        if (!content || !_currentChannel) return;
        if (_currentChannel.sendCapable === false) {
            _appendSystemMessage('Відправка з цього каналу ще не підтверджена. Перевірте підключення каналу в розділі Omni.');
            return;
        }

        // Close emoji panel on send
        if (_emojiPanelOpen) _toggleEmojiPanel();

        // Handle /g commands — Guardian command system (Phase 3)
        if (content.startsWith('/g ') || content === '/g') {
            var cmdText = content.substring(2).trim();
            input.value = '';
            _autoGrow(input);
            try {
                var cmdResult = await _api('POST', '/api/guardian/command', {
                    channelId: _currentChannel.id,
                    command: cmdText
                });
                if (cmdResult && cmdResult.response) {
                    _appendSystemMessage(cmdResult.response);
                }
            } catch (err) {
                _appendSystemMessage('Не вдалося виконати команду модерації.');
            }
            return;
        }

        // Handle /guardian command — invite guardian to channel
        if (content === '/guardian' || content === '/охоронець') {
            input.value = '';
            _autoGrow(input);
            try {
                await _api('POST', '/channels/' + _currentChannel.id + '/members', { username: 'guardian' });
                _appendSystemMessage('Модерацію додано до каналу.');
            } catch (err) {
                _appendSystemMessage('Модерація вже є в цьому каналі або її не вдалося додати.');
            }
            return;
        }

        // Handle /зникне command (self-destruct message)
        var selfDestructMatch = content.match(/^\/зникне\s+(\d+)$/);
        if (!selfDestructMatch) selfDestructMatch = content.match(/^\/vanish\s+(\d+)$/);
        if (selfDestructMatch) {
            var minutes = parseInt(selfDestructMatch[1], 10);
            if (minutes < 1 || minutes > 1440) {
                _appendSystemMessage('Вкажіть від 1 до 1440 хвилин. Приклад: /зникне 5');
                input.value = '';
                _autoGrow(input);
                return;
            }
            _selfDestructMode = minutes;
            input.value = '';
            _autoGrow(input);
            _appendSystemMessage('Режим самознищення: наступне повідомлення зникне через ' + minutes + ' хв. Напишіть повідомлення.');
            return;
        }

        // Handle /task command
        if (content.startsWith('/task ') || content.startsWith('/задача ')) {
            var taskText = content.replace(/^\/(?:task|задача)\s+/, '');
            input.value = '';
            _autoGrow(input);
            _sendTaskFromChat(taskText);
            return;
        }

        // Handle edit mode
        if (_editingMsg) {
            var failedEdit = _editingMsg;
            var editId = _editingMsg.id;
            var editChannel = _currentChannel;
            // An edit belongs to the chat it was started in; never PUT it from another one.
            if (_editingMsg.channelId != null && String(_editingMsg.channelId) !== String(_currentChannel.id)) {
                _cancelEdit();
                return;
            }
            _cancelEdit();
            _composerSaveSoon();
            try {
                var updated = await _apiTimed('PUT', '/messages/' + editId, { content: content });
                if (!updated) throw new Error('Немає відповіді від сервера');
                _noteChannelEdit(editChannel.id, { id: editId, content: updated.content, createdAt: updated.createdAt });
                _applyMessageEdit(editId, updated.content, updated.editedAt);
            } catch (err) {
                console.error('[Chat] Edit error:', err);
                _resumeFailedEdit(editChannel, failedEdit, content, err);
                if (typeof showNotification === 'function') showNotification(err.message && err.status ? err.message : 'Зміну не збережено. Текст лишився в полі.', 'error');
            }
            return;
        }

        if (_sendInFlight) return;

        // If self-destruct mode is active, send via ephemeral endpoint
        if (_selfDestructMode) {
            var sdMinutes = _selfDestructMode;
            var sdChannel = _currentChannel;
            var sdKeyText = sdChannel.id + '\n' + sdMinutes + '\n' + content;
            var sdKey = _stableSendKey('vanish', sdKeyText);
            input.value = '';
            _autoGrow(input);
            _closeMentionPopup();
            _composerSaveSoon();
            _sendInFlight = true;
            try {
                var sdMsg = await _apiTimed('POST', '/channels/' + sdChannel.id + '/ephemeral', {
                    content: content,
                    expiresInMinutes: sdMinutes,
                    clientMessageId: sdKey
                });
                if (!sdMsg) throw new Error('Немає відповіді від сервера');
                _selfDestructMode = null;
                _forgetStableSendKey('vanish', sdKeyText);
                sdMsg._ephemeral = true;
                sdMsg._expiresInMinutes = sdMinutes;
                _appendMessage(sdMsg);
                _startCountdownBadge(sdMsg.id, sdMinutes);
                _soundSent(sdMsg.id);
            } catch (err) {
                console.error('[Chat] Ephemeral send error:', err);
                var sdFailure = _classifySendFailure(err);
                if (sdFailure !== 'retry') { _selfDestructMode = null; _forgetStableSendKey('vanish', sdKeyText); }
                _returnTextToChannel(sdChannel, content);
                if (typeof showNotification === 'function') {
                    showNotification(sdFailure === 'retry' ? 'Повідомлення не надіслано. Текст лишився в полі.' : (err.message || 'Повідомлення не надіслано.'), 'error');
                }
            } finally {
                _sendInFlight = false;
            }
            return;
        }

        var sendChannel = _currentChannel;
        var sendReply = _replyTo;
        var msgData = {
            content: content,
            replyTo: sendReply ? sendReply.id : null,
            replyQuote: sendReply && sendReply.quote || undefined,
            clientMessageId: _newClientMessageId('msg')
        };
        if (_isAssistantDialogChannel(sendChannel)) {
            var assistantBridge = _safeAssistantBridgePayload();
            msgData.metadata = {
                source: 'crm_assistant_chat',
                conversationId: assistantBridge.conversationId || 'crm-assistant-user-' + _assistantUserScope(),
                assistantSessionId: _assistantSessionIdFromBridge(assistantBridge),
                page: assistantBridge.page || 'chat',
                returnUrl: assistantBridge.returnUrl || _assistantReturnUrl()
            };
            _outboxAfterSend[msgData.clientMessageId] = function () {
                _queueAssistantDialogReply(content, msgData.clientMessageId, sendChannel);
            };
        }

        if (_composerKeepExpanded()) msgData.metadata = Object.assign({}, msgData.metadata, { keepExpanded: true });
        if (_composerUrgentMention()) msgData.metadata = Object.assign({}, msgData.metadata, { urgentMention: true });
        if (silent) msgData.metadata = Object.assign({}, msgData.metadata, { silent: true });

        // Saved before the input is cleared: a reload, a crash or a failed request never loses the text.
        _sendInFlight = true;
        try {
            await _queueOutboxEntry({
                kind: 'message',
                channelId: sendChannel.id,
                clientMessageId: msgData.clientMessageId,
                path: '/channels/' + sendChannel.id + '/messages',
                body: msgData,
                preview: Object.assign({ content: content }, _replyPreview(sendReply, msgData.metadata))
            });
        } finally {
            _sendInFlight = false;
        }

        // The chat may have changed while the entry was being stored: only the chat the text was
        // written in loses its draft.
        _composerDropSentText(sendChannel, content, sendReply);
        if (_currentChannel && String(_currentChannel.id) === String(sendChannel.id)) _closeMentionPopup();

        // Animate send button
        var sendBtn = document.querySelector('.chat-send-btn');
        if (sendBtn) {
            sendBtn.classList.add('sending');
            setTimeout(function () { sendBtn.classList.remove('sending'); }, 300);
        }

        _sendOutboxEntry(msgData.clientMessageId);
    }

    // A send that failed stays as a bubble with "Не надіслано · Повторити".
    // Retry reuses the same clientMessageId, so the server never stores it twice.
    function _markMessageFailed(el, entry) {
        if (!el || !entry) return;
        var clientMessageId = entry.clientMessageId;
        var pilot = _chatFeatureOn('reliableSendUi');
        el.classList.remove('is-pending');
        el.classList.add('is-failed');
        var check = el.querySelector('.chat-read-check');
        if (check) { check.textContent = '!'; _setReceiptLabel(check, 'Не надіслано'); check.className = 'chat-read-check failed'; }
        var bar = el.querySelector('.chat-failed-bar');
        if (entry.replyUnavailable) {
            if (bar) bar.remove();
            _markQuoteUnavailable(el, entry);
            return;
        }
        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'chat-failed-bar';
            bar.setAttribute('role', 'status');
            bar.innerHTML = '<span class="chat-failed-text">Не надіслано</span>' +
                '<button type="button" class="chat-failed-retry">Повторити</button>' +
                (pilot ? '<button type="button" class="chat-failed-copy">Скопіювати</button>' : '') +
                '<button type="button" class="chat-failed-discard" aria-label="Видалити чернетку">✕</button>';
            var bubble = el.querySelector('.chat-bubble');
            (bubble || el).appendChild(bar);
        }
        bar.classList.remove('is-busy');
        _keepFailedInView(el);
        var text = bar.querySelector('.chat-failed-text');
        if (text) text.textContent = entry.state === 'blocked' && entry.lastError ? 'Не надіслано: ' + entry.lastError : 'Не надіслано';
        bar.querySelector('.chat-failed-retry').onclick = function () {
            bar.classList.add('is-busy');
            _retryOutboxEntry(clientMessageId);
        };
        var copyBtn = bar.querySelector('.chat-failed-copy');
        if (copyBtn) copyBtn.onclick = function () { _copyOutboxText(entry); };
        bar.querySelector('.chat-failed-discard').onclick = function () { _discardOutboxEntry(clientMessageId); };
    }

    // The last message grows by its buttons: without this they end up below the edge of the list.
    function _keepFailedInView(el) {
        var list = document.getElementById('chatMessages');
        if (list && el.parentNode === list && el === list.lastElementChild && _isNearBottom(list)) list.scrollTop = list.scrollHeight;
    }

    // The quoted message was deleted or is closed to this person: they decide what happens to the answer.
    function _markQuoteUnavailable(el, entry) {
        var clientMessageId = entry.clientMessageId;
        var isVoice = /^voice-/.test(clientMessageId);
        var bar = document.createElement('div');
        bar.className = 'chat-failed-bar is-choice';
        bar.setAttribute('role', 'status');
        bar.innerHTML = '<span class="chat-failed-text">Не надіслано: цитоване повідомлення недоступне</span>' +
            '<button type="button" class="chat-failed-noquote">Надіслати без цитати</button>' +
            (isVoice ? '' : '<button type="button" class="chat-failed-draft">Повернути в чернетку</button>') +
            '<button type="button" class="chat-failed-discard" aria-label="Видалити чернетку">✕</button>';
        (el.querySelector('.chat-bubble') || el).appendChild(bar);
        _keepFailedInView(el);
        bar.querySelector('.chat-failed-noquote').onclick = function () {
            bar.classList.add('is-busy');
            _resendWithoutQuote(clientMessageId);
        };
        var draftBtn = bar.querySelector('.chat-failed-draft');
        if (draftBtn) draftBtn.onclick = function () { _returnOutboxToDraft(clientMessageId); };
        bar.querySelector('.chat-failed-discard').onclick = function () { _discardOutboxEntry(clientMessageId); };
    }

    function _appendSystemMessage(text) {
        var container = document.getElementById('chatMessages');
        if (!container) return;
        var el = document.createElement('div');
        el.className = 'chat-system-message guardian-system-msg';
        var textDiv = document.createElement('div');
        textDiv.className = 'chat-system-text';
        textDiv.textContent = text;
        el.appendChild(textDiv);
        container.appendChild(el);
        _releaseJump();
        container.scrollTop = container.scrollHeight;
    }

    // Max messages in DOM before trimming (virtual scroll lite)
    var MAX_DOM_MESSAGES = 500;
    var TRIM_BATCH = 100;

    function _trimOldMessages() {
        var container = document.getElementById('chatMessages');
        if (!container) return;
        var msgs = container.querySelectorAll('.chat-message:not(.is-outbox)');
        if (msgs.length <= MAX_DOM_MESSAGES) return;
        var first = msgs[msgs.length - MAX_DOM_MESSAGES + TRIM_BATCH];
        while (container.firstElementChild !== first) container.firstElementChild.remove();
        first.classList.remove('grouped');
        container.insertBefore(_createDateDivider(first.dataset.createdAt), first);
        // Scrolling up asks for what was removed, not for what came before it.
        _oldestSeq = Number(first.dataset.seq) || _oldestSeq;
    }

    function _isDateDivider(el) {
        return !!el && el.classList.contains('chat-date-divider');
    }

    // Where a message belongs in the feed: by its number, before the bubbles that still wait to be sent.
    // Messages do not always arrive in order: a live one can overtake those lost while offline.
    function _feedPlaceFor(container, seq) {
        var rows = container.querySelectorAll('.chat-message');
        var place = null;
        for (var i = rows.length - 1; i >= 0; i--) {
            if (rows[i].classList.contains('is-outbox')) {
                if (!place) place = rows[i];
            } else if (Number(seq) < Number(rows[i].dataset.seq)) place = rows[i];
            else break;
        }
        return place;
    }

    // A row's neighbour changed: does it still continue the same person's group?
    function _regroup(el) {
        if (!el || !el.classList.contains('chat-message')) return;
        var prev = el.previousElementSibling;
        var prevIsMessage = !!prev && prev.classList.contains('chat-message');
        el.classList.toggle('grouped', prevIsMessage && !el.querySelector('.chat-reply-block') &&
            _isGroupedWith(prev.dataset.userId, prev.dataset.createdAt, el.dataset));
    }

    // Outbox bubble: shown at once with a clock; _settleOutboxEntry swaps it for the real message.
    function _appendOptimisticMessage(content, clientMessageId, options) {
        var container = document.getElementById('chatMessages');
        if (!container || !_currentChannel) return;
        var opts = options || {};
        var emptyCard = container.querySelector('.chat-state-card');
        if (emptyCard && !container.querySelector('.chat-message')) emptyCard.remove();
        var createdAt = opts.createdAt || new Date().toISOString();
        // The first message of a day brings the day label. An old unsent one stays under the newer label.
        var lastDay = _dividerAbove(container.lastElementChild);
        if (!lastDay || lastDay.dataset.day < _chatDayKey(createdAt)) container.appendChild(_createDateDivider(createdAt));
        var lastMsg = container.lastElementChild && container.lastElementChild.classList.contains('chat-message') ? container.lastElementChild : null;
        var el = _createMessageEl({
            id: null,
            channelId: _currentChannel.id,
            userId: _currentUserId,
            displayName: 'Ви',
            content: content,
            contentType: opts.contentType || 'text',
            metadata: opts.metadata || null,
            replyTo: opts.replyTo || null,
            replyContent: opts.replyContent || '',
            replyUsername: opts.replyUsername || '',
            replyUserId: opts.replyUserId,
            createdAt: createdAt
        }, !!(lastMsg && String(lastMsg.dataset.userId) === String(_currentUserId)));
        el.classList.add('is-pending', 'is-outbox');
        if (clientMessageId) el.dataset.clientMessageId = clientMessageId;
        var check = el.querySelector('.chat-read-check');
        if (check) { check.textContent = '🕓'; _setReceiptLabel(check, 'Надсилаємо'); check.className = 'chat-read-check pending'; }
        container.appendChild(el);
        _releaseJump();
        container.scrollTop = container.scrollHeight;
        return el;
    }

    function _dividerAbove(el) {
        while (el && !_isDateDivider(el)) el = el.previousElementSibling;
        return el;
    }

    function _appendMessage(msg) {
        var container = document.getElementById('chatMessages');
        if (!container || !_isFeedMessage(msg)) return;
        // Remove empty state
        var empty = container.querySelector('.chat-empty');
        if (empty) empty.remove();
        var emptyCard = container.querySelector('.chat-state-card');
        if (emptyCard && !container.querySelector('.chat-message')) emptyCard.remove();

        // Idempotent: a message can arrive from both the API response and the socket.
        if (msg.id != null && container.querySelector('.chat-message[data-message-id="' + String(msg.id).replace(/"/g, '') + '"]')) return;

        // Our own message coming back (socket echo, gap fill) replaces its outbox bubble.
        if (msg.clientMessageId && String(msg.userId) === String(_currentUserId) &&
            (_findOutboxEl(msg.clientMessageId) || _outboxStore().get(msg.clientMessageId))) {
            _settleOutboxEntry({ clientMessageId: msg.clientMessageId, channelId: msg.channelId }, msg);
            return;
        }

        // New calendar day -> add a date divider before the message.
        var dayKey = _chatDayKey(msg.createdAt);
        var place = _feedPlaceFor(container, msg.seq);
        var above = place ? place.previousElementSibling : container.lastElementChild;
        if (_isDateDivider(above) && place && !place.classList.contains('is-outbox') && above.dataset.day !== dayKey) {
            place = above;
            above = above.previousElementSibling;
        }
        var lastDivider = _dividerAbove(above);
        if (!lastDivider || lastDivider.dataset.day !== dayKey) {
            above = container.insertBefore(_createDateDivider(msg.createdAt), place);
        }

        // Check grouping with the message above (same author, same day, a few minutes apart)
        var lastMsg = above && above.classList.contains('chat-message') ? above : null;
        var isGrouped = !!(lastMsg && lastMsg.dataset.messageId &&
            _isGroupedWith(lastMsg.dataset.userId, lastMsg.dataset.createdAt, msg));

        var msgEl = _createMessageEl(msg, isGrouped);
        // v33.5: Impact animation for own just-sent messages
        if (String(msg.userId) === _currentUserId) {
            msgEl.classList.add('msg-just-sent');
            setTimeout(function() { msgEl.classList.remove('msg-just-sent'); }, 600);
        }
        var holdView = _shouldHoldView(container, msg);
        container.insertBefore(msgEl, place);
        if (place) _regroup(place);
        if (holdView) { if (!_isQuietMessage(msg)) _noteNewWhileAway(); }
        else { _releaseJump(); container.scrollTop = container.scrollHeight; }

        _addLinkPreviews(msgEl);
        _noteChannelLastMessage(msg);
        _rememberHistoryMessage(msg);

        // Trim old messages to prevent DOM bloat (never under the reader's eyes)
        if (!holdView) _trimOldMessages();
    }

    // ==========================================
    // REPLY
    // ==========================================

    // What an outbox bubble needs to show the quote before the server answers.
    function _replyPreview(reply, metadata) {
        if (!reply) return { metadata: metadata || null };
        return {
            replyTo: reply.id, replyContent: reply.quote || reply.content || '',
            replyUserId: reply.userId, replyUsername: reply.displayName || reply.username || '',
            metadata: reply.quote ? Object.assign({}, metadata, { quote: { text: reply.quote } }) : metadata || null
        };
    }

    function _startReply(msg) {
        if (_currentChannel && _currentChannel.type === 'crm') return; // only the CRM writes there
        _showReply(msg);
        var input = document.getElementById('chatInput');
        if (input) input.focus();
    }

    function _showReply(msg) {
        _replyTo = msg;
        var preview = document.getElementById('chatReplyPreview');
        if (preview) { preview.classList.remove('is-note'); preview.classList.add('visible'); }
        var replyUser = document.getElementById('chatReplyUser');
        var author = _person({ id: msg.userId, username: msg.username, displayName: msg.displayName });
        if (replyUser) replyUser.innerHTML = _personNameHtml(author, 'chat-reply-job');
        var replyAvatar = document.getElementById('chatReplyAvatar');
        if (replyAvatar) {
            replyAvatar.className = 'chat-reply-preview-avatar chat-avatar-color-' + _colorIdx(author.id || 0);
            replyAvatar.innerHTML = renderPersonAvatar(author.avatarUrl, author.name);
        }
        var replyContent = document.getElementById('chatReplyContent');
        if (replyContent) replyContent.textContent = _quoteText(msg.quote || msg.content, 100);
    }

    function _cancelReply() {
        _replyTo = null;
        var preview = document.getElementById('chatReplyPreview');
        if (preview) preview.classList.remove('visible', 'is-note');
    }

    // The message being answered is gone: a note takes the place of the quote, the typed text and file
    // stay. Not a pop-up: that would cover the text and the send button.
    function _dropDeletedReply(messageId) {
        if (!_replyTo || String(_replyTo.id) !== String(messageId)) return;
        _cancelReply();
        _composerSaveSoon();
        var preview = document.getElementById('chatReplyPreview');
        var title = document.getElementById('chatReplyUser');
        var text = document.getElementById('chatReplyContent');
        if (!preview || !title || !text) return;
        title.textContent = 'Цитату прибрано';
        text.setAttribute('role', 'status');
        text.textContent = 'Повідомлення видалено, твій текст лишився.';
        preview.classList.add('visible', 'is-note');
    }

    // A draft kept its quote while the chat was closed; the loaded history knows it was deleted.
    function _dropReplyDeletedMeanwhile(messages) {
        messages.forEach(function (msg) {
            if (msg.deletedAt) _dropDeletedReply(msg.id);
        });
    }

    // ==========================================
    // REACTIONS
    // ==========================================

    function _showEmojiPicker(msg, target) {
        var message = target.closest('.chat-message');
        if (!_validMessage(message)) return;

        var picker = document.createElement('div');
        picker.className = 'chat-emoji-picker';
        picker.setAttribute('role', 'group');
        picker.setAttribute('aria-label', 'Реакції');
        var own = new Set(Array.from(message.querySelectorAll('.chat-reaction-chip.own'), function (chip) {
            return chip.dataset.emoji;
        }));
        picker.addEventListener('keydown', function (event) {
            var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -6, ArrowDown: 6 }[event.key];
            if (!step) return;
            event.preventDefault();
            event.stopPropagation();
            var next = picker.children[Array.prototype.indexOf.call(picker.children, event.target) + step];
            if (next) next.focus();
        });
        QUICK_REACTIONS.forEach(function (emoji) {
            var btn = document.createElement('button');
            btn.className = 'chat-emoji-btn';
            _emojiButton(btn, emoji);
            btn.setAttribute('aria-pressed', String(own.has(emoji)));
            btn.addEventListener('click', function () {
                _toggleReaction(msg.id, emoji);
                _closeMessageSurface(true);
            });
            picker.appendChild(btn);
        });

        var bubble = target.closest('.chat-bubble');
        if (bubble) {
            _claimMessage(message, picker, false);
            _contextMsg = { el: message, id: message.dataset.messageId };
            bubble.appendChild(picker);
            _keepPopupInView(picker, { flip: bubble, shrink: true, avoid: document.getElementById('chatScrollBottom') });
            picker.querySelector('button').focus({ preventScroll: true });
        }

    }

    // What was asked for and has not come back yet: a quick second tap must undo the first one.
    var _askedReactions = new Map();

    async function _toggleReaction(messageId, emoji) {
        var key = messageId + ' ' + emoji;
        var asked = _askedReactions.get(key);
        var msgEl = _bubbleById(messageId);
        var on = asked ? !asked.on : !(msgEl && Array.from(msgEl.querySelectorAll('.chat-reaction-chip.own')).some(function (chip) {
            return chip.dataset.emoji === emoji;
        }));
        var mine = { on: on };
        mine.done = (asked ? asked.done : Promise.resolve()).then(function () {
            return on
                ? _api('POST', '/messages/' + messageId + '/reactions', { emoji: emoji })
                : _api('DELETE', '/messages/' + messageId + '/reactions/' + encodeURIComponent(emoji));
        }).catch(function (err) {
            console.error('[Chat] Reaction error:', err);
            showNotification(err && err.status === 403 ? err.message
                : on ? 'Реакцію не поставлено. Спробуйте ще раз.' : 'Реакцію не знято. Спробуйте ще раз.', 'error');
            if (_askedReactions.get(key) === mine) _askedReactions.delete(key);
        });
        _askedReactions.set(key, mine);
        await mine.done;
        // The chip itself arrives with the live event; without it the screen decides again.
        setTimeout(function () { if (_askedReactions.get(key) === mine) _askedReactions.delete(key); }, 3000);
    }

    function _reactionArrived(messageId, reactions) {
        _askedReactions.forEach(function (asked, key) {
            var split = key.indexOf(' ');
            if (key.slice(0, split) !== String(messageId)) return;
            var has = (reactions || []).some(function (r) { return r.emoji === key.slice(split + 1) && String(r.userId) === _currentUserId; });
            if (has === asked.on) _askedReactions.delete(key);
        });
    }

    // ==========================================
    // @MENTION AUTOCOMPLETE
    // ==========================================

    var _mentionStart = -1;
    var _mentionActiveIdx = 0;

    // ==========================================
    // SELF-DESTRUCT MESSAGES
    // ==========================================
    var _selfDestructMode = null; // null or minutes

    function _startCountdownBadge(msgId, minutes) {
        var msgEl = _bubbleById(msgId);
        if (!msgEl) return;
        msgEl.classList.add('ephemeral-message');

        var badge = document.createElement('div');
        badge.className = 'chat-ephemeral-badge';
        var bubble = msgEl.querySelector('.chat-bubble');
        if (bubble) bubble.appendChild(badge);

        var endTime = Date.now() + minutes * 60000;
        function updateBadge() {
            var remaining = endTime - Date.now();
            if (remaining <= 0) {
                msgEl.classList.add('ephemeral-fading');
                setTimeout(function () { msgEl.remove(); }, 500);
                return;
            }
            var m = Math.floor(remaining / 60000);
            var s = Math.floor((remaining % 60000) / 1000);
            badge.textContent = 'Зникне через ' + (m > 0 ? m + 'хв ' : '') + s + 'с';
            if (remaining < 60000) badge.classList.add('urgent');
            requestAnimationFrame(updateBadge);
        }
        updateBadge();
    }

    // Check incoming messages for ephemeral metadata
    function _checkEphemeralMessage(msg, el) {
        if (msg.metadata && msg.metadata.ephemeral && msg.expiresAt) {
            el.classList.add('ephemeral-message');
            var badge = document.createElement('div');
            badge.className = 'chat-ephemeral-badge';
            var bubble = el.querySelector('.chat-bubble');
            if (bubble) bubble.appendChild(badge);

            var endTime = new Date(msg.expiresAt).getTime();
            function updateBadge() {
                var remaining = endTime - Date.now();
                if (remaining <= 0) {
                    el.classList.add('ephemeral-fading');
                    setTimeout(function () { el.remove(); }, 500);
                    return;
                }
                var m = Math.floor(remaining / 60000);
                var s = Math.floor((remaining % 60000) / 1000);
                badge.textContent = 'Зникне через ' + (m > 0 ? m + 'хв ' : '') + s + 'с';
                if (remaining < 60000) badge.classList.add('urgent');
                requestAnimationFrame(updateBadge);
            }
            updateBadge();
        }
    }

    // ==========================================
    // SCHEDULED MESSAGES
    // ==========================================
    var _scheduleBtn = document.getElementById('chatScheduleBtn');
    if (_scheduleBtn) {
        _scheduleBtn.addEventListener('click', _showScheduleDialog);
    }

    var _closeSchedulePopup = function () { return false; };
    window.addEventListener('chat:channel-selected', function () { _closeSchedulePopup(false); });

    // One schedule pop-up at a time: an outside click, Escape or another chat closes it.
    function _openSchedulePopup(popup, host, returnFocusEl) {
        _closeSchedulePopup(false);
        popup.setAttribute('role', 'dialog');
        popup.tabIndex = -1;
        // Capture phase: the click is judged before a button inside redraws the content.
        function onDocumentClick(event) {
            if (!popup.contains(event.target)) close(false);
        }
        function close(returnFocus) {
            if (!popup.isConnected) return false;
            popup.remove();
            document.removeEventListener('click', onDocumentClick, true);
            if (returnFocus && returnFocusEl) returnFocusEl.focus();
            return true;
        }
        popup.addEventListener('keydown', function (event) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close(true);
        });
        document.addEventListener('click', onDocumentClick, true);
        _closeSchedulePopup = close;
        host.appendChild(popup);
        _keepPopupInView(popup, { shrink: true });
        popup.focus({ preventScroll: true });
    }

    function _showScheduleDialog() {
        var input = document.getElementById('chatInput');
        var content = input ? input.value.trim() : '';
        var inputArea = document.querySelector('.chat-input-area');
        if (!content || !_currentChannel || !inputArea) {
            showNotification('Спочатку напишіть повідомлення', 'error');
            return;
        }
        if (_composerUrgentMention()) showNotification('Позначка «Терміново» не діє для запланованих повідомлень: згадка буде звичайною', 'info');
        var channel = _currentChannel;
        var reply = _replyTo;
        var popup = document.createElement('div');
        popup.className = 'chat-schedule-popup';
        popup.setAttribute('aria-label', 'Надіслати пізніше, час за Києвом');
        popup.innerHTML = '<div class="chat-schedule-header">Надіслати пізніше · час за Києвом</div>';
        _appendScheduleTimes(popup, null, function (date) {
            _closeSchedulePopup(false);
            _scheduleMessage(channel, content, reply, date);
        });
        _openSchedulePopup(popup, inputArea, input);
    }

    // Ready-made times and an own one, all shown and read as Kyiv time.
    function _appendScheduleTimes(box, current, onPick) {
        var now = Date.now();
        [
            { label: 'Через 5 хв', time: new Date(now + 5 * 60000) },
            { label: 'Через 10 хв', time: new Date(now + 10 * 60000) },
            { label: 'Через 30 хв', time: new Date(now + 30 * 60000) },
            { label: 'Через 1 год', time: new Date(now + 60 * 60000) },
            { label: 'Через 3 год', time: new Date(now + 180 * 60000) },
            { label: 'Завтра о 9:00', time: _nextDayAt(9) },
            { label: 'Завтра о 12:00', time: _nextDayAt(12) }
        ].forEach(function (opt) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chat-schedule-option';
            btn.innerHTML = opt.label + '<span class="chat-schedule-time">' + _kyivShort(opt.time) + '</span>';
            btn.addEventListener('click', function () { onPick(opt.time); });
            box.appendChild(btn);
        });

        var custom = document.createElement('div');
        custom.className = 'chat-schedule-custom';
        custom.innerHTML = '<label for="_schedCustomTime">Свій час за Києвом:</label>' +
            '<div class="chat-schedule-custom-row">' +
                '<input type="datetime-local" id="_schedCustomTime">' +
                '<button type="button" id="_schedCustomSend">OK</button>' +
            '</div>';
        // The field is read as Kyiv time, whatever the device clock says.
        var field = custom.querySelector('#_schedCustomTime');
        field.min = _kyivWall(new Date(now + 60000));
        field.value = _kyivWall(current || new Date(now + 3600000));
        custom.querySelector('#_schedCustomSend').addEventListener('click', function () {
            var date = field.value ? _kyivWallToDate(field.value) : null;
            if (!date || date.getTime() <= Date.now()) {
                showNotification('Оберіть майбутній час за київським часом', 'error');
                return;
            }
            onPick(date);
        });
        box.appendChild(custom);
    }

    function _nextDayAt(hour) {
        return _kyivTomorrowAt(hour);
    }

    // Kyiv time helpers (js/chat-ui-helpers.js). Fallbacks keep the old device-time
    // behaviour only if the helper script failed to load.
    function _kyivWall(date) {
        if (typeof ChatUiHelpers !== 'undefined') return ChatUiHelpers.dateToKyivWall(date);
        return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    function _kyivWallToDate(value) {
        if (typeof ChatUiHelpers !== 'undefined') return ChatUiHelpers.kyivWallToDate(value);
        var d = new Date(value);
        return isNaN(d.getTime()) ? null : d;
    }
    function _kyivTomorrowAt(hour) {
        if (typeof ChatUiHelpers !== 'undefined') return ChatUiHelpers.kyivTomorrowAt(hour);
        var d = new Date();
        d.setDate(d.getDate() + 1);
        d.setHours(hour, 0, 0, 0);
        return d;
    }
    function _kyivShort(date) {
        if (typeof ChatUiHelpers !== 'undefined') return ChatUiHelpers.formatKyivShort(date);
        return date.toLocaleString('uk-UA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    // Names the year when it is not this one, so a mistyped year is noticed.
    function _scheduledWhen(value) {
        var date = new Date(value);
        var year = _kyivWall(date).slice(0, 4);
        return _kyivShort(date) + (year === _kyivWall(new Date()).slice(0, 4) ? '' : ' ' + year + ' р.') + ' за Києвом';
    }

    // Why a waiting message will not go out at its time.
    function _scheduledHoldText(hold) {
        if (hold.reason === 'late') return 'Не надіслано вчасно. Оберіть новий час або скасуйте.';
        return 'Вас обмежено в цьому чаті до ' + _scheduledWhen(hold.until) + '. '
            + (hold.willSend ? 'Повідомлення піде після цього.' : 'Повідомлення не піде. Оберіть час після обмеження.');
    }

    // The text stays in the field of its own chat until the server confirms it. A repeated try of
    // the same text carries the same key, so a lost answer never becomes a second message.
    async function _scheduleMessage(channel, content, reply, date) {
        var keyText = [channel.id, reply ? reply.id : '', content].join('\u0000');
        try {
            var stored = await _requestSchedule(channel, content, reply, date, _stableSendKey('sched', keyText));
            if (stored.state === 'cancelled') {
                // An earlier try reached the server and was cancelled since: this is a new message.
                _forgetStableSendKey('sched', keyText);
                stored = await _requestSchedule(channel, content, reply, date, _stableSendKey('sched', keyText));
            }
            if (stored.state === 'scheduled' && stored.duplicate
                && new Date(stored.scheduledAt).getTime() !== date.getTime()) {
                // The earlier try was stored with another time: the last choice wins.
                stored = await _scheduledRequest('PATCH', stored.id, { scheduledAt: date.toISOString() });
            }
            _forgetStableSendKey('sched', keyText);
            _composerDropSentText(channel, content, reply, null);
            showNotification(stored.state === 'sent'
                ? 'Повідомлення вже надіслано'
                : 'Буде надіслано ' + _scheduledWhen(stored.scheduledAt), 'success');
        } catch (err) {
            console.error('[Chat] Schedule error:', err);
            var retry = _classifySendFailure(err) === 'retry';
            if (!retry) _forgetStableSendKey('sched', keyText);
            var failure = err.message || 'Не вдалося запланувати повідомлення.';
            if (retry) failure = 'Не вдалося запланувати. Текст лишився в полі, спробуйте ще раз.';
            if (err.code === 'reply_unavailable') failure = 'Повідомлення, яке ви цитуєте, вже видалено. Приберіть цитату й заплануйте ще раз.';
            showNotification(failure, 'error');
        }
    }

    async function _requestSchedule(channel, content, reply, date, key) {
        var stored = await _apiTimed('POST', '/channels/' + channel.id + '/schedule', {
            content: content,
            replyTo: reply ? reply.id : null,
            replyQuote: reply && reply.quote || undefined,
            scheduledAt: date.toISOString(),
            clientMessageId: key
        });
        if (!stored) throw new Error('Немає відповіді сервера');
        return stored;
    }

    async function _scheduledRequest(method, id, body) {
        var result = await _api(method, '/scheduled/' + id, body);
        if (!result) throw new Error('Немає відповіді сервера');
        return result;
    }

    // «Заплановані»: the person's own waiting messages of the open chat.
    var _scheduledList = null;

    function _openScheduledList() {
        var moreBtn = document.getElementById('chatMoreBtn');
        var host = moreBtn && moreBtn.closest('.chat-more-wrapper');
        if (!_currentChannel || !host) return;
        var popup = document.createElement('div');
        popup.className = 'chat-scheduled-popup';
        popup.setAttribute('aria-label', 'Заплановані повідомлення');
        _scheduledList = { popup: popup, channel: _currentChannel, items: null, failed: false, mode: 'list', itemId: null, request: 0 };
        _drawScheduledList(_scheduledList);
        _openSchedulePopup(popup, host, moreBtn);
        _loadScheduledList(_scheduledList);
    }

    function _refreshScheduledList(channelId) {
        var list = _scheduledList;
        if (list && list.popup.isConnected && String(list.channel.id) === String(channelId)) _loadScheduledList(list);
    }

    async function _loadScheduledList(list) {
        var request = ++list.request;
        try {
            var items = await _api('GET', '/scheduled?channelId=' + encodeURIComponent(list.channel.id));
            if (request !== list.request) return;
            list.failed = !Array.isArray(items);
            if (!list.failed) list.items = items;
        } catch (err) {
            if (request !== list.request) return;
            console.error('[Chat] Scheduled list error:', err);
            list.failed = true;
        }
        // Leave an open time choice alone while its message still waits.
        var waiting = list.items && list.items.some(function (item) { return String(item.id) === list.itemId; });
        if (list.mode !== 'list' && waiting) return;
        list.mode = 'list';
        _drawScheduledList(list);
    }

    function _drawScheduledList(list) {
        var popup = list.popup;
        var focused = popup.contains(document.activeElement) ? document.activeElement : null;
        var focusKey = focused ? focused.getAttribute('data-scheduled-focus') : null;
        popup.innerHTML = '';

        function add(parent, tag, className, text) {
            var el = document.createElement(tag);
            if (className) el.className = className;
            if (text) el.textContent = text;
            if (tag === 'button') el.type = 'button';
            parent.appendChild(el);
            return el;
        }
        function button(parent, text, key, onClick) {
            var el = add(parent, 'button', 'chat-scheduled-btn', text);
            el.setAttribute('data-scheduled-focus', key);
            el.addEventListener('click', onClick);
            return el;
        }
        function show(mode, id) {
            list.mode = mode;
            list.itemId = id;
            _drawScheduledList(list);
        }

        var picked = list.mode !== 'list' && (list.items || []).find(function (item) { return String(item.id) === list.itemId; });
        if (picked && list.mode === 'time') {
            add(popup, 'div', 'chat-schedule-header', 'Змінити час · час за Києвом');
            add(popup, 'div', 'chat-scheduled-text', picked.content);
            _appendScheduleTimes(popup, new Date(picked.scheduledAt), function (date) {
                _changeScheduled(list, 'PATCH', picked.id, { scheduledAt: date.toISOString() });
            });
            button(popup, 'Назад до списку', 'back', function () { show('list', list.itemId); });
        } else {
            add(popup, 'div', 'chat-schedule-header', 'Заплановані · час за Києвом');
            if (list.failed) {
                add(popup, 'div', 'chat-scheduled-note', 'Не вдалося завантажити список.').setAttribute('role', 'alert');
                button(popup, 'Спробувати ще раз', 'retry', function () { _loadScheduledList(list); });
            } else if (!list.items) {
                add(popup, 'div', 'chat-scheduled-note', 'Завантаження…').setAttribute('role', 'status');
            } else if (!list.items.length) {
                add(popup, 'div', 'chat-scheduled-note', 'У цій розмові немає запланованих повідомлень.').setAttribute('role', 'status');
            }
            (list.failed ? [] : list.items || []).forEach(function (item) {
                var id = String(item.id);
                var row = add(popup, 'div', 'chat-scheduled-item');
                row.setAttribute('data-scheduled-id', id);
                add(row, 'div', 'chat-scheduled-text', item.content);
                add(row, 'div', 'chat-scheduled-when', _scheduledWhen(item.scheduledAt));
                if (item.hold) add(row, 'div', 'chat-scheduled-hold', _scheduledHoldText(item.hold));
                var actions = add(row, 'div', 'chat-scheduled-actions');
                if (list.mode === 'cancel' && list.itemId === id) {
                    add(actions, 'span', 'chat-scheduled-ask', 'Не надсилати це повідомлення?');
                    button(actions, 'Не надсилати', 'cancel-' + id, function () { _changeScheduled(list, 'DELETE', item.id); })
                        .classList.add('is-danger');
                    button(actions, 'Залишити', 'keep-' + id, function () { show('list', id); });
                } else {
                    button(actions, 'Змінити час', 'time-' + id, function () { show('time', id); });
                    button(actions, 'Скасувати', 'cancel-' + id, function () { show('cancel', id); });
                }
            });
        }

        if (!popup.isConnected) return;
        _keepPopupInView(popup, { shrink: true });
        if (!focused) return;
        // The redraw removed the focused button: stay on the same place of the list.
        var next = popup.querySelector('[data-scheduled-focus="' + focusKey + '"]')
            || (list.mode === 'list' && popup.querySelector('[data-scheduled-focus="time-' + list.itemId + '"]')) || popup;
        next.focus({ preventScroll: next === popup });
    }

    async function _changeScheduled(list, method, id, body) {
        if (list.busy) return;
        list.busy = true;
        try {
            var changed = await _scheduledRequest(method, id, body);
            showNotification(method === 'DELETE'
                ? 'Скасовано, повідомлення не надійде'
                : 'Буде надіслано ' + _scheduledWhen(changed.scheduledAt), 'success');
        } catch (err) {
            console.error('[Chat] Scheduled change error:', err);
            showNotification(_classifySendFailure(err) !== 'retry' && err.message
                || 'Не вдалося зберегти зміну. Перевірте список і спробуйте ще раз.', 'error');
        } finally {
            list.busy = false;
        }
        list.mode = 'list';
        await _loadScheduledList(list);
    }

    // ==========================================
    // BUILT-IN STICKER / GIF CATALOG (pilot flag `mediaCatalog`; code in js/chat-media-picker.js)
    // ==========================================
    var _mediaPicker = null;
    var _mediaPickerTab = '';

    function _catalogMediaRef(msg) {
        return window.ChatMediaPicker ? window.ChatMediaPicker.catalogRef(msg) : null;
    }

    function _mediaPickerEnabled() {
        return !!(window.ChatMediaPicker && window.ChatMediaSearch && _chatFeatureOn('mediaCatalog'));
    }

    function _mediaPickerInstance() {
        if (_mediaPicker) return _mediaPicker;
        _mediaPicker = window.ChatMediaPicker.create({
            host: document.querySelector('.chat-input-area'),
            getUserId: function () { return _currentUserId; },
            getScope: _chatScopeKey,
            onPick: function (pick) { _sendCatalogMedia(pick); },
            onClose: function (returnFocus) {
                _mediaPickerTab = '';
                if (_stickerBtn) _stickerBtn.classList.remove('active');
                if (_gifBtn) _gifBtn.classList.remove('active');
                if (returnFocus && _plusBtn) _plusBtn.focus();
            },
            // GIPHY is optional: the server answers with a provider only when it already has a key.
            searchGiphy: function (query) { return _api('GET', '/gifs?q=' + encodeURIComponent(query)); },
            onPickGiphy: function (url, preview) { _sendGif(url, preview); },
            onUploadGif: function () {
                if (!_gifFileInput) {
                    _gifFileInput = document.createElement('input');
                    _gifFileInput.type = 'file';
                    _gifFileInput.accept = 'image/gif';
                    _gifFileInput.hidden = true;
                    document.body.appendChild(_gifFileInput);
                    _gifFileInput.addEventListener('change', function () {
                        var file = _gifFileInput.files && _gifFileInput.files[0];
                        _gifFileInput.value = '';
                        if (!file) return;
                        if (file.type !== 'image/gif') { showNotification('Оберіть файл .gif', 'warning'); return; }
                        _sendGifFile(file);
                    });
                }
                _gifFileInput.click();
            },
            renderLegacyGifs: function () {
                var list = _loadRecentGifs();
                if (!list.length) return null;
                var wrap = document.createElement('section');
                wrap.className = 'chat-media-section chat-media-legacy';
                wrap.innerHTML = '<h3 class="chat-media-section-title">Мої GIF</h3><div class="chat-media-grid"></div>';
                var grid = wrap.querySelector('.chat-media-grid');
                list.slice(0, 12).forEach(function (g) {
                    var url = g.url ? _safeUrl(g.url, { allowRelative: false }) : '';
                    var src = !g.url && g.src ? g.src : '';
                    if (!url && !src) return;
                    var preview = url ? (_safeUrl(g.preview || g.url, { allowRelative: false }) || url) : '';
                    var cell = document.createElement('div');
                    cell.className = 'chat-media-cell';
                    var tile = document.createElement('button');
                    tile.type = 'button';
                    tile.className = 'chat-media-tile';
                    tile.title = g.name || 'GIF';
                    tile.setAttribute('aria-label', 'GIF: ' + (g.name || 'мій'));
                    tile.innerHTML = url
                        ? '<img src="' + _esc(preview) + '" alt="" loading="lazy">'
                        : '<img data-chat-private-src="' + _esc(src) + '" alt="" loading="lazy">';
                    cell.appendChild(tile);
                    grid.appendChild(cell);
                    if (url) {
                        window.ChatMediaPicker.guardTile(tile, tile.querySelector('img'), preview, function () { _sendGif(url, preview); });
                        return;
                    }
                    var placeholder = document.createElement('span');
                    placeholder.className = 'chat-media-placeholder';
                    placeholder.setAttribute('aria-hidden', 'true');
                    tile.appendChild(placeholder);
                    tile.setAttribute('aria-disabled', 'true');
                    tile.addEventListener('click', function () { if (tile.getAttribute('aria-disabled') !== 'true') _resendUploadedGif(g); });
                    // Private uploads report back: ready, or failed with the server's status.
                    tile.addEventListener('chat-private-image', function (event) {
                        var detail = event.detail || {};
                        if (detail.state === 'ready') { placeholder.remove(); tile.removeAttribute('aria-disabled'); return; }
                        tile.setAttribute('aria-disabled', 'true');
                        if (detail.state !== 'failed') return;
                        if (detail.status === 404) {
                            // The message that owned the file is gone: forget the entry for good.
                            _forgetGif(g);
                            cell.remove();
                            if (!grid.children.length) wrap.remove();
                            return;
                        }
                        // A busy server or a lost connection keeps the entry; chat-private-uploads.js retries it by itself.
                        placeholder.classList.add('is-failed');
                    });
                });
                return grid.children.length ? wrap : null;
            }
        });
        return _mediaPicker;
    }

    function _toggleMediaPicker(tab) {
        var picker = _mediaPickerInstance();
        if (picker.isOpen() && _mediaPickerTab === tab) { picker.close(true); return; }
        _closeComposerPickers('media');
        _mediaPickerTab = tab;
        picker.open(tab);
        if (_stickerBtn) _stickerBtn.classList.toggle('active', tab === 'sticker');
        if (_gifBtn) _gifBtn.classList.toggle('active', tab === 'gif');
    }

    // The server checks the ID against the catalog and stores it; no URL travels with the message.
    async function _sendCatalogMedia(pick) {
        if (!_currentChannel || !pick || !pick.id) return;
        _closeComposerPickers();
        var input = document.getElementById('chatInput');
        if (input) input.focus();
        var placeholder = (pick.kind === 'gif' ? 'GIF «' : 'Стікер «') + pick.title + '»';
        await _sendThroughOutbox(_currentChannel,
            { content: placeholder, contentType: pick.kind, catalogMediaId: pick.id },
            pick.kind === 'gif' ? 'gif' : 'stk',
            { content: placeholder, contentType: pick.kind, metadata: { catalogMedia: { id: pick.id, kind: pick.kind } } });
    }

    // «Недавні» change only after the server accepted the message.
    function _rememberCatalogMedia(msg) {
        var ref = _catalogMediaRef(msg);
        if (ref && _mediaPicker) _mediaPicker.remember(ref.id);
    }

    // ==========================================
    // STICKERS
    // ==========================================
    var _stickerBtn = document.getElementById('chatStickerBtn');
    var _stickerPanel = null;
    var _stickerPanelOpen = false;

    if (_stickerBtn) {
        _stickerBtn.addEventListener('click', _toggleStickerPanel);
    }

    function _toggleStickerPanel() {
        if (_mediaPickerEnabled()) { _toggleMediaPicker('sticker'); return; }
        var willOpen = !_stickerPanelOpen;
        if (willOpen) _closeComposerPickers('sticker');
        _stickerPanelOpen = willOpen;
        if (_stickerBtn) _stickerBtn.classList.toggle('active', willOpen);
        if (!_stickerPanel) {
            _stickerPanel = document.createElement('div');
            _stickerPanel.className = 'chat-sticker-panel';
            var inputArea = document.querySelector('.chat-input-area');
            if (inputArea) inputArea.appendChild(_stickerPanel);
            _loadStickers();
        }
        _stickerPanel.style.display = _stickerPanelOpen ? 'flex' : 'none';
        if (_stickerPanelOpen) _keepPopupInView(_stickerPanel, { shrink: true, docked: true });
    }

    // Built-in work-friendly set, used when the server has no non-empty pack.
    // The server seeds an empty "Парк Закревського" pack and falls back to a dino pack (id 0);
    // neither is shown here.
    var CHAT_DEFAULT_STICKER_PACK = {
        id: 'default',
        name: 'Основні',
        stickers: [
            { emoji: '👍', altText: 'Так' },
            { emoji: '👌', altText: 'Добре' },
            { emoji: '🙏', altText: 'Дякую' },
            { emoji: '✅', altText: 'Готово' },
            { emoji: '👀', altText: 'Дивлюся' },
            { emoji: '⏳', altText: 'Чекаю' },
            { emoji: '🎉', altText: 'Вітаю' },
            { emoji: '🎂', altText: 'День народження' },
            { emoji: '❤️', altText: 'Підтримка' },
            { emoji: '😂', altText: 'Смішно' },
            { emoji: '🤔', altText: 'Подумаю' },
            { emoji: '☕', altText: 'Перерва' }
        ]
    };

    function _usableStickerPacks(packs) {
        return (Array.isArray(packs) ? packs : []).filter(function (pack) {
            return pack && pack.id !== 0 && Array.isArray(pack.stickers) && pack.stickers.some(function (s) {
                return s && (s.emoji || _safeUrl(s.url || '', { allowRelative: false }));
            });
        });
    }

    async function _loadStickers() {
        if (!_stickerPanel) return;
        var packs = [];
        try {
            packs = _usableStickerPacks(await _api('GET', '/stickers'));
        } catch (err) {
            console.error('[Chat] Stickers error:', err);
        }
        if (!packs.length) packs = [CHAT_DEFAULT_STICKER_PACK];
        _stickerPanel.innerHTML = '';
        _stickerPanel.setAttribute('role', 'dialog');
        _stickerPanel.setAttribute('aria-label', 'Стікери');

        packs.forEach(function (pack) {
            var packDiv = document.createElement('div');
            packDiv.className = 'chat-sticker-pack';
            packDiv.innerHTML = '<div class="chat-sticker-pack-name">' + _esc(pack.name) + '</div>';

            var grid = document.createElement('div');
            grid.className = 'chat-sticker-grid';

            (pack.stickers || []).forEach(function (s) {
                var url = s.url ? _safeUrl(s.url, { allowRelative: false }) : '';
                if (!url && !s.emoji) return;
                var label = s.altText || s.emoji || 'Стікер';
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'chat-sticker-item';
                if (url) {
                    btn.innerHTML = '<img src="' + _esc(url) + '" alt="' + _esc(label) + '" loading="lazy">';
                } else {
                    _emojiButton(btn, s.emoji, label);
                }
                btn.title = label;
                btn.setAttribute('aria-label', label);
                btn.addEventListener('click', function () {
                    _sendSticker({ emoji: s.emoji, url: url });
                });
                grid.appendChild(btn);
            });

            packDiv.appendChild(grid);
            _stickerPanel.appendChild(packDiv);
        });
    }

    async function _sendSticker(sticker) {
        if (!_currentChannel) return;
        _closeComposerPickers();

        var content = sticker.url ? sticker.url : sticker.emoji;
        await _sendThroughOutbox(_currentChannel, { content: content, contentType: 'sticker' }, 'stk', { content: content, contentType: 'sticker' });
    }

    // ==========================================
    // GIF SEARCH
    // ==========================================
    var _gifBtn = document.getElementById('chatGifBtn');
    var _gifPanel = null;
    var _gifPanelOpen = false;

    if (_gifBtn) {
        _gifBtn.addEventListener('click', _toggleGifPanel);
    }

    var _gifProvider = null;
    var _gifFileInput = null;
    var GIF_RECENT_LIMIT = 24;

    function _gifRecentKey() {
        return 'pzp_chat_recent_gifs_' + (_currentUserId || 'anon');
    }

    function _loadRecentGifs() {
        try {
            var list = JSON.parse(localStorage.getItem(_gifRecentKey()) || '[]');
            return Array.isArray(list) ? list.filter(_isRememberedGif) : [];
        } catch (_) { return []; }
    }

    // A remembered GIF is either a remote https address or an own upload under /uploads/chat/.
    // Older builds also stored the text of a catalog GIF ("GIF «…»") as an address: that
    // drew a broken-image icon, so such entries are ignored.
    function _isRememberedGif(g) {
        if (!g) return false;
        if (g.url) return /^https?:\/\/\S+$/i.test(String(g.url)) && !!_safeUrl(g.url, { allowRelative: false });
        return typeof g.src === 'string' && /^\/uploads\/chat\/[^\s]+$/.test(g.src);
    }

    function _forgetGif(g) {
        var id = g && (g.url || g.src);
        if (!id) return;
        try {
            var list = JSON.parse(localStorage.getItem(_gifRecentKey()) || '[]');
            if (!Array.isArray(list)) return;
            localStorage.setItem(_gifRecentKey(), JSON.stringify(list.filter(function (item) { return !item || (item.url || item.src) !== id; })));
        } catch (_) {}
    }

    // Remember GIFs the user sent (search results or own uploads) for the "Недавні" row.
    function _rememberSentGif(msg) {
        if (!msg || _chatMediaKind(msg) !== 'gif') return;
        // Built-in catalog GIFs live in the catalog («Недавні»), not in «Мої GIF».
        if (_catalogMediaRef(msg)) return;
        var entry = null;
        if (msg.contentType === 'gif') {
            var remote = /^https?:\/\//i.test(String(msg.content || '').trim()) ? _safeUrl(msg.content, { allowRelative: false }) : '';
            if (remote) entry = { url: remote, preview: (msg.metadata && msg.metadata.gifPreview) || remote };
        } else if (msg.metadata && msg.metadata.file && msg.metadata.file.url) {
            entry = { src: msg.metadata.file.url, name: msg.metadata.file.name || 'animation.gif' };
        }
        if (!entry) return;
        var id = entry.url || entry.src;
        var list = _loadRecentGifs().filter(function (g) { return (g.url || g.src) !== id; });
        list.unshift(entry);
        try { localStorage.setItem(_gifRecentKey(), JSON.stringify(list.slice(0, GIF_RECENT_LIMIT))); } catch (_) {}
    }

    function _toggleGifPanel() {
        if (_mediaPickerEnabled()) { _toggleMediaPicker('gif'); return; }
        var willOpen = !_gifPanelOpen;
        if (willOpen) _closeComposerPickers('gif');
        _gifPanelOpen = willOpen;
        if (!_gifPanel) {
            _gifPanel = document.createElement('div');
            _gifPanel.className = 'chat-gif-panel';
            _gifPanel.setAttribute('role', 'dialog');
            _gifPanel.setAttribute('aria-label', 'GIF');
            _gifPanel.innerHTML = '<div class="chat-gif-search-row">' +
                '<input class="chat-gif-search" placeholder="Шукати GIF..." type="search" aria-label="Шукати GIF">' +
                '<button type="button" class="chat-gif-upload-btn" title="Надіслати свій GIF">+ Свій GIF</button>' +
                '</div>' +
                '<div class="chat-gif-body">' +
                    '<div class="chat-gif-section chat-gif-recent" hidden><div class="chat-gif-section-title">Недавні</div><div class="chat-gif-grid chat-gif-recent-grid"></div></div>' +
                    '<div class="chat-gif-section chat-gif-results"><div class="chat-gif-section-title chat-gif-results-title">Популярні</div><div class="chat-gif-grid" id="chatGifGrid"></div></div>' +
                '</div>';
            var inputArea = document.querySelector('.chat-input-area');
            if (inputArea) inputArea.appendChild(_gifPanel);

            var searchInput = _gifPanel.querySelector('.chat-gif-search');
            var debounce;
            searchInput.addEventListener('input', function () {
                clearTimeout(debounce);
                var q = this.value.trim();
                debounce = setTimeout(function () {
                    _searchGifs(q || 'trending');
                }, 400);
            });

            _gifFileInput = document.createElement('input');
            _gifFileInput.type = 'file';
            _gifFileInput.accept = 'image/gif';
            _gifFileInput.hidden = true;
            _gifPanel.appendChild(_gifFileInput);
            _gifPanel.querySelector('.chat-gif-upload-btn').addEventListener('click', function () { _gifFileInput.click(); });
            _gifFileInput.addEventListener('change', function () {
                var file = _gifFileInput.files && _gifFileInput.files[0];
                _gifFileInput.value = '';
                if (!file) return;
                if (file.type !== 'image/gif') { showNotification('Оберіть файл .gif', 'warning'); return; }
                _sendGifFile(file);
            });

            _searchGifs('trending');
        }
        _renderRecentGifs();
        _gifPanel.style.display = _gifPanelOpen ? 'flex' : 'none';
        if (_gifPanelOpen) _keepPopupInView(_gifPanel, { shrink: true, scroll: false, docked: true });
        if (_gifBtn) _gifBtn.classList.toggle('active', _gifPanelOpen);
        if (_gifPanelOpen && _gifProvider) {
            var si = _gifPanel.querySelector('.chat-gif-search');
            if (si) si.focus();
        }
    }

    function _gifTile(previewHtml, label, onPick) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-gif-tile';
        btn.title = label || 'GIF';
        btn.setAttribute('aria-label', label || 'GIF');
        btn.innerHTML = previewHtml;
        btn.addEventListener('click', onPick);
        return btn;
    }

    function _renderRecentGifs() {
        if (!_gifPanel) return;
        var section = _gifPanel.querySelector('.chat-gif-recent');
        var grid = _gifPanel.querySelector('.chat-gif-recent-grid');
        if (!section || !grid) return;
        var list = _loadRecentGifs();
        grid.innerHTML = '';
        list.forEach(function (g) {
            if (g.url) {
                var url = _safeUrl(g.url, { allowRelative: false });
                var preview = _safeUrl(g.preview || g.url, { allowRelative: false }) || url;
                if (!url) return;
                grid.appendChild(_gifTile('<img src="' + _esc(preview) + '" alt="GIF" loading="lazy">', 'GIF', function () { _sendGif(url, preview); }));
            } else if (g.src) {
                var src = _safeUrl(g.src);
                if (!src) return;
                grid.appendChild(_gifTile('<img data-chat-private-src="' + _esc(src) + '" alt="' + _esc(g.name || 'GIF') + '">', g.name || 'GIF', function () { _resendUploadedGif(g); }));
            }
        });
        section.hidden = grid.children.length === 0;
    }

    async function _searchGifs(query) {
        var grid = document.getElementById('chatGifGrid');
        if (!grid) return;
        var title = _gifPanel && _gifPanel.querySelector('.chat-gif-results-title');
        grid.innerHTML = '<div class="chat-gif-state">Завантаження…</div>';

        try {
            var data = await _api('GET', '/gifs?q=' + encodeURIComponent(query));
            var results = Array.isArray(data) ? data : ((data && data.results) || []);
            _gifProvider = Array.isArray(data) ? 'legacy' : (data && data.provider) || null;
            var searchRow = _gifPanel && _gifPanel.querySelector('.chat-gif-search');
            if (searchRow) searchRow.hidden = !_gifProvider;
            grid.innerHTML = '';
            if (!_gifProvider) {
                if (title) title.textContent = '';
                grid.innerHTML = '<div class="chat-gif-state">Пошук GIF ще не підключено. Натисніть «+ Свій GIF», щоб надіслати анімацію з компʼютера чи телефону — вона збережеться в «Недавніх».</div>';
                return;
            }
            if (title) title.textContent = query === 'trending' ? 'Популярні' : 'Результати';
            results.forEach(function (gif) {
                var url = _safeUrl(gif.url, { allowRelative: false });
                var preview = _safeUrl(gif.preview, { allowRelative: false });
                if (!url || !preview) return;
                grid.appendChild(_gifTile('<img src="' + _esc(preview) + '" alt="' + _esc(gif.title || 'GIF') + '" loading="lazy">', gif.title || 'GIF', function () {
                    _sendGif(url, preview);
                }));
            });
            if (!grid.children.length) {
                grid.innerHTML = '<div class="chat-gif-state">' + (data && data.error ? 'Сервіс GIF зараз не відповідає' : 'Нічого не знайдено') + '</div>';
            }
        } catch (err) {
            console.error('[Chat] GIF search error:', err);
            grid.innerHTML = '<div class="chat-gif-state">Помилка завантаження</div>';
        }
    }

    async function _sendGif(gifUrl, previewUrl) {
        if (!_currentChannel) return;
        _closeComposerPickers();

        await _sendThroughOutbox(_currentChannel, { content: gifUrl, contentType: 'gif' }, 'gif', {
            content: gifUrl,
            contentType: 'gif',
            metadata: previewUrl ? { gifPreview: previewUrl } : null
        });
    }

    // The composer text stays where it is: a GIF file is sent without a caption.
    function _sendGifFile(file) {
        _closeComposerPickers();
        _uploadFile({ file: file, caption: '', prefix: 'gif', previewText: 'GIF' });
    }

    // Uploaded GIFs are private to their channel, so a resend uploads the file again.
    async function _resendUploadedGif(entry) {
        var endpoint = typeof ChatPrivateUploads !== 'undefined' ? ChatPrivateUploads.apiPath(entry.src) : null;
        if (!endpoint || typeof safeFetch !== 'function') return;
        try {
            var resp = await safeFetch(endpoint, { cache: 'no-store', redirect: 'error' });
            if (!resp) return;
            var blob = await resp.blob();
            _sendGifFile(new File([blob], entry.name || 'animation.gif', { type: 'image/gif' }));
        } catch (err) {
            console.error('[Chat] Resend GIF error:', err);
            showNotification('Цей GIF більше недоступний', 'error');
        }
    }

    // «+» menu in the composer: stickers, GIF, delayed send, poll; on a narrow phone also file and emoji. Keyboard: Enter/Space/ArrowDown
    // opens it, arrows/Home/End move, Escape closes and returns focus to the «+» button.
    var _plusScrollGuard = null;
    var _plusBtn = document.getElementById('chatPlusBtn');
    var _plusMenu = document.getElementById('chatPlusMenu');

    // File and emoji are menu items only on a narrow phone: the arrows skip what is not shown.
    function _plusItems() {
        return _plusMenu ? Array.prototype.filter.call(_plusMenu.querySelectorAll('[role="menuitem"]'), function (item) {
            return item.getClientRects().length > 0;
        }) : [];
    }

    function _plusMenuIsOpen() {
        return !!(_plusMenu && !_plusMenu.hidden);
    }

    function _closePlusMenu(returnFocus) {
        if (!_plusMenuIsOpen()) return false;
        _plusMenu.hidden = true;
        _plusScrollGuard = null;
        if (_plusBtn) _plusBtn.setAttribute('aria-expanded', 'false');
        if (returnFocus && _plusBtn) _plusBtn.focus();
        return true;
    }

    function _openPlusMenu(focusIndex) {
        if (!_plusMenu || !_plusBtn || _plusBtn.disabled) return;
        _closeComposerPickers('plus');
        _plusMenu.hidden = false;
        _keepPopupInView(_plusMenu, { shrink: true });
        _plusBtn.setAttribute('aria-expanded', 'true');
        var items = _plusItems();
        var target = focusIndex === -1 ? items[items.length - 1] : items[focusIndex || 0];
        if (target) target.focus();
        _plusScrollGuard = _menuScrollGuard(_plusBtn);
    }

    if (_plusBtn && _plusMenu) {
        _plusBtn.addEventListener('click', function () {
            if (_plusMenuIsOpen()) _closePlusMenu(false);
            else _openPlusMenu(0);
        });
        _plusBtn.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { e.preventDefault(); _openPlusMenu(0); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); _openPlusMenu(-1); }
            else if (e.key === 'Escape' && _plusMenuIsOpen()) {
                e.preventDefault();
                e.stopPropagation();
                _closePlusMenu(true);
            }
        });
        _plusMenu.addEventListener('keydown', function (e) {
            // A picker can open one tick before focus leaves its hidden menu item.
            if (!_plusMenuIsOpen()) return;
            var items = _plusItems();
            var idx = items.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') { e.preventDefault(); items[(idx + 1) % items.length].focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); items[(idx - 1 + items.length) % items.length].focus(); }
            else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
            else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
            else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                _closePlusMenu(true);
            } else if (e.key === 'Tab') {
                _closePlusMenu(false);
            }
        });
        // Choosing an item closes the menu. Focus goes back to «+» unless the chosen
        // action (e.g. the GIF search box) already took it somewhere useful.
        _plusMenu.addEventListener('click', function (e) {
            if (!e.target.closest('[role="menuitem"]')) return;
            _closePlusMenu(false);
            setTimeout(function () {
                var active = document.activeElement;
                if ((!active || active === document.body || _plusMenu.contains(active)) && _plusBtn) _plusBtn.focus();
            }, 0);
        });
    }

    // Emoji, stickers and GIF share the space above the composer: only one is open at a time.
    function _closeComposerPickers(except) {
        var closed = false;
        if (except !== 'plus' && _closePlusMenu(false)) closed = true;
        if (except !== 'emoji' && _emojiPanelOpen) { _toggleEmojiPanel(); closed = true; }
        if (except !== 'sticker' && _stickerPanelOpen) {
            _stickerPanelOpen = false;
            if (_stickerPanel) _stickerPanel.style.display = 'none';
            if (_stickerBtn) _stickerBtn.classList.remove('active');
            closed = true;
        }
        if (except !== 'media' && _mediaPicker && _mediaPicker.isOpen()) { _mediaPicker.close(false); closed = true; }
        if (except !== 'gif' && _gifPanelOpen) {
            _gifPanelOpen = false;
            if (_gifPanel) _gifPanel.style.display = 'none';
            if (_gifBtn) _gifBtn.classList.remove('active');
            closed = true;
        }
        return closed;
    }

    // Click outside the pickers and their buttons closes them.
    document.addEventListener('click', function (e) {
        var t = e.target;
        if (!t || !t.isConnected) return; // picker re-rendered under the click
        if (t.closest('#chatEmojiPanel, .chat-sticker-panel, .chat-gif-panel, .chat-media-panel, #chatEmojiToggle, #chatPlusWrap')) return;
        _closeComposerPickers();
    });

    // ==========================================
    // VOICE MESSAGES
    // ==========================================
    var _voiceBtn = document.getElementById('chatVoiceBtn');
    var _voiceRecording = document.getElementById('chatVoiceRecording');
    var _voiceTimer = document.getElementById('chatVoiceTimer');
    var _voiceCancel = document.getElementById('chatVoiceCancel');
    var _voiceSend = document.getElementById('chatVoiceSend');
    // The one recording in progress. Its chat is fixed when the button is pressed, so neither the
    // microphone prompt nor a move to another chat can change the recipient.
    var _voiceSession = null;
    var _voiceMarkedRow = ''; // the chat whose row says «Голосове не надіслано»
    var _voiceFinishing = []; // "Надіслати" pressed, the recorder has not delivered the sound yet

    if (_voiceBtn) {
        _voiceBtn.addEventListener('click', _startVoiceRecording);
    }
    if (_voiceCancel) {
        _voiceCancel.addEventListener('click', _cancelVoiceRecording);
    }
    if (_voiceSend) {
        _voiceSend.addEventListener('click', _sendVoiceMessage);
    }

    // iPhones cannot record webm, so the first format this browser supports is used.
    function _createVoiceRecorder(stream) {
        var mimeType = typeof MediaRecorder.isTypeSupported === 'function'
            ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(function (type) { return MediaRecorder.isTypeSupported(type); })
            : '';
        return mimeType ? new MediaRecorder(stream, { mimeType: mimeType }) : new MediaRecorder(stream);
    }

    // The name must match what was really recorded: the server checks the extension against the type.
    // ".mp4" would be shown as a video, so an mp4 recording is named ".m4a".
    function _voiceFile(recorder, chunks) {
        var recorded = recorder.mimeType || (chunks[0] && chunks[0].type) || '';
        var ext = /mp4|m4a|aac/i.test(recorded) ? 'm4a' : /ogg/i.test(recorded) ? 'ogg' : 'webm';
        var type = { m4a: 'audio/mp4', ogg: 'audio/ogg', webm: 'audio/webm' }[ext];
        return new File(chunks, 'voice-' + Date.now() + '.' + ext, { type: type });
    }

    function _stopVoiceStream(stream) {
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    }

    function _voiceRecordingFailed(err) {
        console.error('[Chat] Voice recording error:', err);
        var denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
        showNotification(denied
            ? 'Немає доступу до мікрофону. Дозвольте його в налаштуваннях браузера.'
            : 'Не вдалося записати голос на цьому пристрої.', 'error');
    }

    function _voiceIsHere() {
        return !!(_voiceSession && _currentChannel && String(_voiceSession.channel.id) === String(_currentChannel.id));
    }

    // True for a chat whose recording goes on while another chat is open: its row in the list says so.
    function _voiceStaysIn(channelId) {
        return !!(_voiceSession && _voiceSession.recorder && !_voiceIsHere() && String(_voiceSession.channel.id) === String(channelId));
    }

    // The recorder row shows only in the chat of the recording.
    function _voicePaint() {
        var recording = !!(_voiceSession && _voiceSession.recorder);
        var here = recording && _voiceIsHere();
        if (here) _voicePaintTimer();
        if (_voiceRecording) _voiceRecording.style.display = here ? 'flex' : 'none';
        if (_voiceBtn) _voiceBtn.style.display = here ? 'none' : '';
        if (_sendBtn) _sendBtn.style.display = here ? 'none' : '';
        var marked = recording && !here ? String(_voiceSession.channel.id) : '';
        if (marked !== _voiceMarkedRow) { _voiceMarkedRow = marked; _scheduleChannelsRender(); }
    }

    function _voicePaintTimer() {
        if (!_voiceTimer) return;
        var secs = Math.floor((Date.now() - _voiceSession.startedAt) / 1000);
        _voiceTimer.textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
    }

    // Takes the recording off the screen; the caller decides what happens to the sound.
    function _voiceDetach() {
        var session = _voiceSession;
        _voiceSession = null;
        if (session) clearInterval(session.interval);
        _voicePaint();
        window.ViewportFrame?.captureEnded();
        return session;
    }

    function _voiceDrop(session) {
        session.aborted = true;
        session.chunks = [];
        if (session.recorder) {
            session.recorder.onerror = null;
            session.recorder.onstop = null;
            if (session.recorder.state !== 'inactive') session.recorder.stop();
        }
        _stopVoiceStream(session.stream);
        session.stream = null;
    }

    async function _startVoiceRecording() {
        if (!_currentChannel) return;
        if (_voiceSession) {
            showNotification(_voiceSession.recorder
                ? 'Спершу завершіть запис у чаті «' + _voiceSession.channel.name + '»'
                : 'Очікуємо доступу до мікрофона', 'warning');
            return;
        }
        var session = _voiceSession = {
            channel: _currentChannel, recorder: null, stream: null, chunks: [], startedAt: 0, interval: null, aborted: false
        };
        window.ViewportFrame?.captureStarting();
        try {
            var stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            // Signed out while the browser was asking: nobody is left to record for.
            if (session.aborted) { _stopVoiceStream(stream); return; }
            session.stream = stream;
            var recorder = _createVoiceRecorder(stream);
            recorder.onerror = function (e) {
                if (_voiceSession === session) _cancelVoiceRecording();
                _voiceRecordingFailed(e.error);
            };
            recorder.ondataavailable = function (e) {
                if (e.data.size > 0) session.chunks.push(e.data);
            };
            recorder.start();
            session.recorder = recorder;
            session.startedAt = Date.now();
            session.interval = setInterval(function () { if (_voiceIsHere()) _voicePaintTimer(); }, 1000);
            _voicePaint();
        } catch (err) {
            if (session.aborted) return;
            _voiceDrop(session);
            _voiceDetach();
            _voiceRecordingFailed(err);
        }
        window.ViewportFrame?.refresh();
    }

    function _cancelVoiceRecording() {
        var session = _voiceDetach();
        if (session) _voiceDrop(session);
    }

    // Sign-out or another workspace: the microphone goes off and no sound is left for the next person.
    function _voiceAbort() {
        (_voiceFinishing || []).splice(0).forEach(_voiceDrop);
        if (_voiceSession) _cancelVoiceRecording();
    }

    function _sendVoiceMessage() {
        if (!_voiceSession || !_voiceSession.recorder || !_voiceIsHere()) return;

        var replyTo = _replyTo;
        var session = _voiceDetach();
        var recorder = session.recorder;
        var duration = Math.floor((Date.now() - session.startedAt) / 1000);
        _voiceFinishing.push(session);
        recorder.onerror = null;
        recorder.onstop = async function () {
            recorder.onstop = null;
            _stopVoiceStream(session.stream);
            if (session.aborted) return;
            _voiceFinishing.splice(_voiceFinishing.indexOf(session), 1);

            // The recording is kept in the outbox until the server has it.
            await _uploadFile({
                file: _voiceFile(recorder, session.chunks),
                channel: session.channel,
                replyTo: replyTo,
                caption: 'Голосове повідомлення (' + duration + ' с)',
                duration: duration,
                prefix: 'voice',
                previewText: '🎤 Голосове повідомлення (' + duration + ' с)'
            });
        };

        // A call or the system may have ended the recording already: the sound is here, send it.
        if (recorder.state === 'inactive') recorder.onstop();
        else recorder.stop();
    }

    // ==========================================
    // SLASH COMMAND TEMPLATES
    // ==========================================
    var _templates = [];
    var _templatesState = ''; // '' | 'loading' | 'ready' | 'failed'
    var _slashPopup = null;

    async function _loadTemplates() {
        _templatesState = 'loading';
        try {
            _templates = await _api('GET', '/templates') || [];
            _templatesState = 'ready';
        } catch (e) { _templatesState = 'failed'; }
    }
    _loadTemplates();

    function _handleSlashCommand(input) {
        var val = input.value;
        if (!val.startsWith('/') || val.includes(' ')) {
            _closeSlashPopup();
            return;
        }
        // The first load may have failed: typing «/» asks again, once per command.
        if (val === '/' && _templatesState === 'failed') {
            _loadTemplates().then(function () {
                if (input.value.startsWith('/')) _handleTemplatesLoaded(input);
            });
        }
        var query = val.slice(1).toLowerCase();
        var matches = _templates.filter(function (t) {
            return t.shortcut.toLowerCase().startsWith(query);
        });

        // Also add built-in commands
        var builtins = [
            { shortcut: 'шаблон', content: 'Створити новий шаблон', builtin: 'create' }
        ];
        if ('шаблон'.startsWith(query) || 'shablon'.startsWith(query)) {
            matches = matches.concat(builtins);
        }

        if (matches.length === 0) {
            _closeSlashPopup();
            return;
        }

        if (!_slashPopup) {
            _slashPopup = document.createElement('div');
            _slashPopup.className = 'chat-slash-popup';
            var inputArea = document.querySelector('.chat-input-area');
            if (inputArea) inputArea.appendChild(_slashPopup);
        }

        _slashPopup.innerHTML = '<div class="chat-slash-header">Шаблони</div>';
        _slashPopup.style.display = 'block';

        matches.slice(0, 8).forEach(function (t) {
            var item = document.createElement('div');
            item.className = 'chat-slash-item';
            item.innerHTML = '<span class="chat-slash-cmd">/' + _esc(t.shortcut) + '</span>' +
                '<span class="chat-slash-preview">' + _esc(_previewPrefix(t.content || '', 50)) + '</span>';
            item.addEventListener('click', function () {
                if (t.builtin === 'create') {
                    _showCreateTemplate();
                } else {
                    input.value = t.content;
                    if (typeof _autoGrow === 'function') _autoGrow(input);
                }
                _closeSlashPopup();
            });
            if (!t.builtin) {
                var remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'chat-slash-delete';
                remove.tabIndex = -1;
                remove.title = 'Видалити шаблон (клавіша Delete)';
                remove.setAttribute('aria-label', 'Видалити шаблон /' + t.shortcut);
                remove.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5"/></svg>';
                remove.addEventListener('click', function (e) {
                    e.stopPropagation();
                    _deleteTemplate(t, input);
                });
                item.appendChild(remove);
            }
            _slashPopup.appendChild(item);
        });
        _moveSlash(0);
        _keepPopupInView(_slashPopup, { shrink: true });
    }

    function _handleTemplatesLoaded(input) {
        if (_templatesState === 'failed') showNotification('Шаблони не завантажилися. Перевірте зв’язок і введіть «/» ще раз.', 'error');
        else _handleSlashCommand(input);
    }

    function _slashOpen() {
        return Boolean(_slashPopup) && _slashPopup.style.display === 'block';
    }

    // The highlighted command is the one Enter and Tab take.
    function _moveSlash(step) {
        var items = Array.prototype.slice.call(_slashPopup.querySelectorAll('.chat-slash-item'));
        var now = Math.max(0, items.findIndex(function (item) { return item.classList.contains('active'); }));
        var next = (now + step + items.length) % items.length;
        items.forEach(function (item, i) { item.classList.toggle('active', i === next); });
        if (step && items[next].scrollIntoView) items[next].scrollIntoView({ block: 'nearest' });
    }

    function _pickSlash() {
        var item = _slashPopup.querySelector('.chat-slash-item.active');
        if (item) item.click();
    }

    async function _deleteTemplate(template, input) {
        _closeSlashPopup();
        if (await confirmModal('Видалити шаблон «/' + template.shortcut + '»?', { type: 'danger', okText: 'Видалити' })) {
            try {
                await _api('DELETE', '/templates/' + template.id);
                _templates = _templates.filter(function (t) { return t.id !== template.id; });
                showNotification('Шаблон видалено', 'success');
            } catch (err) {
                console.error('Template delete error:', err);
                showNotification('Шаблон не видалено. Спробуйте ще раз.', 'error');
            }
        }
        input.focus();
        _handleSlashCommand(input);
    }

    function _closeSlashPopup() {
        if (_slashPopup) _slashPopup.style.display = 'none';
    }

    async function _showCreateTemplate() {
        var result = await formModal('Новий шаблон відповіді', [
            { key: 'shortcut', label: 'Шорткат', required: true, placeholder: 'наприклад: ціна' },
            { key: 'content', label: 'Текст шаблону', type: 'textarea', required: true, placeholder: 'Текст шаблону...' }
        ]);
        if (!result) return;
        _api('POST', '/templates', { shortcut: result.shortcut, content: result.content }).then(function () {
            _loadTemplates();
        }).catch(function (err) {
            console.error('Template save error:', err);
            showNotification('Шаблон не збережено. Спробуйте ще раз.', 'error');
        });
    }

    function _handleMentionInput(input) {
        var val = input.value;
        var cursorPos = input.selectionStart;
        var beforeCursor = val.substring(0, cursorPos);

        var atIdx = beforeCursor.lastIndexOf('@');
        if (atIdx === -1 || (atIdx > 0 && /\w/.test(beforeCursor[atIdx - 1]))) {
            _closeMentionPopup();
            return;
        }

        var query = beforeCursor.substring(atIdx + 1);
        _mentionStart = atIdx;

        var matching = _chatUsers.filter(function (u) { return ChatUiHelpers.mentionMatches(u, query); });
        // Members first. Nobody else reads a private chat, so there the others are not offered at all.
        var isDm = Boolean(_currentChannel && _currentChannel.isDm);
        var filtered = matching.filter(function (u) { return _isMember(u) !== false; })
            .concat(isDm ? [] : matching.filter(function (u) { return _isMember(u) === false; }));

        var offersShift = !isDm && ChatUiHelpers.SHIFT_WORD.indexOf(query.toLocaleLowerCase('uk-UA')) === 0;
        if (filtered.length === 0 && !offersShift) {
            _closeMentionPopup();
            return;
        }

        _mentionActiveIdx = 0;
        _renderMentionPopup(filtered, offersShift);
    }

    function _renderMentionPopup(users, offersShift) {
        var popup = document.getElementById('chatMentionPopup');
        if (!popup) return;
        popup.innerHTML = '';
        popup.classList.add('visible');
        var lastHeading = '';

        users.forEach(function (u, idx) {
            var member = _isMember(u);
            var heading = member === false ? 'Не в каналі' : member ? 'Учасники' : 'Люди';
            if (heading !== lastHeading) {
                lastHeading = heading;
                var header = document.createElement('div');
                header.className = 'chat-mention-popup-header';
                header.textContent = heading;
                popup.appendChild(header);
            }
            var item = document.createElement('div');
            item.className = 'chat-mention-item' + (idx === _mentionActiveIdx ? ' active' : '') + (member === false ? ' outside' : '');
            item.dataset.username = u.username;
            var avatarColor = 'chat-avatar-color-' + _colorIdx(u.id || idx);
            item.innerHTML =
                '<div class="chat-mention-item-avatar ' + avatarColor + '">' + renderPersonAvatar(u.avatarUrl, u.displayName || u.username) + '</div>' +
                '<div>' +
                    '<div class="chat-mention-item-name">' + _esc(u.displayName || u.username) + '</div>' +
                    '<div class="chat-mention-item-role">' + _esc(_jobLabel(u)) +
                        (member === false ? ' · не в каналі' : '') + '</div>' +
                '</div>' +
                (member === false && _canAddMembers() ? '<span class="chat-mention-item-add">Додати в канал</span>' : '');
            item.addEventListener('click', function () {
                _pickMention(u.username);
            });
            popup.appendChild(item);
        });
        // After the people when nothing is typed: «@» and Enter must not call the whole shift.
        if (offersShift) {
            var shift = document.createElement('div');
            shift.className = 'chat-mention-item is-shift' + (users.length ? '' : ' active');
            shift.dataset.username = ChatUiHelpers.SHIFT_WORD;
            shift.innerHTML = '<div class="chat-mention-item-avatar" aria-hidden="true">@</div>' +
                '<div><div class="chat-mention-item-name">@зміна</div>' +
                '<div class="chat-mention-item-role">' + _esc(_shiftAudienceText()) + '</div></div>';
            shift.addEventListener('click', function () { _pickMention(ChatUiHelpers.SHIFT_WORD); });
            popup.appendChild(shift);
        }
        popup.scrollTop = 0;
        _keepPopupInView(popup, { shrink: true });
    }

    function _navigateMention(dir) {
        var items = document.querySelectorAll('.chat-mention-item');
        if (items.length === 0) return;
        items[_mentionActiveIdx].classList.remove('active');
        _mentionActiveIdx = (_mentionActiveIdx + dir + items.length) % items.length;
        items[_mentionActiveIdx].classList.add('active');
        items[_mentionActiveIdx].scrollIntoView({ block: 'nearest' });
    }

    function _selectMention() {
        var active = document.querySelector('.chat-mention-item.active') || document.querySelector('.chat-mention-item');
        if (active) {
            _pickMention(active.dataset.username);
        }
    }

    // The server decides who may add people (canManage) and checks it again on every request.
    function _canAddMembers() {
        return Boolean(_currentChannel && !_currentChannel.isDm && _currentChannel.canManage === true);
    }

    // A mention adds nobody. A person outside the channel sees neither the text nor a notification,
    // so instead of a silent mention the one who manages the channel is asked to add them.
    async function _pickMention(username) {
        var user = _chatUsers.find(function (u) { return u.username === username; });
        if (!user || _isMember(user) !== false) return _insertMention(username);
        var channel = _currentChannel;
        var name = _person(user).name;
        var input = document.getElementById('chatInput');
        var start = _mentionStart;
        var text = input.value;
        var end = input.selectionStart;
        _closeMentionPopup();
        if (!_canAddMembers()) {
            _notifyChat(name + ' не в каналі й не побачить згадки. Додати людину може той, хто керує каналом.', 'info');
            return;
        }
        if (!await confirmModal(name + ' не в каналі. Додати в канал? Людина побачить усю переписку каналу.', {
            okText: 'Додати в канал', initialFocus: '.confirm-cancel'
        })) return;
        if (!(await _addPeopleToChannel(channel.id, [user])).length) return;
        if (!_isOpenChannel(channel.id)) return;
        _notifyChat(name + ' тепер у каналі', 'success');
        _headerRequest++;
        _setHeaderMemberCount(channel, _memberIds.ids.size);
        if (input.value !== text) return; // the text changed meanwhile: the place of the mention is gone
        input.setSelectionRange(end, end);
        _mentionStart = start;
        _insertMention(username);
    }

    function _insertMention(username) {
        var input = document.getElementById('chatInput');
        if (!input) return;
        var val = input.value;
        var before = val.substring(0, _mentionStart);
        var after = val.substring(input.selectionStart);
        input.value = before + '@' + username + ' ' + after;
        var newPos = _mentionStart + username.length + 2;
        input.setSelectionRange(newPos, newPos);
        input.focus();
        _autoGrow(input);
        _closeMentionPopup();
        _composerSaveSoon();
    }

    function _closeMentionPopup() {
        var popup = document.getElementById('chatMentionPopup');
        if (popup) {
            popup.classList.remove('visible');
            popup.innerHTML = '';
        }
        _mentionStart = -1;
    }

    // ==========================================
    // WEBSOCKET EVENTS
    // ==========================================

    function _handleChatEvent(detail) {
        var type = detail.eventType;
        var payload = detail.payload;

        switch (type) {
            case 'chat:message':
                _onNewMessage(payload);
                break;
            case 'chat:note':
                if (_notes) _notes.onNoteEvent(payload);
                break;
            case 'chat:poll-update':
                if (_polls) _polls.onVotes(payload);
                break;
            case 'chat:poll-closed':
                if (_polls) _polls.onClosed(payload);
                break;
            case 'chat:channel-archived':
            case 'chat:channel-restored':
                _onChannelArchiveChange(payload.channelId, type === 'chat:channel-archived');
                break;
            case 'chat:typing':
                _onTyping(payload);
                break;
            case 'chat:reaction':
                _onReaction(payload);
                break;
            case 'chat:edit':
                _onEditMessage(payload);
                break;
            case 'chat:delete':
                _onDeleteMessage(payload);
                break;
            case 'chat:read':
                if (payload.userId != null && String(payload.userId) === String(_currentUserId)) {
                    // A read on another device may be partial. Never clear newer messages by guessing.
                    var readChannel = _findChannel(payload.channelId);
                    if (!readChannel || Number(payload.seq) > Number(readChannel.lastReadSeq || 0)) {
                        _scheduleChannelListRefresh();
                    }
                } else _onReadReceipt(payload);
                break;
            case 'chat:link-preview':
                _onLinkPreview(payload);
                break;
            case 'chat:thread-reply':
                _onThreadReply(payload);
                break;
            case 'chat:mention':
                if (!payload.silent) _soundMention(payload);
                var mentionedIn = _findChannel(payload.channelId);
                if (mentionedIn && payload.messageId != null) {
                    _mentionMarks.add(mentionedIn, { id: payload.messageId, seq: payload.seq, threadRootId: payload.threadRootId });
                    _scheduleChannelsRender();
                    _checkMentionsSoon();
                }
                _showIncomingNotice(payload.channelId, payload.messageId, true);
                break;
            case 'chat:channel-invite':
                if (_chatListShown) _refreshChannelList();
                else _loadChannels();
                break;
            case 'chat:member-added':
                _noteMemberAdded(payload && payload.channelId, payload && payload.userId);
                break;
            case 'chat:scheduled-changed':
                _refreshScheduledList(payload && payload.channelId);
                break;
            case 'chat:message-edited':
                _onEditMessage(payload);
                break;
            case 'chat:pin':
                if (_currentChannel && String(payload.channelId) === String(_currentChannel.id)) {
                    _refreshPinnedMessages().then(function () {
                        if (_chatPanelState.active === 'pins') _renderPinnedPanel();
                    }).catch(function (err) {
                        console.warn('[Chat] Pin refresh failed:', err);
                    });
                }
                break;
            case 'chat:user-muted':
                _onUserMuted(payload);
                break;
            case 'user:status': {
                if (_statusChangesDuringRefresh) _statusChangesDuringRefresh.add(String(payload.userId));
                var statusUser = (_chatUsers || []).find(function (u) { return String(u.id) === String(payload.userId); });
                if (statusUser) { statusUser.chatStatus = payload.status || null; statusUser.chatStatusEmoji = payload.emoji || null; statusUser.chatStatusUntil = payload.until || null; }
                _paintUserStatus(payload.userId);
                _watchStatusExpiry();
                break;
            }
            case 'chat:important': {
                var impEl = _bubbleById(payload.messageId);
                if (impEl) impEl.classList.toggle('important', payload.important);
                break;
            }
        }
    }

    function _onNewMessage(payload) {
        var msg = payload && payload.message;
        if (!msg) return;

        _setTyping(msg.channelId, msg.username, false); // the message is here, the person stopped typing
        var isOwnMsg = String(msg.userId) === String(_currentUserId);
        if (_currentChannel && String(msg.channelId) === String(_currentChannel.id)) {
            _noteSeq(msg.seq);
            var isRepeat = _bubbleById(msg.id) !== null;
            // _appendMessage skips ids already on screen, so our own message sent
            // from another tab/device still shows up here without duplicates.
            _appendMessage(msg);
            if (isOwnMsg) return;
            _readUpTo(msg.channelId, msg.seq);
            // Delivered is not read: nobody is looking, or the person reads higher up.
            var openChannel = _findChannel(msg.channelId);
            if (openChannel && !isRepeat && _pendingReadSeq) {
                if (!_isQuietMessage(msg)) openChannel.unreadCount = (Number(openChannel.unreadCount) || 0) + 1;
                _scheduleChannelsRender();
            }
        } else {
            var ch = _findChannel(msg.channelId);
            if (ch) {
                if (!isOwnMsg && !_isQuietMessage(msg)) ch.unreadCount = (ch.unreadCount || 0) + 1;
                _noteChannelLastMessage(msg);
                _scheduleChannelsRender();
            } else {
                // A conversation we do not list yet (new DM, fresh invite).
                _scheduleChannelListRefresh();
            }
            if (isOwnMsg) return;
        }

        if (isRepeat || _isQuietMessage(msg)) return;
        _soundIncoming(msg);
        _showIncomingNotice(msg.channelId, msg.id, false, msg.displayName || msg.username, Boolean(msg.metadata && msg.metadata.forwarded));
    }

    // Automatic messages of shared chats come without sound, banner and count (services/chatAutomatic.js).
    function _isQuietMessage(msg) {
        if (!msg || !msg.automatic) return false;
        var ch = _findChannel(msg.channelId);
        return !(ch && (ch.isDm || ch.type === 'assistant'));
    }

    // Only live deliveries, never history or catch-up. Keep private message text out of banners.
    var _noticeIds = new Set();
    var _lastNotice = { text: '', at: 0 };
    function _showIncomingNotice(channelId, messageId, mention, sender, forwarded) {
        if (document.visibilityState !== 'visible' || typeof showNotification !== 'function') return;
        // Beside a working page the open conversation is in sight: its new message needs no banner.
        if (window.ChatSideFrame && _isOpenChannel(channelId)) return;
        var channel = _findChannel(channelId);
        if (!mention && channel && channel.muted) return;
        var key = messageId == null ? null : 'chat:' + channelId + ':' + messageId;
        if (key && _noticeIds.has(key)) return;
        if (key) {
            _noticeIds.add(key);
            if (_noticeIds.size > 256) _noticeIds.delete(_noticeIds.values().next().value);
        }
        var where = channel && !channel.isDm && channel.name ? ' · ' + channel.name : '';
        var text = (mention ? 'Вас згадали' : sender || 'Нове повідомлення') + where;
        // Several messages forwarded at once are one banner, not a pile of equal ones.
        var isBurst = forwarded && _lastNotice.text === text && Date.now() - _lastNotice.at < 3000;
        _lastNotice = { text: forwarded ? text : '', at: Date.now() };
        if (isBurst) return;
        showNotification(text, 'info', { eventKey: key, durationMs: 3000 });
    }

    // A typing client repeats the event every 3 seconds; silence longer than that means it stopped.
    var TYPING_TTL_MS = 4500;

    function _onTyping(payload) {
        if (!payload || !payload.username || String(payload.userId) === String(_currentUserId)) return;
        _setTyping(payload.channelId, payload.username, true);
    }

    // `lasting`: stays until it is switched off (the assistant prepares an answer).
    function _setTyping(channelId, username, active, lasting) {
        var key = String(channelId);
        var people = _typing.get(key);
        var was = Boolean(people && people.has(username));
        if (was) clearTimeout(people.get(username));
        if (active) {
            if (!people) _typing.set(key, people = new Map());
            people.set(username, lasting ? 0 : setTimeout(function () { _setTyping(channelId, username, false); }, TYPING_TTL_MS));
        } else if (was) {
            people.delete(username);
            if (!people.size) _typing.delete(key);
        }
        if (was === Boolean(active)) return;
        if (_currentChannel && String(_currentChannel.id) === key) _paintHeaderDesc();
        document.querySelectorAll('.chat-channel-item').forEach(function (row) {
            if (row._ch && String(row._ch.id) === key) _paintRowTyping(row);
        });
    }

    // A direct chat has one other person, so only channels name who is typing.
    function _typingLabel(channel) {
        var people = channel && _typing.get(String(channel.id));
        if (!people) return '';
        if (channel.isDm) return 'друкує';
        var names = Array.from(people.keys()).map(function (login) { return _person({ username: login }).name; });
        if (names.length === 1) return names[0] + ' друкує';
        if (names.length === 2) return names.join(' і ') + ' друкують';
        return names.length + ' ' + _pluralize(names.length, 'людина друкує', 'людини друкують', 'людей друкують');
    }

    function _typingHtml(label) {
        return '<span class="chat-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>' + _esc(label);
    }

    // Changes the row in place: a redrawn row would lose a tap that has already begun.
    function _paintRowTyping(row) {
        var label = _typingLabel(row._ch);
        var usual = row.querySelector('.chat-channel-preview:not(.is-typing)');
        var line = row.querySelector('.chat-channel-preview.is-typing');
        if (!usual) return;
        usual.hidden = Boolean(label);
        if (!label) {
            if (line) line.remove();
            return;
        }
        if (!line) {
            line = document.createElement('div');
            line.className = 'chat-channel-preview is-typing';
            usual.before(line);
        }
        line.innerHTML = _typingHtml(label);
    }

    function _onReadReceipt(payload) {
        if (!_currentChannel || String(payload.channelId) !== String(_currentChannel.id)) return;
        // My own read position (e.g. from another tab) does not mean someone read my messages.
        if (payload.userId != null && String(payload.userId) === String(_currentUserId)) return;
        var readSeq = payload.seq;
        if (!readSeq) return;

        // Authors get this event without a reader (the position is already cut back to their own messages).
        if (payload.userId != null) {
            if (!_readReceipts) _readReceipts = {};
            _readReceipts[payload.userId] = readSeq;
        }

        // Mark own messages with seq <= readSeq as read
        document.querySelectorAll('.chat-message.own').forEach(function (el) {
            var msgSeq = parseInt(el.dataset.seq, 10);
            if (msgSeq <= readSeq) {
                var check = el.querySelector('.chat-read-check');
                if (check && !check.classList.contains('read')) {
                    check.classList.remove('sent');
                    check.classList.add('read');
                    check.textContent = '✓✓';
                    _setReceiptLabel(check, 'Прочитано');
                }
            }
        });

        // Update read count badges in channels
        _updateReadCountBadges();
    }

    function _onThreadReply(payload) {
        if (!_currentChannel || String(payload.channelId) !== String(_currentChannel.id)) return;
        if (payload.message) _noteSeq(payload.message.seq);
        var rootEl = _bubbleById(payload.rootMessageId);
        var badge = rootEl && rootEl.querySelector('.chat-thread-badge');
        _setThreadCount(payload.rootMessageId, payload.threadReplyCount != null
            ? Number(payload.threadReplyCount)
            : (badge ? Number(badge.dataset.count) || 0 : 0) + 1);
        if (String(_currentThreadId) === String(payload.rootMessageId)) _appendThreadMessage(payload.message);
        if (payload.message && String(payload.message.userId) !== String(_currentUserId)) _readUpTo(payload.channelId, payload.message.seq);
    }

    function _onLinkPreview(payload) {
        if (!_currentChannel || String(payload.channelId) !== String(_currentChannel.id)) return;
        var msgEl = _bubbleById(payload.messageId);
        if (!msgEl) return;
        var contentEl = msgEl.querySelector('.chat-bubble-content');
        if (!contentEl) return;
        // Insert preview after content
        var existing = msgEl.querySelector('.chat-link-preview');
        if (existing) return; // already rendered
        var fakeMsg = { metadata: { linkPreview: payload.linkPreview } };
        var html = _renderLinkPreview(fakeMsg);
        if (html) _textBlock(contentEl).insertAdjacentHTML('afterend', html);
        _paintLongToggle(msgEl);
    }

    var _readReceipts = {};
    var _channelMemberCount = 0;

    /** Load read receipts for a channel and update checkmarks */
    async function _loadReadReceipts(channelId) {
        var sameChat = _sameChat();
        try {
            var receipts = await _api('GET', '/channels/' + channelId + '/read-receipts');
            if (!sameChat() || !Array.isArray(receipts)) return;

            _readReceipts = {};
            var currentUserId = _currentUserId;
            var otherReadSeqs = [];

            receipts.forEach(function (r) {
                _readReceipts[r.userId] = r.lastReadSeq;
                // userId comes back as a number, _currentUserId is a string.
                if (String(r.userId) !== String(currentUserId)) {
                    otherReadSeqs.push(r.lastReadSeq);
                }
            });

            _channelMemberCount = receipts.length;

            if (otherReadSeqs.length === 0) return;

            // For DMs: any other user read = double check
            // For channels: show read count
            var maxOtherRead = Math.max.apply(null, otherReadSeqs);
            var isDm = _currentChannel && _currentChannel.isDm;

            document.querySelectorAll('.chat-message.own').forEach(function (el) {
                var msgSeq = parseInt(el.dataset.seq, 10);
                var check = el.querySelector('.chat-read-check');
                if (!check) return;

                if (isDm) {
                    // DM: simple double checkmark
                    if (msgSeq <= maxOtherRead) {
                        check.classList.remove('sent');
                        check.classList.add('read');
                        check.textContent = '✓✓';
                        _setReceiptLabel(check, 'Прочитано');
                    }
                } else {
                    // Channel: count how many read this message
                    var readBy = otherReadSeqs.filter(function (s) { return s >= msgSeq; }).length;
                    if (readBy > 0) {
                        check.classList.remove('sent');
                        check.classList.add('read');
                        check.textContent = '✓✓';
                        _setReceiptLabel(check, 'Прочитано: ' + readBy + '/' + otherReadSeqs.length);
                    }
                }
            });
        } catch (err) {
            console.error('[Chat] Load read receipts error:', err);
        }
    }

    function _updateReadCountBadges() {
        // Refresh read status for visible own messages
        if (_currentChannel) {
            _loadReadReceipts(_currentChannel.id);
        }
    }

    function _onReaction(payload) {
        if (!_currentChannel || String(payload.channelId) !== String(_currentChannel.id)) return;
        var msgEl = _bubbleById(payload.messageId);
        if (!msgEl) return;

        _reactionArrived(payload.messageId, payload.reactions);
        _growMessage(msgEl, function () { _paintReactions(msgEl, payload); });
    }

    function _paintReactions(msgEl, payload) {
        var existingReactions = msgEl.querySelector('.chat-reactions');
        var fakeMsg = { reactions: payload.reactions };
        var newHtml = _renderReactions(fakeMsg);

        if (existingReactions) {
            existingReactions.outerHTML = newHtml;
        } else {
            // Media-only bubbles have no text block: put reactions before the action bar.
            var content = msgEl.querySelector('.chat-bubble-content');
            var actions = msgEl.querySelector('.chat-msg-actions');
            if (content) { _textBlock(content).insertAdjacentHTML('afterend', newHtml); _paintLongToggle(msgEl); }
            else if (actions) actions.insertAdjacentHTML('beforebegin', newHtml);
        }

        msgEl.querySelectorAll('.chat-reaction-chip').forEach(function (chip) {
            chip.addEventListener('click', function () {
                _toggleReaction(payload.messageId, chip.dataset.emoji);
            });
        });
    }

    // chat:edit (a person edited) and chat:message-edited (a bot reworded) update the same bubble.
    function _onEditMessage(payload) {
        if (!payload) return;
        var message = payload.message || null;
        var channelId = payload.channelId != null ? payload.channelId : (message && message.channelId);
        var edited = message || { id: payload.messageId, content: payload.content };
        _noteChannelEdit(channelId, edited);
        // The edit took this person's mention out, so nothing calls them there any more.
        if ((payload.unmentionedUserIds || []).some(function (id) { return String(id) === String(_currentUserId); })) _mentionsSeen([edited.id]);
        if (!_currentChannel || String(channelId) !== String(_currentChannel.id)) return;
        _applyMessageEdit(edited.id, edited.content, edited.editedAt, edited.metadata);
    }

    // The conversation list shows the last message, so only an edit of that one changes the list.
    function _noteChannelEdit(channelId, message) {
        var ch = _findChannel(channelId);
        if (!ch || message.id == null || typeof message.content !== 'string') return;
        var bubble = _bubbleById(message.id);
        var createdAt = message.createdAt || (bubble && bubble.dataset.createdAt);
        if (!createdAt) {
            _scheduleChannelListRefresh();
            return;
        }
        if (new Date(createdAt).getTime() !== new Date(ch.lastMessageAt).getTime()) return;
        ch.lastMessageContent = message.content;
        _scheduleChannelsRender();
    }

    // metadata: only from the server's own copy of the message. An album may have lost a photo.
    function _applyMessageEdit(messageId, content, editedAt, metadata) {
        if (messageId == null || typeof content !== 'string') return;
        if (metadata && metadata.file) _updateHistoryMessage(messageId, { metadata: metadata });
        _updateHistoryMessage(messageId, { content: content, editedAt: editedAt || new Date().toISOString() });
        if (_replyTo && String(_replyTo.id) === String(messageId)) {
            _replyTo.content = content;
            _replyTo.quote = ChatUiHelpers.quotedPart(content, _replyTo.quote);
            var quote = document.getElementById('chatReplyContent');
            if (quote) quote.textContent = _quoteText(_replyTo.quote || content, 100);
            _composerSaveSoon();
        }
        _repaintQuotes(String(messageId), content);
        var msgEl = document.querySelector('.chat-message[data-message-id="' + String(messageId).replace(/"/g, '') + '"]');
        if (!msgEl || msgEl.classList.contains('is-deleted')) return;
        msgEl._rawText = content;
        _growMessage(msgEl, function () {
            _paintAlbum(msgEl, metadata);
            _paintEditedText(msgEl, content);
        });
    }

    function _paintAlbum(msgEl, metadata) {
        var grid = msgEl.querySelector('.chat-album');
        if (!grid || !metadata || !metadata.file) return;
        var photos = ChatAlbum.photosOf(metadata);
        if (Number(grid.dataset.count) === photos.length) return;
        grid.outerHTML = _renderFileAttachment({ id: msgEl.dataset.messageId, contentType: 'image', metadata: metadata });
        msgEl.classList.toggle('media-album', photos.length > 0);
        msgEl.dataset.fileName = _attachmentName(metadata);
    }

    function _canDeleteAlbumPhoto(msgEl) {
        return Boolean(msgEl && _validMessage(msgEl)) && _messageActions(msgEl).indexOf('delete') !== -1;
    }

    // One photo out of an album; the message, its reactions and answers stay.
    async function _deleteAlbumPhoto(photo) {
        var msgEl = photo.closest('.chat-message');
        var messageId = msgEl && msgEl.dataset.messageId;
        var name = photo.dataset.albumPhoto;
        if (!messageId || !name || !await confirmModal('Видалити це фото з альбому?', { type: 'danger', okText: 'Видалити' })) return;
        try {
            var message = await _api('DELETE', '/messages/' + messageId + '/photos/' + encodeURIComponent(name));
            if (!message) throw new Error('Немає відповіді від сервера');
            if (window.ChatLightbox) window.ChatLightbox.close();
            _applyMessageEdit(message.id, message.content, message.editedAt, message.metadata);
            _noteChannelEdit(message.channelId, message);
        } catch (err) {
            console.error('[Chat] Album photo delete error:', err);
            showNotification(err && err.status === 403 && err.message ? err.message : 'Не вдалося видалити фото. Перевірте зв’язок і спробуйте ще раз.', 'error');
        }
    }

    // What the full-screen photo offers besides closing it.
    if (window.ChatLightbox) window.ChatLightbox.setActions(function (photo) {
        var actions = [];
        if (photo.dataset.mediaMessage && _media) {
            actions.push({ label: 'Показати в чаті', run: function () { window.ChatLightbox.close(); _media.jumpFrom(photo); } });
        }
        if (photo.dataset.albumPhoto && _canDeleteAlbumPhoto(photo.closest('#chatMessages .chat-message'))) {
            actions.push({ label: 'Видалити фото', run: function () { _deleteAlbumPhoto(photo); } });
        }
        return actions;
    });

    function _paintEditedText(msgEl, content) {
        var contentEl = msgEl.querySelector('.chat-bubble-content');
        if (contentEl) {
            var isBot = msgEl.classList.contains('bot') || msgEl.classList.contains('guardian');
            contentEl.innerHTML = isBot ? _formatBotContent(content) : _formatContent(content);
            _paintLongMessage(msgEl, content);
        }
        if (!msgEl.querySelector('.chat-bubble-edited')) {
            var timeEl = msgEl.querySelector('.chat-bubble-time');
            if (timeEl) timeEl.insertAdjacentHTML('beforebegin', '<span class="chat-bubble-edited">(ред.)</span>');
        }
    }

    // One event keeps the bubble, the conversation preview and the unread badge in step.
    function _onDeleteMessage(payload) {
        if (!payload || payload.channelId == null) return;
        var isOpen = _currentChannel && String(payload.channelId) === String(_currentChannel.id);
        if (isOpen && payload.messageId != null) _applyMessageDeleted(payload.messageId, new Date().toISOString());
        if (isOpen && payload.threadRootId != null && payload.threadReplyCount != null) {
            _setThreadCount(payload.threadRootId, Number(payload.threadReplyCount));
        }
        var ch = _findChannel(payload.channelId);
        if (!ch) return;
        if (_mentionMarks.list(ch).some(function (item) { return item.id === Number(payload.messageId); })) _mentionsSeen([payload.messageId]);
        if (payload.preview && typeof payload.preview === 'object') _applyChannelPreview(ch, payload.preview);
        else _scheduleChannelListRefresh();
        var othersMessage = payload.userId != null && String(payload.userId) !== String(_currentUserId);
        if (othersMessage && ch.unreadCount > 0 && !_isQuietMessage(payload)) {
            if (payload.seq != null && ch.lastReadSeq != null) {
                if (Number(payload.seq) > Number(ch.lastReadSeq)) ch.unreadCount -= 1;
            } else {
                _scheduleChannelListRefresh();
            }
        }
        _scheduleChannelsRender();
        try { window.dispatchEvent(new CustomEvent('chat:unread-refresh')); } catch (_) { /* ignore */ }
    }

    function _applyChannelPreview(ch, preview) {
        ['lastMessageContent', 'lastMessageContentType', 'lastMessageUsername', 'lastMessageDisplayName', 'lastMessageUserId', 'lastMessageAt']
            .forEach(function (key) {
                if (Object.prototype.hasOwnProperty.call(preview, key)) ch[key] = preview[key];
            });
    }

    var _muteTimerInterval = null;
    var _ownMuteUntil = {}; // channel id -> when this person may write there again (ms)

    /**
     * Check if current user has active mute and show overlay.
     * Called on channel load and on 403 send error.
     */
    async function _checkAndShowMuteOverlay() {
        if (!_currentChannel || !_currentUserId) return;
        try {
            var mutes = await _fetchJson('/api/guardian/mutes/active');
            _ownMuteUntil = {};
            (mutes || []).forEach(function (m) {
                if (String(m.userId) !== _currentUserId) return;
                _ownMuteUntil[m.channelId] = Math.max(_ownMuteUntil[m.channelId] || 0, new Date(m.mutedUntil).getTime());
            });
            if (mutes && mutes.length > 0) {
                var myMute = mutes.find(function (m) {
                    return String(m.userId) === _currentUserId && String(m.channelId) === String(_currentChannel.id);
                });
                if (myMute) {
                    _showMuteCountdown(myMute.mutedUntil, myMute.reason);
                    return;
                }
            }
        } catch (e) {
            console.error('[Chat] Failed to check mutes:', e);
        }
    }

    function _onUserMuted(payload) {
        if (String(payload.userId) === _currentUserId) {
            _ownMuteUntil[payload.channelId] = new Date(payload.mutedUntil).getTime();
            _refreshScheduledList(payload.channelId);
        }
        if (!_currentChannel || payload.channelId !== _currentChannel.id) return;
        // If it's us who got muted, show countdown timer
        if (String(payload.userId) === _currentUserId) {
            _showMuteCountdown(payload.mutedUntil, payload.reason);
        }
    }

    /** The notice and its timer belong to one chat: its end must not unlock the field of another. */
    function _dropMuteOverlay() {
        clearInterval(_muteTimerInterval);
        _muteTimerInterval = null;
        var overlay = document.getElementById('chatMuteOverlay');
        if (overlay) overlay.remove();
    }

    function _showMuteCountdown(mutedUntil, reason) {
        var chatMain = document.querySelector('.chat-main');
        if (!chatMain) return;

        _dropMuteOverlay();

        var endTime = new Date(mutedUntil).getTime();
        var totalDuration = endTime - Date.now();
        if (totalDuration <= 0) return;

        // SVG ring params
        var R = 58, C = 2 * Math.PI * R;

        var overlay = document.createElement('div');
        overlay.className = 'chat-mute-overlay';
        overlay.id = 'chatMuteOverlay';
        overlay.innerHTML =
            '<div class="mute-card">' +
                '<div class="mute-card-glow"></div>' +
                '<div class="mute-ring-wrap">' +
                    '<svg class="mute-ring-svg" viewBox="0 0 132 132">' +
                        '<circle cx="66" cy="66" r="' + R + '" class="mute-ring-bg"/>' +
                        '<circle cx="66" cy="66" r="' + R + '" class="mute-ring-progress" id="muteRingProgress" ' +
                            'stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="0"/>' +
                    '</svg>' +
                    '<div class="mute-ring-center">' +
                        '<span class="mute-ring-time" id="chatMuteTimer">--:--</span>' +
                    '</div>' +
                '</div>' +
                '<div class="mute-card-body">' +
                    '<div class="mute-card-title">Тимчасове блокування</div>' +
                    '<div class="mute-card-reason">' + _esc(reason || 'Адміністратор тимчасово обмежив надсилання повідомлень') + '</div>' +
                '</div>' +
            '</div>';

        chatMain.appendChild(overlay);

        // Disable input
        var input = document.getElementById('chatInput');
        var sendBtn = document.getElementById('chatSendBtn');
        if (input) input.disabled = true;
        if (sendBtn) sendBtn.disabled = true;

        var timerEl = document.getElementById('chatMuteTimer');
        var ringEl = document.getElementById('muteRingProgress');

        function clearMute() {
            clearInterval(_muteTimerInterval);
            _muteTimerInterval = null;
            overlay.classList.add('mute-out');
            setTimeout(function () { overlay.remove(); }, 400);
            if (input) { input.disabled = false; input.placeholder = 'Написати повідомлення...'; }
            if (sendBtn) sendBtn.disabled = false;
        }

        function updateTimer() {
            var remaining = endTime - Date.now();
            if (remaining <= 0) { clearMute(); return; }
            var min = Math.floor(remaining / 60000);
            var sec = Math.floor((remaining % 60000) / 1000);
            if (timerEl) timerEl.textContent = String(min).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
            // Update ring progress
            if (ringEl) {
                var fraction = remaining / totalDuration;
                ringEl.setAttribute('stroke-dashoffset', String(C * (1 - fraction)));
            }
        }

        updateTimer();
        _muteTimerInterval = setInterval(updateTimer, 1000);
    }

    // ==========================================
    // INFINITE SCROLL
    // ==========================================

    /** The row above the oldest message on screen: 'loading', 'failed' or '' to remove it. */
    function _paintOlderState(state) {
        var container = document.getElementById('chatMessages');
        var row = document.getElementById('chatOlderState');
        if (!container || (!row && !state)) return;
        var distFromEnd = container.scrollHeight - container.scrollTop;
        if (row) row.remove();
        if (state) {
            row = document.createElement('div');
            row.id = 'chatOlderState';
            row.className = 'chat-older-state';
            row.setAttribute('role', state === 'failed' ? 'alert' : 'status');
            row.textContent = state === 'failed' ? 'Старіші повідомлення не завантажилися.' : 'Завантажуємо старіші…';
            if (state === 'failed') {
                var retry = document.createElement('button');
                retry.type = 'button';
                retry.textContent = 'Спробувати ще раз';
                retry.addEventListener('click', _loadOlderMessages);
                row.appendChild(retry);
            }
            container.insertBefore(row, container.firstChild);
        }
        // The message being read stays where it was.
        if (_showHeldJump()) return;
        container.scrollTop = container.scrollHeight - distFromEnd;
    }

    async function _loadOlderMessages() {
        if (!_currentChannel || _loadingMore || _oldestSeq <= 1) return;
        _loadingMore = true;
        _paintOlderState('loading');
        var sameChat = _sameChat();
        var askedBefore = _oldestSeq;

        try {
            var messages = await _api('GET', '/channels/' + _currentChannel.id + '/messages?before=' + askedBefore + '&limit=30');
            // Another chat is open, or the top of this one moved meanwhile: this page no longer fits.
            if (!sameChat()) return;
            _paintOlderState('');
            if (_oldestSeq !== askedBefore) return;
            if (!messages || messages.length === 0) {
                _oldestSeq = 0;
                return;
            }

            _oldestSeq = messages[0].seq;
            var container = document.getElementById('chatMessages');
            if (!container) return;
            var prevHeight = container.scrollHeight;
            var prevTop = container.scrollTop;

            var lastDate = null;
            var lastUserId = null;
            var lastCreatedAt = null;
            var frag = document.createDocumentFragment();
            messages.filter(_isFeedMessage).forEach(function (msg) {
                var msgDate = _chatDayKey(msg.createdAt);
                if (msgDate !== lastDate) {
                    lastDate = msgDate;
                    lastUserId = null;
                    frag.appendChild(_createDateDivider(msg.createdAt));
                }
                var grouped = _isGroupedWith(lastUserId, lastCreatedAt, msg);
                lastUserId = String(msg.userId);
                lastCreatedAt = msg.createdAt;
                frag.appendChild(_createMessageEl(msg, grouped));
            });
            // The older page usually ends on the same day the screen starts with:
            // drop the now-duplicate divider that used to head the list.
            var firstExisting = container.firstElementChild;
            container.insertBefore(frag, firstExisting);
            if (firstExisting && firstExisting.classList.contains('chat-date-divider') && firstExisting.dataset.day === lastDate) {
                firstExisting.remove();
            }

            if (!_showHeldJump()) container.scrollTop = prevTop + (container.scrollHeight - prevHeight);
        } catch (err) {
            console.error('[Chat] Load older error:', err);
            if (sameChat()) _paintOlderState('failed');
        } finally {
            if (sameChat()) _loadingMore = false;
        }
    }

    // ==========================================
    // RELIABLE SEND (OUTBOX)
    // ==========================================
    // Every send is written to a per-user outbox (js/chat-outbox.js) before the composer is
    // cleared. It keeps one clientMessageId for its whole life and every retry reuses it,
    // so the server stores it once. The outbox is wiped on sign-out.

    var OUTBOX_STATE_LABELS = {
        queued: 'Очікує зʼєднання',
        sending: 'Надсилаємо',
        checking: 'Перевіряємо доставку',
        failed: 'Не надіслано',
        blocked: 'Не надіслано'
    };
    var OUTBOX_RATE_LIMIT_RETRY_MS = 1200;
    var OUTBOX_RATE_LIMIT_ATTEMPTS = 3;

    // ==========================================
    // RECEIVE: live feed, catch-up, unread, offline history
    // ==========================================
    function _findChannel(channelId) {
        if (channelId == null) return null;
        return (_channels || []).find(function (c) { return String(c.id) === String(channelId); }) || null;
    }

    function _joinChannelFeed(channelId) {
        if (channelId == null || typeof ParkWS === 'undefined' || typeof ParkWS.joinChannel !== 'function') return;
        ParkWS.joinChannel(channelId);
        _joinedChannelIds.set(String(channelId), channelId);
    }

    function _leaveChannelUnlessListed(channelId) {
        if (channelId == null || typeof ParkWS === 'undefined' || typeof ParkWS.leaveChannel !== 'function' || _findChannel(channelId)) return;
        ParkWS.leaveChannel(_joinedChannelIds.has(String(channelId)) ? _joinedChannelIds.get(String(channelId)) : channelId);
        _joinedChannelIds.delete(String(channelId));
    }

    // Every listed conversation stays on the live feed, so its badge and preview follow
    // new and deleted messages; a conversation that left the list leaves the feed.
    function _syncChannelSubscriptions() {
        if (typeof ParkWS === 'undefined' || typeof ParkWS.joinChannel !== 'function' || typeof ParkWS.leaveChannel !== 'function') return;
        var listed = new Set();
        (_channels || []).forEach(function (ch) {
            listed.add(String(ch.id));
            if (!_joinedChannelIds.has(String(ch.id))) _joinChannelFeed(ch.id);
        });
        if (_currentChannel) listed.add(String(_currentChannel.id));
        Array.from(_joinedChannelIds.keys()).forEach(function (key) {
            if (listed.has(key)) return;
            ParkWS.leaveChannel(_joinedChannelIds.get(key));
            _joinedChannelIds.delete(key);
        });
    }

    function _scheduleChannelListRefresh() {
        if (_channelListRefreshTimer) return;
        var epoch = _chatContextEpoch;
        _channelListRefreshTimer = setTimeout(function () {
            _channelListRefreshTimer = 0;
            // A request started before the read event may still carry the old count.
            if (_channelListRefresh) _channelListRefresh.then(function () {
                if (epoch === _chatContextEpoch) _scheduleChannelListRefresh();
            });
            else _refreshChannelList();
        }, 400);
    }

    // Quiet refresh of the conversation list: no loading screen, and on failure
    // the list on screen simply stays as it is.
    function _refreshChannelList() {
        if (_channelListRefresh) return _channelListRefresh;
        var epoch = _chatContextEpoch;
        _channelListRefresh = Promise.resolve()
            .then(function () { return _api('GET', '/channels'); })
            .then(function (fresh) {
                if (!Array.isArray(fresh) || epoch !== _chatContextEpoch) return false;
                var known = new Map();
                (_channels || []).forEach(function (c) { known.set(String(c.id), c); });
                _channels = fresh.map(function (next) {
                    var prev = known.get(String(next.id));
                    if (!prev) return next;
                    Object.keys(next).forEach(function (key) { prev[key] = next[key]; });
                    return prev;
                });
                var open = _currentChannel ? _findChannel(_currentChannel.id) : null;
                if (open && !_pendingReadSeq && _isConversationInView(open.id)) open.unreadCount = 0;
                _syncChannelSubscriptions();
                _renderChannels();
                _scheduleHistorySave();
                return true;
            })
            .catch(function (err) {
                console.warn('[Chat] Channel list refresh failed:', err);
                return false;
            })
            .then(function (result) {
                _channelListRefresh = null;
                return result;
            });
        return _channelListRefresh;
    }

    // Catch-up after a gap (reconnect, back online, tab shown again): the list with its
    // badges and previews, then the open conversation's new, edited and deleted messages.
    function _catchUp(options) {
        var withList = !(options && options.channels === false);
        if (_catchUpRunning) {
            _catchUpAgain = true;
            return _catchUpRunning;
        }
        _lastCatchUpAt = Date.now();
        _catchUpRunning = (async function () {
            do {
                _catchUpAgain = false;
                try {
                    await _catchUpOnce(withList);
                } catch (err) {
                    console.warn('[Chat] Catch-up failed:', err);
                }
                withList = true;
            } while (_catchUpAgain);
        })().then(function () { _catchUpRunning = null; });
        return _catchUpRunning;
    }

    // Without the live connection messages still arrive: ask the server until it is back.
    // Every failed reconnect reports "offline" again, so a running wait is left alone.
    function _pollUntilLive() {
        if (_pollTimer) return;
        var wait = function (ms) {
            var timer = _pollTimer = setTimeout(function () {
                if (_pollTimer !== timer) return;
                if (typeof ParkWS !== 'undefined' && ParkWS.isConnected()) { _stopPolling(); return; }
                wait(OFFLINE_POLL_MS);
                // A hidden tab catches up when it is shown again.
                if (document.visibilityState === 'visible') _catchUp();
            }, ms);
        };
        wait(OFFLINE_GRACE_MS);
    }

    function _stopPolling() {
        clearTimeout(_pollTimer);
        _pollTimer = null;
    }

    async function _catchUpOnce(withList) {
        if (_showingCachedHistory) {
            // The saved copy is on screen: once the server answers, open everything afresh.
            if (!await _refreshChannelList()) return;
            _showOfflineBanner(false);
            // A chat opened meanwhile has its fresh history, or is getting it now.
            if (!_showingCachedHistory) return;
            _showingCachedHistory = false;
            if (_currentChannel && !_openingToken) await _selectChannel(_currentChannel);
            return;
        }
        if (withList) await _refreshChannelList();
        var channel = _currentChannel;
        // A conversation that is still opening catches up by itself right after.
        if (!channel || _openingToken) return;
        var sameChat = _sameChat();
        // Not the newest row on screen: a live message may already stand after the lost ones.
        var afterSeq = _caughtUpSeq;
        var since = _changesCursor;
        var cursor = null;
        for (var page = 0; page < CATCH_UP_MAX_PAGES; page++) {
            var url = '/channels/' + encodeURIComponent(channel.id) + '/changes?afterSeq=' + afterSeq +
                (since ? '&since=' + encodeURIComponent(since) : '');
            var res = await _api('GET', url);
            if (!res || !sameChat()) return;
            if (!cursor) cursor = res.cursor || null;
            (res.changed || []).forEach(_applyChangedMessage);
            var fresh = Array.isArray(res.messages) ? res.messages : [];
            fresh.forEach(function (msg) {
                if (_isFeedMessage(msg)) {
                    // Already shown live; it may have been edited or deleted since.
                    if (_bubbleById(msg.id)) _applyChangedMessage(msg);
                    else _appendMessage(msg);
                } else if (String(_currentThreadId) === String(msg.threadRootId)) _appendThreadMessage(msg);
            });
            (res.threads || []).forEach(function (thread) { _setThreadCount(thread.rootId, Number(thread.count)); });
            if (fresh.length) {
                afterSeq = Math.max(afterSeq, Number(fresh[fresh.length - 1].seq) || 0);
                _caughtUpTo(afterSeq);
                _readUpTo(channel.id, _caughtUpSeq);
            }
            if (!res.hasMore) {
                if (cursor) _changesCursor = cursor;
                // Votes are not among the changed messages.
                if (_polls) await _polls.refreshShown();
                return;
            }
            since = null; // edits and deletions came with the first page
        }
        // Too far behind to page through: open the conversation afresh.
        await _selectChannel(channel);
    }

    function _applyChangedMessage(row) {
        if (!row || row.id == null) return;
        if (row.deletedAt) {
            _applyMessageDeleted(row.id, row.deletedAt);
            return;
        }
        if (row.editedAt && typeof row.content === 'string') {
            if (_currentChannel) _noteChannelEdit(_currentChannel.id, row);
            _applyMessageEdit(row.id, row.content, row.editedAt, row.metadata);
        }
    }

    // ---- reading position: the "new messages" pill and the unread divider ----
    function _isNearBottom(container) {
        if (!container) return true;
        return container.scrollHeight - container.scrollTop - container.clientHeight < NEAR_BOTTOM_PX;
    }

    // While the person reads above, someone else's new message must not move the view.
    function _shouldHoldView(container, msg) {
        return _chatFeatureOn('newMessagesPill') &&
            String(msg.userId) !== String(_currentUserId) &&
            (_heldJump ? container.scrollHeight - container.clientHeight - _heldJumpTop() >= NEAR_BOTTOM_PX : !_isNearBottom(container));
    }

    // On screen, focused and not covered by a full-width thread.
    function _isConversationInView(channelId) {
        return !_openingToken && _isViewingChannel(channelId) &&
            !(_messagesEl && window.getComputedStyle(_messagesEl).visibility === 'hidden');
    }

    // Mark read now when the person is looking at the newest message, otherwise once they get there.
    function _readUpTo(channelId, seq) {
        if (seq == null) return;
        var container = document.getElementById('chatMessages');
        if (_isNearBottom(container) && _isConversationInView(channelId)) {
            _markChannelRead(channelId, Math.max(_pendingReadSeq, Number(seq) || 0));
            _pendingReadSeq = 0;
            return;
        }
        _pendingReadSeq = Math.max(_pendingReadSeq, Number(seq) || 0);
    }

    function _flushPendingRead() {
        if (!_pendingReadSeq || !_currentChannel || !_isConversationInView(_currentChannel.id)) return;
        if (!_isNearBottom(document.getElementById('chatMessages'))) return;
        var seq = _pendingReadSeq;
        _pendingReadSeq = 0;
        var channel = _findChannel(_currentChannel.id);
        if (channel && channel.unreadCount > 0) {
            channel.unreadCount = 0;
            _scheduleChannelsRender();
        }
        _markChannelRead(_currentChannel.id, seq);
    }

    function _noteNewWhileAway() {
        _newWhileAway += 1;
        _renderNewMessagesPill();
    }

    function _resetNewMessagesPill() {
        _newWhileAway = 0;
        _renderNewMessagesPill();
    }

    function _renderNewMessagesPill() {
        if (!_newWhileAway) {
            if (_newMessagesPillEl) _newMessagesPillEl.hidden = true;
            return;
        }
        if (!_newMessagesPillEl) {
            var anchor = document.getElementById('chatScrollBottom') || document.getElementById('chatMessages');
            if (!anchor || !anchor.parentNode) return;
            _newMessagesPillEl = document.createElement('button');
            _newMessagesPillEl.type = 'button';
            _newMessagesPillEl.className = 'chat-new-messages-pill';
            _newMessagesPillEl.addEventListener('click', _jumpToLatest);
            anchor.parentNode.insertBefore(_newMessagesPillEl, anchor);
        }
        var label = _newWhileAway > 99 ? '99+' : String(_newWhileAway);
        _newMessagesPillEl.textContent = '↓ Нові (' + label + ')';
        _newMessagesPillEl.setAttribute('aria-label', 'Нові повідомлення: ' + label + '. Прокрутити донизу');
        _newMessagesPillEl.hidden = false;
    }

    function _jumpToLatest() {
        var container = document.getElementById('chatMessages');
        _releaseJump();
        if (container) container.scrollTop = container.scrollHeight;
        _resetNewMessagesPill();
        _flushPendingRead();
    }

    function _firstUnread(messages, readSeq) {
        return (messages || []).find(function (m) {
            return m && Number(m.seq) > readSeq && !m.deletedAt && !_isQuietMessage(m) && String(m.userId) !== String(_currentUserId);
        });
    }

    // Many automatic messages may stand after the one a person wrote: the page goes back until it is there.
    async function _withFirstUnread(channelId, messages, lastReadSeq, unreadCount) {
        var readSeq = Number(lastReadSeq) || 0;
        for (var pages = 0; pages < 5 && unreadCount && messages && messages.length && !_firstUnread(messages, readSeq)
            && Number(messages[0].seq) > readSeq + 1; pages += 1) {
            var older = await _api('GET', '/channels/' + channelId + '/messages?limit=100&before=' + messages[0].seq);
            if (!older || !older.length) break;
            messages = older.concat(messages);
        }
        return messages;
    }

    // The divider stays where it was put until the conversation is opened again.
    function _placeUnreadDivider(messages, lastReadSeq, unreadCount) {
        var container = document.getElementById('chatMessages');
        if (!container || !unreadCount) return null;
        var readSeq = Number(lastReadSeq) || 0;
        var first = _firstUnread(messages, readSeq);
        if (!first) return null;
        var el = container.querySelector('.chat-message[data-message-id="' + String(first.id).replace(/"/g, '') + '"]');
        if (!el) return null;
        var divider = document.createElement('div');
        divider.className = 'chat-unread-divider';
        divider.setAttribute('role', 'separator');
        var label = document.createElement('span');
        label.className = 'chat-unread-divider-label';
        label.textContent = 'Непрочитані повідомлення';
        divider.appendChild(label);
        el.parentNode.insertBefore(divider, el);
        return divider;
    }

    function _scrollToUnreadDivider(divider) {
        var container = document.getElementById('chatMessages');
        if (!container || !divider || !divider.isConnected) return;
        var top = divider.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12;
        container.scrollTop = Math.max(0, top);
    }

    // ---- offline history (flag offlineHistory); logout deletes it (js/auth.js) ----
    function _historyCache() {
        if (typeof ChatHistoryCache === 'undefined' || !_currentUserId) return null;
        if (!_historyCacheApi) {
            var backend = null;
            try { backend = ChatHistoryCache.indexedDbBackend(); } catch (_) { backend = null; }
            _historyCacheApi = ChatHistoryCache.createHistoryCache({ backend: backend || ChatHistoryCache.memoryBackend() });
            _historyCacheUser = null;
        }
        if (_historyCacheUser !== String(_currentUserId)) {
            _historyCacheUser = String(_currentUserId);
            _historyCacheApi.setUser(_historyCacheUser);
        }
        return _historyCacheApi;
    }

    function _forgetHistoryCache() {
        _historyCacheApi = null;
        _historyCacheUser = null;
        _historyMessages = [];
    }

    function _rememberHistoryMessage(msg) {
        if (!msg || msg.id == null || msg.seq == null || !_currentChannel) return;
        if (String(msg.channelId) !== String(_currentChannel.id)) return;
        if (_historyMessages.some(function (m) { return String(m.id) === String(msg.id); })) return;
        _historyMessages.push(msg);
        var count = _historyMessages.length;
        if (count > 1 && Number(_historyMessages[count - 2].seq) > Number(msg.seq)) {
            _historyMessages.sort(function (a, b) { return Number(a.seq) - Number(b.seq); });
        }
        if (_historyMessages.length > 200) _historyMessages.splice(0, _historyMessages.length - 200);
        _scheduleHistorySave();
    }

    function _updateHistoryMessage(messageId, patch) {
        var found = _historyMessages.find(function (m) { return String(m.id) === String(messageId); });
        if (!found) return;
        Object.keys(patch).forEach(function (key) { found[key] = patch[key]; });
        _scheduleHistorySave();
    }

    function _scheduleHistorySave() {
        if (_historySaveTimer || _showingCachedHistory || !_chatFeatureOn('offlineHistory')) return;
        _historySaveTimer = setTimeout(function () {
            _historySaveTimer = 0;
            _saveHistoryNow();
        }, 1000);
    }

    function _saveHistoryNow() {
        if (_showingCachedHistory || !_chatFeatureOn('offlineHistory')) return Promise.resolve();
        var cache = _historyCache();
        if (!cache) return Promise.resolve();
        var jobs = [];
        try {
            jobs.push(cache.saveChannels(JSON.parse(JSON.stringify(_channels || []))));
            if (_chatUsers && _chatUsers.length) jobs.push(cache.saveUsers(_chatUsers));
            if (_currentChannel && _historyMessages.length) {
                jobs.push(cache.saveMessages(_currentChannel.id, JSON.parse(JSON.stringify(_historyMessages))));
            }
        } catch (err) {
            return Promise.resolve();
        }
        return Promise.all(jobs).catch(function (err) { console.warn('[Chat] History save failed:', err); });
    }

    // No network: show the saved list and conversation instead of an error.
    async function _openCachedChat() {
        var cache = _historyCache();
        if (!cache) return false;
        var saved = null;
        try { saved = await cache.loadChannels(); } catch (_) { saved = null; }
        if (!saved || !saved.channels.length) return false;
        _showingCachedHistory = true;
        _channels = saved.channels;
        try {
            var savedUsers = await cache.loadUsers();
            if (savedUsers && !(_chatUsers && _chatUsers.length)) _chatUsers = savedUsers.users;
        } catch (_) { /* names fall back to channel titles */ }
        _setChatActionError(null);
        _renderChannels();
        var target = _resolveInitialChannelTarget(_channels);
        if (target) await _selectChannel(target);
        _showingCachedHistory = true;
        _showOfflineBanner(true);
        return true;
    }

    async function _openCachedChannel(channel) {
        var cache = _historyCache();
        if (!cache) return false;
        var saved = null;
        var sameChat = _sameChat();
        try { saved = await cache.loadMessages(channel.id); } catch (_) { saved = null; }
        if (!saved || !sameChat()) return false;
        _showingCachedHistory = true;
        _renderMessages(saved.messages);
        _composerBindEditElement();
        _historyMessages = saved.messages.slice();
        _oldestSeq = 0;
        _hideDialogTransientStates();
        _setChatComposerEnabled(true);
        var container = document.getElementById('chatMessages');
        if (container) container.classList.remove('switching', 'active');
        _showOfflineBanner(true);
        return true;
    }

    function _showOfflineBanner(show) {
        var container = document.getElementById('chatMessages');
        var banner = document.getElementById('chatOfflineBanner');
        if (!show) {
            if (banner) banner.remove();
            return;
        }
        if (!container) return;
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'chatOfflineBanner';
            banner.className = 'chat-offline-banner';
            banner.setAttribute('role', 'status');
            banner.textContent = 'Офлайн: показано збережену історію. Нове підтягнеться, щойно з’явиться зв’язок.';
        }
        container.insertBefore(banner, container.firstChild);
    }

    function _chatFeatureOn(name) {
        return !!(_chatFeatures && _chatFeatures.pilot && _chatFeatures.features && _chatFeatures.features[name]);
    }

    async function _loadChatFeatures() {
        var next = { pilot: false, features: {} };
        try {
            var data = await _api('GET', '/features');
            if (data && typeof data === 'object') next = { pilot: !!data.pilot, features: data.features || {} };
        } catch (e) {
            // Without the flag the chat keeps its usual behaviour.
        }
        _chatFeatures = next;
        if (document.body) document.body.classList.toggle('chat-pilot', !!next.pilot);
        return next;
    }

    function _newClientMessageId(prefix) {
        if (typeof ChatOutbox !== 'undefined') return ChatOutbox.newClientMessageId(prefix);
        return (prefix || 'msg') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    function _classifySendFailure(err) {
        if (typeof ChatOutbox !== 'undefined') return ChatOutbox.classifyFailure(err);
        var status = Number(err && err.status || 0);
        if (err && err.code === 'chat_muted') return 'blocked';
        return !status || status >= 500 || status === 408 || status === 429 ? 'retry' : 'rejected';
    }

    // Thread and self-destruct sends are not queued; a second try of the same text reuses its key.
    function _stableSendKey(scope, text) {
        var name = scope + '\u0000' + text;
        if (!_stableSendKeys[name]) _stableSendKeys[name] = _newClientMessageId(scope);
        return _stableSendKeys[name];
    }

    function _forgetStableSendKey(scope, text) {
        delete _stableSendKeys[scope + '\u0000' + text];
    }

    function _initOutbox(userId) {
        if (typeof ChatOutbox === 'undefined') return;
        try { ChatOutbox.dropLegacyQueue(localStorage); } catch (e) { /* storage unavailable */ }
        if (!_outbox) {
            var backend = null;
            try { backend = ChatOutbox.indexedDbBackend(); } catch (e) { backend = null; }
            _outbox = ChatOutbox.createOutbox({ backend: backend || ChatOutbox.memoryBackend(), storage: localStorage });
        }
        _outboxReady = _outbox.setUser(userId).then(function (entries) {
            _showOutboxForChannel();
            return entries;
        }).catch(function (err) {
            console.error('[Chat] Outbox load error:', err);
            return [];
        });
    }

    function _forgetOutboxUser() {
        Object.keys(_outboxTimers).forEach(function (id) { clearTimeout(_outboxTimers[id]); });
        _outboxTimers = {};
        _outboxInflight = {};
        _outboxAfterSend = {};
        _outboxProgress = {};
        _stableSendKeys = {};
        _outboxShim = null;
        _chatFeatures = { pilot: false, features: {} };
        _outboxReady = Promise.resolve([]);
        if (!_outbox) return;
        var box = _outbox;
        box.setUser(null);
        box.clear().catch(function () {});
    }

    // Until chat-outbox.js is loaded and the user is known, entries live in memory.
    function _outboxStore() {
        if (_outbox && _outbox.currentUserId() != null) return _outbox;
        if (!_outboxShim) {
            var items = {};
            _outboxShim = {
                add: function (input) {
                    var entry = Object.assign({ state: 'queued', attempts: 0, createdAt: new Date().toISOString() }, input);
                    items[entry.clientMessageId] = entry;
                    return Promise.resolve(entry);
                },
                get: function (id) { return items[id] || null; },
                update: function (id, patch) {
                    if (!items[id]) return Promise.resolve(null);
                    items[id] = Object.assign({}, items[id], patch);
                    return Promise.resolve(items[id]);
                },
                remove: function (id) { var had = !!items[id]; delete items[id]; return Promise.resolve(had); },
                list: function (channelId) {
                    return Object.keys(items).map(function (id) { return items[id]; }).filter(function (entry) {
                        return channelId == null || String(entry.channelId) === String(channelId);
                    }).sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
                },
                count: function () { return Object.keys(items).length; }
            };
        }
        return _outboxShim;
    }

    function _findOutboxEl(clientMessageId) {
        if (!clientMessageId || typeof document === 'undefined' || !document.querySelector) return null;
        var safe = String(clientMessageId).replace(/[^A-Za-z0-9_.:-]/g, '');
        return document.querySelector('.chat-message.is-outbox[data-client-message-id="' + safe + '"]');
    }

    async function _queueOutboxEntry(input) {
        var entry = await _outboxStore().add(input);
        if (_currentChannel && String(_currentChannel.id) === String(entry.channelId) && !_findOutboxEl(entry.clientMessageId)) {
            _appendOptimisticMessage(entry.preview && entry.preview.content || '', entry.clientMessageId, _outboxPreview(entry));
        }
        _paintOutboxEntry(entry);
        return entry;
    }

    // One message (text, sticker, GIF link) through the outbox.
    async function _sendThroughOutbox(channel, body, prefix, preview) {
        if (!channel) return null;
        var clientMessageId = _newClientMessageId(prefix);
        var entry = await _queueOutboxEntry({
            kind: 'message',
            channelId: channel.id,
            clientMessageId: clientMessageId,
            path: '/channels/' + channel.id + '/messages',
            body: Object.assign({}, body, { clientMessageId: clientMessageId }),
            preview: preview || { content: body.content }
        });
        _sendOutboxEntry(clientMessageId);
        return entry;
    }

    function _showOutboxForChannel() {
        if (!_currentChannel) return;
        try {
            _outboxStore().list(_currentChannel.id).forEach(function (entry) {
                if (!_findOutboxEl(entry.clientMessageId)) {
                    _appendOptimisticMessage(entry.preview && entry.preview.content || '', entry.clientMessageId, Object.assign({}, _outboxPreview(entry), { createdAt: entry.createdAt }));
                }
                _paintOutboxEntry(entry);
            });
        } catch (err) {
            console.error('[Chat] Outbox render error:', err);
        }
    }

    function _setReceiptLabel(check, text) {
        check.title = text;
        check.setAttribute('aria-label', text);
    }

    function _paintOutboxEntry(entry) {
        if (!entry) return;
        var el = _findOutboxEl(entry.clientMessageId);
        if (!el) return;
        var state = entry.state || 'queued';
        el.dataset.sendState = state;
        if (state === 'failed' || state === 'blocked') {
            var oldLabel = el.querySelector('.chat-send-state');
            if (oldLabel) oldLabel.remove();
            _markMessageFailed(el, entry);
            return;
        }
        el.classList.add('is-pending');
        el.classList.remove('is-failed');
        var bar = el.querySelector('.chat-failed-bar');
        if (bar) bar.remove();
        var text = OUTBOX_STATE_LABELS[state] || 'Надсилаємо';
        var progress = _outboxProgress[entry.clientMessageId];
        if (state === 'sending' && progress != null) text += ' ' + progress + '%';
        var check = el.querySelector('.chat-read-check');
        if (check) { check.textContent = '🕓'; _setReceiptLabel(check, text); check.className = 'chat-read-check pending'; }
        var label = el.querySelector('.chat-send-state');
        if (!_chatFeatureOn('reliableSendUi')) {
            if (label) label.remove();
            return;
        }
        if (!label) {
            label = document.createElement('div');
            label.className = 'chat-send-state';
            label.setAttribute('role', 'status');
            (el.querySelector('.chat-bubble') || el).appendChild(label);
        }
        // The first online queue paint precedes sending. A real offline queue
        // still needs its explanation, and uploads have their own progress bar.
        var starting = state === 'queued' && !entry.attempts && navigator.onLine !== false;
        label.classList.toggle('is-compact', state === 'sending' || starting);
        label.textContent = text;
    }

    function _clearOutboxTimer(clientMessageId) {
        if (_outboxTimers[clientMessageId]) {
            clearTimeout(_outboxTimers[clientMessageId]);
            delete _outboxTimers[clientMessageId];
        }
    }

    function _scheduleOutboxRetry(clientMessageId, delay) {
        _clearOutboxTimer(clientMessageId);
        _outboxTimers[clientMessageId] = setTimeout(function () {
            delete _outboxTimers[clientMessageId];
            _sendOutboxEntry(clientMessageId);
        }, delay);
    }

    function _deliverOutboxEntry(entry) {
        if (_isFileEntry(entry)) {
            var progressBar = _showUploadProgress();
            var onProgress = function (pct) {
                if (progressBar) { progressBar.bar.style.width = pct + '%'; progressBar.text.textContent = pct + '%'; }
                _outboxProgress[entry.clientMessageId] = pct;
                var current = _outboxStore().get(entry.clientMessageId);
                if (current) _paintOutboxEntry(current);
            };
            return (entry.kind === 'album' ? _deliverAlbum(entry, onProgress) : _uploadForm(entry).then(function (form) {
                return _xhrUpload(entry.channelId, form, onProgress);
            })).finally(function () {
                _hideUploadProgress(progressBar);
                delete _outboxProgress[entry.clientMessageId];
            });
        }
        return _apiTimed('POST', entry.path, entry.body);
    }

    async function _sendOutboxEntry(clientMessageId) {
        var store = _outboxStore();
        var entry = store.get(clientMessageId);
        if (!entry || _outboxInflight[clientMessageId]) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            // Offline: it waits in the outbox and goes on the next 'online' or socket reconnect.
            entry = await store.update(clientMessageId, { state: 'queued' }) || entry;
            _paintOutboxEntry(entry);
            return;
        }
        _clearOutboxTimer(clientMessageId);
        _outboxInflight[clientMessageId] = true;
        entry = await store.update(clientMessageId, { state: 'sending', attempts: (Number(entry.attempts) || 0) + 1 }) || entry;
        _paintOutboxEntry(entry);
        var sent = null;
        var failure = null;
        try {
            sent = await _deliverOutboxEntry(entry);
            // safeFetch resolves to null on a network failure instead of throwing.
            if (!sent || sent.id == null) failure = new Error('Немає відповіді від сервера');
        } catch (err) {
            failure = err || new Error('Помилка надсилання');
        }
        delete _outboxInflight[clientMessageId];
        if (!failure) {
            _settleOutboxEntry(entry, sent);
            return;
        }
        // The socket echo may have delivered it meanwhile, or the user discarded it.
        if (!store.get(clientMessageId)) return;
        _handleOutboxFailure(store.get(clientMessageId), failure);
    }

    function _networkIsDown() {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
        return typeof ParkWS !== 'undefined' && typeof ParkWS.isConnected === 'function' && !ParkWS.isConnected();
    }

    // Slower with every attempt, for an outage the browser gives no 'online' event for.
    function _outboxResendDelay(entry) {
        var attempts = Math.max(0, Math.min(10, (Number(entry && entry.attempts) || 0) - 2));
        return Math.min(OUTBOX_RESEND_MAX_MS, OUTBOX_RESEND_MIN_MS * Math.pow(2, attempts));
    }

    function _isWaitingToSend(entry) {
        if (_outboxInflight[entry.clientMessageId] || entry.state === 'blocked' || entry.replyUnavailable) return false;
        if (entry.state === 'failed') return entry.resend === true;
        // 'sending' with a timer is the short pause the server asked for.
        return !(entry.state === 'sending' && _outboxTimers[entry.clientMessageId]);
    }

    function _handleOutboxFailure(entry, err) {
        var clientMessageId = entry.clientMessageId;
        var store = _outboxStore();
        var kind = _classifySendFailure(err);
        var message = err && err.message || '';
        console.error('[Chat] Send error:', err);

        var rateLimited = err && (Number(err.status) === 429 || err.code === 'rate_limited');
        if (rateLimited && (Number(entry.attempts) || 0) < OUTBOX_RATE_LIMIT_ATTEMPTS) {
            _scheduleOutboxRetry(clientMessageId, OUTBOX_RATE_LIMIT_RETRY_MS);
            return;
        }

        if (err && err.code === 'reply_unavailable') {
            store.update(clientMessageId, { state: 'failed', replyUnavailable: true, lastError: '' }).then(_paintOutboxEntry);
            _playSoundAlways('error');
            return;
        }

        if (kind === 'rejected' && _restoreOutboxDraft(entry)) {
            // The server will never take it as it is (too long, no access…): give it back to edit.
            _discardOutboxEntry(clientMessageId);
            _playSoundAlways('error');
            if (message && typeof showNotification === 'function') {
                if (_isFileEntry(entry)) _mediaError(entry.channelId, _uploadErrorMessage(err));
                else showNotification(message, 'error');
            }
            return;
        }

        if (kind === 'blocked') {
            store.update(clientMessageId, { state: 'blocked', lastError: message }).then(_paintOutboxEntry);
            _playSoundAlways('error');
            if (_isFileEntry(entry) && (!_currentChannel || String(entry.channelId) !== String(_currentChannel.id))) return;
            if (message) _appendSystemMessage(message);
            _checkAndShowMuteOverlay();
            return;
        }

        if (kind === 'retry' && !(err && err.status) && _networkIsDown()) {
            // Not the message's fault: it keeps the clock and goes when the connection is back.
            store.update(clientMessageId, { state: 'queued', resend: true, lastError: '' }).then(function (next) {
                _paintOutboxEntry(next);
                _scheduleOutboxRetry(clientMessageId, _outboxResendDelay(next));
            });
            return;
        }

        if (kind === 'retry' && _chatFeatureOn('reliableSendUi') && !entry.autoRetried) {
            // One quiet retry with the same key; the server keeps a single copy either way.
            store.update(clientMessageId, { state: 'checking', autoRetried: true, lastError: message }).then(function (next) {
                _paintOutboxEntry(next);
                _scheduleOutboxRetry(clientMessageId, OUTBOX_AUTO_RETRY_MS);
            });
            return;
        }

        // A send the server never answered stays safe to repeat, so it also goes by itself later
        // («Повторити» sends it at once). A refusal waits for the person.
        var resend = kind === 'retry';
        var firstFailure = !(resend && entry.resend);
        store.update(clientMessageId, { state: 'failed', resend: resend, lastError: kind === 'rejected' ? message : '' }).then(function (next) {
            _paintOutboxEntry(next);
            if (resend) _scheduleOutboxRetry(clientMessageId, _outboxResendDelay(next));
        });
        if (firstFailure) _playSoundAlways('error');
        if (kind === 'rejected' && message && typeof showNotification === 'function') {
            if (_isFileEntry(entry)) _mediaError(entry.channelId, _uploadErrorMessage(err));
            else showNotification(message, 'error');
        }
    }

    // Puts a rejected message back into an empty composer of its own channel.
    function _restoreOutboxDraft(entry) {
        if (!_currentChannel || String(_currentChannel.id) !== String(entry.channelId)) {
            // The person has moved to another chat: the text goes back to the draft of its own chat.
            var otherType = entry.body && entry.body.contentType;
            if (_isFileEntry(entry) || (otherType && otherType !== 'text')) return false;
            var otherText = entry.body && entry.body.content || '';
            if (!otherText) return false;
            _returnTextToChannel({ id: entry.channelId }, otherText);
            return true;
        }
        var input = document.getElementById('chatInput');
        if (_isFileEntry(entry)) {
            if (_pendingFile || !_outboxFile(entry) || /^(voice|gif)-/.test(entry.clientMessageId)) return false;
            _composerShowFile(_outboxFile(entry));
            _composerSaveSoon();
            if (input && !input.value && entry.fields && entry.fields.caption) { input.value = entry.fields.caption; _autoGrow(input); }
            return true;
        }
        var contentType = entry.body && entry.body.contentType;
        if (contentType && contentType !== 'text') return false;
        if (!input || input.value) return false;
        input.value = entry.body && entry.body.content || '';
        _autoGrow(input);
        return true;
    }

    function _settleOutboxEntry(entry, sent) {
        var clientMessageId = entry.clientMessageId;
        var store = _outboxStore();
        var stored = store.get(clientMessageId) || entry;
        var wasPending = !!store.get(clientMessageId);
        _clearOutboxTimer(clientMessageId);
        store.remove(clientMessageId);
        ChatAlbum.releaseLocal(clientMessageId);
        var afterSend = _outboxAfterSend[clientMessageId];
        delete _outboxAfterSend[clientMessageId];
        if (!sent || sent.id == null) return;

        var gifPreview = stored.preview && stored.preview.metadata && stored.preview.metadata.gifPreview;
        if (gifPreview) sent.metadata = Object.assign({}, sent.metadata || {}, { gifPreview: gifPreview });

        var pendingEl = _findOutboxEl(clientMessageId);
        if (pendingEl) {
            var existing = document.querySelector('.chat-message[data-message-id="' + String(sent.id).replace(/"/g, '') + '"]');
            if (existing) {
                pendingEl.remove();
            } else {
                var realEl = _createMessageEl(sent, pendingEl.classList.contains('grouped'));
                pendingEl.replaceWith(realEl);
                // Someone's later message may already stand above the waiting bubble.
                var feed = realEl.parentElement;
                var place = sent.seq != null && feed ? _feedPlaceFor(feed, sent.seq) : null;
                if (place && (place.compareDocumentPosition(realEl) & Node.DOCUMENT_POSITION_FOLLOWING) && !place.classList.contains('is-outbox')) {
                    feed.insertBefore(realEl, place);
                    _regroup(realEl);
                    _regroup(place);
                }
                _addLinkPreviews(realEl);
                if (wasPending && _chatFeatureOn('reliableSendUi')) _flashSentState(realEl);
            }
            _noteChannelLastMessage(sent);
        } else if (_currentChannel && String(_currentChannel.id) === String(sent.channelId != null ? sent.channelId : stored.channelId)) {
            _appendMessage(sent);
        } else {
            _noteChannelLastMessage(sent);
        }

        if (!wasPending) return;
        _rememberSentGif(sent);
        _rememberCatalogMedia(sent);
        if (!/^voice-/.test(String(clientMessageId))) _soundSent(clientMessageId);
        if (typeof afterSend === 'function') afterSend(sent);
    }

    function _flashSentState(el) {
        var label = document.createElement('div');
        label.className = 'chat-send-state is-sent';
        label.setAttribute('role', 'status');
        label.textContent = 'Надіслано';
        (el.querySelector('.chat-bubble') || el).appendChild(label);
        setTimeout(function () { label.remove(); }, 2500);
    }

    function _retryOutboxEntry(clientMessageId) {
        var store = _outboxStore();
        if (!store.get(clientMessageId)) return;
        // A manual retry gets no further automatic retry: a second failure shows the bar again.
        store.update(clientMessageId, { state: 'queued', autoRetried: true, lastError: '' }).then(function () {
            _sendOutboxEntry(clientMessageId);
        });
    }

    // The same operation with the same key, only the quote is gone.
    function _resendWithoutQuote(clientMessageId) {
        var store = _outboxStore();
        var entry = store.get(clientMessageId);
        if (!entry) return;
        var patch = {
            state: 'queued', replyUnavailable: false, autoRetried: false, lastError: '',
            preview: Object.assign({}, entry.preview, { replyTo: null, replyContent: '', replyUsername: '' })
        };
        if (_isFileEntry(entry)) {
            patch.fields = Object.assign({}, entry.fields);
            delete patch.fields.replyTo;
            delete patch.fields.replyQuote;
        } else {
            patch.body = Object.assign({}, entry.body, { replyTo: null, replyQuote: undefined });
        }
        store.update(clientMessageId, patch).then(function () {
            var el = _findOutboxEl(clientMessageId);
            var quote = el && el.querySelector('.chat-reply-block');
            if (quote) quote.remove();
            _sendOutboxEntry(clientMessageId);
        });
    }

    function _returnOutboxToDraft(clientMessageId) {
        var entry = _outboxStore().get(clientMessageId);
        if (!entry || !_currentChannel || String(_currentChannel.id) !== String(entry.channelId)) return;
        var isUpload = _isFileEntry(entry);
        if (isUpload && _pendingFile) {
            showNotification('Спершу надішліть або приберіть інший файл у полі', 'warning');
            return;
        }
        if (isUpload) _composerShowFile(_outboxFile(entry));
        _returnTextToChannel(_currentChannel, (isUpload ? entry.fields && entry.fields.caption : entry.body && entry.body.content) || '');
        // Saved before the entry goes, so the text always exists in one of the two places.
        _composerSaveCurrent();
        _discardOutboxEntry(clientMessageId);
        var input = document.getElementById('chatInput');
        if (input) input.focus();
    }

    function _discardOutboxEntry(clientMessageId) {
        _clearOutboxTimer(clientMessageId);
        delete _outboxAfterSend[clientMessageId];
        _outboxStore().remove(clientMessageId);
        ChatAlbum.releaseLocal(clientMessageId);
        var el = _findOutboxEl(clientMessageId);
        if (!el) return;
        var above = el.previousElementSibling;
        var below = el.nextElementSibling;
        el.remove();
        // A day label with nothing left under it goes too.
        if (_isDateDivider(above) && (!below || _isDateDivider(below))) above.remove();
    }

    function _copyOutboxText(entry) {
        var text = _isFileEntry(entry)
            ? (entry.fields && entry.fields.caption) || entry.fileName || ''
            : (entry.body && entry.body.content) || '';
        _copyChatText(text);
    }

    function _copyChatText(text) {
        var done = function () { if (typeof showNotification === 'function') showNotification('Текст скопійовано', 'success'); };
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, function () {
                if (typeof showNotification === 'function') showNotification('Не вдалося скопіювати', 'error');
            });
        }
    }

    // Sends what is still waiting, one at a time and spaced out for the server's rate limit.
    async function _drainOutbox() {
        // The connection came back while an earlier pass was still failing: go through once more.
        if (_outboxDraining) { _outboxDrainAgain = true; return; }
        _outboxDraining = true;
        try {
            await _outboxReady;
            // Not while the chat is still loading or its workspace is unavailable.
            if (_chatActionError) return;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
            var waiting = _outboxStore().list().filter(_isWaitingToSend);
            for (var i = 0; i < waiting.length; i++) {
                if (i > 0) await new Promise(function (resolve) { setTimeout(resolve, OUTBOX_DRAIN_GAP_MS); });
                await _sendOutboxEntry(waiting[i].clientMessageId);
            }
        } catch (err) {
            console.error('[Chat] Outbox drain error:', err);
        } finally {
            _outboxDraining = false;
            if (_outboxDrainAgain) { _outboxDrainAgain = false; _drainOutbox(); }
        }
    }

    window.addEventListener('online', function () { _drainOutbox(); });

    // ==========================================
    // TASK FROM CHAT
    // ==========================================

    async function _sendTaskFromChat(taskText) {
        const self = taskText.match(/^(?:собі|self|me)\s+(.+)/i);
        const mention = taskText.match(/^@([\w.-]+)\s+(.+)/);
        if (!self && !mention) {
            showNotification('Вкажіть виконавця: /task @username опис або /task собі опис', 'error');
            return;
        }
        await openManualTaskComposer({
            title: (self ? self[1] : mention[2]).trim(),
            assignee: mention?.[1],
            mode: self ? 'personal' : 'work',
            category: 'operational',
            sourceType: 'chat_command',
            sourceId: _currentChannel?.id,
            sourceEntityType: 'chat',
            sourceLabel: 'Чат'
        });
    }

    // ==========================================
    // UTILITIES
    // ==========================================

    function _autoGrow(textarea) {
        if (!textarea) return;
        // scrollHeight has no borders, the box is border-box: add them back, or a
        // 1-2px overflow shows a scrollbar thumb inside the one-line input.
        var borders = textarea.offsetHeight - textarea.clientHeight;
        textarea.style.height = 'auto';
        var wanted = textarea.scrollHeight + Math.max(0, borders);
        textarea.style.height = Math.min(wanted, 150) + 'px';
        textarea.style.overflowY = wanted > 150 ? 'auto' : 'hidden';
        if (textarea.id === 'chatInput') {
            _composerRefresh();
            _paintDraft(textarea);
        }
    }

    // ── Forwarded Badge (v33.5) ──────────────────────
    function _renderForwardedBadge(msg) {
        if (!msg.metadata || !msg.metadata.forwarded) return '';
        var fwd = msg.metadata.forwarded;
        return '<div class="chat-forwarded-badge">↪ Переслано' +
            (fwd.fromUsername ? ' від <b>' + _esc(fwd.fromUsername) + '</b>' : '') +
            (fwd.fromChannelName ? ' з <b>' + _esc(fwd.fromChannelName) + '</b>' : '') +
            '</div>';
    }

    // Old booking system rows were stored with a literal "{label}"; hide it at render time.
    function _clean(text) {
        if (typeof ChatUiHelpers !== 'undefined') return ChatUiHelpers.stripPlaceholders(text);
        return text;
    }

    function _esc(str) {
        if (!str) return '';
        var div = document.createElement('div');
        div.appendChild(document.createTextNode(str));
        return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function _safeUrl(url, options) {
        if (!url) return '';
        var raw = String(url).trim();
        if (!raw) return '';
        var allowRelative = !options || options.allowRelative !== false;
        try {
            var parsed = new URL(raw, window.location.origin);
            var protocol = parsed.protocol.toLowerCase();
            if (protocol === 'http:' || protocol === 'https:') return raw;
            if (allowRelative && raw.charAt(0) === '/') return raw;
        } catch (e) {
            if (allowRelative && raw.charAt(0) === '/') return raw;
        }
        return '';
    }

    // Preview limits are UTF-16 offsets. Keep flags, modifiers and joined emoji together.
    function _previewBoundary(text, offset, roundUp, folded) {
        if (offset <= 0) return 0;
        if (!folded && offset >= text.length) return text.length;
        // Iterate in source order. WebKit's containing() can cross an exact boundary before emoji.
        var cursor = 0;
        for (var part of _previewSegments(text)) {
            cursor += folded ? part.segment.toLowerCase().length : part.segment.length;
            if (cursor >= offset) {
                return part.index + (cursor === offset || roundUp ? part.segment.length : 0);
            }
        }
        return text.length;
    }

    function* _previewSegments(text) {
        if (_graphemes) {
            yield* _graphemes.segment(text);
            return;
        }
        var segment = '';
        var index = 0;
        for (var symbol of text) {
            if (segment && !_joinsPreviewCluster(segment, symbol)) {
                yield { segment: segment, index: index };
                index += segment.length;
                segment = '';
            }
            segment += symbol;
        }
        if (segment) yield { segment: segment, index: index };
    }

    // Limited grapheme rules for previews on engines without Intl.Segmenter.
    function _joinsPreviewCluster(left, right) {
        if (left === '\r' && right === '\n') return true;
        if (/\p{Cc}$/u.test(left) || /\p{Cc}/u.test(right)) return false;
        if (/[\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D\u0E33\u0EB3]/u.test(right)) return true;
        // Spacing marks, except those with an independent grapheme break.
        if (/\p{Mc}/u.test(right)) {
            return !/[\u102B\u102C\u1038\u1062-\u1064\u1067-\u106D\u1083\u1087-\u108C\u108F\u109A-\u109C\u1A61\u1A63\u1A64\uAA7B\uAA7D\u{11720}\u{11721}]/u.test(right);
        }
        if (/[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u0D4E\u{110BD}\u{110CD}\u{111C2}\u{111C3}\u{1193F}\u{11941}\u{11A3A}\u{11A84}-\u{11A89}\u{11D46}\u{11F02}]$/u.test(left)) return true;
        // A joining control used in Arabic text does not turn the next emoji into part of that word.
        if (/\p{Extended_Pictographic}/u.test(right)) {
            return /\p{Extended_Pictographic}[\p{Grapheme_Extend}\p{Emoji_Modifier}]*\u200D$/u.test(left);
        }
        if (/\p{Regional_Indicator}/u.test(right)) return /^\p{Regional_Indicator}$/u.test(left);
        // Consonant clusters linked by virama, including a joiner after the linker.
        if (/[\u094D\u09CD\u0ACD\u0B4D\u0C4D\u0D4D\u1039]\u200D?$/u.test(left)) {
            // A linker must be between consonants. Latin letters alongside Indic text stay separate.
            var consonant = /[क-हक़-य़ॸ-ॿক-নপ-রলশ-হড়ঢ়য়ৰৱક-નપ-રલળવ-હૹକ-ନପ-ରଲଳଵ-ହଡ଼ଢ଼ୟୱక-నప-హౘ-ౚക-ഺက-အ]/u;
            return consonant.test(left) && consonant.test(right);
        }
        // Hangul L, V and T, including precomposed syllables.
        var a = _previewHangulType(left.charCodeAt(left.length - 1));
        if (!a) return false;
        var b = _previewHangulType(right.charCodeAt(0));
        if (a === 'L') return b === 'L' || b === 'V' || b === 'LV' || b === 'LVT';
        if (a === 'V' || a === 'LV') return b === 'V' || b === 'T';
        return b === 'T';
    }

    function _previewHangulType(code) {
        if ((code >= 0x1100 && code <= 0x115F) || (code >= 0xA960 && code <= 0xA97C)) return 'L';
        if ((code >= 0x1160 && code <= 0x11A7) || (code >= 0xD7B0 && code <= 0xD7C6)) return 'V';
        if ((code >= 0x11A8 && code <= 0x11FF) || (code >= 0xD7CB && code <= 0xD7FB)) return 'T';
        if (code >= 0xAC00 && code <= 0xD7A3) return (code - 0xAC00) % 28 ? 'LVT' : 'LV';
        return '';
    }

    function _previewPrefix(text, max) {
        return text.length > max ? text.slice(0, _previewBoundary(text, max)) : text;
    }

    function _truncate(str, max) {
        if (!str) return '';
        return str.length > max ? _previewPrefix(str, max) + '...' : str;
    }

    function _debounce(fn, ms) {
        var timer;
        return function () {
            var ctx = this, args = arguments;
            clearTimeout(timer);
            timer = setTimeout(function () { fn.apply(ctx, args); }, ms);
        };
    }

    function _pluralize(n, one, few, many) {
        var abs = Math.abs(n) % 100;
        var last = abs % 10;
        if (abs > 10 && abs < 20) return many;
        if (last > 1 && last < 5) return few;
        if (last === 1) return one;
        return many;
    }

    // Direct fetch for non-chat APIs (mute status).
    async function _fetchJson(url) {
        var resp = await fetch(url, { headers: _headers() });
        if (!resp.ok) return null;
        return resp.json();
    }

    // Swipe-to-reply (mobile)
    (function initSwipeToReply() {
        var container = document.getElementById('chatMessages');
        if (!container) return;

        var startX = 0;
        var currentEl = null;
        var swiping = false;
        var THRESHOLD = 60;

        container.addEventListener('touchstart', function (e) {
            var msgEl = e.target.closest('.chat-message');
            // A finger on the progress line of a voice note moves the sound, not the message.
            if (!msgEl || _isSelecting() || e.target.closest('.chat-voice-seek,.chat-msg-actions,.chat-emoji-picker')) return;
            startX = e.touches[0].clientX;
            currentEl = msgEl;
            swiping = false;
        }, { passive: true });

        container.addEventListener('touchmove', function (e) {
            if (!currentEl) return;
            var dx = e.touches[0].clientX - startX;
            var isOwn = currentEl.classList.contains('own');
            var swipeDir = isOwn ? -dx : dx;

            if (swipeDir > 10) {
                swiping = true;
                currentEl.classList.add('swiping');
                var offset = Math.min(swipeDir, 80);
                currentEl.style.transform = isOwn ? 'translateX(-' + offset + 'px)' : 'translateX(' + offset + 'px)';

                var icon = currentEl.querySelector('.chat-swipe-reply-icon');
                if (icon) {
                    if (swipeDir >= THRESHOLD) {
                        icon.classList.add('ready');
                    } else {
                        icon.classList.remove('ready');
                    }
                }
            }
        }, { passive: true });

        container.addEventListener('touchend', function () {
            if (!currentEl) return;
            if (swiping) {
                var icon = currentEl.querySelector('.chat-swipe-reply-icon');
                if (icon && icon.classList.contains('ready')) {
                    _replyToBubble(currentEl);
                }
                currentEl.classList.remove('swiping');
                currentEl.style.transform = '';
                if (icon) icon.classList.remove('ready');
            }
            currentEl = null;
            swiping = false;
        }, { passive: true });
    })();

    // Achievement events from the server: plain notification, no confetti.
    document.addEventListener('parkws', function (e) {
        if (e.detail && e.detail.eventType === 'achievement:unlocked') {
            var p = e.detail.payload || {};
            var text = (p.title || 'Нове досягнення') + (p.description ? ': ' + p.description : '');
            if (typeof showNotification === 'function') showNotification(text, 'success');
        }
    });

    // ==========================================
    // LINK PREVIEW (CLIENT-SIDE)
    // ==========================================
    // Simple domain extraction for link previews
    function _addLinkPreviews(el) {
        var links = el.querySelectorAll('.chat-bubble-content a[href]');
        links.forEach(function (link) {
            var url = link.href;
            if (!url || link.closest('.chat-link-preview')) return;
            try {
                var domain = new URL(url).hostname.replace('www.', '');
                var preview = document.createElement('a');
                preview.className = 'chat-link-preview';
                preview.href = url;
                preview.target = '_blank';
                preview.rel = 'noopener';
                preview.innerHTML =
                    '<div class="chat-link-preview-body">' +
                        '<div class="chat-link-preview-title">' + _esc(_previewPrefix(url.split('/').slice(3).join('/'), 50) || domain) + '</div>' +
                        '<div class="chat-link-preview-domain">' + _esc(domain) + '</div>' +
                    '</div>';
                var bubble = link.closest('.chat-bubble-content');
                if (bubble) _textBlock(bubble).after(preview);
            } catch (e) { /* ignore invalid URLs */ }
        });
    }

    // AI summary: the menu item is shown only with the chat.summary.generate right.
    var _summaryRunning = false;

    function _canGenerateSummary() {
        return typeof canAccess === 'function' && canAccess('chat.summary.generate') === true;
    }

    async function _generateChatSummary() {
        if (!_currentChannel || _summaryRunning || !_canGenerateSummary()) return;
        var channelId = _currentChannel.id;
        // The answer takes a while: never print it into another chat opened meanwhile.
        function report(text) {
            if (_currentChannel && _currentChannel.id === channelId) _appendSystemMessage(text);
        }
        _summaryRunning = true;
        report('Готую резюме розмови за 24 години…');
        try {
            var token = localStorage.getItem('pzp_token');
            var r = await fetch('/api/summary/channel/' + channelId + '?hours=24', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }
            });
            if (r.status === 403) {
                report('Немає доступу до резюме цього чату.');
                return;
            }
            if (!r.ok) throw new Error('HTTP ' + r.status);
            var resp = await r.json();
            if (resp.summary) {
                var countText = resp.messagesCount ? ' (' + resp.messagesCount + ' ' + _pluralize(resp.messagesCount, 'повідомлення', 'повідомлення', 'повідомлень') + ')' : '';
                report('Резюме розмови' + countText + ':\n\n' + resp.summary);
                if (resp.needsDecision) report('Є питання, які потребують рішення керівника.');
            } else {
                report('Не вдалося підготувати резюме.');
            }
        } catch (err) {
            report('Не вдалося підготувати резюме. Спробуйте пізніше.');
        } finally {
            _summaryRunning = false;
        }
    }

    // ==========================================
    // ONLINE STATUS TRACKING
    // ==========================================
    var _onlineUsers = {};

    // Format last seen time as human-readable string
    function _formatLastSeen(dateStr) {
        if (!dateStr) return '';
        var now = new Date();
        var seen = new Date(dateStr);
        var diffMs = now - seen;
        var diffMin = Math.floor(diffMs / 60000);
        var diffHours = Math.floor(diffMs / 3600000);
        var diffDays = Math.floor(diffMs / 86400000);

        if (diffMin < 1) return 'був щойно';
        if (diffMin < 60) return 'був ' + diffMin + ' ' + _pluralize(diffMin, 'хвилину', 'хвилини', 'хвилин') + ' тому';
        if (diffHours < 24) return 'був ' + diffHours + ' ' + _pluralize(diffHours, 'годину', 'години', 'годин') + ' тому';
        if (diffDays < 7) return 'був ' + diffDays + ' ' + _pluralize(diffDays, 'день', 'дні', 'днів') + ' тому';
        return 'був ' + seen.toLocaleDateString('uk-UA', { day: 'numeric', month: 'short' });
    }

    // Fetch online users on init
    (async function () {
        try {
            var resp = await _api('GET', '/online');
            if (resp && resp.onlineUserIds) {
                resp.onlineUserIds.forEach(function (id) { _onlineUsers[String(id)] = true; });
                _updateOnlineDots();
            }
        } catch (e) { /* ignore */ }
    })();

    // On shift or not, by the staff schedule. People without a staff card have no mark.
    var SHIFT_REFRESH_MS = 5 * 60 * 1000;
    var _shiftByUser = {};
    var _shiftLoadedAt = 0;
    var _shiftFailed = false; // the last check did not work: nobody knows who is on shift

    function _shiftText(userId) {
        var onShift = _shiftByUser[String(userId)];
        return typeof onShift === 'boolean' ? (onShift ? 'на зміні' : 'не на зміні') : '';
    }

    // The shift goes first: a phone cuts the end of this line.
    function _withHeaderShift(text) {
        var shift = _currentChannel && _currentChannel.isDm ? _shiftText(_currentChannel.dmOtherUserId) : '';
        return [shift, text].filter(Boolean).join(' · ');
    }

    function _renderShiftMarks() {
        document.querySelectorAll('[data-shift-user]').forEach(function (mark) {
            var text = _shiftText(mark.dataset.shiftUser);
            mark.textContent = text;
            mark.hidden = !text;
            mark.classList.toggle('on-shift', _shiftByUser[mark.dataset.shiftUser] === true);
        });
        if (_currentChannel && _currentChannel.isDm) _paintHeaderDesc();
    }

    async function _refreshShifts() {
        if (document.visibilityState === 'hidden' || Date.now() - _shiftLoadedAt < SHIFT_REFRESH_MS) return;
        _shiftLoadedAt = Date.now();
        try {
            var resp = await _api('GET', '/on-shift');
            _shiftByUser = (resp && resp.onShift) || {};
            _shiftFailed = Boolean(resp && resp.unavailable);
        } catch (e) {
            _shiftByUser = {}; // an old mark could already be wrong
            _shiftFailed = true;
        }
        if (_shiftFailed) _shiftLoadedAt = 0;
        _renderShiftMarks();
        _composerRefresh();
    }
    document.addEventListener('visibilitychange', _refreshShifts);

    var _shiftTimer = null;
    /** "Retry" after a failed start runs _init again, so the timer is set only once. */
    function _startShiftRefresh() {
        _refreshShifts();
        if (!_shiftTimer) _shiftTimer = setInterval(_refreshShifts, 60 * 1000);
    }

    function _updateOnlineDots() {
        document.querySelectorAll('.chat-online-dot').forEach(function (dot) {
            var userId = dot.dataset.userId;
            dot.classList.toggle('online', !!_onlineUsers[userId]);
        });
    }

    // Listen for presence events
    document.addEventListener('parkws', function (e) {
        if (e.detail && e.detail.eventType === 'user:online') {
            _onlineUsers[e.detail.payload.userId] = true;
            _updateOnlineDots();
            if (_currentChannel && _currentChannel.isDm) _setHeaderDescText(_dmPresenceText(_currentChannel));
        }
        if (e.detail && e.detail.eventType === 'user:offline') {
            delete _onlineUsers[e.detail.payload.userId];
            _updateOnlineDots();
            if (_currentChannel && _currentChannel.isDm) _renderChatHeader(_currentChannel);
        }
    });

    // Mark current user as online
    if (_currentUserId) _onlineUsers[_currentUserId] = true;

    // ==========================================
    // PWA PUSH NOTIFICATIONS
    // ==========================================
    // Subscribing lives in js/push-client.js and starts only from a user action
    // (the "Увімкнути" banner). Here we only open the conversation a tapped push
    // points to, and only when it is in this user's own channel list.
    function _pushReceipt(type, delivery, initial) {
        if (!_pushReceiver) return;
        try {
            navigator.serviceWorker.controller?.postMessage({
                type: 'crm:chat-push-' + type, receiver: _pushReceiver.id, initial: initial === true,
                consumed: _lastPushOrder, order: delivery?.order, channelId: delivery?.channelId
            });
        } catch (_) { /* The worker may have been replaced. */ }
    }

    function _pushGeneration() {
        // Only observe the existing revision. Never create or change an auth session.
        try { return localStorage.getItem('pzp_auth_session_generation') || ''; }
        catch (_) { return ''; }
    }

    function _savePushReceiver() {
        var current = _pushReceiver;
        try {
            sessionStorage.setItem(current.key, JSON.stringify({ id: current.id, consumed: _lastPushOrder }));
        } catch (_) {
            // Do not leave a reusable previous id if storage ran out of space.
            try { sessionStorage.removeItem(current.key); } catch (_) {}
        }
    }

    async function _registerPushReceiver(user) {
        if (!navigator.serviceWorker?.controller || !_currentUserId) return;
        // Only an opaque scope fingerprint, random receiver and consumed sequence
        // survive a reload. No user, session revision or target is written here.
        try {
            var generation = _pushGeneration();
            var scope = JSON.stringify([_currentUserId, user.companyId || user.company_id || null,
                _chatBoundScope, generation]);
            var bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
            if (!_chatScopeReady || _chatBoundScope !== _chatScopeKey() || generation !== _pushGeneration()) return;
            var key = 'crm:chat-push-window:' + Array.from(new Uint8Array(bytes),
                function (b) { return b.toString(16).padStart(2, '0'); }).join('');
            var reload = generation && performance.getEntriesByType('navigation')[0]?.type === 'reload';
            var prior = reload && JSON.parse(sessionStorage.getItem(key) || 'null');
            var resume = prior && /^[0-9a-f-]{36}$/.test(prior.id) && Number.isSafeInteger(prior.consumed) && prior.consumed >= 0;
            _lastPushOrder = resume ? prior.consumed : 0;
            _pushReceiver = { key: key, id: resume ? prior.id : crypto.randomUUID(), generation: generation };
            _savePushReceiver();
            _pushReceipt('ready', null, true);
        } catch (_) { /* Storage disabled: keep ordinary in-page delivery. */ }
    }

    function _supersedePush() {
        // Commit the new identity synchronously, before navigating or doing I/O.
        // This also fences a message not yet received, so no order is known.
        _pendingPushLookup = null;
        if (!_pushReceiver) return;
        var previous = _pushDelivery;
        _pushDelivery = null;
        if (previous) _pushReceipt('cancel', previous);
        _pushReceiver.rotatedAt = performance.timeOrigin + performance.now();
        _pushReceiver.id = crypto.randomUUID();
        _lastPushOrder = 0;
        _savePushReceiver();
        _pushReceipt('ready');
    }

    // A worker can stop before this document's ready message is persisted.
    // Only prove a manual rotation completed before the querying worker started.
    // No channel, user or session data crosses the private return port.
    if (typeof navigator !== 'undefined') navigator.serviceWorker?.addEventListener?.('message', function (event) {
        if (event.data?.type !== 'crm:verify-chat-window' || !event.ports?.[0] ||
            !event.source || event.source !== navigator.serviceWorker.controller) return;
        var port = event.ports[0];
        var current = _pushReceiver;
        var eligible = current && _chatScopeReady && !_chatContextEpoch && _chatBoundScope === _chatScopeKey() &&
            current.generation === _pushGeneration() && Number.isFinite(current.rotatedAt) &&
            Number.isFinite(event.data.started) && current.rotatedAt + 1 < event.data.started;
        port.postMessage(eligible ? { receiver: current.id, consumed: _lastPushOrder } : null);
        port.close();
    });

    function _endPush(type) {
        if (!_pushDelivery) return;
        if (_pushReceiver) _savePushReceiver();
        _pushReceipt(type, _pushDelivery);
        _pushDelivery = null;
    }

    function _forgetPushReceiver() {
        _endPush('cancel');
        if (!_pushReceiver) return;
        _pushReceipt('leave');
        try { sessionStorage.removeItem(_pushReceiver.key); } catch (_) {}
        _pushReceiver = null;
    }

    window.addEventListener('crm:push-open-chat', function (e) {
        if (_chatContextEpoch || (_pushReceiver && _pushReceiver.generation !== _pushGeneration())) {
            e.preventDefault();
            return;
        }
        var incoming = e.detail?.delivery;
        if (incoming !== undefined) {
            e.preventDefault();
            if (!incoming || !_chatScopeReady || _chatBoundScope !== _chatScopeKey() ||
                !_pushReceiver || incoming.receiver !== _pushReceiver.id ||
                !Number.isSafeInteger(incoming.order) || incoming.order <= _lastPushOrder ||
                !Number.isSafeInteger(incoming.expires) || incoming.expires <= Date.now() ||
                incoming.expires > Date.now() + 15000 || !Number.isSafeInteger(e.detail.channelId) ||
                e.detail.channelId <= 0) return;
            _lastPushOrder = incoming.order;
            _pushDelivery = { order: incoming.order, expires: incoming.expires, channelId: e.detail.channelId };
            if (_channels?.length) _openPushedChannel(e.detail.channelId, _pushDelivery);
            return;
        }
        // A legacy worker uses the initial URL while this list loads.
        if (!_channels || !_channels.length) return;
        e.preventDefault();
        var channelId = e.detail && e.detail.channelId;
        if (channelId) _openPushedChannel(channelId);
    });

    async function _openPushedChannel(channelId, delivery) {
        var channel = _findChannelById(_channels, channelId);
        if (!channel) {
            // A later tap or a manual selection supersedes this lookup and its list snapshot.
            var lookup = {};
            _pendingPushLookup = lookup;
            try {
                var fresh = await _api('GET', '/channels');
                if (_pendingPushLookup !== lookup) return;
                if (Array.isArray(fresh)) {
                    _channels = fresh;
                    _renderChannels();
                    _syncChannelSubscriptions();
                }
            } catch (err) {
                if (_pendingPushLookup !== lookup) return;
                console.warn('[Chat] Channel list refresh after a push tap failed:', err);
            }
            _pendingPushLookup = null;
            channel = _findChannelById(_channels, channelId);
        }
        if (delivery && delivery !== _pushDelivery) return;
        if (delivery && (delivery.expires <= Date.now() || _pushReceiver?.generation !== _pushGeneration())) {
            _endPush('cancel');
            return;
        }
        if (channel) return _selectChannel(channel, delivery);
        if (delivery) _endPush('cancel');
        if (typeof showNotification === 'function') showNotification('Цей діалог недоступний', 'error');
    }

    if (_messagesEl) {
        // WebKit can replay a mouse move at the last tap when content scrolls
        // under it. Keep this point across chat switches, including taps on menus.
        var lastChatTap = null;
        // WebKit can redirect the click from a short reply to the nearby
        // quote button. Keep the actual touch target for this click only.
        var touchedTextId = null;
        var tapTimer = null;
        document.addEventListener('pointerdown', function () { clearTimeout(tapTimer); }, true);
        window.addEventListener('chat:channel-selected', function () { clearTimeout(tapTimer); });
        if (window.ChatDoubleTap) window.ChatDoubleTap.watch(_messagesEl, function (target) {
            var message = target.closest('.chat-bubble') && target.closest('.chat-message');
            return message && _validMessage(message) && message.querySelector('.chat-msg-actions [data-action="react"]') ? message : null;
        }, function (message) {
            clearTimeout(tapTimer);
            _dismissMessage();
            if (navigator.vibrate) { try { navigator.vibrate(10); } catch (_) {} }
            _toggleReaction(message.dataset.messageId, '👍');
        });
        _messagesEl.addEventListener('touchstart', function (e) {
            var text = e.target.closest && e.target.closest('.chat-bubble-content');
            var message = text && text.closest('.chat-message');
            touchedTextId = message ? message.dataset.messageId : null;
        }, { passive: true });
        document.addEventListener('pointerup', function (e) {
            if (e.pointerType === 'touch') lastChatTap = { x: e.clientX, y: e.clientY };
        }, true);
        document.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'mouse') {
                lastChatTap = null;
                touchedTextId = null;
            }
        }, true);
        _messagesEl.addEventListener('pointermove', function (e) {
            if (e.pointerType === 'mouse' && lastChatTap) {
                // Touch coordinates can be fractional while mouse events round to CSS pixels.
                if (!e.buttons && Math.abs(e.clientX - lastChatTap.x) < 1 &&
                    Math.abs(e.clientY - lastChatTap.y) < 1) return;
                lastChatTap = null;
            }
            if (e.pointerType === 'mouse' && !e.buttons && !e.target.closest('.chat-reaction-chip')) {
                _showQuickActions(e.target.closest('.chat-message'), true);
            }
        });
        _messagesEl.addEventListener('pointerout', function (e) {
            var current = _messageSurface;
            if (current && current.hover && !current.el.contains(e.relatedTarget) &&
                !current.node.contains(document.activeElement)) _dismissMessage();
        });
        _messagesEl.addEventListener('focusin', function (e) {
            if (e.target.matches('.chat-message:focus-visible')) _showQuickActions(e.target, false);
        });
        // The browser may give the tap on a text to the reaction below it: that is still a tap on the text.
        _messagesEl.addEventListener('click', function (e) {
            var chip = e.detail && touchedTextId && e.target.closest('.chat-reaction-chip');
            if (!chip || chip.closest('.chat-message').dataset.messageId !== touchedTextId) return;
            e.stopPropagation();
            _tapMessage(chip.closest('.chat-message'), true);
            touchedTextId = null;
        }, true);
        function _tapMessage(message, touch) {
            clearTimeout(tapTimer);
            // The second tap of a like may follow: the buttons wait, or they would blink under the finger.
            if (touch) tapTimer = setTimeout(function () { _showQuickActions(message, false); }, 250);
            else _showQuickActions(message, false);
        }
        _messagesEl.addEventListener('click', function (e) {
            var quote = e.target.closest('button.chat-reply-block');
            var textId = touchedTextId;
            touchedTextId = null;
            if (quote) {
                var message = quote.closest('.chat-message');
                if (e.detail && textId && message && message.dataset.messageId === textId) {
                    _showQuickActions(message, false);
                    return;
                }
                _dismissMessage();
                var sameChat = _sameChat();
                _jumpToMessage(Number(quote.dataset.replyTo), 0).then(function (found) {
                    if (!found && sameChat()) showNotification('Не вдалося знайти повідомлення', 'warning');
                });
                return;
            }
            if (e.target.closest('.chat-msg-actions')) {
                if (_messageSurface && _messageSurface.node.classList.contains('chat-msg-actions')) _closeMessageSurface(true);
                return;
            }
            if (!e.target.closest('button,a,input,textarea,video,audio,.chat-avatar,.chat-bubble-username,.chat-voice-player,.chat-emoji-picker')) {
                _tapMessage(e.target.closest('.chat-message'), Boolean(textId) || e.pointerType === 'touch');
            }
        });
        _messagesEl.addEventListener('keydown', function (e) {
            if (!e.target.matches('.chat-message') || !_validMessage(e.target)) return;
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                e.preventDefault();
                var rect = e.target.getBoundingClientRect();
                _openMessageContextMenu(e.target, { clientX: rect.left, clientY: rect.bottom });
            } else if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                _showQuickActions(e.target, false);
                var first = e.target.querySelector('.chat-msg-actions button');
                if (first) first.focus({ preventScroll: true });
            }
        });
    }


    // Reaching the bottom reads what the "new messages" pill counted.
    if (_messagesEl) {
        _messagesEl.addEventListener('scroll', function () {
            if (!_isNearBottom(_messagesEl)) return;
            if (_newWhileAway) _resetNewMessagesPill();
            _flushPendingRead();
        }, { passive: true });
    }

    // ==========================================
    // v22.1: DRAG OVERLAY WITH TEXT HINT
    // ==========================================
    var _dragOverlay = null;
    if (_chatMain) {
        // Override existing drag handlers with improved version
        _chatMain.addEventListener('dragenter', function (e) {
            e.preventDefault();
            if (!_dragOverlay) {
                _dragOverlay = document.createElement('div');
                _dragOverlay.className = 'chat-drag-overlay';
                _dragOverlay.innerHTML = '<span class="chat-drag-overlay-text">Перетягніть файл сюди</span>';
                _chatMain.appendChild(_dragOverlay);
            }
        });
        _chatMain.addEventListener('dragleave', function (e) {
            if (e.relatedTarget && _chatMain.contains(e.relatedTarget)) return;
            if (_dragOverlay) { _dragOverlay.remove(); _dragOverlay = null; }
        });
        _chatMain.addEventListener('drop', function () {
            if (_dragOverlay) { _dragOverlay.remove(); _dragOverlay = null; }
        });
    }

    // ==========================================
    // v22.1: REACTION DETAIL POPUP
    // ==========================================
    var _reactionDetailTimeout = null;
    var _activeReactionDetail = null;
    document.addEventListener('mouseenter', function (e) {
        // Capture-phase mouseenter also fires for document/text targets without closest().
        var chip = e.target && typeof e.target.closest === 'function' ? e.target.closest('.chat-reaction-chip') : null;
        if (!chip) return;
        clearTimeout(_reactionDetailTimeout);
        _reactionDetailTimeout = setTimeout(function () {
            if (!chip.isConnected || (_messageSurface && !_messageSurface.hover)) return;
            if (_messageSurface) _dismissMessage();
            var existing = document.querySelector('.chat-reaction-detail');
            if (existing) existing.remove();
            var emoji = chip.dataset.emoji;
            var names = chip.getAttribute('title');
            if (!names) return;
            var popup = document.createElement('div');
            popup.className = 'chat-reaction-detail';
            var namesList = names.split(', ');
            popup.innerHTML = '<div class="chat-reaction-detail-emoji">' + _emojiHtml(emoji) + '</div>' +
                namesList.map(function (n) { return '<div class="chat-reaction-detail-user">' + _esc(n) + '</div>'; }).join('');
            chip.style.position = 'relative';
            _activeReactionDetail = popup;
            chip.appendChild(popup);
            _keepPopupInView(popup, { flip: chip, shrink: true });
        }, 400);
    }, true);
    document.addEventListener('mouseleave', function (e) {
        var chip = e.target && typeof e.target.closest === 'function' ? e.target.closest('.chat-reaction-chip') : null;
        if (!chip) return;
        clearTimeout(_reactionDetailTimeout);
        _reactionDetailTimeout = null;
        var popup = chip.querySelector('.chat-reaction-detail');
        if (popup) popup.remove();
        if (_activeReactionDetail === popup) _activeReactionDetail = null;
    }, true);

    // ==========================================
    // v22.1: ARIA + KEYBOARD NAVIGATION
    // ==========================================
    // Add roles to channel list
    var channelsList = document.getElementById('chatChannelsList');
    if (channelsList) {
        channelsList.setAttribute('role', 'group');
        channelsList.setAttribute('aria-label', 'Розмови');
        // The pin is a separate native button. Arrows skip rows hidden by search.
        channelsList.addEventListener('keydown', function (e) {
            if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            var focused = document.activeElement;
            if (!focused || !focused.classList.contains('chat-channel-info')) return;
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter' && e.key !== ' ') return;
            var items = Array.from(channelsList.querySelectorAll('.chat-channel-info')).filter(function (item) {
                return item.getClientRects().length;
            });
            var idx = items.indexOf(focused);
            if (e.key === 'ArrowDown' && idx < items.length - 1) {
                e.preventDefault();
                items[idx + 1].focus();
            } else if (e.key === 'ArrowUp' && idx > 0) {
                e.preventDefault();
                items[idx - 1].focus();
            } else if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                focused.click();
                if (_isPhoneLayout()) _focusOpener(_toggleBtn);
            }
        });
    }

    var SIDE_PANELS = ['search', 'thread', 'panel', 'chat-list']; // everything else covers the chat
    // Alt+Up and Alt+Down open the neighbour in the list as it is shown, and typing goes on there.
    document.addEventListener('keydown', function (e) {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        var input = document.getElementById('chatInput');
        if (e.target !== input && e.target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return;
        if (!channelsList || !_currentChannel || _chatLayers.openNames().some(function (name) { return SIDE_PANELS.indexOf(name) === -1; })) return;
        var rows = Array.from(channelsList.querySelectorAll('.chat-channel-item')).filter(function (row) { return row.getClientRects().length; });
        var at = rows.findIndex(function (row) { return row.dataset.channelId === String(_currentChannel.id); });
        var next = rows[at + (e.key === 'ArrowUp' ? -1 : 1)];
        if (at === -1) return;
        e.preventDefault(); // also at the end of the list: the text cursor must not jump instead
        if (!next) return;
        next.scrollIntoView({ block: 'nearest' });
        next.click();
        if (input) input.focus();
    });

    // Escape and Back close the panel opened last and give the focus back to what opened it.
    // The unfinished message is never touched here.
    function _removableLayer(name, selector, focusBack) {
        return {
            name: name,
            isOpen: function () { return Boolean(document.querySelector(selector)); },
            close: function () {
                document.querySelectorAll(selector).forEach(function (el) { el.remove(); });
                focusBack();
            }
        };
    }

    function _overlayLayer(id, focusBack) {
        return {
            name: id,
            isOpen: function () { return _isElementVisible(document.getElementById(id)); },
            close: function () {
                _setElementDisplay(document.getElementById(id), false);
                focusBack();
            }
        };
    }

    function _focusContextMessage() {
        var el = _contextMsg && _contextMsg.el;
        if (!el || !el.isConnected) return;
        if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
        el.focus({ preventScroll: true });
    }

    function _toOpener(id) {
        return function () { _focusOpener(document.getElementById(id)); };
    }

    function _createChatLayers() {
        var mentionPopup = document.getElementById('chatMentionPopup');
        var moreMenu = document.getElementById('chatMoreMenu');
        return window.ChatLayers.create({
            window: window.ChatSideFrame ? window.ChatSideFrame.layersWindow() : window,
            layers: [
                { name: 'search', isOpen: _searchIsOpen, close: function () { _closeSearchBar(true); } },
                { name: 'selection', isOpen: _isSelecting, close: function () { _selection.stop(); } },
                {
                    name: 'thread',
                    isOpen: function () { return _isElementVisible(document.getElementById('chatThreadPanel')); },
                    close: _returnFromThread
                },
                {
                    name: 'panel',
                    isOpen: function () { return Boolean(document.querySelector('#chatInfoPanel.open')); },
                    close: _closeChatPanelsFromUser
                },
                {
                    name: 'chat-list',
                    isOpen: function () { return Boolean(_sidebar && _sidebar.classList.contains('open')); },
                    close: _closeConversationList
                },
                {
                    name: 'mentions',
                    isOpen: function () { return Boolean(mentionPopup && mentionPopup.classList.contains('visible')); },
                    close: _closeMentionPopup
                },
                {
                    name: 'templates',
                    isOpen: function () { return _isElementVisible(_slashPopup); },
                    close: _closeSlashPopup
                },
                {
                    name: 'composer-picker',
                    isOpen: function () {
                        return _plusMenuIsOpen() || _emojiPanelOpen || _stickerPanelOpen || _gifPanelOpen ||
                            Boolean(_mediaPicker && _mediaPicker.isOpen());
                    },
                    close: function () {
                        if (_closePlusMenu(true)) return;
                        var opener = _emojiPanelOpen && _emojiToggle.getClientRects().length ? _emojiToggle : _plusBtn;
                        _closeComposerPickers();
                        _focusOpener(opener);
                    }
                },
                {
                    // Both schedule pop-ups; closing goes through their owner, which drops its listeners.
                    name: 'schedule',
                    isOpen: function () { return Boolean(document.querySelector('.chat-schedule-popup, .chat-scheduled-popup')); },
                    close: function () { _closeSchedulePopup(true); }
                },
                {
                    name: 'wallpaper',
                    isOpen: function () { return Boolean(_wallpaperPopup); },
                    close: function () {
                        _closeWallpaperPicker();
                        _focusOpener(_wallpaperBtn);
                    }
                },
                {
                    name: 'status',
                    isOpen: function () { return _isElementVisible(_statusPicker); },
                    close: function () { _closeStatusPicker(true); }
                },
                {
                    name: 'more',
                    isOpen: function () { return Boolean(moreMenu && !moreMenu.hidden); },
                    close: function () { _closeChatMoreMenu(true); }
                },
                {
                    name: 'message-actions',
                    isOpen: function () { return Boolean(_messageSurface && !_messageSurface.hover); },
                    close: function () { _closeMessageSurface(true); }
                },
                _removableLayer('reminder', '#chatRemindPicker', _focusContextMessage),
                _overlayLayer('chatNewChannelOverlay', _toOpener('chatNewChannel')),
                _overlayLayer('chatDmOverlay', _toOpener('chatNewDm')),
                _overlayLayer('chatAddMemberOverlay', _toOpener('chatInfoBtn')),
                {
                    name: 'chatPollOverlay',
                    isOpen: function () { return _isElementVisible(_pollOverlay); },
                    close: function () { _polls.closeForm(); }
                },
                {
                    name: 'chatRequestOverlay',
                    isOpen: function () { return Boolean(_requestForm && _requestForm.isOpen()); },
                    close: function () { _requestForm.close(); }
                },
                {
                    name: 'chatForwardOverlay',
                    isOpen: function () { return _isElementVisible(document.getElementById('chatForwardOverlay')); },
                    close: function () { _closeForward(); _focusContextMessage(); }
                },
                {
                    name: 'event-sheet',
                    isOpen: function () { return Boolean(_eventCards && _eventCards.sheetIsOpen()); },
                    close: function () { _eventCards.closeSheet(); }
                },
                {
                    name: 'announcements',
                    isOpen: function () { return Boolean(_announcements && _announcements.isOpen()); },
                    close: function () { _announcements.close(); }
                },
                {
                    name: 'photo',
                    isOpen: function () { return Boolean(document.querySelector('.chat-lightbox-overlay')); },
                    close: function () { window.ChatLightbox.close(); }
                },
                {
                    // Shared dialogs from js/ui.js already answer Escape themselves.
                    name: 'dialog',
                    isOpen: function () { return Boolean(document.querySelector('.confirm-overlay:not(.confirm-exit)')); },
                    close: function () {
                        document.querySelector('.confirm-overlay:not(.confirm-exit)')
                            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                    }
                }
            ]
        });
    }

    // Only defer a NEW install card. The slot still owns it (one offer, original
    // dismissal). A card already on screen keeps its space via chat.css.
    var _hintSlot = document.getElementById('pwaHintSlot');
    var _seenHint = _hintSlot && _hintSlot.firstElementChild;
    var _pendingInstall = null, _hintFrame = 0, _pressTarget = null, _hintClickTimer = 0;

    function _hintBlocked() {
        return _hintClickTimer || (_pressTarget && _pressTarget.isConnected) || _messageSurface || _plusMenuIsOpen() ||
            _emojiPanelOpen || _stickerPanelOpen || _gifPanelOpen || (_mediaPicker && _mediaPicker.isOpen()) ||
            _wallpaperPopup || _isElementVisible(_statusPicker) || _slashOpen() ||
            document.querySelector('#chatMoreMenu:not([hidden]),.chat-schedule-popup,.chat-scheduled-popup,.chat-mention-popup.visible');
    }

    function _syncInstallHint() {
        if (!_hintSlot) return;
        var card = _hintSlot.firstElementChild;
        if (card !== _seenHint) {
            _seenHint = card;
            _pendingInstall = null;
            if (card && card.dataset.hint === 'install' && _hintBlocked()) {
                _pendingInstall = card;
                card.style.display = 'none';
            }
        }
        // Let a tap or a menu-to-menu handoff finish before changing feed height.
        if (!_pendingInstall || _hintFrame) return;
        _hintFrame = requestAnimationFrame(function () {
            _hintFrame = 0;
            if (!_pendingInstall || _pendingInstall !== _hintSlot.firstElementChild || _hintBlocked()) return;
            _pendingInstall.style.removeProperty('display');
            _pendingInstall = null;
        });
    }

    function _endHintPress() {
        clearTimeout(_hintClickTimer);
        _hintClickTimer = 0;
        _pressTarget = null;
        if (_pendingInstall) _syncInstallHint();
    }
    function _trackHintPress(e) {
        if (!_hintSlot) return;
        clearTimeout(_hintClickTimer);
        _hintClickTimer = 0;
        if (e.type === 'pointerdown' || e.type === 'touchstart') {
            _pressTarget = e.target;
            return;
        }
        // A frame can run between touchend and click. Wait for the next menu
        // to open, with a bounded fallback for gestures without a click.
        _pressTarget = e.touches && e.touches.length ? e.touches[0].target : null;
        if (!_pressTarget) _hintClickTimer = setTimeout(_endHintPress, 350);
    }
    ['pointerdown', 'touchstart', 'pointerup', 'touchend'].forEach(function (name) {
        document.addEventListener(name, _trackHintPress, { capture: true, passive: true });
    });
    ['click', 'pointercancel', 'touchcancel'].forEach(function (name) {
        document.addEventListener(name, _endHintPress, true);
    });
    ['blur', 'pagehide', 'chat:channel-selected'].forEach(function (name) {
        window.addEventListener(name, _endHintPress);
    });
    document.addEventListener('visibilitychange', _endHintPress);

    if (window.ChatLayers) {
        var _chatLayers = _createChatLayers();
        var _layersCheckPending = false;
        // Messages and the chat list change all the time and hold no layer except the reaction picker.
        var _touchesLayers = function (record) {
            var target = record.target;
            if (target.nodeType !== 1 || !target.closest('#chatMessages, #chatChannelsList')) return true;
            var isPicker = function (node) { return node.nodeType === 1 && node.classList.contains('chat-emoji-picker'); };
            return isPicker(target) || Array.prototype.some.call(record.addedNodes, isPicker) ||
                Array.prototype.some.call(record.removedNodes, function (node) {
                    return isPicker(node) || (node.nodeType === 1 && node.querySelector('.chat-emoji-picker'));
                });
        };
        new MutationObserver(function (records) {
            if (_messageSurface && (!_validMessage(_messageSurface.el) || !_messageSurface.node.isConnected ||
                _messageSurface.id !== _messageSurface.el.dataset.messageId ||
                document.querySelector('.confirm-overlay:not(.confirm-exit),.chat-lightbox-overlay,.chat-modal-overlay[style*="display: flex"]'))) _dismissMessage();
            _syncInstallHint();
            if (_layersCheckPending || !records.some(_touchesLayers)) return;
            _layersCheckPending = true;
            // A panel replaced by another one in the same step is one change, not two.
            setTimeout(function () { _layersCheckPending = false; _chatLayers.sync(); }, 0);
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
        _chatLayers.sync();

        document.addEventListener('keydown', function (e) {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (document.querySelector('.confirm-overlay')) return;
            if (_messageSurface && _messageSurface.hover) { _dismissMessage(); e.preventDefault(); return; }
            if (_chatLayers.closeTop()) e.preventDefault();
        });
    }

    // Add aria-labels to header buttons
    ['chatSearchMsgBtn', 'chatProfileBtn', 'chatPinBtn', 'chatMuteBtn', 'chatWallpaperBtn', 'chatInfoBtn'].forEach(function (id) {
        var btn = document.getElementById(id);
        if (btn && !btn.getAttribute('aria-label')) btn.setAttribute('aria-label', btn.title || '');
    });

})();
