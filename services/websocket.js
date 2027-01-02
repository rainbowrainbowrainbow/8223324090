/**
 * services/websocket.js — WebSocket server for real-time live-sync
 * Feature #10: WebSocket broadcasting for booking/line/settings changes
 *
 * Integration: In server.js, add after app.listen():
 *   const { initWebSocket } = require('./services/websocket');
 *   // Inside the .then() callback where `server` is assigned:
 *   initWebSocket(server);
 *
 * Then in route files (routes/bookings.js, routes/lines.js, routes/settings.js),
 * after successful DB commit, call:
 *   const { broadcastBookingEvent } = require('../services/websocket');
 *   broadcastBookingEvent('booking:created', bookingData, excludeUserId);
 *
 * Requires: npm install ws
 */

const { createLogger } = require('../utils/logger');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, loadAuthenticatedUserAccess } = require('../middleware/auth');
const { canViewTimelinePage } = require('./timelineContext');
const { canViewTimelineBooking } = require('./bookingVisibility');
const { loadBusinessEventUser, canReceiveEvent } = require('./websocketEventAccess');
const { shapeChatBookingPreviews } = require('./parkChatAccess');

const log = createLogger('WebSocket');

// WebSocket server instance
let _wss = null;

// Connected clients: Map<userId, Set<WebSocket>>
const _clients = new Map();

// Presence tracking: Map<userId, { username, connectedAt }>
const _onlineUsers = new Map();

// Last seen: Map<userId, Date>
const _lastSeen = new Map();

// Max connections per user (multiple tabs/devices)
// A page with the chat open beside it (js/crm-side-chat.js) holds two connections.
const MAX_CONNECTIONS_PER_USER = 10;

// Heartbeat interval (ms)
const HEARTBEAT_INTERVAL = 30000;

// Missed pongs before disconnect
const MAX_MISSED_PONGS = 2;

// ==========================================
// INIT WebSocket SERVER
// ==========================================

/**
 * Initialize WebSocket server attached to the existing HTTP server.
 * @param {http.Server} httpServer - The Node.js HTTP server from app.listen()
 */
function initWebSocket(httpServer) {
    let WebSocket;
    try {
        WebSocket = require('ws');
    } catch (err) {
        log.warn('ws package not installed. WebSocket disabled. Run: npm install ws');
        return;
    }

    const { WebSocketServer } = WebSocket;

    _wss = new WebSocketServer({
        server: httpServer,
        path: '/ws',
        maxPayload: 64 * 1024 // 64KB max message size
    });

    log.info('WebSocket server initialized on path /ws');

    _wss.on('connection', (ws, req) => {
        _handleConnection(ws, req);
    });

    // Start heartbeat checker
    let heartbeatRunning = false;
    const heartbeatInterval = setInterval(() => {
        if (heartbeatRunning) return;
        heartbeatRunning = true;
        _heartbeat().catch(error => log.warn('WebSocket heartbeat failed', { code: error.code || error.name }))
            .finally(() => { heartbeatRunning = false; });
    }, HEARTBEAT_INTERVAL);

    // Clean up on server close
    _wss.on('close', () => {
        clearInterval(heartbeatInterval);
        log.info('WebSocket server closed');
    });

    return _wss;
}

// ==========================================
// CONNECTION HANDLING
// ==========================================

/**
 * Handle a new WebSocket connection.
 * The client must send an auth message with JWT token as the first message.
 */
function _handleConnection(ws, req) {
    // Track connection state
    ws._pzp = {
        authenticated: false,
        userId: null,
        username: null,
        role: null,
        accessUser: null,
        sessionToken: null,
        inboundQueue: Promise.resolve(),
        deliveryQueue: Promise.resolve(),
        subscribedDates: new Set(),
        subscribedChannels: new Set(),
        missedPongs: 0,
        alive: true
    };

    // Set a timeout for authentication (10 seconds)
    const authTimeout = setTimeout(() => {
        if (!ws._pzp.authenticated) {
            _sendError(ws, 'Authentication timeout');
            ws.close(4001, 'Authentication timeout');
        }
    }, 10000);

    ws.on('message', (data) => {
        ws._pzp.inboundQueue = ws._pzp.inboundQueue.then(() => _handleMessage(ws, data, authTimeout)).catch(err => {
            log.error('WebSocket message handler error:', err.message);
            _sendError(ws, 'Internal server error');
        });
    });

    ws.on('pong', () => {
        ws._pzp.alive = true;
        ws._pzp.missedPongs = 0;
    });

    ws.on('close', (code, reason) => {
        clearTimeout(authTimeout);
        _removeClient(ws);
        if (ws._pzp.authenticated) {
            log.info(`Client disconnected: ${ws._pzp.username} (code: ${code})`);
        }
    });

    ws.on('error', (err) => {
        log.error('WebSocket error:', err.message);
    });
}

