/**
 * routes/chat.js — Team messenger REST API
 */
const router = require('express').Router();
const crypto = require('crypto');
const path = require('node:path');
const multer = require('multer');
const chat = require('../services/chatService');
const { broadcastToChannel, sendToUser } = require('../services/websocket');
const {
    prepareChatUploadBlob,
    readChatUploadBlobByPath,
    validateChatUploadFile,
    buildChatUploadBlobFallbackHandler,
    MAX_CHAT_VIDEO_UPLOAD_BYTES
} = require('../services/chatUploadStorage');
const { runChatMessageEffects } = require('../services/chatMessageEffects');
const { getChatFeatures } = require('../config/chatPilot');
const { buildStickerPackList } = require('../services/chatStickerPacks');
const { resolveClientMessageContentType } = require('../services/chatMessageContentType');
const { resolveCatalogMessage } = require('../services/chatMediaCatalog');
const {
    pickClientMetadata, forwardedSourceId, isLiveMessage, describeForwardedSource, loadForwardedSource, isShortEmoji
} = require('../services/chatMessageMetadata');
const { createLogger } = require('../utils/logger');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const dashboardAssistant = require('../services/dashboardAssistant');
const { callUnifiedChatCompletion } = require('../services/ai-config');
const { emitTaskCreatedNotificationOutboxEvent } = require('../services/notificationOutbox');
const { buildTaskVisibilityScope, canUseTaskRouteCapability } = require('../services/taskPolicy');
const { canViewTimelinePage } = require('../services/timelineContext');
const { loadGameZoneAccess } = require('../services/gameZoneAccess');
const { userBusinessModuleState } = require('../services/businessModuleRegistry');
const { resolveCapability } = require('../services/accountAccessPolicy');

const { requireAction, authenticateToken } = require('../middleware/auth');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { listChannelSubstitutions } = require('../services/staffSubstitutionChannelReadModel');
const { describeChatMessageTask } = require('../services/chatMessageTask');
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');
const { positiveId, canReadParkChatBooking, canReadParkChatChannel, loadReadableParkChatChannelIds, requireParkChatUpload, projectParkChatResponse } = require('../services/parkChatAccess');
const {
    parseScheduledContent, parseScheduledTime, mapScheduledRow, rescheduleScheduledChatMessage, cancelScheduledChatMessage
} = require('../services/chatScheduledAccess');
const { requireParkWorkModule, loadParkWorkParticipantIds, loadParkWorkParticipants } = require('../services/parkWorkModuleAccess');
const { deliverChatReadEvent } = require('../services/chatReadEvents');
const { listArchivedChannels, restoreChannel, notifyChannelArchiveChange } = require('../services/chatChannelArchive');

const log = createLogger('ChatAPI');

// All chat routes require authentication and /chat page-level access.
router.use(authenticateToken);
router.use(requireAction('chat.access'));
router.use((req, res, next) => {
    if (require('../services/accountAccessPolicy').resolveCapability(req.user, '/chat', { type: 'page' }).allowed) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
});
router.use(requireLegacyBusinessSurface('chat'));
router.use(requireParkWorkModule('chat'));
router.use(loadGameZoneAccess);
router.use((req, res, next) => { res.locals.parkChatActor = req.user; next(); });
router.use((req, res, next) => {
    const json = res.json.bind(res);
    res.json = value => {
        projectParkChatResponse(require('../db').pool, req.user, value).then(projected => {
            if (!res.headersSent) json(projected);
        }).catch(() => {
            if (!res.headersSent) { res.status(503); json({ error: 'chat_projection_unavailable' }); }
        });
        return res;
    };
    next();
});

// Browser fetches use the existing API bearer/refresh path; no token in URLs or new cookie/session.
const privateUploads = require('express').Router();
privateUploads.use(requireParkChatUpload(require('../db').pool, log));
privateUploads.get('/*', buildChatUploadBlobFallbackHandler(require('../db').pool, log));
privateUploads.use(require('express').static(path.join(__dirname, '..', 'uploads', 'chat'), {
    setHeaders(res) { res.setHeader('Cache-Control', 'private, no-store'); }
}));
privateUploads.use((_req, res) => res.status(404).json({ error: 'chat_upload_not_found' }));
router.use('/uploads', privateUploads);

async function hasParkChatTarget(value) {
    const id = positiveId(value);
    return id !== null && (await loadParkWorkParticipantIds(require('../db').pool, 'chat', [id])).has(id);
}

// Chat message rate limiter: max 1 msg per 500ms per user, 60 msgs/min per channel
const _chatRateLimits = new Map(); // userId → { lastSent, channelCounts: Map<channelId, {count, resetAt}> }

// Files, threads, polls and self-destruct messages are limited per minute only (pause: false):
// an album is several uploads in a row.
function _checkChatRateLimit(userId, channelId, { pause = true } = {}) {
    const now = Date.now();
    if (!_chatRateLimits.has(userId)) {
        _chatRateLimits.set(userId, { lastSent: 0, channelCounts: new Map() });
    }
    const userLimit = _chatRateLimits.get(userId);

    // Per-user throttle: 500ms between messages
    if (pause && now - userLimit.lastSent < 500) {
        return 'Зачекайте перед наступним повідомленням';
    }

    // Per-channel limit: 60 messages per minute
    let chLimit = userLimit.channelCounts.get(channelId);
    if (!chLimit || now > chLimit.resetAt) {
        chLimit = { count: 0, resetAt: now + 60000 };
        userLimit.channelCounts.set(channelId, chLimit);
    }
    if (chLimit.count >= 60) {
        return 'Ліміт повідомлень у каналі (60/хв). Зачекайте.';
    }

    if (pause) userLimit.lastSent = now;
    chLimit.count++;
    return null;
}

function respondIfTooManyMessages(userId, channelId, res) {
    const message = _checkChatRateLimit(userId, channelId, { pause: false });
    if (!message) return false;
    res.status(429).json({ error: message, code: 'rate_limited' });
    return true;
}

const CHAT_TEXT_MAX = 4000;

/** Trimmed message text, or null after a 400 answer: the same rule for every way of sending. */
function readMessageText(value, res) {
    if (typeof value !== 'string' || !value.trim()) {
        res.status(400).json({ error: 'Message content is required' });
        return null;
    }
    if (value.length > CHAT_TEXT_MAX) {
        res.status(400).json({ error: 'Message too long (max 4000 chars)' });
        return null;
    }
    return value.trim();
}

// Cleanup rate limit maps every 5 minutes
const _chatRateLimitCleanup = setInterval(() => {
    const now = Date.now();
    for (const [userId, data] of _chatRateLimits) {
        const counting = [...data.channelCounts.values()].some(limit => now <= limit.resetAt);
        if (now - data.lastSent > 120000 && !counting) {
            _chatRateLimits.delete(userId);
        }
    }
}, 300000);
if (_chatRateLimitCleanup.unref) _chatRateLimitCleanup.unref();

// Web Push (VAPID setup and privacy-safe payloads) lives in services/chatPush.js.
const {
    sendPushToChannel, initChatPush, getPublicVapidKey, checkSubscription, sendTestPush, getPushStatus,
    isPushSubscription
} = require('../services/chatPush');
initChatPush();

// File upload config
const chatUpload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8', // browsers send file names in UTF-8; the default turns «Меню.txt» into mojibake
    // Upper bound for any upload (videos); the per-type limit is checked in chatUploadStorage.
    limits: { fileSize: MAX_CHAT_VIDEO_UPLOAD_BYTES || 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        try {
            validateChatUploadFile(file);
            cb(null, true);
        } catch (err) {
            return cb(err);
        }
    }
});

function handleChatUpload(req, res, next) {
    chatUpload.single('file')(req, res, (err) => {
        if (!err) return next();
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : (err.statusCode || 400);
        const message = err.code === 'LIMIT_FILE_SIZE'
            ? 'Файл завеликий: можна до 10 МБ'
            : err.message;
        res.status(status).json({ error: message || 'Unsupported file upload' });
    });
}

function getCurrentUserId(req) {
    return req.user.id || req.user.userId;
}

function parseId(value) {
    const id = parseInt(value, 10);
    return Number.isNaN(id) ? null : id;
}

function buildChatReminderSourceId(messageId, userId, remindAtIso) {
    const digest = crypto
        .createHash('sha1')
        .update(`${messageId}:${userId}:${remindAtIso}`)
        .digest('hex')
        .slice(0, 32);
    return `chat-rem:${digest}`;
}

async function createChatReminderTask({ pool, message, user, remindAtIso }) {
    const userId = user.id || user.userId;
    const sourceId = buildChatReminderSourceId(message.id, userId, remindAtIso);
    const titleText = String(message.content || '').slice(0, 80);
    const title = `⏰ Нагадування: "${titleText}"`;
    const description = `Нагадування з чату (канал #${message.channel_id}, msg #${message.id})`;
    const controlPolicy = JSON.stringify({
        reminder_minutes: [60, 30, 10],
        escalation_after_minutes: 120
    });
    const createdBy = user.username || user.name || String(userId);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
            ['chat_reminder', sourceId]
        );

        const existing = await client.query(`
            SELECT id
            FROM tasks
            WHERE source_type = 'chat_reminder'
              AND source_id = $1
              AND COALESCE(status, 'todo') NOT IN ('done', 'archived', 'cancelled')
            ORDER BY id DESC
            LIMIT 1
        `, [sourceId]);

        if (existing.rows.length > 0) {
            await client.query('COMMIT');
            return { taskId: existing.rows[0].id, sourceId, duplicate: true };
        }

        const taskRes = await client.query(`
            INSERT INTO tasks (
                title, description, deadline, priority, status, assigned_to, owner, owner_user_id,
                created_by, created_by_user_id, category, task_type, dependency_ids, control_policy,
                source_type, source_id, type, task_mode, task_kind, visibility, workflow_state,
                remind_at, source_module
            )
            VALUES (
                $1, $2, $3, 'normal', 'todo', $4, $4, $5,
                $4, $5, 'admin', 'human', ARRAY[]::INTEGER[], $6::jsonb,
                'chat_reminder', $7, 'manual', 'personal', 'reminder', 'private', 'inbox',
                $3, 'chat'
            )
            RETURNING *
        `, [title, description, remindAtIso, createdBy, userId, controlPolicy, sourceId]);

        const task = taskRes.rows[0];
        const taskId = task.id;
        await emitTaskCreatedNotificationOutboxEvent(task, { pool: client });
        await client.query(`
            INSERT INTO task_logs (task_id, action, old_value, new_value, actor)
            VALUES ($1, $2, $3, $4, $5)
        `, [
            taskId,
            'created_from_chat_reminder',
            null,
            JSON.stringify({ message_id: message.id, channel_id: message.channel_id, remind_at: remindAtIso, source_id: sourceId }),
            createdBy
        ]);

        await client.query('COMMIT');
        return { taskId, sourceId, duplicate: false };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function requireChannelMemberOrRespond(channelId, userId, res) {
    const actor = res.locals?.parkChatActor;
    if (Number(actor?.id) !== Number(userId)
        || !await canReadParkChatChannel(require('../db').pool, actor, channelId)) {
        res.status(403).json({ error: 'Not a member of this channel' });
        return false;
    }
    return true;
}

// Manual chat blocks (chat_mutes rows written by admins and directors) still apply.
// Automatic moderation (guardian text checks, auto-mutes) is off for every send path.
function formatChatBlockUntil(value) {
    try {
        return new Date(value).toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
    } catch (_) {
        return '';
    }
}

async function respondIfChatBlocked(channelId, userId, res) {
    if (typeof chat.getActiveChatBlock !== 'function') return false;
    const block = await chat.getActiveChatBlock(channelId, userId);
    if (!block) return false;
    const until = formatChatBlockUntil(block.mutedUntil);
    res.status(403).json({
        error: 'Вас тимчасово обмежено в цьому чаті' + (until ? ' до ' + until : '') + '.',
        code: 'chat_muted',
        mutedUntil: block.mutedUntil
    });
    return true;
}

// Validates a client message key; answers 400 and returns undefined when it is unusable.
function readClientMessageId(value, res) {
    try {
        return typeof chat.normalizeClientMessageId === 'function'
            ? chat.normalizeClientMessageId(value)
            : (value ? String(value) : null);
    } catch (err) {
        res.status(400).json({ error: 'Invalid clientMessageId', code: 'invalid_client_message_id' });
        return undefined;
    }
}

async function findDuplicateClientMessage(channelId, userId, clientMessageId) {
    if (!clientMessageId || typeof chat.findExistingClientMessage !== 'function') return null;
    return chat.findExistingClientMessage(channelId, userId, clientMessageId);
}

// AC-19: channel membership and channel settings are managed by holders of
// chat.channels.manage or by the channel's creator (chat_channels.created_by).
// Plain membership is never enough to add or remove other people.
const CHAT_GUARDIAN_USERNAME = 'guardian';

function canManageAllChatChannels(user) {
    return resolveCapability(user, 'chat.channels.manage').allowed === true;
}

function isChatChannelOwner(channel, userId) {
    const ownerId = positiveId(channel?.created_by ?? channel?.createdBy);
    return Boolean(ownerId) && ownerId === positiveId(userId);
}

function isPrivateChatChannel(channel) {
    return channel?.is_dm === true || channel?.isDm === true || channel?.type === 'assistant' || channel?.type === 'dm';
}

function canManageChatChannel(user, channel) {
    if (!channel || isPrivateChatChannel(channel)) return false;
    return canManageAllChatChannels(user) || isChatChannelOwner(channel, user?.id || user?.userId);
}

// AC-20: moderating other people's messages is the chat.messages.moderate
// registry right (default creator, director, admin), never a primary-role check.
function canModerateChatMessages(user) {
    return resolveCapability(user, 'chat.messages.moderate').allowed === true;
}

// Announce-channel posting (AC-20/AC-37): chat.announcements.post, or moderation rights.
function canPostChatAnnouncements(user) {
    return canModerateChatMessages(user) || resolveCapability(user, 'chat.announcements.post').allowed === true;
}

// Owner decision 2026-12-19: in a group or channel only the message's author or a moderator
// pins and unpins it. In a private dialog both people may.
async function respondIfPinForbidden(user, channelId, message, res) {
    if (Number(message.user_id) === Number(user.id || user.userId) || canModerateChatMessages(user)) return false;
    if (isPrivateChatChannel(await chat.getChannelById(channelId))) return false;
    res.status(403).json({
        error: 'Закріплювати й відкріплювати повідомлення тут можуть лише його автор або модератор.',
        code: 'chat_pin_forbidden'
    });
    return true;
}

