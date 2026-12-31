/**
 * js/ws.js — WebSocket client for real-time live-sync
 * Feature #10: Receives booking/line/settings updates via WebSocket
 *
 * Integration: In index.html, add before app.js:
 *   <script src="js/ws.js"></script>
 *
 * Then after successful login in js/app.js (or js/auth.js), call:
 *   ParkWS.connect();
 *
 * On logout, call:
 *   ParkWS.disconnect();
 *
 * Exports (browser globals):
 *   - ParkWS.connect()
 *   - ParkWS.disconnect()
 *   - ParkWS.isConnected()
 *   - ParkWS.subscribeDate(dateStr)
 *   - ParkWS.unsubscribeDate(dateStr)
 */

var ParkWS = (function () {
    'use strict';

    // v20.10.0: Debug logging (only when localStorage.pzp_debug = 'true')
    function _debug(...args) {
        if (localStorage.getItem('pzp_debug') === 'true') console.log(...args);
    }

    // The chat beside a working page (js/crm-side-chat.js). In its frame everything except the chat belongs to
    // that page; on the page the open chat shows its messages itself.
    var _inSideFrame = !!window.ChatSideFrame;
    function _sideChat() { return window.CrmSideChat || null; }

    // Connection state
    var _ws = null;
    var _connected = false;
    var _intentionalClose = false;

    // Reconnection with exponential backoff
    var _reconnectAttempts = 0;
    var _reconnectTimer = null;
    var _reconnectDelays = [1000, 2000, 4000, 8000, 16000, 30000]; // max 30s
    // №90 (schedule redesign): the toast appears only after 30 s without a link; the HR header dot shows shorter drops.
    var DISCONNECT_TOAST_DELAY_MS = 30000;
    var LAST_TRY_MS = 5000;
    var _disconnectToastTimer = null;
    var _disconnectToastShown = false;

    // Currently subscribed dates
    var _subscribedDates = new Set();

    // Currently subscribed chat channels
    var _subscribedChannels = new Set();

    // Typing debounce timer
    var _typingTimer = null;

    // ==========================================
    // CONNECT
    // ==========================================

    /**
     * Establish WebSocket connection.
     * Retrieves JWT token from localStorage and authenticates.
     */
    function connect() {
        // Don't connect if already connected or connecting
        if (_ws && (_ws.readyState === WebSocket.OPEN || _ws.readyState === WebSocket.CONNECTING)) {
            return;
        }

        var token = localStorage.getItem('pzp_token');
        if (!token) {
            _debug('[WS] No auth token, skipping WebSocket connection');
            return;
        }

        // Don't connect when offline
        if (!navigator.onLine) {
            _debug('[WS] Browser is offline, deferring WebSocket connection');
            _showConnectionLost(true);
            return;
        }

        _intentionalClose = false;

        // Build WebSocket URL
        var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        var wsUrl = protocol + '//' + window.location.host + '/ws';

        _debug('[WS] Connecting to:', wsUrl);

        try {
            _ws = new WebSocket(wsUrl);
        } catch (err) {
            console.error('[WS] Failed to create WebSocket:', err);
            _scheduleReconnect();
            return;
        }

        _ws.onopen = function () {
            _debug('[WS] Connection opened, authenticating...');
            // Send auth token as first message
            _send({
                type: 'auth',
                token: token
            });
        };

        _ws.onmessage = function (event) {
            _handleMessage(event.data);
        };

        _ws.onclose = function (event) {
            var wasConnected = _connected;
            _connected = false;
            _ws = null;

            _debug('[WS] Connection closed (code:', event.code, ', reason:', event.reason || 'none', ')');

            // Notify UI about disconnection
            _dispatchStatus(false);

            // Don't reconnect if intentionally closed or auth rejected
            if (_intentionalClose || event.code === 4001) {
                _reconnectAttempts = 0;
                _hideConnectionLost();
                return;
            }

            // Schedule reconnection
            if (wasConnected) {
                _reconnectAttempts = 0; // Reset on unexpected disconnect after being connected
            }
            _scheduleReconnect();
        };

        _ws.onerror = function (err) {
            console.error('[WS] Connection error');
            // onclose will be called after onerror
        };
    }

    // ==========================================
    // DISCONNECT
    // ==========================================

    /**
     * Intentionally disconnect the WebSocket.
     * Call this on logout.
     */
    function disconnect() {
        _intentionalClose = true;
        _connected = false;
        _reconnectAttempts = 0;
        _subscribedDates.clear();
        _subscribedChannels.clear();

        if (_reconnectTimer) {
            clearTimeout(_reconnectTimer);
            _reconnectTimer = null;
        }

        if (_ws) {
            try {
                _ws.close(1000, 'Client disconnect');
            } catch (err) {
                // Ignore close errors
            }
            _ws = null;
        }

        _hideConnectionLost();
        _dispatchStatus(false);
        _debug('[WS] Disconnected intentionally');
    }

    // ==========================================
    // CONNECTION STATUS
    // ==========================================

    /**
     * Check if WebSocket is currently connected and authenticated.
     * @returns {boolean}
     */
    function isConnected() {
        return _connected && _ws && _ws.readyState === WebSocket.OPEN;
    }

    // ==========================================
    // DATE SUBSCRIPTION
    // ==========================================

    /**
     * Subscribe to events for a specific date.
     * @param {string} dateStr - Date in YYYY-MM-DD format
     */
    function subscribeDate(dateStr) {
        if (!_isValidDate(dateStr) || _subscribedDates.has(dateStr)) return;
        _subscribedDates.add(dateStr);
        if (isConnected()) {
            _send({ type: 'JOIN_DATE', date: dateStr });
        }
    }

    /**
     * Unsubscribe from events for a specific date.
     * @param {string} dateStr - Date in YYYY-MM-DD format
     */
    function unsubscribeDate(dateStr) {
        if (!_isValidDate(dateStr) || !_subscribedDates.has(dateStr)) return;
        _subscribedDates.delete(dateStr);
        if (isConnected()) {
            _send({ type: 'LEAVE_DATE', date: dateStr });
        }
    }

    // ==========================================
    // MESSAGE HANDLING
    // ==========================================

    var _taskSignalMemory = new Map();

    function _taskSoundMuted() {
        try {
            if (window.crmMuteTaskSounds === true) return true;
            var mutedKeys = ['eg_task_sound_muted', 'crm_task_sound_muted', 'pzp_task_sound_muted', 'pzp_sound_muted'];
            return mutedKeys.some(function (key) {
                var value = localStorage.getItem(key);
                return value === 'true' || value === '1' || value === 'muted';
            });
        } catch (err) {
            return false;
        }
    }

    function setSubscribedDates(dateStrings) {
        var nextDates = new Set((Array.isArray(dateStrings) ? dateStrings : []).filter(_isValidDate));
        Array.from(_subscribedDates).forEach(function (dateStr) {
            if (!nextDates.has(dateStr)) unsubscribeDate(dateStr);
        });
        nextDates.forEach(function (dateStr) {
            if (!_subscribedDates.has(dateStr)) subscribeDate(dateStr);
        });
    }

    function _isValidDate(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        var parsed = new Date(value + 'T00:00:00.000Z');
        return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    }

    function _taskArrivalSignalKey(payload) {
        var task = payload && payload.task ? payload.task : {};
        var id = payload && payload.notificationId
            ? payload.notificationId
            : [
                'task',
                payload && payload.assignmentEvent ? payload.assignmentEvent : 'assigned',
                task.id || task.taskId || task.task_id || 'unknown',
                task.ownerUserId || task.owner_user_id || 'owner'
            ].join(':');
        return String(id || '').trim();
    }

    function _shouldSignalTaskArrival(payload) {
        var key = _taskArrivalSignalKey(payload);
        if (!key) return true;
        var now = Date.now();
        var windowMs = 8000;
        var rememberedAt = Number(_taskSignalMemory.get(key) || 0);
        if (rememberedAt && now - rememberedAt < windowMs) return false;
        _taskSignalMemory.set(key, now);
        try {
            var storageKey = 'eg_task_signal_' + key.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 96);
            var storedAt = Number(localStorage.getItem(storageKey) || 0);
            if (storedAt && now - storedAt < windowMs) return false;
            localStorage.setItem(storageKey, String(now));
        } catch (err) {}
        return true;
    }

    function _dispatchTaskAssignedRefresh(message) {
        var payload = message && message.payload ? message.payload : {};
        var task = payload.task || {};
        window.dispatchEvent(new CustomEvent('crm:tasks-updated', {
            detail: {
                source: 'ws_task_assigned',
                action: 'task_assigned',
                eventType: message.type,
                taskId: task.id || task.taskId || task.task_id || null,
                assignmentEvent: payload.assignmentEvent || 'assigned'
            }
        }));
    }

    // --- Notification sounds (theme «Призма») ---
    // All sound decisions live in SoundEngine/SoundPolicy; ws.js only feeds it events.
    // Pages that did not load the engine get it injected on the first event, so
    // every page that keeps a WebSocket open can ring (documented in docs/SOUND_THEME_PRISM.md).
    var _soundEngineWaiters = null;

    function _soundEngineSrc() {
        var tag = document.querySelector('script[src*="js/ws.js"]');
        var src = tag ? (tag.getAttribute('src') || '') : '';
        var query = src.indexOf('?') >= 0 ? src.slice(src.indexOf('?')) : '';
        var base = src.indexOf('js/ws.js') >= 0 ? src.slice(0, src.indexOf('js/ws.js')) : '';
        return base + 'js/sound-engine.js' + query;
    }

    function _withSoundEngine(callback) {
        try {
            if (typeof SoundEngine !== 'undefined' && SoundEngine && SoundEngine.emit) {
                callback(SoundEngine);
                return;
            }
            if (_soundEngineWaiters) {
                if (_soundEngineWaiters.length < 20) _soundEngineWaiters.push(callback);
                return;
            }
            _soundEngineWaiters = [callback];
            var script = document.createElement('script');
            script.src = _soundEngineSrc();
            script.async = true;
            script.onload = function () {
                var waiters = _soundEngineWaiters || [];
                _soundEngineWaiters = null;
                waiters.forEach(function (fn) {
                    try { if (typeof SoundEngine !== 'undefined') fn(SoundEngine); } catch (e) {}
                });
            };
            script.onerror = function () { _soundEngineWaiters = null; };
            document.head.appendChild(script);
        } catch (err) {
            _debug('[WS] sound engine unavailable:', err && err.message ? err.message : err);
        }
    }

    function _currentUserRef() {
        return typeof AppState !== 'undefined' && AppState.currentUser ? AppState.currentUser : null;
    }

    // Incoming chat message sound for pages other than /chat (the chat page decides for itself:
    // it knows which conversation is open).
    function _playIncomingChatSound(payload) {
        var msg = payload && payload.message;
        var me = _currentUserRef();
        if (!msg || (me && me.id != null && String(msg.userId) === String(me.id))) return;
        if (msg.metadata && msg.metadata.silent === true && msg.metadata.urgentMention !== true) return;
        var channelId = payload.channelId != null ? payload.channelId : msg.channelId;
        var replyToMe = !!(me && me.username && msg.replyUsername
            && String(msg.replyUsername).toLowerCase() === String(me.username).toLowerCase());
        _withSoundEngine(function (engine) {
            engine.incomingMessage({
                id: msg.id,
                channelId: channelId,
                isDm: _chatState.dm.has(String(channelId)),
                isOwn: false,
                replyToMe: replyToMe,
                viewing: !!_sideChat()?.isViewing(channelId),
                channelMuted: _chatState.muted.has(String(channelId))
            });
        });
    }

    function _playMentionSound(payload) {
        payload = payload || {};
        _withSoundEngine(function (engine) {
            engine.mentionEvent({ id: payload.messageId, channelId: payload.channelId, viewing: !!_sideChat()?.isViewing(payload.channelId) });
        });
    }

    function _playTaskAssignedSound(payload) {
        if (_taskSoundMuted()) return;
        var task = (payload && payload.task) || {};
        _withSoundEngine(function (engine) {
            engine.taskEvent({
                id: task.id || task.taskId || task.task_id,
                priority: task.priority,
                notificationId: payload && payload.notificationId
            });
        });
    }

    function _playTaskReminderSound(payload) {
        if (_taskSoundMuted()) return;
        var key = payload && payload.notificationId ? 'reminder:' + payload.notificationId : null;
        _withSoundEngine(function (engine) { engine.emit('reminder', { key: key }); });
    }

    /**
     * Handle incoming WebSocket message.
     */
    function _handleMessage(rawData) {
        var message;
        try {
            message = JSON.parse(rawData);
        } catch (err) {
            console.warn('[WS] Invalid JSON message:', rawData);
            return;
        }

        // Generic page bus: presence, achievements and read positions are
        // consumed by page modules that listen for 'parkws' on document.
        if (message && typeof message.type === 'string') {
            document.dispatchEvent(new CustomEvent('parkws', {
                detail: { eventType: message.type, payload: message.payload }
            }));
        }

        switch (message.type) {
            case 'omni:message':
            case 'omni:conversation':
                document.dispatchEvent(new CustomEvent('ws:omni', { detail: message.data || {} }));
                break;
            case 'auth:success':
                var wasReconnect = _reconnectAttempts > 0;
                _connected = true;
                _reconnectAttempts = 0;
                _debug('[WS] Authenticated as:', message.payload.username,
                    '(clients:', message.payload.connectedClients, ')');
                _dispatchStatus(true);
                // v21.14.0: Show synced toast on reconnect
                if (_disconnectToastTimer) {
                    clearTimeout(_disconnectToastTimer);
                    _disconnectToastTimer = null;
                }
                _hideConnectionLost();
                if (wasReconnect && _disconnectToastShown) {
                    _showConnectionToast('Синхронізовано', 'success');
                }
                _disconnectToastShown = false;
                // Re-subscribe to previously subscribed dates
                _resubscribeDates();
                if (wasReconnect) _reconcileTimelineAfterReconnect();
                // Fetch chat unread badge
                _updateChatBadge(true);
                break;

            case 'error':
                console.warn('[WS] Server error:', message.message);
                break;

            case 'pong':
                // Server responded to our ping — connection is alive
                break;

            // Booking events
            case 'booking:created':
            case 'booking:updated':
            case 'booking:deleted':
            case 'booking:moved':
            case 'booking:banquet-link-updated':
                _handleBookingEvent(message);
                break;

            case 'banquet:arrival-updated':
            case 'banquet:booking-set-updated':
                _handleBanquetEvent(message);
                break;

            // Line events
            case 'line:created':
            case 'line:updated':
            case 'line:deleted':
            case 'timeline:roster-updated':
                _handleLineEvent(message);
                break;

            // Settings events
            case 'settings:updated':
                _handleSettingsEvent(message);
                break;

            // Chat events
            case 'chat:message':
                window.dispatchEvent(new CustomEvent('ws:chat', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                // Update unread badge + show toast on non-chat pages.
                // Own messages (sent from another device) are echoed too: never count them.
                // Some senders put the message itself into the event.
                var chatMsgOwn = message.payload && (message.payload.message || message.payload);
                var me = typeof AppState !== 'undefined' && AppState.currentUser;
                var isOwnChatMsg = !!(chatMsgOwn && me && me.id != null && String(chatMsgOwn.userId) === String(me.id));
                var chatMsgChannelId = message.payload && (message.payload.channelId != null
                    ? message.payload.channelId : (chatMsgOwn && chatMsgOwn.channelId));
                // Automatic messages of shared chats come without sound, notice and count.
                var isQuietChatMsg = !!(chatMsgOwn && chatMsgOwn.automatic) && !_chatState.dm.has(String(chatMsgChannelId));
                if (isQuietChatMsg) break;
                if (!_isChatPagePath(window.location.pathname) && !isOwnChatMsg) {
                    _incrementChatBadge(chatMsgChannelId);
                    _playIncomingChatSound(message.payload);
                    var chatMsg = message.payload && message.payload.message;
                    var chatMsgMuted = chatMsgChannelId != null && _chatState.muted.has(String(chatMsgChannelId));
                    if (chatMsg && !chatMsgMuted && !_sideChat()?.isShown() && typeof showNotification === 'function') {
                        var sender = chatMsg.displayName || chatMsg.username || '';
                        var preview = (chatMsg.content || '').substring(0, 60);
                        showNotification(sender + ': ' + preview);
                    }
                } else if (!isOwnChatMsg) {
                    // On /chat the page marks the open conversation read itself; recount after it.
                    _scheduleChatBadgeRefresh();
                }
                break;
            case 'chat:mention':
                if (!_isChatPagePath(window.location.pathname) && !(message.payload && message.payload.silent)) _playMentionSound(message.payload);
                window.dispatchEvent(new CustomEvent('ws:chat', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                break;
            case 'chat:typing':
            case 'chat:typing_stop':
            case 'chat:reaction':
            case 'chat:read':
            case 'chat:poll-update':
            case 'chat:poll-closed':
            case 'chat:member-added':
            case 'chat:channel-invite':
            case 'chat:scheduled-changed':
            case 'chat:joined':
            case 'chat:left':
            case 'chat:note':
            case 'chat:channel-archived':
            case 'chat:channel-restored':
            case 'chat:card-changed':
                if (message.type === 'chat:channel-archived' || message.type === 'chat:channel-restored' ||
                    (message.type === 'chat:read' && message.payload?.userId != null &&
                     String(message.payload.userId) === String(_currentUserRef()?.id))) {
                    _scheduleChatBadgeRefresh();
                }
                window.dispatchEvent(new CustomEvent('ws:chat', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                break;

            // Guardian events
            case 'guardian:mood':
            case 'guardian:event':
                window.dispatchEvent(new CustomEvent('ws:chat', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                break;

            // Chat inline events (edits, mutes, deletes)
            case 'chat:message-edited':
            case 'chat:user-muted':
            case 'chat:user-unmuted':
            case 'chat:delete':
            case 'chat:edit':
            case 'chat:pin':
            case 'chat:link-preview':
            case 'chat:thread-reply':
            case 'chat:important':
            case 'chat:booking-preview':
            case 'chat:task':
            case 'chat:super-reaction':
            case 'user:status':
                window.dispatchEvent(new CustomEvent('ws:chat', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                break;

            // Presence and achievements reach pages through the 'parkws' bus above.
            case 'user:online':
            case 'user:offline':
            case 'achievement:unlocked':
                break;

            // Alert events (v39.7.0 — WS push replaces polling)
            case 'alert:updated':
                window.dispatchEvent(new CustomEvent('ws:alert', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                break;

            case 'hr:attendance-updated':
                window.dispatchEvent(new CustomEvent('ws:hr-attendance', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                break;

            case 'task:assigned':
                if (_inSideFrame) break;
                window.dispatchEvent(new CustomEvent('ws:task', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                _dispatchTaskAssignedRefresh(message);
                if (!_shouldSignalTaskArrival(message.payload || {})) break;
                _playTaskAssignedSound(message.payload || {});
                if (typeof showNotification === 'function') {
                    var task = message.payload && message.payload.task;
                    showNotification('📋 Нова задача' + (task && task.title ? ': ' + String(task.title).slice(0, 80) : ''), 'success');
                }
                break;

            case 'task:reminder':
                if (_inSideFrame) break;
                window.dispatchEvent(new CustomEvent('ws:task', {
                    detail: { eventType: message.type, payload: message.payload }
                }));
                if (_shouldSignalTaskArrival(message.payload || {})) {
                    _playTaskReminderSound(message.payload || {});
                    if (typeof showNotification === 'function') {
                        var remindedTask = message.payload && message.payload.task;
                        showNotification('⏰ Нагадування' + (remindedTask && remindedTask.title ? ': ' + String(remindedTask.title).slice(0, 80) : ''), 'info');
                    }
                }
                break;

            default:
                _debug('[WS] Unknown event:', message.type);
                break;
        }
    }

    /**
     * Handle booking-related events.
     * Invalidates the booking cache and triggers timeline re-render.
     */
    function _handleBookingEvent(message) {
        _debug('[WS] Booking event:', message.type, message.payload);
        if (!_payloadMatchesCurrentTimelineBusiness(message.payload)) {
            _debug('[WS] Ignoring booking event for another business context:', message.payload && message.payload.businessContext);
            return;
        }

        // Invalidate booking cache for the affected date
        var affectedDate = _extractDateFromPayload(message.payload);
        if (affectedDate && typeof AppState !== 'undefined' && AppState.cachedBookings) {
            window.invalidateTimelineDateCache?.(affectedDate, { lines: false });
        }

        // Invalidate SW API cache for the affected date
        _invalidateSWCache(affectedDate ? '/api/bookings/' + affectedDate : null);

        // Trigger timeline refresh
        _triggerTimelineRefresh();

        // Dispatch custom event for other modules
        window.dispatchEvent(new CustomEvent('ws:booking', {
            detail: { eventType: message.type, payload: message.payload }
        }));

        // v40.2: Toast notification for booking events (non-current-page)
        if (typeof showNotification === 'function' && window.location.pathname !== '/' && !_inSideFrame) {
            var p = message.payload || {};
            var label = p.label || p.programName || '';
            if (message.type === 'booking:created') showNotification('📅 Нове бронювання: ' + label);
            else if (message.type === 'booking:deleted') showNotification('🗑️ Скасовано: ' + label, 'warning');
        }
    }

    /**
     * Handle line-related events.
     * Invalidates the lines cache and triggers timeline re-render.
     */
    function _handleLineEvent(message) {
        _debug('[WS] Line event:', message.type, message.payload);
        if (!_payloadMatchesCurrentTimelineBusiness(message.payload)) {
            _debug('[WS] Ignoring line event for another business context:', message.payload && message.payload.businessContext);
            return;
        }

        // Invalidate lines cache for the affected date
        var affectedDate = _extractDateFromPayload(message.payload);
        // A roster change can move manual-row bookings onto scheduled animators,
        // so it refreshes that date's bookings as well as its lines.
        var rosterUpdate = message.type === 'timeline:roster-updated';
        if (affectedDate && typeof AppState !== 'undefined' && AppState.cachedLines) {
            window.invalidateTimelineDateCache?.(affectedDate, rosterUpdate ? {} : { bookings: false });
        }

        // Invalidate SW API cache
        _invalidateSWCache(affectedDate ? '/api/lines/' + affectedDate : null);
        if (rosterUpdate && affectedDate) _invalidateSWCache('/api/bookings/' + affectedDate);

        // Trigger timeline refresh
        _triggerTimelineRefresh();

        // Dispatch custom event
        window.dispatchEvent(new CustomEvent('ws:line', {
            detail: { eventType: message.type, payload: message.payload }
        }));
    }

    /**
     * Handle settings-related events.
     */
    function _handleSettingsEvent(message) {
        _debug('[WS] Settings event:', message.type, message.payload);

        // Dispatch custom event for settings panel to pick up
        window.dispatchEvent(new CustomEvent('ws:settings', {
            detail: { eventType: message.type, payload: message.payload }
        }));
    }

    // ==========================================
    // TIMELINE INTEGRATION
    // ==========================================

    /**
     * Trigger a timeline refresh by calling the existing renderTimeline() function.
     * Uses a debounce to avoid rapid-fire re-renders from multiple WS events.
     */
    var _refreshTimer = null;

    function _triggerTimelineRefresh() {
        if (_refreshTimer) {
            clearTimeout(_refreshTimer);
        }
        _refreshTimer = setTimeout(function () {
            _refreshTimer = null;
            if (typeof renderTimeline === 'function') {
                _debug('[WS] Triggering timeline refresh');
                renderTimeline();
            }
        }, 300); // 300ms debounce
    }

    function _handleBanquetEvent(message) {
        _debug('[WS] Banquet event:', message.type, message.payload);
        if (!_payloadMatchesCurrentTimelineBusiness(message.payload)) {
            _debug('[WS] Ignoring banquet event for another business context:', message.payload && message.payload.businessContext);
            return;
        }
        var payload = message.payload || {};
        var affectedDates = _extractDatesFromPayload(payload);
        var businessContext = _payloadBusinessContext(payload);
        var groupId = String(payload.groupId || payload.group_id || '').trim();
        affectedDates.forEach(function (affectedDate) {
            window.invalidateTimelineDateCache?.(affectedDate, {
                lines: false,
                bookings: true,
                fresh: true,
                businessContext: businessContext
            });
            _invalidateSWCache('/api/bookings/' + affectedDate);
        });
        if (groupId) {
            var previewInvalidation = {
                groupId: groupId,
                businessContext: businessContext
            };
            if (Array.isArray(payload.affectedBookingIds) && payload.affectedBookingIds.length) {
                previewInvalidation.bookingIds = payload.affectedBookingIds;
            }
            window.invalidateTimelineBanquetPreviewFreshness?.(previewInvalidation);
        }
        _triggerTimelineRefresh();
        window.dispatchEvent(new CustomEvent('ws:banquet', {
            detail: { eventType: message.type, payload: payload }
        }));
    }

    function _currentTimelineBusinessContext() {
        return window.TimelineBusinessContext?.state?.()?.activeBusinessContext
            || window.TimelineBusinessContext?.current?.()?.apiValue
            || window.TimelineBusinessContext?.current?.()?.key
            || window.CrmBusinessContext?.current?.()
            || 'event_genix';
    }

    function _payloadBusinessContext(payload) {
        return payload?.businessContext
            || payload?.business_context
            || payload?.context
            || payload?.booking?.businessContext
            || payload?.booking?.business_context
            || null;
    }

    function _payloadMatchesCurrentTimelineBusiness(payload) {
        var context = _payloadBusinessContext(payload);
        if (!context) return false;
        return String(context) === String(_currentTimelineBusinessContext());
    }

    /**
     * Extract the date (YYYY-MM-DD) from a WS event payload.
     * Looks for common date field names.
     */
    function _extractDateFromPayload(payload) {
        if (!payload) return null;
        return payload.date || payload.bookingDate || payload.dateStr || null;
    }

    function _extractDatesFromPayload(payload) {
        if (!payload) return [];
        var dates = [];
        if (Array.isArray(payload.affectedDates)) dates = dates.concat(payload.affectedDates);
        if (Array.isArray(payload.affected_dates)) dates = dates.concat(payload.affected_dates);
        dates.push(_extractDateFromPayload(payload));
        dates.push(payload.primaryBooking?.date || payload.primary_booking?.date || null);
        return [...new Set(dates
            .map(function (date) { return String(date || '').slice(0, 10); })
            .filter(function (date) { return /^\d{4}-\d{2}-\d{2}$/.test(date); }))];
    }

    // ==========================================
    // RECONNECTION
    // ==========================================

    /**
     * Schedule a reconnection attempt with exponential backoff.
     */
    function _scheduleReconnect() {
        if (_intentionalClose) return;
        if (_reconnectTimer) return;

        // Don't reconnect when offline — wait for online event
        if (!navigator.onLine) {
            _debug('[WS] Offline — will reconnect when online');
            return;
        }

        var delay = _reconnectDelays[Math.min(_reconnectAttempts, _reconnectDelays.length - 1)];
        _reconnectAttempts++;

        _debug('[WS] Reconnecting in', delay / 1000, 's (attempt', _reconnectAttempts, ')');

        // Short reconnects are silent. After 30 s the message appears, but only if one more try
        // fails: the next planned try can be far away when the server is back already, and
        // after the computer sleeps this timer is overdue before any try was made.
        if (_reconnectAttempts === 1 && !_disconnectToastTimer) {
            _disconnectToastTimer = setTimeout(function () {
                _connectNow();
                _disconnectToastTimer = setTimeout(function () {
                    _disconnectToastTimer = null;
                    if (_connected || _intentionalClose) return;
                    _disconnectToastShown = true;
                    _showConnectionLost(!navigator.onLine);
                }, LAST_TRY_MS);
            }, DISCONNECT_TOAST_DELAY_MS);
        }

        _reconnectTimer = setTimeout(function () {
            _reconnectTimer = null;
            connect();
        }, delay);
    }

    function _connectNow() {
        if (_reconnectTimer) {
            clearTimeout(_reconnectTimer);
            _reconnectTimer = null;
        }
        connect();
    }

    /**
     * Re-subscribe to all previously subscribed dates after reconnection.
     */
    function _resubscribeDates() {
        for (var dateStr of _subscribedDates) {
            _send({ type: 'JOIN_DATE', date: dateStr });
        }
        // Also re-subscribe to chat channels
        for (var channelId of _subscribedChannels) {
            _send({ type: 'CHAT_JOIN', channelId: channelId });
        }
    }

    function _reconcileTimelineAfterReconnect() {
        var businessContext = _currentTimelineBusinessContext();
        for (var dateStr of _subscribedDates) {
            window.invalidateTimelineDateCache?.(dateStr, {
                lines: false,
                bookings: true,
                fresh: true,
                businessContext: businessContext
            });
            _invalidateSWCache('/api/bookings/' + dateStr);
        }
        window.invalidateTimelineBanquetPreviewFreshness?.({
            clearAll: true,
            businessContext: businessContext
        });
        _triggerTimelineRefresh();
        window.dispatchEvent(new CustomEvent('ws:reconnected', {
            detail: { businessContext: businessContext, dates: Array.from(_subscribedDates) }
        }));
    }

    // ==========================================
    // CHAT CHANNEL SUBSCRIPTION
    // ==========================================

    function joinChannel(channelId) {
        _subscribedChannels.add(channelId);
        if (isConnected()) {
            _send({ type: 'CHAT_JOIN', channelId: channelId });
        }
    }

    function leaveChannel(channelId) {
        _subscribedChannels.delete(channelId);
        if (isConnected()) {
            _send({ type: 'CHAT_LEAVE', channelId: channelId });
        }
    }

    function sendChatTyping(channelId) {
        if (!isConnected()) return;
        if (_typingTimer) return; // Already sent recently
        _send({ type: 'CHAT_TYPING', channelId: channelId });
        _typingTimer = setTimeout(function () { _typingTimer = null; }, 3000);
    }

    function send(obj) {
        _send(obj);
    }

    // ==========================================
    // NETWORK EVENTS
    // ==========================================

    // v21.14.0: UI toast helpers for connection status
    var _lastOfflineToastTime = 0;
    function _showConnectionToast(message, type) {
        if (!_inSideFrame && typeof showNotification === 'function') {
            showNotification(message, type || '');
        }
    }

    // The message about a lost connection stays at the bottom until the link is back,
    // so it never covers the buttons at the top of the page.
    function _hideConnectionLost() {
        document.getElementById('crmConnectionLost')?.remove();
    }

    function _showConnectionLost(offline) {
        if (!document.body || !window.CrmUiState?.renderError) return;
        var bar = document.getElementById('crmConnectionLost');
        var state = offline ? 'offline' : 'server';
        if (bar?.dataset.state === state) return;
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'crmConnectionLost';
            bar.className = 'crm-connection-lost';
            bar.addEventListener('click', function (event) {
                var button = event.target.closest('[data-crm-ui-retry]');
                if (!button || button.getAttribute('aria-disabled') === 'true') return;
                button.setAttribute('aria-disabled', 'true');
                button.textContent = 'Перевіряю…';
                _connectNow();
                setTimeout(function () {
                    button.removeAttribute('aria-disabled');
                    button.textContent = 'Повторити';
                }, 3000);
            });
            // The chat fills the whole screen: there the message is a line of its own under the header.
            var chat = document.querySelector('.chat-layout');
            if (chat) chat.parentNode.insertBefore(bar, chat);
            else document.body.appendChild(bar);
        }
        bar.dataset.state = state;
        window.CrmUiState.apply(bar, window.CrmUiState.renderError(null, {
            title: offline ? 'Ви офлайн' : 'Немає зв’язку з сервером',
            message: offline ? 'Зміни в CRM не збережуться, доки немає зв’язку' : 'Перепідключаємось самі',
            retryAction: 'connection',
            retryLabel: 'Повторити'
        }));
    }

    // Resume reconnection when browser goes back online
    window.addEventListener('online', function () {
        _debug('[WS] Browser is online');
        _showConnectionToast('З\'єднання відновлено', 'success');
        // Without a session nothing reconnects, so nothing else would take the message away.
        if (_connected || _intentionalClose || !localStorage.getItem('pzp_token')) _hideConnectionLost();
        else if (document.getElementById('crmConnectionLost')) _showConnectionLost(false);
        if (!_connected && !_intentionalClose && localStorage.getItem('pzp_token')) {
            // Wait for offline queue sync to complete first, then reconnect
            setTimeout(function () {
                connect();
            }, 2000);
        }
    });

    // Pause reconnection when browser goes offline
    window.addEventListener('offline', function () {
        _debug('[WS] Browser is offline, pausing reconnection');
        _showConnectionLost(true);
        if (_reconnectTimer) {
            clearTimeout(_reconnectTimer);
            _reconnectTimer = null;
        }
    });

    // ==========================================
    // UTILITY
    // ==========================================

    /**
     * Send a JSON message through the WebSocket.
     */
    function _send(obj) {
        if (_ws && _ws.readyState === WebSocket.OPEN) {
            try {
                _ws.send(JSON.stringify(obj));
            } catch (err) {
                console.error('[WS] Send error:', err);
            }
        }
    }

    /**
     * Fetch chat unread count and update the sidebar badge.
     */
    var _chatBadgeContext = null;
    var _chatBadgeRequestSeq = 0;

    function _chatBadgeContextKey() {
        var business = window.getLegacyBusinessSurfaceContextKey?.('chat');
        return business ? JSON.stringify([business, localStorage.getItem('pzp_auth_session_generation') || '']) : null;
    }

    // A server denial (403) is remembered per business/session context so the
    // badge never repeats a forbidden request.
    var _chatBadgeDenial = null;

    // Mirrors the server gate on /api/chat (AC-20): requireLegacyBusinessSurface('chat')
    // and requireParkWorkModule('chat') admit only a ready Park membership-mode
    // business with the chat module enabled and the /chat page capability.
    function _parkChatModuleReady() {
        var user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
        var profile = typeof getCrmBusinessOperatingProfile === 'function' ? getCrmBusinessOperatingProfile() : null;
        var scope = user && typeof getCrmBusinessScope === 'function' ? getCrmBusinessScope(user) : null;
        return Boolean(user && profile && scope
            && user.accessContext?.status === 'ready' && profile.accessContext?.status === 'ready'
            && profile.membershipMode === 'membership'
            && profile.activeProfile?.modules?.enabled?.chat === true
            && typeof CRM_BUSINESS_SCOPE_SINGLE !== 'undefined' && scope.mode === CRM_BUSINESS_SCOPE_SINGLE
            && typeof CRM_BUSINESS_DEFAULT_CONTEXT !== 'undefined' && scope.activeContext === CRM_BUSINESS_DEFAULT_CONTEXT
            && profile.activeBusinessId === scope.activeContext);
    }

    function _chatBadgeAvailable() {
        var context = _chatBadgeContextKey();
        return Boolean(context) && _chatBadgeDenial?.context !== context && _parkChatModuleReady()
            && typeof canAccessPage === 'function' && canAccessPage('/chat');
    }

    // A phone can keep showing a dot for a delivered push even after a read on another device.
    // Only dismiss our own chat tags confirmed read, never tasks, unknown channels or newer pushes.
    async function _dismissReadChatNotifications(counts, startedAt, isCurrent) {
        if (!counts || typeof counts !== 'object' || typeof navigator === 'undefined' ||
            !navigator.serviceWorker?.getRegistration) return;
        try {
            var registration = await navigator.serviceWorker.getRegistration();
            if (!registration?.getNotifications || !isCurrent()) return;
            var notifications = await registration.getNotifications();
            if (!isCurrent()) return;
            notifications.forEach(function (notice) {
                var id = notice.data?.channelId;
                if (notice.data?.kind !== 'chat' || !Number.isSafeInteger(id) || id <= 0 ||
                    counts[id] !== 0 || !notice.timestamp || notice.timestamp >= startedAt) return;
                if (notice.tag === 'chat-' + id || notice.tag === 'mention-' + id) notice.close();
            });
        } catch (_) { /* Notification access is optional and must not invalidate a badge. */ }
    }

    function _updateChatBadge(force) {
        var context = _chatBadgeContextKey();
        if (!_chatBadgeAvailable() || !context || !localStorage.getItem('pzp_token')
            || typeof getAuthHeaders !== 'function') {
            _chatBadgeRequestSeq++;
            _chatBadgeContext = null;
            _setChatBadge(null, (_chatBadgeDenial?.context === context && _chatBadgeDenial.message)
                || 'Лічильник чату недоступний.');
            return;
        }
        if (!force && context === _chatBadgeContext) return;
        _chatBadgeContext = context;
        _setChatBadge(null, 'Завантаження лічильника чату…');
        var sequence = ++_chatBadgeRequestSeq;
        var businessContext = window.getLegacyBusinessSurfaceContextKey('chat');
        var isCurrent = function () {
            return _connected && sequence === _chatBadgeRequestSeq && context === _chatBadgeContextKey()
                && _chatBadgeAvailable() && Boolean(localStorage.getItem('pzp_token'));
        };
        var countStartedAt = Date.now();
        fetch('/api/chat/unread', { headers: getAuthHeaders(false) })
            .then(async function (response) {
                var data = await response.json();
                if (!isCurrent()) return;
                if (!response.ok) {
                    if (response.status === 403) {
                        _chatBadgeDenial = { context: context, message: data?.message || data?.error || 'Чат недоступний у цьому бізнесі.' };
                        if (data?.code === 'chat_not_migrated') window.noteLegacyBusinessSurfaceUnavailable?.('chat', data, businessContext);
                        _setChatBadge(null, _chatBadgeDenial.message);
                        return;
                    }
                    throw new Error('Unread request failed');
                }
                if (!Number.isSafeInteger(data?.total) || data.total < 0) throw new Error('Invalid unread count');
                _dismissReadChatNotifications(data.channels, countStartedAt, isCurrent);
                _chatState.known = new Set(Object.keys(data.channels || {}));
                _chatState.dm = new Set((data.dmChannelIds || []).map(String));
                _chatState.muted = new Set((data.mutedChannelIds || []).map(String));
                // The nearest timed silence ends: count again, so its sound and badge come back by themselves.
                clearTimeout(_chatUnmuteTimer);
                var unmuteIn = data.nextUnmuteAt ? new Date(data.nextUnmuteAt).getTime() - Date.now() : NaN;
                if (unmuteIn < 24 * 60 * 60 * 1000) _chatUnmuteTimer = setTimeout(_scheduleChatBadgeRefresh, Math.max(unmuteIn, 0) + 1000);
                var hasSplit = Number.isSafeInteger(data.direct) && Number.isSafeInteger(data.groups);
                _setChatBadge(data.total, null, {
                    direct: hasSplit ? data.direct : 0,
                    groups: hasSplit ? data.groups : data.total
                });
            })
            .catch(function () {
                if (!isCurrent()) return;
                _chatBadgeContext = null;
                _setChatBadge(null, 'Не вдалося завантажити лічильник чату.');
            });
    }

    var _chatUnmuteTimer = null;

    // The chat page is served at /chat and, as a static file, at /chat.html (push links use it).
    function _isChatPagePath(pathname) {
        var p = String(pathname || '').toLowerCase().replace(/\/+$/, '');
        return p === '/chat' || p === '/chat.html';
    }

    function _incrementChatBadge(channelId) {
        if (!_chatBadgeAvailable()) return;
        // Open beside the page: the chat may mark it read at once, so the server counts.
        if (_sideChat()?.isOpenHere(channelId)) {
            _scheduleChatBadgeRefresh();
            return;
        }
        if (_chatState.loadState !== 'ready') {
            _updateChatBadge(true);
            return;
        }
        var id = channelId != null ? String(channelId) : '';
        // A conversation we have not counted yet (a new DM, a new invite): ask the server.
        if (id && !_chatState.known.has(id)) {
            _scheduleChatBadgeRefresh();
            return;
        }
        var split = { direct: _chatState.direct, groups: _chatState.groups };
        if (!_chatState.muted.has(id)) {
            if (_chatState.dm.has(id)) split.direct++;
            else split.groups++;
        }
        _setChatBadge(_chatState.total + 1, null, split);
    }

    if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
        navigator.serviceWorker.addEventListener('message', function (event) {
            if (event.data?.type !== 'crm:chat-sound-ready' || !event.ports?.[0]) return;
            var engine = window.SoundEngine;
            var prefs = engine?.prefs;
            // Before the first gesture the browser can suspend Web Audio. Let the OS ring
            // then, unless the person explicitly chose silence.
            var quiet = prefs && (!prefs.enabled || prefs.dnd || prefs.groups?.chat === false ||
                prefs.volume === 0 || prefs.volumes?.chat === 0);
            event.ports[0].postMessage(Boolean(document.visibilityState === 'visible' && isConnected()
                && engine?.incomingMessage && (quiet || engine.ctx?.state === 'running')));
        });
    }

    var _chatBadgeRefreshTimer = null;
    function _scheduleChatBadgeRefresh() {
        if (_chatBadgeRefreshTimer) clearTimeout(_chatBadgeRefreshTimer);
        _chatBadgeRefreshTimer = setTimeout(function () {
            _chatBadgeRefreshTimer = null;
            if (_connected) _updateChatBadge(true);
        }, 700);
    }

    // Shared unread state for the sidebar/dashboard: personal (DM) and group chats apart.
    var _chatState = {
        loadState: 'unavailable', total: 0, direct: 0, groups: 0,
        known: new Set(), dm: new Set(), muted: new Set()
    };

    function _publishChatState() {
        window.ChatState = {
            loadState: _chatState.loadState,
            totalUnread: _chatState.total,
            directUnread: _chatState.direct,
            groupUnread: _chatState.groups
        };
        try {
            window.dispatchEvent(new CustomEvent('chat:unread-changed', { detail: window.ChatState }));
        } catch (_) { /* old browsers: the sidebar poll still picks it up */ }
    }

    function _setChatBadge(count, unavailableMessage, split) {
        _chatState.loadState = count === null ? 'unavailable' : 'ready';
        _chatState.total = count === null ? 0 : count;
        _chatState.direct = count === null ? 0 : Math.max(0, Number(split && split.direct) || 0);
        _chatState.groups = count === null ? 0 : Math.max(0, split ? Number(split.groups) || 0 : count);
        _publishChatState();
        var badge = document.getElementById('chatUnreadBadge');
        if (!badge) return;
        badge.dataset.loadState = count === null ? 'unavailable' : 'ready';
        badge.title = unavailableMessage || '';
        if (count === null) {
            badge.textContent = '—';
            badge.style.display = '';
            badge.setAttribute('aria-label', unavailableMessage || 'Лічильник чату недоступний.');
            return;
        }
        badge.removeAttribute('aria-label');
        if (count > 0) {
            badge.textContent = count > 99 ? '99+' : String(count);
            badge.style.display = '';
        } else {
            badge.textContent = '';
            badge.style.display = 'none';
        }
    }

    window.addEventListener('crmBusinessProfileChanged', function () { if (_connected) _updateChatBadge(); });
    ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared'].forEach(function (name) {
        window.addEventListener(name, function () {
            _chatBadgeRequestSeq++;
            _chatBadgeContext = null;
            _setChatBadge(null, 'Доступ до лічильника чату ще не підтверджено.');
            if (_connected && name !== 'crm:auth-cleared') _updateChatBadge();
        });
    });
    window.addEventListener('legacyBusinessSurfaceUnavailable', function (event) {
        if (event.detail?.surface === 'chat') _updateChatBadge();
    });
    document.addEventListener('visibilitychange', function () {
        if (_connected && document.visibilityState === 'visible') _scheduleChatBadgeRefresh();
    });
    // The chat page fires this after marking a conversation read.
    window.addEventListener('chat:unread-refresh', _scheduleChatBadgeRefresh);

    /**
     * K-20 (schedule redesign): the header dot shows the live-update link, so short drops need no toast.
     */
    function _syncHeaderStatusDots(connected) {
        if (typeof document === 'undefined') return;
        var label = connected ? 'Зв’язок із сервером: є' : 'Зв’язок із сервером: перепідключаємось…';
        document.querySelectorAll('[data-ws-status-dot]').forEach(function (dot) {
            dot.dataset.wsState = connected ? 'connected' : 'reconnecting';
            dot.setAttribute('aria-label', label);
            dot.title = label;
        });
    }

    /**
     * Dispatch a custom event to notify UI about connection status changes.
     */
    function _dispatchStatus(connected) {
        _syncHeaderStatusDots(connected);
        window.dispatchEvent(new CustomEvent('wsStatusChange', {
            detail: { connected: connected }
        }));
    }

    /**
     * Invalidate a path in the Service Worker API cache.
     */
    function _invalidateSWCache(path) {
        if (path && 'serviceWorker' in navigator && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({
                type: 'INVALIDATE_CACHE',
                path: path
            });
        }
    }

    // ==========================================
    // PUBLIC API
    // ==========================================

    return {
        connect: connect,
        disconnect: disconnect,
        isConnected: isConnected,
        subscribeDate: subscribeDate,
        unsubscribeDate: unsubscribeDate,
        setSubscribedDates: setSubscribedDates,
        joinChannel: joinChannel,
        leaveChannel: leaveChannel,
        sendChatTyping: sendChatTyping,
        send: send
    };
})();