/**
 * Handle incoming WebSocket message.
 */
async function _handleMessage(ws, rawData, authTimeout) {
    let message;
    try {
        message = JSON.parse(rawData.toString());
    } catch (err) {
        _sendError(ws, 'Invalid JSON');
        return;
    }

    // First message must be auth
    if (!ws._pzp.authenticated) {
        if (message.type === 'auth' && message.token) {
            await _authenticateClient(ws, message.token, authTimeout);
        } else {
            _sendError(ws, 'First message must be auth with token');
            ws.close(4001, 'Authentication required');
        }
        return;
    }

    // A subscription or an open connection is never a durable access grant.
    if (!await _refreshSocketUser(ws)) return;

    // Handle authenticated messages
    switch (message.type) {
        case 'JOIN_DATE':
            if (_isValidDateSubscription(message.date)) {
                ws._pzp.subscribedDates.add(message.date);
            }
            break;

        case 'LEAVE_DATE':
            if (_isValidDateSubscription(message.date)) {
                ws._pzp.subscribedDates.delete(message.date);
            }
            break;

        case 'ping':
            _send(ws, { type: 'pong', timestamp: Date.now() });
            break;

        // Chat channel subscription
        case 'CHAT_JOIN':
            await _handleChatJoin(ws, message.channelId);
            break;

        case 'CHAT_LEAVE':
            _handleChatLeave(ws, message.channelId);
            break;

        case 'CHAT_TYPING':
            await _handleChatTyping(ws, message.channelId);
            break;

        default:
            // Unknown message type — ignore
            break;
    }
}

/**
 * Authenticate client using JWT token.
 */
async function _authenticateClient(ws, token, authTimeout) {
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const accessUser = await loadAuthenticatedUserAccess(decoded, { requireFresh: true });
        clearTimeout(authTimeout);

        ws._pzp.authenticated = true;
        ws._pzp.userId = String(accessUser.id || accessUser.userId || accessUser.sub);
        ws._pzp.username = accessUser.username || accessUser.name || 'unknown';
        ws._pzp.role = accessUser.role || 'viewer';
        ws._pzp.accessUser = accessUser;
        ws._pzp.sessionToken = token;

        // Track client connection
        _addClient(ws);

        // Send welcome message
        _send(ws, {
            type: 'auth:success',
            payload: {
                userId: ws._pzp.userId,
                username: ws._pzp.username,
                connectedClients: getConnectedClientsCount()
            }
        });

        log.info(`Client authenticated: ${ws._pzp.username} (userId: ${ws._pzp.userId})`);
    } catch (err) {
        _sendError(ws, 'Invalid or expired token');
        ws.close(4001, 'Invalid token');
    }
}

async function _refreshSocketUser(ws) {
    if (!ws._pzp?.authenticated || ws.readyState !== 1) return null;
    try {
        const principal = jwt.verify(ws._pzp.sessionToken, JWT_SECRET);
        const user = await loadAuthenticatedUserAccess(principal, { requireFresh: true });
        if (String(user.id) !== ws._pzp.userId) throw new Error('Socket identity changed');
        ws._pzp.username = user.username || user.name || 'unknown';
        ws._pzp.role = user.role;
        ws._pzp.accessUser = user;
        return user;
    } catch (error) {
        if (error.status === 401 || ['TokenExpiredError', 'JsonWebTokenError', 'NotBeforeError'].includes(error.name)) {
            ws.close(4001, 'Session is no longer valid');
        }
        // Database failures deny this delivery. Never reuse the previous user.
        log.warn('WebSocket access refresh denied', { code: error.code || error.name });
        return null;
    }
}