async function requireChannelMember(req, res, next) {
    try {
        const channelId = parseId(req.params.id);
        if (!channelId) return res.status(400).json({ error: 'Invalid channel ID' });

        const userId = getCurrentUserId(req);
        if (!await requireChannelMemberOrRespond(channelId, userId, res)) return;

        req.chatChannelId = channelId;
        next();
    } catch (err) {
        log.error('Chat membership guard error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
}

async function getMessageForChannelMember(messageId, userId, res, { allowOwnScheduled = false } = {}) {
    if (!messageId) {
        res.status(400).json({ error: 'Invalid message ID' });
        return null;
    }
    const msg = await chat.getMessageById(messageId);
    if (!msg || (msg.is_scheduled === true && !(allowOwnScheduled && Number(msg.user_id) === Number(userId))) || msg.deleted_at
        || (msg.expires_at && new Date(msg.expires_at).getTime() <= Date.now())) {
        res.status(404).json({ error: 'Message not found' });
        return null;
    }
    if (!await requireChannelMemberOrRespond(msg.channel_id, userId, res)) return null;
    return msg;
}

async function getPollForChannelMember(pollId, userId, res) {
    if (!pollId) {
        res.status(400).json({ error: 'Invalid poll ID' });
        return null;
    }
    const pool = require('../db').pool;
    const pollResult = await pool.query('SELECT * FROM chat_polls WHERE id = $1', [pollId]);
    if (pollResult.rows.length === 0) {
        res.status(404).json({ error: 'Опитування не знайдено' });
        return null;
    }
    const poll = pollResult.rows[0];
    if (!await requireChannelMemberOrRespond(poll.channel_id, userId, res)) return null;
    return { poll, pool };
}

function getPollOptions(poll) {
    return typeof poll.options === 'string' ? JSON.parse(poll.options) : poll.options;
}

function buildProvisioningSlug(prefix, value) {
    const raw = String(value || '').trim();
    const digest = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8);
    const normalized = raw
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/-+/g, '-') || digest;
    const maxBaseLength = Math.max(1, 50 - prefix.length - digest.length - 2);
    return `${prefix}-${normalized.slice(0, maxBaseLength)}-${digest}`;
}

function readInsertedFlag(row) {
    return row?.inserted === true || row?.inserted === 't' || row?.inserted === 'true';
}