function _isValidDateSubscription(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function _parseChannelId(channelId) {
    if (!['number', 'string'].includes(typeof channelId)) return null;
    const parsed = Number(channelId);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

async function _isChannelMember(channelId, userId) {
    const chat = require('./chatService');
    return chat.isMember(channelId, userId);
}

async function _requireChannelMember(ws, channelId) {
    const parsedChannelId = _parseChannelId(channelId);
    if (!parsedChannelId) {
        _sendError(ws, 'Invalid channel ID');
        return null;
    }

    const isMember = await _isChannelMember(parsedChannelId, ws._pzp.userId);
    if (!isMember) {
        _sendError(ws, 'Not a member of this channel');
        return null;
    }

    if (!await canReceiveEvent(ws._pzp.accessUser, 'chat:joined', {}, { channelId: parsedChannelId, delivery: 'user' })) {
        _sendError(ws, 'Channel access is no longer available');
        return null;
    }

    return parsedChannelId;
}

async function _handleChatJoin(ws, channelId) {
    const parsedChannelId = await _requireChannelMember(ws, channelId);
    if (!parsedChannelId) return;

    ws._pzp.subscribedChannels.add(parsedChannelId);
    _send(ws, {
        type: 'chat:joined',
        payload: { channelId: parsedChannelId }
    });
}

function _handleChatLeave(ws, channelId) {
    const parsedChannelId = _parseChannelId(channelId);
    if (!parsedChannelId) {
        _sendError(ws, 'Invalid channel ID');
        return;
    }

    ws._pzp.subscribedChannels.delete(parsedChannelId);
    _send(ws, {
        type: 'chat:left',
        payload: { channelId: parsedChannelId }
    });
}

async function _handleChatTyping(ws, channelId) {
    const parsedChannelId = await _requireChannelMember(ws, channelId);
    if (!parsedChannelId) return;

    await broadcastToChannel(parsedChannelId, 'chat:typing', {
        channelId: parsedChannelId,
        userId: ws._pzp.userId,
        username: ws._pzp.username
    }, ws._pzp.userId);
}

// ==========================================
// CLIENT TRACKING
// ==========================================

/**
 * Add a client to the tracking map.
 */
function _addClient(ws) {
    const userId = ws._pzp.userId;
    if (!_clients.has(userId)) {
        _clients.set(userId, new Set());
    }

    const userConnections = _clients.get(userId);

    // Enforce max connections per user
    if (userConnections.size >= MAX_CONNECTIONS_PER_USER) {
        // Close the oldest connection
        const oldest = userConnections.values().next().value;
        if (oldest && oldest.readyState === 1) { // OPEN
            _send(oldest, { type: 'error', message: 'Too many connections, closing oldest' });
            oldest.close(4002, 'Too many connections');
        }
        userConnections.delete(oldest);
    }

    userConnections.add(ws);

    // Track presence — broadcast online status if first connection
    if (userConnections.size === 1) {
        _onlineUsers.set(userId, { username: ws._pzp.username, connectedAt: new Date() });
        broadcast('user:online', {
            userId: userId,
            username: ws._pzp.username
        });
    }
}

/**
 * Remove a client from the tracking map.
 */
function _removeClient(ws) {
    const userId = ws._pzp.userId;
    if (!userId) return;

    const userConnections = _clients.get(userId);
    if (userConnections) {
        userConnections.delete(ws);
        if (userConnections.size === 0) {
            _clients.delete(userId);
            _onlineUsers.delete(userId);
            _lastSeen.set(userId, new Date());

            // Update last_seen in DB (fire-and-forget)
            try {
                const { pool } = require('../db');
                pool.query(
                    'UPDATE users SET last_seen_at = NOW() WHERE id = $1',
                    [userId]
                ).catch(() => {});
            } catch (e) { /* ignore */ }

            broadcast('user:offline', {
                userId: userId,
                username: ws._pzp.username,
                lastSeen: new Date().toISOString()
            });
        }
    }
}

/**
 * Get total count of connected (authenticated) clients.
 */
function getConnectedClientsCount() {
    let count = 0;
    for (const connections of _clients.values()) {
        count += connections.size;
    }
    return count;
}

// ==========================================
// BROADCAST
// ==========================================

/**
 * Broadcast an event to all connected clients.
 * @param {string} eventType - Event type (e.g. 'booking:created', 'line:updated', 'settings:updated')
 * @param {object} data - Event payload
 * @param {string|null} [excludeUserId] - User ID to exclude from broadcast (the user who made the change)
 * @param {string|null} [date] - Optional date string (YYYY-MM-DD) to filter by subscribed dates
 */
async function broadcast(eventType, data, excludeUserId, date) {
    if (/^(booking|line|banquet):/.test(String(eventType || ''))) {
        log.error('Blocked protected timeline event through generic broadcast');
        return 0;
    }
    return _dispatch({
        type: eventType, payload: data || {},
        meta: { timestamp: new Date().toISOString(), excludedUser: excludeUserId || null }
    }, {
        excludeUserId, date,
        authorize: (user, snapshot) => canReceiveEvent(user, snapshot.type, snapshot.payload, { delivery: 'broadcast' })
    });
}

// Queue each socket's events in order. Authorization is resolved when the event
// reaches its queue, without reusing permissions from any earlier delivery.
async function _dispatch(message, options = {}) {
    if (!_wss) return 0;
    try {
        const snapshot = JSON.parse(JSON.stringify(message));
        // HR consumers reload their authorized HTTP data. Apply this to every
        // dispatch path so no raw compensation or device fields reach the wire.
        const wireMessage = snapshot.type === 'hr:attendance-updated'
            ? { type: snapshot.type, payload: { date: (snapshot.payload || snapshot.data)?.date }, meta: snapshot.meta }
            : (snapshot.type.startsWith('chat:') ? shapeChatBookingPreviews(snapshot) : snapshot);
        const serialized = JSON.stringify(wireMessage);
        const deliveries = [];
        for (const [userId, connections] of _clients) {
            if (options.userId != null && userId !== String(options.userId)) continue;
            if (options.excludeUserId != null && userId === String(options.excludeUserId)) continue;
            for (const ws of connections) {
                if (ws.readyState !== 1 || !ws._pzp?.authenticated) continue;
                if (options.date && !ws._pzp.subscribedDates.has(options.date)) continue;
                if (options.channelId && !ws._pzp.subscribedChannels.has(Number(options.channelId))) continue;
                const pending = ws._pzp.deliveryQueue.then(async () => {
                    const user = await _refreshSocketUser(ws);
                    if (!user || (options.username != null && user.username !== options.username)) return 0;
                    if (!await options.authorize(user, snapshot)) return 0;
                    if (ws.readyState !== 1) return 0;
                    // A user may leave a subscription while a DB check is pending.
                    if (options.date && !ws._pzp.subscribedDates.has(options.date)) return 0;
                    if (options.channelId && !ws._pzp.subscribedChannels.has(Number(options.channelId))) return 0;
                    jwt.verify(ws._pzp.sessionToken, JWT_SECRET);
                    ws.send(serialized);
                    return 1;
                }).catch(error => {
                    log.warn('WebSocket delivery denied', { eventType: message.type, code: error.code || error.name });
                    return 0;
                });
                ws._pzp.deliveryQueue = pending;
                deliveries.push(pending);
            }
        }
        return (await Promise.all(deliveries)).reduce((sum, count) => sum + count, 0);
    } catch (error) {
        // Producers can dispatch after commit without awaiting the delivery count.
        log.warn('WebSocket dispatch failed', { eventType: message.type, code: error.code || error.name });
        return 0;
    }
}

/** Send a business invalidation through the same fresh authorization boundary. */
async function broadcastBusinessEvent(eventType, data, options = {}) {
    const accessOptions = { businessContext: options.businessContext, page: options.page, delivery: 'broadcast' };
    const envelope = options.envelope === 'data' ? 'data' : 'payload';
    const message = options.envelope === 'data'
        ? { type: eventType, data }
        : { type: eventType, payload: data, meta: { timestamp: new Date().toISOString() } };
    return _dispatch(message, {
        excludeUserId: options.excludeUserId,
        authorize: (user, snapshot) => canReceiveEvent(user, snapshot.type, snapshot[envelope], accessOptions)
    });
}

function _timelineEventPayload(eventType, audience, options = {}) {
    const date = String(audience?.date || '').trim();
    const businessContext = String(
        audience?.businessContext
        || audience?.business_context
        || options.businessContext
        || ''
    ).trim();
    const updatedAt = audience?.updatedAt
        || audience?.updated_at
        || options.updatedAt
        || new Date().toISOString();
    return { date, businessContext, eventType, updatedAt };
}

async function _broadcastAuthorizedTimelineEvent(eventType, audience, excludeUserId, options = {}) {
    if (!_wss) return 0;
    const payload = _timelineEventPayload(eventType, audience, options);
    if (!_isValidDateSubscription(payload.date) || !payload.businessContext) {
        log.error('Blocked timeline event: audience is incomplete');
        return 0;
    }
    const visibilityBookings = (Array.isArray(options.visibilityBookings) ? options.visibilityBookings : [audience])
        .map(booking => ({ ...booking }));
    const bookingVisibility = Boolean(options.bookingVisibility);
    return _dispatch({
        type: eventType, payload: options.payload(payload),
        meta: { timestamp: new Date().toISOString() }
    }, {
        excludeUserId, date: payload.date,
        authorize: async user => {
            const accessUser = await loadBusinessEventUser(user, payload.businessContext);
            if (!accessUser || !canViewTimelinePage(accessUser, payload.businessContext)) return false;
            return !bookingVisibility || visibilityBookings.some(booking => canViewTimelineBooking(accessUser, booking));
        }
    });
}

async function broadcastBookingEvent(eventType, booking, excludeUserId, options = {}) {
    if (!String(eventType || '').startsWith('booking:')) {
        log.error(`Blocked invalid booking event type: ${eventType}`);
        return 0;
    }
    const id = booking?.id ?? booking?.bookingId ?? booking?.booking_id;
    if (id == null || id === '') {
        log.error(`Blocked ${eventType}: booking audience has no id`);
        return 0;
    }
    // The header and the cards of the event chat are read again by whoever has them open.
    if (_wss) require('./chatCards/cards').announceBookingSoon(booking.linkedTo || booking.linked_to || id);
    const previousBookings = Array.isArray(options.previousBooking)
        ? options.previousBooking
        : (options.previousBooking ? [options.previousBooking] : []);
    const audienceGroups = new Map();
    [booking, ...previousBookings].forEach(state => {
        if (!state) return;
        const normalizedState = {
            ...state,
            businessContext: state.businessContext || state.business_context || options.businessContext
        };
        const payload = _timelineEventPayload(eventType, normalizedState, options);
        const key = `${payload.businessContext}::${payload.date}`;
        if (!audienceGroups.has(key)) {
            audienceGroups.set(key, { state: normalizedState, visibilityBookings: [] });
        }
        audienceGroups.get(key).visibilityBookings.push(normalizedState);
    });

    let sent = 0;
    for (const group of audienceGroups.values()) {
        sent += await _broadcastAuthorizedTimelineEvent(eventType, group.state, excludeUserId, {
            ...options,
            updatedAt: booking.updatedAt || booking.updated_at || options.updatedAt,
            bookingVisibility: true,
            visibilityBookings: group.visibilityBookings,
            payload: payload => ({ id, ...payload })
        });
    }
    return sent;
}

async function broadcastLineEvent(eventType, lineAudience, excludeUserId, options = {}) {
    const safeEventType = String(eventType || '');
    if (!safeEventType.startsWith('line:') && safeEventType !== 'timeline:roster-updated') {
        log.error(`Blocked invalid line event type: ${eventType}`);
        return 0;
    }
    return _broadcastAuthorizedTimelineEvent(eventType, lineAudience, excludeUserId, {
        ...options,
        bookingVisibility: false,
        payload: payload => payload
    });
}

async function broadcastBanquetEvent(eventType, banquetAudience, excludeUserId = null, options = {}) {
    const safeEventType = String(eventType || '');
    if (!safeEventType.startsWith('banquet:')) {
        log.error(`Blocked invalid banquet event type: ${eventType}`);
        return 0;
    }
    const groupId = String(
        banquetAudience?.groupId
        || banquetAudience?.group_id
        || banquetAudience?.id
        || ''
    ).trim();
    if (!groupId) {
        log.error(`Blocked ${eventType}: banquet audience has no groupId`);
        return 0;
    }
    const visibilityBooking = options.visibilityBooking || banquetAudience?.primaryBooking || null;
    if (!visibilityBooking) {
        log.error(`Blocked ${eventType}: banquet audience has no visibility booking`);
        return 0;
    }
    try {
        return _broadcastAuthorizedTimelineEvent(eventType, banquetAudience, excludeUserId, {
            ...options,
            bookingVisibility: true,
            visibilityBookings: [visibilityBooking],
            payload: payload => ({
                groupId,
                ...payload,
                ...(options.extraPayload && typeof options.extraPayload === 'object' ? options.extraPayload : {})
            })
        });
    } catch (err) {
        log.error(`Banquet broadcast [${eventType}] failed:`, err.message);
        return 0;
    }
}

/**
 * Send a message to a specific user (all their connections).
 * @param {string} userId - Target user ID
 * @param {string} eventType - Event type
 * @param {object} data - Event payload
 */
async function sendToUser(userId, eventType, data) {
    if (!['number', 'string'].includes(typeof userId) || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return 0;
    return _dispatch({
        type: eventType, payload: data || {}, meta: { timestamp: new Date().toISOString() }
    }, {
        userId,
        authorize: (user, snapshot) => canReceiveEvent(user, snapshot.type, snapshot.payload, { delivery: 'user' })
    });
}

/**
 * Broadcast to all clients subscribed to a specific chat channel.
 * @param {number} channelId - Target channel ID
 * @param {string} eventType - Event type (e.g. 'chat:message')
 * @param {object} data - Event payload
 * @param {string|null} [excludeUserId] - User ID to exclude
 */
async function broadcastToChannel(channelId, eventType, data, excludeUserId, audience = null) {
    const parsedChannelId = _parseChannelId(channelId);
    if (!parsedChannelId) return 0;
    return _dispatch({
        type: eventType, payload: data || {}, meta: { timestamp: new Date().toISOString() }
    }, {
        channelId: parsedChannelId, excludeUserId,
        authorize: (user, snapshot) => (!audience || audience.has(Number(user.id)))
            && canReceiveEvent(user, snapshot.type, snapshot.payload, { delivery: 'channel', channelId: parsedChannelId })
    });
}

/**
 * Send a message to a specific user by username (all their connections).
 * Useful for Kleshnya webhook where we know username but not userId.
 * @param {string} username - Target username
 * @param {string} eventType - Event type
 * @param {object} data - Event payload
 */
async function sendToUsername(username, eventType, data) {
    if (typeof username !== 'string' || !username.trim()) return 0;
    return _dispatch({
        type: eventType, payload: data || {}, meta: { timestamp: new Date().toISOString() }
    }, {
        username,
        authorize: (user, snapshot) => canReceiveEvent(user, snapshot.type, snapshot.payload, { delivery: 'username' })
    });
}

// ==========================================
// HEARTBEAT
// ==========================================

/**
 * Ping all clients and disconnect stale ones.
 */
async function _heartbeat() {
    if (!_wss) return;

    // v38.4.0: Snapshot entries to prevent iterator invalidation during cleanup
    const snapshot = Array.from(_clients.entries());
    for (const [userId, connections] of snapshot) {
        const deadClients = [];
        for (const ws of connections) {
            if (!await _refreshSocketUser(ws)) continue;
            if (!ws._pzp.alive) {
                ws._pzp.missedPongs++;
                if (ws._pzp.missedPongs >= MAX_MISSED_PONGS) {
                    log.info(`Client ${ws._pzp.username} missed ${MAX_MISSED_PONGS} pongs, disconnecting`);
                    deadClients.push(ws);
                    continue;
                }
            }

            ws._pzp.alive = false;
            try {
                ws.ping();
            } catch (err) {
                deadClients.push(ws);
            }
        }
        // Clean up dead clients after iteration
        for (const ws of deadClients) {
            ws.terminate();
            _removeClient(ws);
        }
    }
}

// ==========================================
// UTILITY
// ==========================================

/**
 * Send a JSON message to a specific WebSocket.
 */
function _send(ws, obj) {
    if (ws.readyState === 1) {
        try {
            ws.send(JSON.stringify(obj));
        } catch (err) {
            log.error('Send error:', err.message);
        }
    }
}

/**
 * Send an error message to a specific WebSocket.
 */
function _sendError(ws, message) {
    _send(ws, { type: 'error', message: message });
}

/**
 * Get the WebSocket server instance (for testing or shutdown).
 */
function getWSS() {
    return _wss;
}

// ==========================================
// EXPORTS
// ==========================================

/**
 * Get list of currently online user IDs.
 */
function getOnlineUserIds() {
    return Array.from(_onlineUsers.keys());
}

/**
 * Get last seen time for a user.
 */
function getLastSeen(userId) {
    return _lastSeen.get(String(userId)) || null;
}

module.exports = {
    initWebSocket,
    broadcast,
    broadcastBusinessEvent,
    broadcastBookingEvent,
    broadcastBanquetEvent,
    broadcastLineEvent,
    broadcastToChannel,
    sendToUser,
    sendToUsername,
    getConnectedClientsCount,
    getWSS,
    getOnlineUserIds,
    getLastSeen
};