async function provisionBookingChatChannel({ pool, bookingId, userId, actor }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const existing = await client.query(`
            SELECT *
            FROM chat_channels
            WHERE linked_booking_id = $1
              AND COALESCE(is_archived, false) = false
            ORDER BY id ASC
            LIMIT 1
            FOR UPDATE
        `, [bookingId]);
        if (existing.rows.length > 0) {
            await client.query('COMMIT');
            return { channel: existing.rows[0], isNew: false, existingByLink: true };
        }

        const bookingParams = [bookingId];
        const bookingScope = getVisibleBookingScope(actor, bookingParams, 'b');
        const booking = await client.query(
            `SELECT b.id, b.date, b.program_name, b.label
             FROM bookings b
             WHERE b.id = $1 AND b.business_context = 'event_genix'
             ${bookingScope.sql}`,
            bookingParams
        );
        if (!booking.rowCount) {
            await client.query('ROLLBACK');
            return { notFound: true };
        }

        const b = booking.rows[0];
        const slug = buildProvisioningSlug('bk', bookingId);
        const name = `🎉 ${b.date} ${b.program_name || bookingId}`;
        const description = `Координація: ${b.label || bookingId}`;
        const inserted = await client.query(`
            INSERT INTO chat_channels (slug, name, description, type, linked_booking_id, created_by)
            VALUES ($1, $2, $3, 'booking', $4, $5)
            ON CONFLICT (slug) DO UPDATE SET
                linked_booking_id = COALESCE(chat_channels.linked_booking_id, EXCLUDED.linked_booking_id),
                type = CASE
                    WHEN chat_channels.type IS NULL OR chat_channels.type = 'general' THEN EXCLUDED.type
                    ELSE chat_channels.type
                END,
                updated_at = NOW()
            RETURNING *, (xmax = 0) AS inserted
        `, [slug, name, description, bookingId, userId]);
        const channel = inserted.rows[0];
        await client.query(
            'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT (channel_id, user_id) DO NOTHING',
            [channel.id, userId]
        );

        await client.query('COMMIT');
        return { channel, isNew: readInsertedFlag(channel), existingByLink: false };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function provisionRoomChatChannel({ pool, lineId, userId }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const existing = await client.query(`
            SELECT *
            FROM chat_channels
            WHERE line_id = $1
              AND type = 'room'
              AND COALESCE(is_archived, false) = false
            ORDER BY id ASC
            LIMIT 1
            FOR UPDATE
        `, [lineId]);
        if (existing.rows.length > 0) {
            await client.query('COMMIT');
            return { channel: existing.rows[0], isNew: false, existingByLine: true };
        }

        const slug = buildProvisioningSlug('room', lineId);
        const inserted = await client.query(`
            INSERT INTO chat_channels (slug, name, type, line_id, description, created_by)
            VALUES ($1, $2, 'room', $3, $4, $5)
            ON CONFLICT (slug) DO UPDATE SET
                line_id = COALESCE(chat_channels.line_id, EXCLUDED.line_id),
                type = CASE
                    WHEN chat_channels.type IS NULL OR chat_channels.type = 'general' THEN EXCLUDED.type
                    ELSE chat_channels.type
                END,
                updated_at = NOW()
            RETURNING *, (xmax = 0) AS inserted
        `, [slug, `🏠 ${lineId}`, lineId, `Хронологія кімнати ${lineId}`, userId]);
        const channel = inserted.rows[0];
        await client.query(
            'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT (channel_id, user_id) DO NOTHING',
            [channel.id, userId]
        );

        await client.query('COMMIT');
        return { channel, isNew: readInsertedFlag(channel), existingByLine: false };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// GET /api/chat/channels — list user's channels + unread counts
router.get('/channels', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        if (req.query.accessProbe !== '1') await chat.ensureDefaultMemberships(userId);
        const allowed = await loadReadableParkChatChannelIds(require('../db').pool, req.user);
        const channels = await chat.getChannels(userId, [...allowed]);
        const manageAll = canManageAllChatChannels(req.user);
        res.json(channels.filter(channel => allowed.has(Number(channel.id))).map(channel => ({
            ...channel,
            canManage: !isPrivateChatChannel(channel) && (manageAll || isChatChannelOwner(channel, userId))
        })));
    } catch (err) {
        log.error('Error fetching channels', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/channels/:id/messages — paginated messages
router.get('/channels/:id/messages', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const channelId = parseInt(req.params.id, 10);
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });

        if (!await canReadParkChatChannel(require('../db').pool, req.user, channelId)) {
            return res.status(403).json({ error: 'Not a member of this channel' });
        }

        const before = req.query.before ? parseInt(req.query.before, 10) : undefined;
        const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

        const messages = await chat.getChannelMessages(channelId, userId, { before, limit });
        res.json(messages);
    } catch (err) {
        log.error('Error fetching messages', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/features — chat behaviour flags for the signed-in user (config/chatPilot.js)
router.get('/features', (req, res) => {
    res.json(getChatFeatures(req.user));
});

// POST /api/chat/channels/:id/messages — send message
router.post('/channels/:id/messages', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const channelId = parseInt(req.params.id, 10);
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });

        const { replyTo, clientMessageId } = req.body;
        let { content, metadata } = req.body;
        if (metadata !== undefined && metadata !== null && (typeof metadata !== 'object' || Array.isArray(metadata)
            || Object.hasOwn(metadata, 'file') || Object.hasOwn(metadata, 'bookingPreview')
            || Object.hasOwn(metadata, 'catalogMedia'))) {
            return res.status(400).json({ error: 'Attachment and booking metadata are server-owned' });
        }
        const forwardedId = forwardedSourceId(metadata);
        metadata = pickClientMetadata(metadata);
        // Built-in sticker/GIF: the client names a catalog ID, the server decides the rest.
        const catalogMediaId = req.body.catalogMediaId;
        let catalogContentType = null;
        if (catalogMediaId !== undefined && catalogMediaId !== null) {
            const catalogMessage = resolveCatalogMessage(req.body.contentType, catalogMediaId);
            if (!catalogMessage.ok) return res.status(400).json({ error: catalogMessage.error });
            content = catalogMessage.content;
            metadata = { ...(metadata || {}), catalogMedia: catalogMessage.catalogMedia };
            catalogContentType = catalogMessage.contentType;
        }
        if (!content || typeof content !== 'string' || !content.trim()) {
            return res.status(400).json({ error: 'Message content is required' });
        }
        if (content.length > 4000) {
            return res.status(400).json({ error: 'Message too long (max 4000 chars)' });
        }
        // For everyone: a new sticker is a catalog ID or an emoji, never an outside image link.
        // GIPHY GIF links stay valid for old clients; old messages keep rendering as stored.
        let contentType = catalogContentType
            || resolveClientMessageContentType(req.body.contentType, content.trim(), { allowExternalSticker: false });
        if (!contentType) {
            return res.status(400).json({ error: 'Invalid GIF or sticker content' });
        }
        const clientKey = readClientMessageId(clientMessageId, res);
        if (clientKey === undefined) return;

        if (!await canReadParkChatChannel(require('../db').pool, req.user, channelId)) {
            return res.status(403).json({ error: 'Not a member of this channel' });
        }

        // A resend of a stored message is answered before rate limits and side effects.
        const existing = await findDuplicateClientMessage(channelId, userId, clientKey);
        if (existing) return res.status(200).json(existing);

        // Rate limiting
        const rateLimitMsg = _checkChatRateLimit(userId, channelId);
        if (rateLimitMsg) {
            return res.status(429).json({ error: rateLimitMsg, code: 'rate_limited' });
        }

        if (replyTo != null) {
            if (!await findLiveReply(replyTo, channelId)) return res.status(400).json(REPLY_UNAVAILABLE);
        }

        // v33.7.0: Announce mode — only admins can write
        const pool = require('../db').pool;
        const chAnnounce = await pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [channelId]);
        if (chAnnounce.rows[0]?.is_announce === true) {
            if (!canPostChatAnnouncements(req.user)) {
                return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
            }
        }

        if (await respondIfChatBlocked(channelId, userId, res)) return;

        // A forwarded message repeats its source: the text, the author and the channel come from the
        // database. Without access to the source it is sent as the sender's own text, with no label.
        const forwardedSource = await loadForwardedSource(pool, req.user, forwardedId, chat.getMessageById);
        if (forwardedSource) {
            const sourceText = String(forwardedSource.content || '').trim();
            const sameMedia = catalogMediaId && forwardedSource.metadata?.catalogMedia?.id === catalogMediaId;
            if (sameMedia || (!catalogMediaId && sourceText)) {
                if (!catalogMediaId) {
                    content = sourceText;
                    contentType = resolveClientMessageContentType(forwardedSource.content_type, sourceText) || 'text';
                }
                metadata = { ...(metadata || {}), forwarded: await describeForwardedSource(pool, forwardedSource) };
            }
        }

        const { message, mentionedUserIds, duplicate } = await chat.sendMessage(channelId, userId, {
            content: content.trim(),
            replyTo: replyTo || null,
            clientMessageId: clientKey,
            metadata: metadata || null,
            contentType
        });
        // A concurrent request stored this key first: same answer, no second broadcast.
        if (duplicate) return res.status(200).json(message);

        // Track activity stats (fire-and-forget)
        chat.updateActivityStats(userId, 'messages_sent').catch(() => {});
        if (replyTo) chat.updateActivityStats(userId, 'replies_sent').catch(() => {});

        // Broadcast to channel members via WebSocket (fire-and-forget after commit)
        // Sent to the author too: their other tabs/devices show it; the sending tab dedupes by id.
        broadcastToChannel(channelId, 'chat:message', {
            channelId,
            message
        });

        // Push notifications for offline users (fire-and-forget)
        sendPushToChannel(channelId, userId, message.displayName || message.username, message.content);

        // Mentions, booking card, bot answer and link preview: the response does not wait for them.
        runChatMessageEffects({ channelId, message, actor: req.user, mentionedUserIds });

        res.status(201).json(message);
    } catch (err) {
        if (err?.code === 'reply_unavailable') return res.status(400).json(REPLY_UNAVAILABLE);
        if (err && err.statusCode === 400) return res.status(400).json({ error: err.message });
        log.error('Error sending message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// The client offers to send without the quote (or go back to the draft) on this code.
const REPLY_UNAVAILABLE = Object.freeze({
    error: 'Повідомлення, на яке ти відповідаєш, видалене або недоступне. Прибери цитату й надішли ще раз.',
    code: 'reply_unavailable'
});

/** The id of the quoted message when it is live and belongs to the channel, or null. */
async function findLiveReply(replyTo, channelId) {
    const replyId = positiveId(replyTo);
    const parent = replyId && await chat.getMessageById(replyId);
    return isLiveMessage(parent) && Number(parent.channel_id) === channelId ? replyId : null;
}

// POST /api/chat/channels/:id/upload — upload file to channel
router.post('/channels/:id/upload', requireChannelMember, handleChatUpload, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        if (isNaN(channelId) || !req.file) {
            return res.status(400).json({ error: 'Invalid channel ID or missing file' });
        }

        const clientKey = readClientMessageId(req.body.clientMessageId, res);
        if (clientKey === undefined) return;
        const existing = await findDuplicateClientMessage(channelId, userId, clientKey);
        if (existing) return res.status(200).json(existing);

        const announce = await require('../db').pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [channelId]);
        if (announce.rows[0]?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
        }
        if (await respondIfChatBlocked(channelId, userId, res)) return;

        // A form field is a string: an empty one means the file is sent without a quote.
        let replyTo = null;
        if (req.body.replyTo !== undefined && req.body.replyTo !== '') {
            replyTo = await findLiveReply(req.body.replyTo, channelId);
            if (!replyTo) return res.status(400).json(REPLY_UNAVAILABLE);
        }

        // The caption is optional, but it is message text like any other.
        const caption = typeof req.body.caption === 'string' && req.body.caption.trim()
            ? readMessageText(req.body.caption, res) : '';
        if (caption === null) return;
        if (respondIfTooManyMessages(userId, channelId, res)) return;

        const file = req.file;
        const stored = prepareChatUploadBlob(file, { channelId });
        const fileUrl = stored.publicUrl;
        const contentType = stored.kind;
        const isImage = contentType === 'image';

        const metadata = {
            file: {
                url: fileUrl,
                name: file.originalname,
                size: file.size,
                mimeType: stored.contentType || file.mimetype,
                type: contentType,
                duration: parseInt(req.body.duration) || 0,
                storageProvider: stored.provider,
                storageBucket: stored.bucket,
                storageKey: stored.key,
                storagePath: stored.path,
                storageUrl: stored.publicUrl
            },
            duration: parseInt(req.body.duration) || 0
        };

        // Send as message with file metadata
        const content = caption || (isImage ? '📷 Фото' : contentType === 'video' ? '🎬 Відео' : '📎 ' + file.originalname);
        const sendFile = typeof chat.sendFileMessageWithUpload === 'function'
            ? chat.sendFileMessageWithUpload.bind(chat)
            : chat.sendFileMessage.bind(chat);
        const result = await sendFile(channelId, userId, content, contentType, metadata, {
            file, storage: stored, clientMessageId: clientKey, replyTo
        });
        const { message, mentionedUserIds } = result;
        if (result.duplicate) return res.status(200).json(message);

        broadcastToChannel(channelId, 'chat:message', { channelId, message });

        for (const mentionedId of mentionedUserIds) {
            sendToUser(String(mentionedId), 'chat:mention', {
                channelId, messageId: message.id,
                mentionedBy: message.username, content: message.content
            });
        }

        res.status(201).json(message);
    } catch (err) {
        if (err?.code === 'reply_unavailable') return res.status(400).json(REPLY_UNAVAILABLE);
        // Size/type refusals from the storage policy are the user's to fix, not a server fault.
        if (err && (err.statusCode === 400 || err.statusCode === 413)) {
            return res.status(err.statusCode).json({ error: err.message });
        }
        log.error('Error uploading file', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// The blob keeps an ASCII-only name («звіт.txt» becomes «.txt»), so a forwarded copy takes the
// name people see. It never changes the stored type: another extension falls back to the blob name.
function forwardedFileName(shownName, blobName, storageKey) {
    const extension = (value) => (/\.([a-z0-9]{1,10})$/i.exec(String(value || '')) || [])[1]?.toLowerCase() || '';
    const stored = String(blobName || '');
    const ext = extension(stored) || extension(storageKey);
    const shown = String(typeof shownName === 'string' ? shownName : '')
        .split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (shown && shown.length <= 255 && extension(shown) === ext) return shown;
    return stored.replace(/^[-.]*\.(?=[a-z0-9]+$)/i, 'file.');
}

// POST /api/chat/messages/:id/forward — forward a file message into another channel.
// The file is copied into a new upload blob owned by the new message: access to an upload follows
// the message that holds it, so a bare reference to the source file would stay unreadable for
// members of the target channel who are not in the source channel.
router.post('/messages/:id/forward', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const messageId = parseInt(req.params.id, 10);
        const targetChannelId = positiveId(req.body && req.body.channelId);
        if (isNaN(messageId) || !targetChannelId) {
            return res.status(400).json({ error: 'Invalid message or channel ID' });
        }
        const source = await getMessageForChannelMember(messageId, userId, res);
        if (!source) return;
        const sourceFile = source.metadata && source.metadata.file;
        if (!sourceFile || typeof sourceFile !== 'object') {
            return res.status(400).json({ error: 'Only file messages can be forwarded here', code: 'not_a_file_message' });
        }
        if (Number(source.channel_id) === targetChannelId) {
            return res.status(400).json({ error: 'Choose another channel' });
        }
        const clientKey = readClientMessageId(req.body.clientMessageId, res);
        if (clientKey === undefined) return;

        const pool = require('../db').pool;
        if (!await canReadParkChatChannel(pool, req.user, targetChannelId)) {
            return res.status(403).json({ error: 'Not a member of this channel' });
        }
        const existing = await findDuplicateClientMessage(targetChannelId, userId, clientKey);
        if (existing) return res.status(200).json(existing);
        if (await respondIfChatBlocked(targetChannelId, userId, res)) return;

        const announce = await pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [targetChannelId]);
        if (announce.rows[0]?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
        }

        // The blob must belong to the very message being forwarded; metadata alone proves nothing.
        const blob = await readChatUploadBlobByPath(pool, sourceFile.storageKey || sourceFile.storagePath || sourceFile.url || '');
        if (!blob || Number(blob.message_id) !== Number(source.id) || Number(blob.channel_id) !== Number(source.channel_id)) {
            return res.status(409).json({ error: 'Цей файл більше не можна переслати', code: 'file_not_forwardable' });
        }
        const rateLimitMsg = _checkChatRateLimit(userId, targetChannelId);
        if (rateLimitMsg) return res.status(429).json({ error: rateLimitMsg, code: 'rate_limited' });

        const upload = {
            buffer: blob.data,
            originalname: forwardedFileName(sourceFile.name, blob.original_name, blob.storage_key || sourceFile.storageKey),
            mimetype: blob.content_type,
            size: Number(blob.file_size) || (blob.data ? blob.data.length : 0)
        };
        const stored = prepareChatUploadBlob(upload, { channelId: targetChannelId });
        const duration = parseInt(sourceFile.duration, 10) || 0;
        const forwardedBy = await describeForwardedSource(pool, source);
        const metadata = {
            file: {
                url: stored.publicUrl,
                name: upload.originalname,
                size: upload.size,
                mimeType: stored.contentType || upload.mimetype,
                type: stored.kind,
                duration,
                storageProvider: stored.provider,
                storageBucket: stored.bucket,
                storageKey: stored.key,
                storagePath: stored.path,
                storageUrl: stored.publicUrl
            },
            duration,
            forwarded: forwardedBy
        };
        const caption = typeof source.content === 'string' ? source.content : '';
        const content = caption || (stored.kind === 'image' ? '📷 Фото' : stored.kind === 'video' ? '🎬 Відео' : '📎 ' + upload.originalname);
        const sendFile = typeof chat.sendFileMessageWithUpload === 'function'
            ? chat.sendFileMessageWithUpload.bind(chat)
            : chat.sendFileMessage.bind(chat);
        const result = await sendFile(targetChannelId, userId, content, stored.kind, metadata, {
            file: upload, storage: stored, clientMessageId: clientKey
        });
        if (result.duplicate) return res.status(200).json(result.message);
        broadcastToChannel(targetChannelId, 'chat:message', { channelId: targetChannelId, message: result.message });
        res.status(201).json(result.message);
    } catch (err) {
        if (err && (err.statusCode === 400 || err.statusCode === 413)) {
            return res.status(err.statusCode).json({ error: err.message });
        }
        log.error('Error forwarding file message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/messages/:id/readers — «Хто прочитав». Only the author of the message and users
// with the existing message-moderation capability may see it; everyone else gets 403.
router.get('/messages/:id/readers', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const messageId = parseInt(req.params.id, 10);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Invalid message ID' });
        const msg = await getMessageForChannelMember(messageId, userId, res);
        if (!msg) return;
        if (Number(msg.user_id) !== Number(userId) && !canModerateChatMessages(req.user)) {
            return res.status(403).json({ error: 'Only the author or a moderator can see who read this' });
        }
        const members = await chat.getMessageReaders(Number(msg.channel_id), Number(msg.user_id));
        const eligible = members.length ? await loadParkWorkParticipantIds(require('../db').pool, 'chat') : new Set();
        const people = members.filter(member => eligible.has(Number(member.userId)));
        const seq = Number(msg.seq) || 0;
        res.json({
            messageId: Number(msg.id),
            total: people.length,
            readBy: people.filter(member => member.lastReadSeq >= seq)
                .map(({ userId: id, username, displayName }) => ({ userId: id, username, displayName })),
            unreadBy: people.filter(member => member.lastReadSeq < seq)
                .map(({ userId: id, username, displayName }) => ({ userId: id, username, displayName }))
        });
    } catch (err) {
        log.error('Error getting message readers', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/chat/channels/:id/read — mark channel as read
router.put('/channels/:id/read', requireChannelMember, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        const { seq } = req.body;
        if (isNaN(channelId) || !seq) {
            return res.status(400).json({ error: 'Invalid channel ID or seq' });
        }

        const position = await chat.markAsRead(channelId, userId, seq);

        // «Хто прочитав» is private: only management and the authors of the newly read messages hear it.
        // A failed notification never fails the read itself.
        if (position && position.newSeq > position.prevSeq) {
            try {
                const channel = await chat.getChannelById(channelId);
                await deliverChatReadEvent({
                    pool: require('../db').pool, chat, ws: { broadcastToChannel, sendToUser },
                    loadParticipants: loadParkWorkParticipants, channel, channelId,
                    readerId: userId, seq: position.newSeq, prevSeq: position.prevSeq
                });
            } catch (notifyErr) {
                log.error('Error delivering read event', notifyErr);
            }
        }

        res.json({ success: true });
    } catch (err) {
        log.error('Error marking as read', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/channels/:id/read-receipts — get who read what
router.get('/channels/:id/read-receipts', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        if (isNaN(channelId)) {
            return res.status(400).json({ error: 'Invalid channel ID' });
        }
        // Management and DMs see every position; any other member sees only who reached their own messages.
        const channel = await chat.getChannelById(channelId);
        const showAll = channel?.is_dm === true || canModerateChatMessages(req.user);
        const receipts = showAll
            ? await chat.getReadReceipts(channelId)
            : await chat.getReadReceiptsForAuthor(channelId, getCurrentUserId(req));
        const eligible = receipts.length ? await loadParkWorkParticipantIds(require('../db').pool, 'chat') : new Set();
        res.json(receipts.filter(receipt => eligible.has(Number(receipt.userId))));
    } catch (err) {
        log.error('Error getting read receipts', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/messages/:id/reactions — add reaction
router.post('/messages/:id/reactions', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const messageId = parseInt(req.params.id, 10);
        const { emoji } = req.body;
        if (isNaN(messageId) || !isShortEmoji(emoji)) {
            return res.status(400).json({ error: 'Invalid message ID or emoji' });
        }

        const msg = await getMessageForChannelMember(messageId, userId, res);
        if (!msg) return;

        const reactions = await chat.addReaction(messageId, userId, emoji);

        // Track reaction stats (fire-and-forget)
        chat.updateActivityStats(userId, 'reactions_given').catch(() => {});
        if (msg.user_id !== userId) {
            chat.updateActivityStats(msg.user_id, 'reactions_received').catch(() => {});
        }

        broadcastToChannel(msg.channel_id, 'chat:reaction', {
            channelId: msg.channel_id,
            messageId,
            reactions,
            emoji
        });

        res.json({ reactions });
    } catch (err) {
        log.error('Error adding reaction', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/messages/:id/reactions/:emoji — remove reaction
router.delete('/messages/:id/reactions/:emoji', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const messageId = parseInt(req.params.id, 10);
        const emoji = decodeURIComponent(req.params.emoji);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Invalid message ID' });

        const msg = await getMessageForChannelMember(messageId, userId, res);
        if (!msg) return;

        const reactions = await chat.removeReaction(messageId, userId, emoji);

        broadcastToChannel(msg.channel_id, 'chat:reaction', {
            channelId: msg.channel_id,
            messageId,
            reactions
        });

        res.json({ reactions });
    } catch (err) {
        log.error('Error removing reaction', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/unread — global unread counts
router.get('/unread', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        await chat.ensureDefaultMemberships(userId);
        const allowed = await loadReadableParkChatChannelIds(require('../db').pool, req.user);
        const counts = await chat.getUnreadCounts(userId, [...allowed]);
        const channels = Object.fromEntries(Object.entries(counts.channels).filter(([id]) => allowed.has(Number(id))));
        // Two badges: personal (DM) and group chats. Muted chats do not light them up.
        let direct = 0;
        let groups = 0;
        const dmChannelIds = [];
        const mutedChannelIds = [];
        for (const [id, count] of Object.entries(channels)) {
            const kind = counts.kinds && counts.kinds[id];
            if (!kind) continue;
            if (kind.dm) dmChannelIds.push(Number(id));
            if (kind.muted) { mutedChannelIds.push(Number(id)); continue; }
            if (kind.dm) direct += Number(count);
            else groups += Number(count);
        }
        res.json({
            channels,
            total: Object.values(channels).reduce((sum, count) => sum + Number(count), 0),
            direct,
            groups,
            dmChannelIds,
            mutedChannelIds
        });
    } catch (err) {
        log.error('Error fetching unread counts', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/users — user list for @mention autocomplete
router.get('/users', async (req, res) => {
    try {
        const users = await chat.getChatUsers();
        const eligible = await loadParkWorkParticipants(require('../db').pool, 'chat');
        res.json(users.filter(user => eligible.has(Number(user.id))).map(user => ({
            ...user, role: eligible.get(Number(user.id)).role
        })));
    } catch (err) {
        log.error('Error fetching chat users', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/channels — create new channel
// Creating an ordinary channel is a management right (chat.channels.manage). DMs, assistant dialogs and
// automatic booking/event/room channels are created by their own routes and services.
router.post('/channels', async (req, res) => {
    try {
        if (!canManageAllChatChannels(req.user)) return res.status(403).json({ error: 'channel_manage_required' });
        const userId = req.user.id || req.user.userId;
        const { name, description } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ error: 'Channel name is required' });
        }
        const slug = name.trim().toLowerCase().replace(/[^a-zа-яіїєґ0-9]/gi, '-').replace(/-+/g, '-');
        const channel = await chat.createChannel(slug, '#' + name.trim(), description || '', userId);
        res.status(201).json({ ...channel, canManage: true });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Канал з такою назвою вже існує' });
        }
        log.error('Error creating channel', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/assistant/transcript - import current CRM assistant dialog into Chat
router.post('/assistant/transcript', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { conversationId, sessionId, pageTitle, page, returnUrl, messages } = req.body || {};
        if (!Array.isArray(messages)) {
            return res.status(400).json({ error: 'Assistant transcript messages are required' });
        }
        if (messages.length > 120) {
            return res.status(400).json({ error: 'Assistant transcript is too long' });
        }
        const result = await chat.importAssistantTranscript(userId, {
            conversationId,
            sessionId,
            pageTitle,
            page,
            returnUrl,
            messages
        });
        res.json({
            success: true,
            channel: result.channel,
            imported: result.imported,
            skipped: result.skipped,
            messages: result.messages
        });
    } catch (err) {
        log.error('Error importing assistant transcript', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/assistant/reply - continue the canonical CRM assistant dialog inside Chat
router.post('/assistant/reply', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const body = req.body || {};
        const channelId = parseInt(body.channelId, 10);
        const content = String(body.content || body.message || '').trim().slice(0, 1800);
        if (!Number.isFinite(channelId) || channelId <= 0 || !content) {
            return res.status(400).json({ error: 'Assistant channel and message are required' });
        }

        const assistantChannel = await chat.getOrCreateAssistantChannel(userId);
        if (Number(assistantChannel.id) !== channelId || !await canReadParkChatChannel(require('../db').pool, req.user, channelId)) {
            return res.status(403).json({ error: 'This channel is not your assistant dialog' });
        }

        const recentMessages = await chat.getChannelMessages(channelId, userId, { limit: 18 });
        const chatHistory = recentMessages
            .filter(message => message && !message.deletedAt && String(message.content || '').trim())
            .map(message => ({
                role: message.isBot || message.username === 'openclaw' ? 'assistant' : 'user',
                text: String(message.content || '').slice(0, 700),
                at: message.createdAt || null
            }))
            .slice(-16);

        const conversationId = String(body.conversationId || `assistant-chat-${userId}`).slice(0, 120);
        const sessionId = String(body.sessionId || body.assistantSessionId || '').slice(0, 120);
        const pageTitle = String(body.pageTitle || 'CRM Chat: Помічник').slice(0, 160);
        const page = String(body.page || 'chat').slice(0, 80);
        const returnUrl = String(body.returnUrl || '/chat').slice(0, 240);
        const reply = await dashboardAssistant.getDashboardAssistantReply({
            userMessage: content,
            intent: content,
            userId,
            username: req.user.username || '',
            name: req.user.name || req.user.displayName || '',
            role: req.user.role || '',
            displayRole: req.user.displayRole || '',
            page,
            title: pageTitle,
            view: 'assistant_chat',
            sourceSurface: 'crm_chat_assistant_channel',
            conversationId,
            chatHistory,
            contextSummary: {
                source: 'CRM Chat #Помічник',
                pageTitle,
                returnUrl,
                instruction: 'Продовжуй той самий діалог Помічника у чаті. Відповідай коротко і по суті.'
            },
            fallbackReason: chatHistory.length ? '' : 'assistant_chat_history_limited'
        });

        const replyText = String(reply.summary || reply.text || reply.subtitle || '').trim();
        if (!replyText) {
            return res.status(502).json({ error: 'assistant_empty_reply' });
        }

        const imported = await chat.importAssistantTranscript(userId, {
            conversationId,
            sessionId,
            pageTitle,
            page,
            returnUrl,
            messages: [{
                id: `chat-reply-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
                role: 'assistant',
                text: replyText,
                at: new Date().toISOString(),
                sessionId
            }]
        });

        res.json({
            success: true,
            channel: imported.channel,
            reply,
            message: imported.messages[imported.messages.length - 1] || null
        });
    } catch (err) {
        log.error('Error continuing assistant chat dialog', err);
        const status = err.status && err.status < 500 ? err.status : 500;
        res.status(status).json({ error: err.code || 'assistant_chat_reply_failed' });
    }
});

// PUT /api/chat/messages/:id — edit message
router.put('/messages/:id', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const messageId = parseInt(req.params.id, 10);
        const { content } = req.body;
        if (isNaN(messageId) || !content || !content.trim()) {
            return res.status(400).json({ error: 'Invalid message ID or content' });
        }
        if (content.length > 4000) {
            return res.status(400).json({ error: 'Message too long (max 4000 chars)' });
        }
        const original = await getMessageForChannelMember(messageId, userId, res);
        if (!original) return;
        if (Number(original.user_id) !== Number(userId)) {
            return res.status(403).json({ error: 'Редагувати можна лише свої повідомлення.' });
        }
        // Owner decision 2026-12-19: a forwarded message carries another person's words, so it can only be deleted.
        if (original.metadata?.forwarded) {
            return res.status(403).json({
                error: 'Переслане повідомлення не можна редагувати, його можна лише видалити.',
                code: 'chat_forwarded_readonly'
            });
        }
        // Owner decision 2026-12-19: whoever may not write here now may not rewrite old messages either.
        const channel = await chat.getChannelById(original.channel_id);
        if (channel?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень, тому редагувати в ньому повідомлення не можна.' });
        }
        if (await respondIfChatBlocked(original.channel_id, userId, res)) return;
        const msg = await chat.editMessage(messageId, userId, content.trim());
        if (!msg) return res.status(403).json({ error: 'Це повідомлення не можна редагувати.' });

        broadcastToChannel(msg.channelId, 'chat:edit', {
            channelId: msg.channelId,
            message: msg
        });

        res.json(msg);
    } catch (err) {
        log.error('Error editing message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/messages/:id — soft-delete message
router.delete('/messages/:id', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const messageId = parseInt(req.params.id, 10);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Invalid message ID' });

        if (!await getMessageForChannelMember(messageId, userId, res, { allowOwnScheduled: true })) return;
        const deleted = await chat.deleteMessage(messageId, userId, canModerateChatMessages(req.user));
        if (!deleted) return res.status(403).json({ error: 'Cannot delete this message' });

        // Nobody else has seen a waiting message, so the channel must not hear about it.
        if (deleted.is_scheduled === true) {
            notifyScheduledChanged(deleted.user_id, deleted.channel_id);
            return res.json({ success: true });
        }

        // One event updates the open conversation, the list preview and unread badges.
        let preview = null;
        try {
            preview = await chat.getChannelPreview(deleted.channel_id);
        } catch (previewErr) {
            log.warn('Chat preview after delete failed', previewErr);
        }
        broadcastToChannel(deleted.channel_id, 'chat:delete', {
            channelId: deleted.channel_id,
            messageId: deleted.id,
            seq: deleted.seq,
            userId: deleted.user_id,
            threadRootId: deleted.thread_root_id || null,
            threadReplyCount: deleted.thread_root_reply_count ?? null,
            preview
        });

        res.json({ success: true });
    } catch (err) {
        log.error('Error deleting message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/channels/:id/substitutions', requireChannelMember, async (req, res) => {
    try {
        const rows = await listChannelSubstitutions(require('../db').pool, req.user, req.chatChannelId);
        res.set('Cache-Control', 'no-store').json(rows);
    } catch (err) {
        log.error('Error fetching channel substitutions', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/channels/:id/pinned — get pinned messages
router.get('/channels/:id/pinned', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });
        const pinned = await chat.getPinnedMessages(channelId);
        res.json(pinned);
    } catch (err) {
        log.error('Error fetching pinned messages', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/channels/:id/pinned — pin a message
router.post('/channels/:id/pinned', requireChannelMember, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        const { messageId } = req.body;
        if (isNaN(channelId) || !messageId) {
            return res.status(400).json({ error: 'Invalid channel or message ID' });
        }
        const msg = await getMessageForChannelMember(parseInt(messageId, 10), userId, res);
        if (!msg) return;
        if (msg.channel_id !== channelId) {
            return res.status(400).json({ error: 'Message does not belong to this channel' });
        }
        if (await respondIfPinForbidden(req.user, channelId, msg, res)) return;
        await chat.pinMessage(channelId, messageId, userId);

        broadcastToChannel(channelId, 'chat:pin', { channelId, messageId, pinned: true });

        res.json({ success: true });
    } catch (err) {
        log.error('Error pinning message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/channels/:id/pinned/:messageId — unpin a message
router.delete('/channels/:id/pinned/:messageId', requireChannelMember, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        const messageId = parseInt(req.params.messageId, 10);
        if (isNaN(channelId) || isNaN(messageId)) {
            return res.status(400).json({ error: 'Invalid IDs' });
        }
        const msg = await getMessageForChannelMember(messageId, userId, res);
        if (!msg) return;
        if (msg.channel_id !== channelId) {
            return res.status(400).json({ error: 'Message does not belong to this channel' });
        }
        if (await respondIfPinForbidden(req.user, channelId, msg, res)) return;
        await chat.unpinMessage(channelId, messageId);

        broadcastToChannel(channelId, 'chat:pin', { channelId, messageId, pinned: false });

        res.json({ success: true });
    } catch (err) {
        log.error('Error unpinning message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/chat/channels/:id/mute — toggle mute
router.put('/channels/:id/mute', requireChannelMember, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });
        const requested = req.body && typeof req.body.muted === 'boolean' ? req.body.muted : undefined;
        const muted = await chat.toggleMute(channelId, userId, requested);
        res.json({ muted });
    } catch (err) {
        log.error('Error toggling mute', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/channels/:id/members — channel members
router.get('/channels/:id/members', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });
        const members = await chat.getChannelMembers(channelId);
        const eligible = members.length ? await loadParkWorkParticipants(require('../db').pool, 'chat') : new Map();
        res.json(members.filter(member => eligible.has(Number(member.id))).map(member => ({
            ...member, role: eligible.get(Number(member.id)).role
        })));
    } catch (err) {
        log.error('Error fetching members', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/channels/:id/join — join channel
router.post('/channels/:id/join', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const channelId = parseInt(req.params.id, 10);
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });
        const channel = await chat.getChannelById(channelId);
        if (!channel || channel.is_archived === true) return res.status(404).json({ error: 'Channel not found' });
        // Only curated public/default channels allow self-join. A guessed DM,
        // assistant or invited channel ID never creates its own membership.
        if (!(channel.is_default === true && channel.is_dm !== true && !channel.linked_booking_id
            && !channel.linked_entity_id && !['assistant', 'booking'].includes(channel.type))
            && !await canReadParkChatChannel(require('../db').pool, req.user, channelId)) {
            return res.status(403).json({ error: 'Channel invitation required' });
        }
        await chat.joinChannel(channelId, userId);
        res.json({ success: true });
    } catch (err) {
        log.error('Error joining channel', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/dm — get or create DM with another user
router.post('/dm', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { targetUserId } = req.body;
        const targetId = positiveId(targetUserId);
        if (!targetId || targetId === Number(userId)) {
            return res.status(400).json({ error: 'Invalid target user' });
        }
        if (!await hasParkChatTarget(targetId)) return res.status(403).json({ error: 'Park recipient unavailable' });
        const channel = await chat.getOrCreateDM(userId, targetId);
        res.json(channel);
    } catch (err) {
        log.error('Error creating DM', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/channels/:id/members — add member to channel
router.post('/channels/:id/members', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        let targetUserId = req.body.userId;
        // Automatic moderation is off: the guardian bot is no longer invited into channels.
        if (!targetUserId && req.body.username === CHAT_GUARDIAN_USERNAME) {
            return res.status(409).json({ error: 'Автоматичну модерацію вимкнено', code: 'guardian_disabled' });
        }
        const channel = await chat.getChannelById(channelId);
        if (channel?.is_dm === true || channel?.type === 'assistant') return res.status(403).json({ error: 'Private conversation membership is fixed' });
        // Checked before any user lookup so non-managers learn nothing about other accounts.
        if (!canManageChatChannel(req.user, channel)) {
            return res.status(403).json({ error: 'channel_manage_required' });
        }
        // Support adding by username
        if (!targetUserId && req.body.username) {
            const userLookup = await require('../db').pool.query('SELECT id FROM users WHERE username = $1', [req.body.username]);
            if (userLookup.rows.length > 0) targetUserId = userLookup.rows[0].id;
        }
        if (isNaN(channelId) || !targetUserId) {
            return res.status(400).json({ error: 'Invalid channel or user ID' });
        }
        const targetId = positiveId(targetUserId);
        const target = targetId && (await loadParkWorkParticipants(require('../db').pool, 'chat', [targetId])).get(targetId);
        if (!target) return res.status(403).json({ error: 'Park recipient unavailable' });
        const bookingId = channel?.linked_booking_id || (channel?.linked_entity_type === 'booking' ? channel.linked_entity_id : null);
        if (bookingId && !await canReadParkChatBooking(require('../db').pool, target, bookingId)) {
            return res.status(403).json({ error: 'Recipient cannot access the linked booking' });
        }
        await chat.addMember(channelId, targetId);

        broadcastToChannel(channelId, 'chat:member-added', {
            channelId,
            userId: targetUserId
        });

        // Notify the invited user directly (they're not subscribed to the channel yet)
        sendToUser(String(targetUserId), 'chat:channel-invite', {
            channelId
        });

        res.json({ success: true });
    } catch (err) {
        log.error('Error adding member', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/channels/:id/members/:userId — remove member from channel
router.delete('/channels/:id/members/:userId', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        const targetUserId = parseInt(req.params.userId, 10);
        if (isNaN(channelId) || isNaN(targetUserId)) {
            return res.status(400).json({ error: 'Invalid IDs' });
        }
        const channel = await chat.getChannelById(channelId);
        const selfLeave = targetUserId === Number(getCurrentUserId(req));
        if ((channel?.is_dm === true || channel?.type === 'assistant') && !selfLeave) {
            return res.status(403).json({ error: 'Private conversation membership is fixed' });
        }
        if (!selfLeave && !canManageChatChannel(req.user, channel)) {
            return res.status(403).json({ error: 'channel_manage_required' });
        }
        await chat.removeMember(channelId, targetUserId);
        res.json({ success: true });
    } catch (err) {
        log.error('Error removing member', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/users/:id/profile — get user profile
router.get('/users/:id/profile', async (req, res) => {
    try {
        const userId = parseInt(req.params.id, 10);
        if (isNaN(userId)) return res.status(400).json({ error: 'Invalid user ID' });
        const eligible = await loadParkWorkParticipants(require('../db').pool, 'chat', [userId]);
        if (!eligible.has(userId)) return res.status(404).json({ error: 'User not found' });
        const profile = await chat.getUserProfile(userId);
        if (!profile) return res.status(404).json({ error: 'User not found' });
        profile.role = eligible.get(userId).role;
        if (Number(req.user.id) !== userId
            && !require('../services/accountAccessPolicy').resolveCapability(req.user, 'hr.staff.view').allowed) {
            delete profile.phone;
            delete profile.telegram;
        }
        res.json(profile);
    } catch (err) {
        log.error('Error fetching user profile', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PATCH /api/chat/users/me/avatar — update own avatar
router.patch('/users/me/avatar', async (req, res) => {
    try {
        const { avatarEmoji, avatarColor } = req.body;
        // The color goes into a style attribute and the emoji into the page of every colleague.
        if ((avatarEmoji && !isShortEmoji(avatarEmoji)) || (avatarColor && !/^#[0-9a-f]{6}$/i.test(String(avatarColor)))) {
            return res.status(400).json({ error: 'Invalid avatar emoji or color' });
        }
        const userId = getCurrentUserId(req);
        await require('../db').pool.query(
            'UPDATE users SET avatar_emoji = $1, avatar_color = $2 WHERE id = $3',
            [avatarEmoji || null, avatarColor || null, userId]
        );
        res.json({ success: true, avatarEmoji, avatarColor });
    } catch (err) {
        log.error('Error updating avatar', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PATCH /api/chat/channels/:id — update channel name/description
router.patch('/channels/:id', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });
        const { name, description, isArchived } = req.body;
        if (!canManageChatChannel(req.user, await chat.getChannelById(channelId))) {
            return res.status(403).json({ error: 'channel_manage_required' });
        }
        // Archive via dedicated method if requested
        if (isArchived === true) {
            await chat.archiveChannel(channelId);
            notifyChannelArchiveChange(require('../db').pool, channelId, true);
            return res.json({ success: true });
        }
        const updated = await chat.updateChannel(channelId, { name, description });
        if (!updated) return res.status(404).json({ error: 'Channel not found' });
        res.json(updated);
    } catch (err) {
        log.error('Error updating channel', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/channels/:id — archive channel
router.delete('/channels/:id', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });
        if (!canManageChatChannel(req.user, await chat.getChannelById(channelId))) {
            return res.status(403).json({ error: 'channel_manage_required' });
        }
        await chat.archiveChannel(channelId);
        notifyChannelArchiveChange(require('../db').pool, channelId, true);
        res.json({ success: true });
    } catch (err) {
        log.error('Error archiving channel', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/archived-channels — archived channels the person could open before archiving
router.get('/archived-channels', async (req, res) => {
    try {
        res.json(await listArchivedChannels(require('../db').pool, req.user, canManageChatChannel));
    } catch (err) {
        log.error('Error fetching archived channels', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/channels/:id/restore — return the same channel from the archive; repeating is harmless
router.post('/channels/:id/restore', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const { status, ...result } = await restoreChannel(pool, req.user, req.params.id, canManageChatChannel);
        if (status !== 200) return res.status(status).json(result);
        if (result.restored) notifyChannelArchiveChange(pool, parseId(req.params.id), false);
        res.json({ success: true, ...result });
    } catch (err) {
        log.error('Error restoring channel', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/search — search messages (enhanced with filters)
router.get('/search', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const q = req.query.q;
        if (!q || q.trim().length < 2) {
            return res.status(400).json({ error: 'Query must be at least 2 characters' });
        }
        const filters = {
            channelId: req.query.channel_id ? parseInt(req.query.channel_id, 10) : null,
            fromUser: req.query.from_user || null,
            dateFrom: req.query.date_from || null,
            dateTo: req.query.date_to || null,
            type: req.query.type || null // 'files', 'links', 'mentions'
        };
        const allowed = await loadReadableParkChatChannelIds(require('../db').pool, req.user);
        filters.allowedChannelIds = [...allowed];
        const results = await chat.searchMessages(userId, q.trim(), filters.channelId, filters);
        res.json(results.filter(message => allowed.has(Number(message.channelId))));
    } catch (err) {
        log.error('Error searching messages', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/tasks — get user's tasks
router.get('/tasks', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const tasks = await chat.getTasks(userId);
        const allowed = await loadReadableParkChatChannelIds(require('../db').pool, req.user);
        res.json(tasks.filter(task => !task.channel_id || allowed.has(Number(task.channel_id))));
    } catch (err) {
        log.error('Error fetching tasks', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/tasks — create task from chat
router.post('/tasks', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        if (!canUseTaskRouteCapability(req.user, 'create')
            || !resolveCapability(req.user, '/tasks', { type: 'page' }).allowed
            || !userBusinessModuleState(req.user, 'event_genix', 'tasks').available) {
            return res.status(403).json({ error: 'Task creation access required' });
        }
        const { channelId, messageId, assignedTo, title, deadline } = req.body;
        if (!title || !title.trim()) {
            return res.status(400).json({ error: 'Task title is required' });
        }
        let parsedChannelId = channelId ? parseId(channelId) : null;
        const parsedMessageId = messageId ? parseId(messageId) : null;
        const parsedAssignedTo = assignedTo ? parseId(assignedTo) : null;
        if (channelId && !parsedChannelId) return res.status(400).json({ error: 'Invalid channel ID' });
        if (messageId && !parsedMessageId) return res.status(400).json({ error: 'Invalid message ID' });
        if (assignedTo && !parsedAssignedTo) return res.status(400).json({ error: 'Invalid assignee ID' });
        if (parsedAssignedTo && !await hasParkChatTarget(parsedAssignedTo)) return res.status(403).json({ error: 'Park assignee unavailable' });
        if (channelId) {
            if (!await requireChannelMemberOrRespond(parsedChannelId, userId, res)) return;
            if (messageId) {
                const msg = await getMessageForChannelMember(parsedMessageId, userId, res);
                if (!msg) return;
                if (msg.channel_id !== parsedChannelId) {
                    return res.status(400).json({ error: 'Message does not belong to this channel' });
                }
            }
        } else if (messageId) {
            const msg = await getMessageForChannelMember(parsedMessageId, userId, res);
            if (!msg) return;
            parsedChannelId = Number(msg.channel_id);
        }
        if (parsedAssignedTo && parsedChannelId) {
            const target = (await loadParkWorkParticipants(require('../db').pool, 'chat', [parsedAssignedTo])).get(parsedAssignedTo);
            if (!target || !await canReadParkChatChannel(require('../db').pool, target, parsedChannelId)) {
                return res.status(403).json({ error: 'Assignee must have channel access' });
            }
        }
        if (parsedAssignedTo && parsedAssignedTo !== Number(userId)) {
            try {
                await require('../services/taskExecution').getAssignableTaskOwner(parsedAssignedTo, {
                    actor: req.user, pool: require('../db').pool, businessContext: 'event_genix'
                });
            } catch { return res.status(403).json({ error: 'Task assignment scope required' }); }
        }
        const taskResult = await chat.createTask({
            channelId: parsedChannelId,
            messageId: parsedMessageId,
            assignedTo: parsedAssignedTo,
            assignedBy: userId,
            title: title.trim(),
            deadline: deadline || null
        });
        const hasCreateMeta = taskResult && Object.prototype.hasOwnProperty.call(taskResult, 'task');
        const task = hasCreateMeta ? taskResult.task : taskResult;
        const created = hasCreateMeta ? taskResult.created !== false : true;

        // Broadcast task to channel
        if (parsedChannelId && created) {
            broadcastToChannel(parsedChannelId, 'chat:task', { channelId: parsedChannelId, task });
        }

        res.status(created ? 201 : 200).json(created ? task : { ...task, duplicate: true });
    } catch (err) {
        log.error('Error creating task', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PATCH /api/chat/tasks/:id — update task status
router.patch('/tasks/:id', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const taskId = parseInt(req.params.id, 10);
        if (isNaN(taskId)) return res.status(400).json({ error: 'Invalid task ID' });
        const { status } = req.body;
        if (!['open', 'in_progress', 'done'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status' });
        }
        const existing = (await require('../db').pool.query('SELECT * FROM chat_tasks WHERE id = $1', [taskId])).rows[0];
        if (!existing) return res.status(404).json({ error: 'Task not found' });
        if (existing.channel_id && !await requireChannelMemberOrRespond(existing.channel_id, userId, res)) return;
        const canManage = resolveCapability(req.user, 'tasks.review').allowed;
        if (!canManage && ![Number(existing.assigned_to), Number(existing.assigned_by)].includes(Number(userId))) {
            return res.status(403).json({ error: 'Task participant access required' });
        }
        const task = await chat.updateTask(taskId, userId, { status, canManage });
        if (!task) return res.status(404).json({ error: 'Task not found' });
        res.json(task);
    } catch (err) {
        log.error('Error updating task', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// THREADS
// ==========================================

// GET /api/chat/messages/:id/thread — get thread messages
router.get('/messages/:id/thread', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const messageId = parseInt(req.params.id, 10);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Invalid message ID' });

        const rootMessage = await getMessageForChannelMember(messageId, userId, res);
        if (!rootMessage) return;

        const pool = require('../db').pool;
        const result = await pool.query(`
            SELECT cm.*, u.username, u.name AS display_name
            FROM chat_messages cm
            JOIN users u ON u.id = cm.user_id
            WHERE cm.thread_root_id = $1 AND cm.channel_id = $2 AND cm.deleted_at IS NULL
              AND cm.is_scheduled IS DISTINCT FROM TRUE
              AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
            ORDER BY cm.seq ASC
            LIMIT 200
        `, [messageId, rootMessage.channel_id]);

        res.json(result.rows.map(r => chat.mapMessageRow(r)));
    } catch (err) {
        log.error('Error loading thread', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/messages/:id/thread — reply in thread
router.post('/messages/:id/thread', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const rootMessageId = parseInt(req.params.id, 10);
        if (isNaN(rootMessageId)) return res.status(400).json({ error: 'Invalid parameters' });
        const content = readMessageText(req.body.content, res);
        if (content === null) return;
        const clientKey = readClientMessageId(req.body.clientMessageId, res);
        if (clientKey === undefined) return;

        const pool = require('../db').pool;
        const rootMsg = await getMessageForChannelMember(rootMessageId, userId, res);
        if (!rootMsg) return;
        const channelId = rootMsg.channel_id;
        const existing = await findDuplicateClientMessage(channelId, userId, clientKey);
        if (existing) return res.status(200).json(existing);

        const announce = await pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [channelId]);
        if (announce.rows[0]?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
        }
        if (await respondIfChatBlocked(channelId, userId, res)) return;
        if (respondIfTooManyMessages(userId, channelId, res)) return;

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            if (clientKey) {
                await chat.lockClientMessageKey(client, channelId, userId, clientKey);
                const dup = await client.query(
                    `SELECT cm.*, u.username, u.name AS display_name
                     FROM chat_messages cm JOIN users u ON u.id = cm.user_id
                     WHERE cm.channel_id = $1 AND cm.user_id = $2 AND cm.client_message_id = $3
                     ORDER BY cm.id LIMIT 1`,
                    [channelId, userId, clientKey]
                );
                if (dup.rows.length) {
                    await client.query('COMMIT');
                    return res.status(200).json(chat.mapMessageRow(dup.rows[0]));
                }
            }
            const seqResult = await client.query('SELECT next_chat_seq($1) AS seq', [channelId]);
            const seq = seqResult.rows[0].seq;

            const msgResult = await client.query(`
                INSERT INTO chat_messages (channel_id, user_id, seq, content, thread_root_id, reply_to, client_message_id)
                VALUES ($1, $2, $3, $4, $5, $5, $6)
                RETURNING *
            `, [channelId, userId, seq, content, rootMessageId, clientKey]);

            // Update reply count on root message
            await client.query(
                'UPDATE chat_messages SET thread_reply_count = COALESCE(thread_reply_count, 0) + 1 WHERE id = $1',
                [rootMessageId]
            );

            await client.query(
                'UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3',
                [seq, channelId, userId]
            );

            await client.query('COMMIT');

            const fullMsg = await pool.query(`
                SELECT cm.*, u.username, u.name AS display_name
                FROM chat_messages cm JOIN users u ON u.id = cm.user_id WHERE cm.id = $1
            `, [msgResult.rows[0].id]);

            const message = chat.mapMessageRow(fullMsg.rows[0]);

            // Broadcast thread reply
            broadcastToChannel(channelId, 'chat:thread-reply', {
                channelId,
                rootMessageId,
                message
            });

            res.status(201).json(message);
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (err) {
        log.error('Error sending thread reply', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// BOOKMARKS
// ==========================================

// POST /api/chat/bookmarks — save message bookmark
router.post('/bookmarks', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const { messageId, category, note } = req.body;
        if (!messageId) return res.status(400).json({ error: 'Missing messageId' });
        const msg = await getMessageForChannelMember(parseId(messageId), userId, res);
        if (!msg) return;

        const pool = require('../db').pool;
        await pool.query(
            `INSERT INTO chat_bookmarks (user_id, message_id, category, note)
             VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, message_id) DO UPDATE SET category = $3, note = $4`,
            [userId, Number(msg.id), category || 'general', note || null]
        );
        res.json({ success: true });
    } catch (err) {
        log.error('Error saving bookmark', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/bookmarks — list user bookmarks
router.get('/bookmarks', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const category = req.query.category || null;
        const pool = require('../db').pool;
        const allowed = await loadReadableParkChatChannelIds(pool, req.user);

        let query = `
            SELECT b.*, cm.content, cm.created_at AS message_date, cm.channel_id,
                   u.username, u.name AS display_name, cc.name AS channel_name
            FROM chat_bookmarks b
            JOIN chat_messages cm ON cm.id = b.message_id
            JOIN users u ON u.id = cm.user_id
            JOIN chat_channels cc ON cc.id = cm.channel_id
            JOIN chat_channel_members ccm ON ccm.channel_id = cm.channel_id AND ccm.user_id = b.user_id
            WHERE b.user_id = $1 AND cm.channel_id = ANY($2::integer[])
              AND cm.deleted_at IS NULL AND cm.is_scheduled IS DISTINCT FROM TRUE
              AND (cm.expires_at IS NULL OR cm.expires_at > NOW())`;
        const params = [userId, [...allowed]];

        if (category) {
            query += ' AND b.category = $3';
            params.push(category);
        }
        query += ' ORDER BY b.created_at DESC LIMIT 100';

        const result = await pool.query(query, params);
        res.json(result.rows.map(r => ({
            id: r.id,
            messageId: r.message_id,
            content: r.content,
            messageDate: r.message_date,
            channelId: r.channel_id,
            channelName: r.channel_name,
            username: r.username,
            displayName: r.display_name || r.username,
            category: r.category,
            note: r.note,
            createdAt: r.created_at
        })));
    } catch (err) {
        log.error('Error loading bookmarks', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/bookmarks/:id — remove bookmark
router.delete('/bookmarks/:id', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const pool = require('../db').pool;
        await pool.query('DELETE FROM chat_bookmarks WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
        res.json({ success: true });
    } catch (err) {
        log.error('Error removing bookmark', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// SELF-DESTRUCT MESSAGES
// ==========================================

const EPHEMERAL_MAX_MINUTES = 60 * 24 * 365;

// POST /api/chat/channels/:id/ephemeral — send message that auto-deletes
router.post('/channels/:id/ephemeral', requireChannelMember, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        const expiresInMinutes = Number(req.body.expiresInMinutes);
        if (isNaN(channelId) || !(expiresInMinutes > 0 && expiresInMinutes <= EPHEMERAL_MAX_MINUTES)) {
            return res.status(400).json({ error: 'Missing parameters' });
        }
        const content = readMessageText(req.body.content, res);
        if (content === null) return;
        const clientKey = readClientMessageId(req.body.clientMessageId, res);
        if (clientKey === undefined) return;
        const existing = await findDuplicateClientMessage(channelId, userId, clientKey);
        if (existing) return res.status(200).json(existing);

        const pool = require('../db').pool;
        const announce = await pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [channelId]);
        if (announce.rows[0]?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
        }
        if (await respondIfChatBlocked(channelId, userId, res)) return;
        if (respondIfTooManyMessages(userId, channelId, res)) return;

        const expiresAt = new Date(Date.now() + expiresInMinutes * 60000).toISOString();

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            if (clientKey) {
                await chat.lockClientMessageKey(client, channelId, userId, clientKey);
                const dup = await client.query(
                    `SELECT cm.*, u.username, u.name AS display_name
                     FROM chat_messages cm JOIN users u ON u.id = cm.user_id
                     WHERE cm.channel_id = $1 AND cm.user_id = $2 AND cm.client_message_id = $3
                     ORDER BY cm.id LIMIT 1`,
                    [channelId, userId, clientKey]
                );
                if (dup.rows.length) {
                    await client.query('COMMIT');
                    return res.status(200).json(chat.mapMessageRow(dup.rows[0]));
                }
            }
            const seqResult = await client.query('SELECT next_chat_seq($1) AS seq', [channelId]);
            const seq = seqResult.rows[0].seq;
            const result = await client.query(`
                INSERT INTO chat_messages (channel_id, user_id, seq, content, expires_at, metadata, client_message_id)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING *
            `, [channelId, userId, seq, content, expiresAt,
                JSON.stringify({ ephemeral: true, expiresInMinutes }), clientKey]);

            await client.query(
                'UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3',
                [seq, channelId, userId]
            );
            await client.query('COMMIT');

            const fullMsg = await pool.query(`
                SELECT cm.*, u.username, u.name AS display_name
                FROM chat_messages cm JOIN users u ON u.id = cm.user_id WHERE cm.id = $1
            `, [result.rows[0].id]);
            const message = chat.mapMessageRow(fullMsg.rows[0]);

            broadcastToChannel(channelId, 'chat:message', { channelId, message });
            res.status(201).json(message);
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (err) {
        log.error('Error sending ephemeral message', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// SCHEDULED MESSAGES
// ==========================================

const SCHEDULED_CREATE_ATTEMPTS = 3;

function sendScheduledError(res, err, context) {
    if (err?.code === 'reply_unavailable') return res.status(400).json(REPLY_UNAVAILABLE);
    if (err?.scheduledCode) return res.status(err.statusCode).json({ error: err.message, code: err.scheduledCode });
    log.error(context, err);
    return res.status(500).json({ error: 'Internal server error' });
}

// Only the author sees a waiting message, so only the author's tabs hear about changes.
function notifyScheduledChanged(userId, channelId) {
    sendToUser(String(userId), 'chat:scheduled-changed', { channelId });
}

async function storeScheduledMessage({ channelId, userId, content, replyTo, scheduledAt, clientKey }) {
    const client = await require('../db').pool.connect();
    try {
        await client.query('BEGIN');
        if (clientKey) {
            await chat.lockClientMessageKey(client, channelId, userId, clientKey);
            const existingId = await chat.findClientMessageRowId(client, channelId, userId, clientKey);
            if (existingId) {
                await client.query('COMMIT');
                return { existingId };
            }
        }
        if (replyTo) await chat.requireLiveReply(client, channelId, replyTo);
        const result = await client.query(`
            INSERT INTO chat_messages (channel_id, user_id, seq, content, is_scheduled, scheduled_at, client_message_id, reply_to)
            VALUES ($1, $2, next_chat_seq($1), $3, true, $4, $5, $6)
            RETURNING id, channel_id, content, scheduled_at
        `, [channelId, userId, content, scheduledAt, clientKey, replyTo]);
        await client.query('COMMIT');
        return { row: result.rows[0] };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// The stored result of an earlier attempt with the same key, or null.
async function loadScheduledDuplicate(channelId, userId, clientKey) {
    if (!clientKey) return null;
    const result = await require('../db').pool.query(`
        SELECT id, channel_id, content, scheduled_at, is_scheduled, deleted_at FROM chat_messages
        WHERE channel_id = $1 AND user_id = $2 AND client_message_id = $3
        ORDER BY id LIMIT 1`, [channelId, userId, clientKey]);
    const row = result.rows[0];
    if (!row) return null;
    const state = row.deleted_at ? 'cancelled' : (row.is_scheduled === true ? 'scheduled' : 'sent');
    return { ...mapScheduledRow(row), state, duplicate: true };
}

// POST /api/chat/channels/:id/schedule — schedule a message
router.post('/channels/:id/schedule', requireChannelMember, async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const channelId = req.chatChannelId;
        const content = parseScheduledContent(req.body.content);
        const clientKey = readClientMessageId(req.body.clientMessageId, res);
        if (clientKey === undefined) return;

        // Answered before the time check: a late retry must report the stored message, not "past time".
        const existing = await loadScheduledDuplicate(channelId, userId, clientKey);
        if (existing) return res.status(200).json(existing);
        const scheduledAt = parseScheduledTime(req.body.scheduledAt);
        const replyTo = req.body.replyTo == null ? null : positiveId(req.body.replyTo);
        if (req.body.replyTo != null && !replyTo) return res.status(400).json(REPLY_UNAVAILABLE);

        const announce = await require('../db').pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [channelId]);
        if (announce.rows[0]?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
        }
        if (await respondIfChatBlocked(channelId, userId, res)) return;

        let stored;
        for (let attempt = 1; !stored; attempt++) {
            try {
                stored = await storeScheduledMessage({ channelId, userId, content, replyTo, scheduledAt, clientKey });
            } catch (err) {
                // A concurrent send may take the same number; nothing was stored, so try again.
                if (attempt >= SCHEDULED_CREATE_ATTEMPTS || err.code !== '23505') throw err;
            }
        }
        if (stored.existingId) return res.status(200).json(await loadScheduledDuplicate(channelId, userId, clientKey));
        notifyScheduledChanged(userId, channelId);
        res.status(201).json({ ...mapScheduledRow(stored.row), state: 'scheduled' });
    } catch (err) {
        sendScheduledError(res, err, 'Error scheduling message');
    }
});

// GET /api/chat/scheduled[?channelId=] — the caller's messages that were not sent yet.
// A message whose time just came stays listed until it is really sent.
router.get('/scheduled', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const pool = require('../db').pool;
        const channelId = req.query.channelId === undefined ? null : parseId(req.query.channelId);
        if (req.query.channelId !== undefined && !channelId) return res.status(400).json({ error: 'Invalid channel ID' });
        const allowed = await loadReadableParkChatChannelIds(pool, req.user);
        const channelIds = [...allowed].filter(id => !channelId || Number(id) === channelId);
        const result = await pool.query(`
            SELECT cm.id, cm.channel_id, cm.content, cm.scheduled_at, cc.name AS channel_name
            FROM chat_messages cm
            JOIN chat_channels cc ON cc.id = cm.channel_id
            WHERE cm.user_id = $1 AND cm.is_scheduled = true
              AND cm.deleted_at IS NULL AND cm.channel_id = ANY($2::integer[])
            ORDER BY cm.scheduled_at, cm.id
        `, [userId, channelIds]);
        res.set('Cache-Control', 'no-store').json(result.rows.map(r => ({ ...mapScheduledRow(r), channelName: r.channel_name })));
    } catch (err) {
        log.error('Error listing scheduled', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Someone else's message answers exactly like a missing one.
async function requireOwnScheduled(req, res) {
    const messageId = parseId(req.params.id);
    if (!messageId) {
        res.status(400).json({ error: 'Invalid message ID' });
        return null;
    }
    const userId = getCurrentUserId(req);
    const found = await require('../db').pool.query(
        'SELECT channel_id FROM chat_messages WHERE id = $1 AND user_id = $2 AND scheduled_at IS NOT NULL', [messageId, userId]);
    if (!found.rows[0]) {
        res.status(404).json({ error: 'Заплановане повідомлення не знайдено або вже скасовано', code: 'scheduled_not_found' });
        return null;
    }
    if (!await requireChannelMemberOrRespond(found.rows[0].channel_id, userId, res)) return null;
    return { messageId, userId };
}

// PATCH /api/chat/scheduled/:id — the author moves a waiting message to another time
router.patch('/scheduled/:id', async (req, res) => {
    try {
        const own = await requireOwnScheduled(req, res);
        if (!own) return;
        const scheduledAt = parseScheduledTime(req.body.scheduledAt);
        const message = await rescheduleScheduledChatMessage(require('../db').pool, { ...own, scheduledAt });
        notifyScheduledChanged(own.userId, message.channelId);
        res.json(message);
    } catch (err) {
        sendScheduledError(res, err, 'Error rescheduling message');
    }
});

// DELETE /api/chat/scheduled/:id — the author cancels a waiting message; it is never sent
router.delete('/scheduled/:id', async (req, res) => {
    try {
        const own = await requireOwnScheduled(req, res);
        if (!own) return;
        const message = await cancelScheduledChatMessage(require('../db').pool, own);
        notifyScheduledChanged(own.userId, message.channelId);
        res.json({ success: true, id: message.id, channelId: message.channelId });
    } catch (err) {
        sendScheduledError(res, err, 'Error cancelling scheduled message');
    }
});

// ==========================================
// TRANSLATE
// ==========================================

// POST /api/chat/translate — translate message text
router.post('/translate', async (req, res) => {
    try {
        const { text, targetLang } = req.body;
        if (!text || typeof text !== 'string') return res.status(400).json({ error: 'Missing text' });
        if (text.length > CHAT_TEXT_MAX) return res.status(400).json({ error: 'Message too long (max 4000 chars)' });

        const lang = targetLang || 'en';
        const result = await callUnifiedChatCompletion({
            scope: 'chat_ai',
            title: 'Event Genix Chat Translate',
            systemPrompt: `Translate the user text to ${lang === 'uk' ? 'Ukrainian' : 'English'}. Return only the translation, without explanations.`,
            userMessage: text,
            maxTokens: 500
        });

        if (!result.ok || !result.text) {
            return res.json({ translated: text, note: result.reason || 'AI provider unavailable' });
        }

        res.json({ translated: result.text, provider: result.provider, model: result.model });
    } catch (err) {
        log.error('Error translating', err);
        res.json({ translated: req.body.text });
    }
});

// ==========================================
// STICKERS
// ==========================================

// GET /api/chat/stickers — list all sticker packs with stickers
router.get('/stickers', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const packs = await pool.query('SELECT * FROM chat_sticker_packs ORDER BY is_default DESC, name');
        const stickers = await pool.query('SELECT * FROM chat_stickers ORDER BY pack_id, sort_order');

        // Only packs with stickers; an empty list makes the client use its built-in pack.
        res.json(buildStickerPackList(packs.rows, stickers.rows));
    } catch (err) {
        log.error('Error loading stickers', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// GIF SEARCH
// ==========================================

// GET /api/chat/gifs — search GIFs via GIPHY (the Tenor API was shut down on 2026-06-30).
// Without GIPHY_API_KEY the picker gets { provider: null, results: [] } and offers
// the user's own GIFs (upload + recently sent) instead of fake emoji "GIFs".
router.get('/gifs', async (req, res) => {
    const giphyKey = process.env.GIPHY_API_KEY;
    if (!giphyKey) return res.json({ provider: null, results: [] });
    try {
        const query = String(req.query.q || '').trim().slice(0, 100);
        const params = new URLSearchParams({ api_key: giphyKey, limit: '24', rating: 'g' });
        let endpoint = 'trending';
        if (query && query !== 'trending') {
            endpoint = 'search';
            params.set('q', query);
            params.set('lang', 'uk');
        }
        const resp = await fetch(`https://api.giphy.com/v1/gifs/${endpoint}?${params}`, {
            signal: AbortSignal.timeout(5000)
        });
        if (!resp.ok) throw new Error('GIPHY HTTP ' + resp.status);
        const data = await resp.json();
        const results = (data.data || []).map(g => {
            const images = g.images || {};
            return {
                id: g.id,
                title: g.title || '',
                preview: images.fixed_width_small?.url || images.fixed_width?.url || '',
                url: images.downsized_medium?.url || images.fixed_width?.url || images.original?.url || ''
            };
        }).filter(g => /^https:\/\/media\d*\.giphy\.com\//.test(g.url) && g.preview);
        res.json({ provider: 'giphy', results });
    } catch (err) {
        log.debug('GIF search error: ' + err.message);
        res.json({ provider: 'giphy', results: [], error: 'gif_search_failed' });
    }
});

// ==========================================
// QUICK REPLY TEMPLATES
// ==========================================

// GET /api/chat/templates — list user's templates
router.get('/templates', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const pool = require('../db').pool;
        const result = await pool.query(
            'SELECT * FROM chat_templates WHERE user_id = $1 ORDER BY shortcut', [userId]
        );
        res.json(result.rows.map(r => ({
            id: r.id, shortcut: r.shortcut, content: r.content, category: r.category
        })));
    } catch (err) {
        log.error('Error loading templates', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/templates — create template
router.post('/templates', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { shortcut, content, category } = req.body;
        if (!shortcut || !content) return res.status(400).json({ error: 'Missing shortcut or content' });

        const pool = require('../db').pool;
        const result = await pool.query(
            `INSERT INTO chat_templates (user_id, shortcut, content, category)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, shortcut) DO UPDATE SET content = $3, category = $4
             RETURNING *`,
            [userId, shortcut.toLowerCase().replace(/^\//, ''), content, category || 'general']
        );
        res.json({ id: result.rows[0].id, shortcut: result.rows[0].shortcut, content: result.rows[0].content, category: result.rows[0].category });
    } catch (err) {
        log.error('Error creating template', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/templates/:id — delete template
router.delete('/templates/:id', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const pool = require('../db').pool;
        await pool.query('DELETE FROM chat_templates WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
        res.json({ success: true });
    } catch (err) {
        log.error('Error deleting template', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// CHAT ACTIVITY STATS & PREMIUM COEFFICIENT
// ==========================================

// GET /api/chat/stats/me — my activity stats
router.get('/stats/me', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const days = parseInt(req.query.days || '30', 10);
        const stats = await chat.getChatActivityStats(userId, days);

        // Calculate premium coefficient (0.0 - 1.0 bonus)
        // Based on: messages, reactions received (helpfulness), active days, replies
        const totalMessages = parseInt(stats.total_messages || 0);
        const reactionsReceived = parseInt(stats.total_reactions_received || 0);
        const activeDays = parseInt(stats.active_days || 0);
        const totalReplies = parseInt(stats.total_replies || 0);

        // Normalized scores (each 0-25 points, total max 100)
        var msgScore = Math.min(totalMessages / 100, 1) * 25;        // 100 msgs = max
        var reactionScore = Math.min(reactionsReceived / 50, 1) * 25; // 50 reactions = max
        var dayScore = Math.min(activeDays / days, 1) * 25;           // every day = max
        var replyScore = Math.min(totalReplies / 30, 1) * 25;         // 30 replies = max

        var premiumCoefficient = Math.round((msgScore + reactionScore + dayScore + replyScore)) / 100;

        res.json({
            ...stats,
            days,
            premiumCoefficient: Math.min(premiumCoefficient, 1.0),
            breakdown: {
                messages: Math.round(msgScore),
                helpfulness: Math.round(reactionScore),
                consistency: Math.round(dayScore),
                responsiveness: Math.round(replyScore)
            }
        });
    } catch (err) {
        log.error('Error getting chat stats', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/stats/leaderboard — team leaderboard
router.get('/stats/leaderboard', async (req, res) => {
    try {
        const days = parseInt(req.query.days || '30', 10);
        const leaderboard = await chat.getChatActivityLeaderboard(days);
        const eligible = await loadParkWorkParticipantIds(require('../db').pool, 'chat');
        res.json(leaderboard.filter(row => eligible.has(Number(row.user_id))));
    } catch (err) {
        log.error('Error getting chat leaderboard', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// PRESENCE & LAST SEEN
// ==========================================

// GET /api/chat/channels/:id/changes?afterSeq=N&since=<cursor> — catch-up after a
// realtime gap: new messages after N plus recent edits and deletes since the cursor.
router.get('/channels/:id/changes', async (req, res) => {
    try {
        const channelId = parseInt(req.params.id, 10);
        const afterSeq = parseInt(req.query.afterSeq, 10);
        if (isNaN(channelId) || isNaN(afterSeq) || afterSeq < 0) return res.status(400).json({ error: 'Invalid params' });

        if (!await canReadParkChatChannel(require('../db').pool, req.user, channelId)) {
            return res.status(403).json({ error: 'Not a member' });
        }
        res.json(await chat.getChannelChanges(channelId, { afterSeq, since: req.query.since }));
    } catch (err) {
        log.error('Error fetching channel changes', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/channels/:id/messages/after/:seq — gap-fill after reconnect
router.get('/channels/:id/messages/after/:seq', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const channelId = parseInt(req.params.id, 10);
        const afterSeq = parseInt(req.params.seq, 10);
        if (isNaN(channelId) || isNaN(afterSeq)) return res.status(400).json({ error: 'Invalid params' });

        if (!await canReadParkChatChannel(require('../db').pool, req.user, channelId)) {
            return res.status(403).json({ error: 'Not a member' });
        }

        const result = await require('../db').pool.query(`
            SELECT cm.*, u.username, u.name AS display_name,
                ${chat.REPLY_FIELDS}
            FROM chat_messages cm
            JOIN users u ON u.id = cm.user_id
            ${chat.REPLY_JOIN}
            WHERE cm.channel_id = $1 AND cm.seq > $2 AND cm.is_scheduled IS DISTINCT FROM TRUE
            ORDER BY cm.seq ASC
            LIMIT 200
        `, [channelId, afterSeq]);

        const messages = result.rows.map(row => chat.mapMessageRow(row));
        res.json(messages);
    } catch (err) {
        log.error('Error fetching gap-fill messages', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/online — list online user IDs
router.get('/online', async (req, res) => {
    try {
        const { getOnlineUserIds } = require('../services/websocket');
        const eligible = await loadParkWorkParticipantIds(require('../db').pool, 'chat');
        res.json({ onlineUserIds: getOnlineUserIds().filter(id => eligible.has(Number(id))) });
    } catch (err) {
        res.json({ onlineUserIds: [] });
    }
});

// GET /api/chat/users/:id/last-seen — get last seen time
router.get('/users/:id/last-seen', async (req, res) => {
    try {
        const targetId = parseInt(req.params.id, 10);
        if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });
        if (!await hasParkChatTarget(targetId)) return res.status(404).json({ error: 'User not found' });

        const { getOnlineUserIds, getLastSeen } = require('../services/websocket');
        const onlineIds = getOnlineUserIds();

        if (onlineIds.includes(String(targetId))) {
            return res.json({ online: true, lastSeen: null });
        }

        // Check in-memory first, then DB
        const inMemory = getLastSeen(String(targetId));
        if (inMemory) {
            return res.json({ online: false, lastSeen: inMemory.toISOString() });
        }

        const pool = require('../db').pool;
        const result = await pool.query('SELECT last_seen_at FROM users WHERE id = $1', [targetId]);
        const lastSeen = result.rows[0]?.last_seen_at || null;
        res.json({ online: false, lastSeen: lastSeen });
    } catch (err) {
        log.error('Error getting last seen', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// PUSH NOTIFICATION SUBSCRIPTIONS
// ==========================================

// POST /api/chat/push/subscribe — save push subscription
router.post('/push/subscribe', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { endpoint, keys } = req.body || {};
        if (!isPushSubscription({ endpoint, keys })) {
            return res.status(400).json({ error: 'Invalid subscription' });
        }
        const pool = require('../db').pool;
        await pool.query(`
            INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id, endpoint) DO UPDATE SET p256dh = $3, auth = $4
        `, [userId, endpoint, keys.p256dh, keys.auth]);
        res.json({ success: true });
    } catch (err) {
        log.error('Error saving push subscription', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/chat/push/unsubscribe — remove push subscription
router.delete('/push/unsubscribe', async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { endpoint } = req.body;
        const pool = require('../db').pool;
        await pool.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [userId, endpoint]);
        res.json({ success: true });
    } catch (err) {
        log.error('Error removing push subscription', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/push/vapid-key — return public VAPID key
router.get('/push/vapid-key', async (req, res) => {
    // Empty while push is off, so a phone never subscribes with a key the server cannot sign for.
    res.json({ publicKey: getPublicVapidKey() });
});

// POST /api/chat/push/check — is this device of the signed-in user saved, and which key does the server use
router.post('/push/check', async (req, res) => {
    try {
        res.json(await checkSubscription({ userId: req.user.id || req.user.userId, endpoint: req.body?.endpoint }));
    } catch (err) {
        log.error('Error checking push subscription', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/push/test — fixed-text push to this device of the signed-in user only
router.post('/push/test', async (req, res) => {
    try {
        const result = await sendTestPush({ userId: req.user.id || req.user.userId, endpoint: req.body?.endpoint });
        if (result.step === 'rate_limited') res.status(429).set('Retry-After', String(result.retryAfterSeconds));
        res.json(result);
    } catch (err) {
        log.error('Error sending test push', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/push/status — key state and subscription counts, without endpoints or keys
router.get('/push/status', requireAction('manage_settings'), async (_req, res) => {
    try {
        res.json(await getPushStatus());
    } catch (err) {
        log.error('Error loading push status', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ============================================================
// CHAT POLLS / VOTING (v25.4.0)
// ============================================================

// POST /api/chat/channels/:id/poll — create poll in channel
const POLL_OPTION_MAX = 500;

router.post('/channels/:id/poll', requireChannelMember, async (req, res) => {
    try {
        const channelId = req.chatChannelId;
        const userId = getCurrentUserId(req);
        const { options, pollType, isAnonymous } = req.body;
        const question = typeof req.body.question === 'string' ? req.body.question.trim() : '';
        const optionTexts = (Array.isArray(options) ? options : [])
            .map(option => (typeof option === 'string' ? option : option?.text))
            .map(text => (typeof text === 'string' ? text.trim() : ''));

        if (!question || optionTexts.length < 2 || optionTexts.length > 10 || optionTexts.some(text => !text)) {
            return res.status(400).json({ error: 'Потрібно питання та 2-10 варіантів' });
        }
        if (question.length > CHAT_TEXT_MAX || optionTexts.some(text => text.length > POLL_OPTION_MAX)) {
            return res.status(400).json({ error: 'Питання або варіант відповіді надто довгі' });
        }
        const expiresInMinutes = req.body.expiresInMinutes ? Number(req.body.expiresInMinutes) : 0;
        if (!(expiresInMinutes >= 0 && expiresInMinutes <= EPHEMERAL_MAX_MINUTES)) {
            return res.status(400).json({ error: 'Невірний час завершення опитування' });
        }

        const announce = await require('../db').pool.query('SELECT is_announce FROM chat_channels WHERE id = $1', [channelId]);
        if (announce.rows[0]?.is_announce === true && !canPostChatAnnouncements(req.user)) {
            return res.status(403).json({ error: '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.' });
        }

        if (await respondIfChatBlocked(channelId, userId, res)) return;
        if (respondIfTooManyMessages(userId, channelId, res)) return;

        const pollOptions = optionTexts.map(text => ({ text, votes: 0 }));
        const expiresAt = expiresInMinutes ? new Date(Date.now() + expiresInMinutes * 60000) : null;

        const pool = require('../db').pool;
        const client = await pool.connect();
        let message;
        let poll;
        try {
            await client.query('BEGIN');
            const msgResult = await client.query(
                `INSERT INTO chat_messages (channel_id, user_id, content, type)
                 VALUES ($1, $2, $3, 'poll') RETURNING *`,
                [channelId, userId, question]
            );
            message = msgResult.rows[0];

            const pollResult = await client.query(
                `INSERT INTO chat_polls (channel_id, message_id, question, options, poll_type, is_anonymous, expires_at, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
                [channelId, message.id, question, JSON.stringify(pollOptions),
                 pollType || 'single', isAnonymous || false, expiresAt, userId]
            );
            poll = pollResult.rows[0];
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }

        // Broadcast via WebSocket
        try {
            broadcastToChannel(channelId, 'chat:message', {
                channelId,
                message: { ...chat.mapMessageRow(message), poll }
            }, String(userId));
        } catch (e) { /* ws not ready */ }

        res.json({ success: true, poll, message });
    } catch (err) {
        log.error('Create poll error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/polls/:pollId/vote — vote on a poll
router.post('/polls/:pollId/vote', async (req, res) => {
    try {
        const pollId = parseId(req.params.pollId);
        const userId = getCurrentUserId(req);
        const { optionIndex } = req.body;
        const parsedOptionIndex = Number(optionIndex);
        if (!Number.isInteger(parsedOptionIndex)) {
            return res.status(400).json({ error: 'Invalid option index' });
        }

        const loaded = await getPollForChannelMember(pollId, userId, res);
        if (!loaded) return;
        const { pool } = loaded;

        const client = await pool.connect();
        let updatedOptions;
        let channelId;
        try {
            await client.query('BEGIN');
            const pollResult = await client.query('SELECT * FROM chat_polls WHERE id = $1 FOR UPDATE', [pollId]);
            if (pollResult.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Опитування не знайдено' });
            }
            const poll = pollResult.rows[0];
            channelId = poll.channel_id;

            // Check poll is open under the row lock so close/expiry races cannot split writes.
            if (poll.is_closed) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Опитування закрито' });
            }
            if (poll.expires_at && new Date(poll.expires_at) < new Date()) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Час опитування вичерпано' });
            }

            const options = getPollOptions(poll);
            if (parsedOptionIndex < 0 || parsedOptionIndex >= options.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Невірний варіант' });
            }

            if (poll.poll_type === 'single') {
                await client.query('DELETE FROM chat_poll_votes WHERE poll_id = $1 AND user_id = $2', [pollId, userId]);
            }

            await client.query(
                `INSERT INTO chat_poll_votes (poll_id, user_id, option_index)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (poll_id, user_id, option_index) DO NOTHING`,
                [pollId, userId, parsedOptionIndex]
            );

            const voteCounts = await client.query(
                `SELECT option_index, COUNT(*) AS cnt FROM chat_poll_votes WHERE poll_id = $1 GROUP BY option_index`,
                [pollId]
            );
            updatedOptions = options.map((opt, i) => {
                const vc = voteCounts.rows.find(r => Number(r.option_index) === i);
                return { ...opt, votes: vc ? parseInt(vc.cnt, 10) : 0 };
            });
            await client.query('UPDATE chat_polls SET options = $1 WHERE id = $2', [JSON.stringify(updatedOptions), pollId]);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }

        // Broadcast vote update
        try {
            broadcastToChannel(channelId, 'chat:poll-update', {
                channelId,
                pollId,
                options: updatedOptions
            });
        } catch (e) { /* ws not ready */ }

        res.json({ success: true, options: updatedOptions });
    } catch (err) {
        log.error('Poll vote error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/chat/polls/:pollId/close — close a poll
router.post('/polls/:pollId/close', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const pollId = parseId(req.params.pollId);
        const loaded = await getPollForChannelMember(pollId, userId, res);
        if (!loaded) return;
        const { pool } = loaded;
        const result = await pool.query(
            `UPDATE chat_polls SET is_closed = true WHERE id = $1 AND created_by = $2 RETURNING *`,
            [pollId, userId]
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Опитування не знайдено' });

        try {
            broadcastToChannel(result.rows[0].channel_id, 'chat:poll-closed', {
                channelId: result.rows[0].channel_id,
                pollId
            });
        } catch (e) { /* ok */ }

        res.json({ success: true, poll: result.rows[0] });
    } catch (err) {
        log.error('Close poll error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/chat/polls/:pollId/results — poll results with percentages
router.get('/polls/:pollId/results', async (req, res) => {
    try {
        const userId = getCurrentUserId(req);
        const pollId = parseId(req.params.pollId);
        const loaded = await getPollForChannelMember(pollId, userId, res);
        if (!loaded) return;
        const { poll, pool } = loaded;
        const totalVotes = await pool.query(
            'SELECT COUNT(DISTINCT user_id) AS total FROM chat_poll_votes WHERE poll_id = $1',
            [pollId]
        );
        const total = parseInt(totalVotes.rows[0].total);

        const options = poll.options.map(opt => ({
            ...opt,
            percentage: total > 0 ? Math.round((opt.votes / total) * 100) : 0
        }));

        // Get voters if not anonymous
        let voters = [];
        if (!poll.is_anonymous) {
            const voterResult = await pool.query(
                `SELECT v.option_index, u.name, u.id AS user_id FROM chat_poll_votes v
                 JOIN users u ON u.id = v.user_id WHERE v.poll_id = $1`,
                [pollId]
            );
            voters = voterResult.rows;
        }

        res.json({ poll: { ...poll, options }, totalVoters: total, voters });
    } catch (err) {
        log.error('Poll results error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v33.7.0: CRM SLASH COMMANDS
// ==========================================

// POST /api/chat/slash — CRM slash commands (/вільно, /броні, /задачі, /склад)
router.post('/slash', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const { command, args } = req.body;
        if (!command) return res.status(400).json({ error: 'command required' });
        const cmd = command.toLowerCase().trim().replace(/^\/+/, '');

        function parseArgsDate(arg) {
            if (!arg || ['сьогодні', 'today', 'зараз'].includes(arg.toLowerCase()))
                return new Date().toISOString().slice(0, 10);
            const dm = arg.match(/^(\d{1,2})\.(\d{1,2})$/);
            if (dm) return `${new Date().getFullYear()}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`;
            const dmy = arg.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
            if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
            return arg;
        }

        let reply = null;
        switch (cmd) {
            case 'вільно':
            case 'free': {
                if (!canViewTimelinePage(req.user, 'event_genix')
                    || !userBusinessModuleState(req.user, 'event_genix', 'timeline').available) return res.status(403).json({ error: 'Timeline access required' });
                const date = parseArgsDate(args);
                const params = [date];
                const visibility = getVisibleBookingScope(req.user, params, 'b');
                const bk = await pool.query(
                    `SELECT SUBSTRING(b.time, 1, 5) AS t
                     FROM bookings b
                     WHERE b.date = $1 AND b.status != 'cancelled' AND b.business_context = 'event_genix'
                     ${visibility.sql}
                     ORDER BY b.time`,
                    params
                );
                const busy = bk.rows.map(r => r.t);
                const slots = ['10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00'];
                const free = slots.filter(s => !busy.includes(s));
                reply = free.length
                    ? `📅 Вільно ${date}:\n${free.join(' · ')}`
                    : `📅 ${date}: всі слоти зайняті (${busy.length} бронювань)`;
                break;
            }
            case 'броні':
            case 'bookings': {
                if (!canViewTimelinePage(req.user, 'event_genix')
                    || !userBusinessModuleState(req.user, 'event_genix', 'timeline').available) return res.status(403).json({ error: 'Timeline access required' });
                const date = parseArgsDate(args);
                const params = [date];
                const visibility = getVisibleBookingScope(req.user, params, 'b');
                const rows = await pool.query(
                    `SELECT SUBSTRING(b.time,1,5) AS t, b.program_name, b.label
                     FROM bookings b
                     WHERE b.date = $1 AND b.status != 'cancelled' AND b.business_context = 'event_genix'
                     ${visibility.sql}
                     ORDER BY b.time LIMIT 20`,
                    params
                );
                reply = rows.rowCount
                    ? `📋 Бронювання ${date} (${rows.rowCount}):\n` + rows.rows.map(r => `${r.t} — ${r.program_name} | ${r.label}`).join('\n')
                    : `📋 ${date}: бронювань немає`;
                break;
            }
            case 'задачі':
            case 'tasks': {
                if (!resolveCapability(req.user, '/tasks', { type: 'page' }).allowed
                    || !userBusinessModuleState(req.user, 'event_genix', 'tasks').available) return res.status(403).json({ error: 'Tasks access required' });
                const taskParams = [];
                const taskScope = buildTaskVisibilityScope(req.user, taskParams, 't');
                const rows = await pool.query(
                    `SELECT title, priority, deadline FROM tasks t
                     WHERE t.business_context = 'event_genix' AND status IN ('todo', 'in_progress') ${taskScope}
                     ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, deadline NULLS LAST
                     LIMIT 5`,
                    taskParams
                );
                reply = rows.rowCount
                    ? `✅ Задачі (${rows.rowCount}):\n` + rows.rows.map(t =>
                        `• ${t.title.slice(0, 50)}` + (t.deadline ? ` 📅${String(t.deadline).slice(5, 10)}` : '')
                    ).join('\n')
                    : '✅ Немає активних задач!';
                break;
            }
            case 'склад': {
                if (!resolveCapability(req.user, '/warehouse', { type: 'page' }).allowed
                    || !userBusinessModuleState(req.user, 'event_genix', 'warehouse').available) return res.status(403).json({ error: 'Warehouse access required' });
                const search = args ? `%${args}%` : '%';
                const rows = await pool.query(
                    `SELECT name, quantity, min_quantity, unit FROM warehouse_stock
                     WHERE name ILIKE $1 AND is_active = true AND business_context = 'event_genix' ORDER BY name LIMIT 5`,
                    [search]
                );
                reply = rows.rowCount
                    ? `📦 Склад:\n` + rows.rows.map(s =>
                        `${s.quantity <= s.min_quantity ? '⚠️' : '✅'} ${s.name}: ${s.quantity} ${s.unit}` +
                        (s.quantity <= s.min_quantity ? ` (мін: ${s.min_quantity})` : '')
                    ).join('\n')
                    : '📦 Нічого не знайдено на складі';
                break;
            }
            default:
                return res.status(404).json({ error: `Невідома команда: /${command}` });
        }
        res.json({ success: true, reply, command: cmd, args: args || '' });
    } catch (err) {
        log.error('[Slash] Error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ==========================================
// v33.7.0: BOOKING-LINKED CHAT CHANNELS
// ==========================================

// POST /api/chat/booking-channel
router.post('/booking-channel', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const { bookingId } = req.body;
        if (!bookingId || typeof bookingId !== 'string') return res.status(400).json({ error: 'bookingId required' });

        const userId = req.user.id || req.user.userId;
        const result = await provisionBookingChatChannel({ pool, bookingId, userId, actor: req.user });
        if (result.notFound) return res.status(404).json({ error: 'Booking not found' });
        if (result.existingByLink && !await requireChannelMemberOrRespond(result.channel.id, userId, res)) return;

        res.json({ success: true, channel: result.channel, isNew: result.isNew });
    } catch (err) {
        log.error('[BookingChannel] Error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/chat/booking-channel/:bookingId
router.get('/booking-channel/:bookingId', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const r = await pool.query(
            'SELECT * FROM chat_channels WHERE linked_booking_id = $1',
            [req.params.bookingId]
        );
        const channel = r.rows[0] || null;
        if (channel && !await requireChannelMemberOrRespond(channel.id, getCurrentUserId(req), res)) return;
        res.json({ success: true, channel });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ==========================================
// v33.7.0: USER STATUS
// ==========================================

// PATCH /api/chat/users/me/status
router.patch('/users/me/status', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const { status, emoji, until } = req.body;
        const userId = req.user.id || req.user.userId;
        const untilVal = until && new Date(until) > new Date() ? until : null;
        if ((status && (typeof status !== 'string' || [...status].length > 100)) || (emoji && !isShortEmoji(emoji))) {
            return res.status(400).json({ success: false, error: 'Статус надто довгий або має недопустимі символи' });
        }

        await pool.query(
            `UPDATE users SET chat_status = $1, chat_status_emoji = $2, chat_status_until = $3 WHERE id = $4`,
            [status || null, emoji || null, untilVal, userId]
        );

        try {
            const { broadcast } = require('../services/websocket');
            broadcast('user:status', { userId: String(userId), status: status || null, emoji: emoji || null });
        } catch (e) { /* silent */ }

        res.json({ success: true });
    } catch (err) {
        log.error('[UserStatus] Error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ==========================================
// v33.7.0: MESSAGE REMINDERS
// ==========================================

// GET /api/chat/messages/:id/task-source — state of the task made from this message
router.get('/messages/:id/task-source', async (req, res) => {
    try {
        const messageId = parseInt(req.params.id, 10);
        if (!Number.isSafeInteger(messageId) || messageId <= 0) return res.status(400).json({ error: 'Invalid message ID' });
        const userId = getCurrentUserId(req);
        const actor = res.locals?.parkChatActor;
        const pool = require('../db').pool;
        const view = await describeChatMessageTask(pool, {
            actorUserId: userId,
            messageId,
            businessContext: DEFAULT_BUSINESS_CONTEXT,
            canReadChannel: (channelId) => Number(actor?.id) === Number(userId) && canReadParkChatChannel(pool, actor, channelId)
        });
        res.json({ success: true, ...view });
    } catch (err) {
        log.error('[TaskSource] Error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/chat/messages/:id/remind — MUST be BEFORE GET /messages/:id/thread
router.post('/messages/:id/remind', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const messageId = parseInt(req.params.id, 10);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Невірний ID повідомлення' });

        const { remindAt } = req.body;
        if (!remindAt) return res.status(400).json({ error: 'Потрібен час нагадування' });
        const remindDate = new Date(remindAt);
        if (isNaN(remindDate.getTime()) || remindDate <= new Date()) {
            return res.status(400).json({ error: 'Час нагадування має бути в майбутньому' });
        }
        const remindAtIso = remindDate.toISOString();

        const m = await getMessageForChannelMember(messageId, getCurrentUserId(req), res);
        if (!m) return;

        const result = await createChatReminderTask({
            pool,
            message: m,
            user: req.user,
            remindAtIso
        });

        log.info(`[Remind] Task #${result.taskId} ${result.duplicate ? 'reused' : 'created'} for msg #${messageId} at ${remindAtIso}`);
        res.json({ success: true, taskId: result.taskId, remindAt: remindAtIso, duplicate: result.duplicate, sourceId: result.sourceId });
    } catch (err) {
        log.error('[Remind] Error', err);
        res.status(500).json({ success: false, error: 'Внутрішня помилка сервера' });
    }
});

// ==========================================
// v33.7.0: ANNOUNCE MODE + IMPORTANT MESSAGES
// ==========================================

// PATCH /api/chat/messages/:id/important — toggle important
router.patch('/messages/:id/important', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const messageId = parseInt(req.params.id, 10);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Invalid message ID' });

        if (!canModerateChatMessages(req.user)) {
            return res.status(403).json({ error: 'Тільки модератори чату можуть позначати важливі' });
        }

        const { important } = req.body;
        const msg = await getMessageForChannelMember(messageId, getCurrentUserId(req), res);
        if (!msg) return;
        const r = await pool.query(
            `UPDATE chat_messages SET is_important = $1 WHERE id = $2 RETURNING channel_id`,
            [important === true, messageId]
        );
        if (!r.rowCount) return res.status(404).json({ error: 'Message not found' });

        broadcastToChannel(r.rows[0].channel_id, 'chat:important', {
            channelId: r.rows[0].channel_id,
            messageId,
            important: important === true
        });

        res.json({ success: true });
    } catch (err) {
        log.error('[Important] Error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ==========================================
// v33.9.0: ROOM CHANNELS
// ==========================================

// POST /api/chat/room-channels/init — create channels for all rooms
router.post('/room-channels/init', async (req, res) => {
    try {
        if (!canViewTimelinePage(req.user, 'event_genix')
            || !userBusinessModuleState(req.user, 'event_genix', 'timeline').available) {
            return res.status(403).json({ error: 'Timeline access required' });
        }
        const pool = require('../db').pool;
        if (!canManageAllChatChannels(req.user)) {
            return res.status(403).json({ error: 'channel_manage_required' });
        }
        const roomParams = [];
        const roomScope = getVisibleBookingScope(req.user, roomParams, 'b');
        const rooms = await pool.query(
            `SELECT DISTINCT b.line_id FROM bookings b
             WHERE b.line_id IS NOT NULL AND b.line_id != '' AND b.business_context = 'event_genix'
             ${roomScope.sql}
             ORDER BY b.line_id`,
            roomParams
        );
        const created = [];
        for (const room of rooms.rows) {
            const userId = req.user.id || req.user.userId;
            const result = await provisionRoomChatChannel({ pool, lineId: room.line_id, userId });
            created.push({ lineId: room.line_id, channelId: result.channel.id, isNew: result.isNew });
        }
        res.json({ success: true, channels: created });
    } catch (err) {
        log.error('[RoomChannels] Init error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/chat/room-channels/:lineId/history — full room chronology
router.get('/room-channels/:lineId/history', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const { lineId } = req.params;
        const limit = Math.min(parseInt(req.query.limit || '50'), 200);

        const chanRow = await pool.query('SELECT id FROM chat_channels WHERE line_id = $1 LIMIT 1', [lineId]);
        if (chanRow.rowCount && !await requireChannelMemberOrRespond(chanRow.rows[0].id, getCurrentUserId(req), res)) return;

        // Bookings in this room
        const bookingParams = [lineId, limit];
        const bookingScope = getVisibleBookingScope(req.user, bookingParams, 'b');
        const canReadHistory = canViewTimelinePage(req.user, 'event_genix')
            && userBusinessModuleState(req.user, 'event_genix', 'timeline').available
            && resolveCapability(req.user, 'bookings.details.view').allowed
            && resolveCapability(req.user, 'bookings.contacts.view').allowed;
        const bookings = canReadHistory ? await pool.query(
            `SELECT 'booking' AS source_type, id AS source_id,
                    date || 'T' || SUBSTRING(time,1,5) AS event_time,
                    program_name || ' | ' || COALESCE(group_name, label, '') AS content,
                    status, kids_count, created_by
             FROM bookings b WHERE b.line_id = $1 AND b.business_context = 'event_genix'
             ${bookingScope.sql}
             ORDER BY b.date DESC, b.time DESC LIMIT $2`,
            bookingParams
        ) : { rows: [] };

        // Chat messages in room channel
        let chatMsgs = { rows: [] };
        if (chanRow.rowCount) {
            chatMsgs = await pool.query(
                `SELECT 'chat' AS source_type, cm.id::text AS source_id,
                        cm.created_at AS event_time, cm.content, u.name AS author
                 FROM chat_messages cm JOIN users u ON u.id = cm.user_id
                 WHERE cm.channel_id = $1 AND cm.deleted_at IS NULL AND cm.is_scheduled IS DISTINCT FROM TRUE
                   AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
                 ORDER BY cm.created_at DESC LIMIT $2`,
                [chanRow.rows[0].id, limit]
            );
        }

        const all = [...bookings.rows, ...chatMsgs.rows]
            .sort((a, b) => new Date(b.event_time) - new Date(a.event_time))
            .slice(0, limit);

        res.json({ success: true, history: all, lineId });
    } catch (err) {
        log.error('[RoomChannels] History error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ==========================================
// v33.9.0: CHAT PREFERENCES
// ==========================================

// GET /api/chat/preferences
router.get('/preferences', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const userId = req.user.id || req.user.userId;
        let prefs = await pool.query('SELECT * FROM chat_user_preferences WHERE user_id = $1', [userId]);
        if (!prefs.rowCount) {
            prefs = await pool.query('INSERT INTO chat_user_preferences (user_id) VALUES ($1) RETURNING *', [userId]);
        }
        res.json({ success: true, preferences: prefs.rows[0] });
    } catch (err) { res.status(500).json({ success: false, error: 'Internal server error' }); }
});

// PATCH /api/chat/preferences
router.patch('/preferences', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const userId = req.user.id || req.user.userId;
        const { accentColor, messageFont, chatSignature, moodEmoji, notificationSound, channelSounds, wallpaper } = req.body;
        const sets = ['updated_at = NOW()'], vals = [];
        let idx = 1;
        if (accentColor !== undefined)       { sets.push(`accent_color = $${idx++}`); vals.push(accentColor); }
        if (messageFont !== undefined)       { sets.push(`message_font = $${idx++}`); vals.push(messageFont); }
        if (chatSignature !== undefined)     { sets.push(`chat_signature = $${idx++}`); vals.push((chatSignature || '').slice(0, 80) || null); }
        if (moodEmoji !== undefined)         { sets.push(`mood_emoji = $${idx++}`); sets.push('mood_date = CURRENT_DATE'); vals.push(moodEmoji || null); }
        if (notificationSound !== undefined) { sets.push(`notification_sound = $${idx++}`); vals.push(notificationSound); }
        if (channelSounds !== undefined)     { sets.push(`channel_sounds = $${idx++}`); vals.push(JSON.stringify(channelSounds)); }
        if (wallpaper !== undefined)         { sets.push(`wallpaper = $${idx++}`); vals.push(wallpaper); }
        vals.push(userId);
        await pool.query('INSERT INTO chat_user_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
        await pool.query(`UPDATE chat_user_preferences SET ${sets.join(', ')} WHERE user_id = $${idx}`, vals);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: 'Internal server error' }); }
});

// ==========================================
// v33.9.0: SUPER REACTION
// ==========================================

router.post('/messages/:id/super-reaction', async (req, res) => {
    try {
        const pool = require('../db').pool;
        const { emoji } = req.body;
        if (!isShortEmoji(emoji)) return res.status(400).json({ error: 'emoji required' });
        const userId = getCurrentUserId(req);
        const username = req.user.username;
        const COST = 5;

        const messageId = parseInt(req.params.id, 10);
        if (isNaN(messageId)) return res.status(400).json({ error: 'Invalid message ID' });
        const superMsg = await getMessageForChannelMember(messageId, userId, res);
        if (!superMsg) return;

        const gamification = require('../services/gamification');
        try {
            await gamification.spendCoins(username, COST, 'super_reaction', `Супер-реакція ${emoji}`);
        } catch (e) {
            return res.status(402).json({ error: `Недостатньо монет (потрібно ${COST})` });
        }

        await pool.query(
            `INSERT INTO chat_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
            [messageId, userId, emoji]
        );

        broadcastToChannel(superMsg.channel_id, 'chat:super-reaction', {
            channelId: superMsg.channel_id,
            messageId,
            emoji, username, fromUserId: String(userId)
        });

        res.json({ success: true, coinsSpent: COST });
    } catch (err) {
        log.error('[SuperReaction] Error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

module.exports = router;
module.exports.createChatReminderTask = createChatReminderTask;
