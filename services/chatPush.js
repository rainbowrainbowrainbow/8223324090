'use strict';

/**
 * services/chatPush.js — Web Push delivery for chat messages and task assignments.
 *
 * What a lock screen may show (owner's decision, 2026-12-26): the first line of
 * the message or the task title, unless the person turned it off in their
 * profile (chat_user_preferences.push_hide_text). Then a push says only who and
 * where. The choice is applied here, so hidden text never reaches the push
 * service or the phone. Always hidden: the text of a self-deleting message and
 * the name of a chat linked to a client record.
 */

const crypto = require('node:crypto');

const { createLogger } = require('../utils/logger');
const { isSilentMessage, shortPersonName } = require('../js/chat-ui-helpers');
const { canSeeCardMessage, mayBeLimited } = require('./chatCards/visibility');
const { mutedSql } = require('./chatMute');

const log = createLogger('ChatPush');

const CHAT_PUSH_BODY = 'Нове повідомлення';
const DM_PUSH_BODY = 'Особисте повідомлення';
const TASK_PUSH_TITLE = 'Нова задача';
const TEST_PUSH_TITLE = 'Перевірка сповіщень';
const TEST_PUSH_BODY = 'Сповіщення доходять до цього пристрою.';

// The push service drops a message once TTL passes, so one hour lost everything sent while a phone was offline.
// Apple: "To attempt to deliver the notification immediately, specify high"; the default may wait to save power.
const PUSH_OPTIONS = Object.freeze({ TTL: 24 * 60 * 60, urgency: 'high', timeout: 10000 });
const FAILURE_LOG_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FAILURE_LOG_MAX_KEYS = 500;
const TEST_PUSH_MIN_GAP_MS = 10 * 1000;
const TEST_PUSH_WINDOW_MS = 10 * 60 * 1000;
const TEST_PUSH_WINDOW_MAX = 5;
const DEFAULT_VAPID_SUBJECT = 'mailto:admin@eventgenix.com';
const MAX_NAME_LENGTH = 60;
const MAX_CHANNEL_NAME_LENGTH = 40;
const MAX_PREVIEW_LENGTH = 140;
const PREVIEW_LABELS = Object.freeze({ gif: 'GIF', sticker: 'Стікер', audio: 'Голосове повідомлення', voice: 'Голосове повідомлення' });
// The photo is named only by our own upload path: an outside address would tell its host who got a push.
const AVATAR_PATH = /^\/uploads\/profile-avatars\/[\w-][\w.-]{0,200}$/;

function positiveInt(value) {
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function shortText(value, max) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    // Never cut an emoji in half: its first unit alone is shown as a broken character.
    return text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text;
}

function senderLabel(name) {
    return shortText(name, MAX_NAME_LENGTH) || 'колеги';
}

/** « в Кухня» for a channel, empty for a direct message. */
const isCrmChannel = channel => (channel?.linked_entity_type || channel?.linkedEntityType) === 'crm_personal';

function placeLabel(channel) {
    if (channel && (channel.is_dm || channel.isDm)) return '';
    // Channels linked to bookings/leads can be named after a client: keep those names off the lock screen.
    const linked = Boolean(channel && (channel.linked_entity_type || channel.linkedEntityType));
    const name = linked ? '' : shortText(channel?.name, MAX_CHANNEL_NAME_LENGTH);
    return name ? ` в ${name}` : ' в робочому чаті';
}

/** One line of a chat message for a lock screen, or '' when there is nothing to show. */
function messagePreview(message) {
    if (!message || message.expiresAt || message.metadata?.ephemeral) return '';
    return PREVIEW_LABELS[message.contentType] || shortText(message.content, MAX_PREVIEW_LENGTH);
}

/**
 * channel: { id, name, is_dm, linked_entity_type } — the row from chat_channels.
 * preview: the line from messagePreview, or '' for a person who hides the text.
 */
function buildChatPushPayload({ channelId, channel = null, senderName = '', senderAvatar = '', preview = '', silent = false } = {}) {
    const id = positiveInt(channelId ?? channel?.id);
    const isDm = Boolean(channel && (channel.is_dm || channel.isDm));
    return {
        v: 1,
        kind: 'chat',
        title: isCrmChannel(channel) ? 'CRM' : `${shortText(senderName, MAX_NAME_LENGTH) || 'Колега'}${placeLabel(channel)}`,
        body: preview || (isDm ? DM_PUSH_BODY : CHAT_PUSH_BODY),
        ...(AVATAR_PATH.test(senderAvatar || '') ? { icon: senderAvatar } : {}),
        tag: id ? `chat-${id}` : 'chat',
        renotify: true,
        url: id ? `/chat.html?channelId=${id}` : '/chat.html',
        channelId: id,
        ...(silent ? { silent: true } : {})
    };
}

/** «Тебе згадали в Кухня»; in a direct message there is no place to name. */
function mentionTitle(channel, { urgent = false } = {}) {
    return `${urgent ? 'Терміново: тебе' : 'Тебе'} згадали${placeLabel(channel)}`;
}

/** A mention has its own tag, so the next ordinary message in the chat does not replace it on the phone. */
function buildMentionPushPayload({ repeat = false, urgent = false, ...message } = {}) {
    const payload = buildChatPushPayload(message);
    const sender = shortText(message.senderName, MAX_NAME_LENGTH) || 'Колега';
    const line = message.preview ? `${sender}: ${message.preview}` : sender;
    return {
        ...payload,
        mention: true,
        title: mentionTitle(message.channel, { urgent }),
        body: repeat ? `Ще не прочитано · ${line}` : line,
        tag: payload.channelId ? `mention-${payload.channelId}` : 'mention'
    };
}

function buildTaskPushPayload({ taskId, taskTitle = '', actorName = '', businessContext = null } = {}) {
    const id = positiveInt(taskId);
    const title = shortText(taskTitle, MAX_PREVIEW_LENGTH);
    const query = new URLSearchParams({ tab: 'myday' });
    if (id) query.set('pushTask', String(id));
    if (/^[a-z][a-z0-9_]{0,63}$/.test(businessContext || '')) query.set('businessContext', businessContext);
    return {
        v: 1,
        kind: 'task',
        title: TASK_PUSH_TITLE,
        body: title ? `${title} · від ${senderLabel(actorName)}` : `Нова задача від ${senderLabel(actorName)}`,
        tag: id ? `task-${id}` : 'task',
        renotify: true,
        url: `/profile?${query}`,
        taskId: id
    };
}

function buildTestPushPayload() {
    return { v: 1, kind: 'test', title: TEST_PUSH_TITLE, body: TEST_PUSH_BODY, tag: 'push-test', renotify: true, url: '/chat.html' };
}

/** The `sub` claim must be one mailto: or https: URI; Apple rejects anything else with BadJwtToken. */
function normalizeVapidSubject(value) {
    const text = String(value ?? '').trim();
    if (/^https:\/\/\S+$/i.test(text)) return text;
    const address = text.replace(/^(?:mailto:\s*)+/i, '');
    return /^[^\s@<>]+@[^\s@<>]+$/.test(address) ? `mailto:${address}` : DEFAULT_VAPID_SUBJECT;
}

/** VAPID keys are base64url, so any whitespace came from copying. */
function normalizeVapidKey(value) {
    return String(value ?? '').replace(/\s+/g, '');
}

/** web-push checks each key alone, so a public key from another pair would only fail at the push service. */
function isVapidKeyPair(publicKey, privateKey) {
    const secret = Buffer.from(privateKey, 'base64url');
    if (secret.length !== 32) return true; // Malformed: web-push rejects it with its own check.
    try {
        const curve = crypto.createECDH('prime256v1');
        curve.setPrivateKey(secret);
        return curve.getPublicKey().equals(Buffer.from(publicKey, 'base64url'));
    } catch (err) {
        return false;
    }
}

function pushHost(endpoint) {
    try { return new URL(endpoint).host; } catch (err) { return 'unknown'; }
}

// Browsers hand out endpoints only at their own push service, so the server never posts anywhere else.
const PUSH_SERVICE_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com'];
const PUSH_SERVICE_DOMAINS = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

function isPushServiceEndpoint(endpoint) {
    if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
    let url;
    try { url = new URL(endpoint); } catch (err) { return false; }
    return url.protocol === 'https:' && !url.port && !url.username && !url.password
        && (PUSH_SERVICE_HOSTS.includes(url.hostname) || PUSH_SERVICE_DOMAINS.some((domain) => url.hostname.endsWith(domain)));
}

function isPushSubscription({ endpoint, keys } = {}) {
    return isPushServiceEndpoint(endpoint)
        && [keys?.p256dh, keys?.auth].every((key) => typeof key === 'string' && /^[\w+/-]{1,200}={0,2}$/.test(key));
}

/** Status and a short provider code such as BadJwtToken; free provider text never leaves this function. */
function pushFailure(err) {
    const status = Number(err?.statusCode || 0);
    let reason = '';
    try { reason = JSON.parse(err?.body || '{}')?.reason; } catch (parseError) { reason = ''; }
    if (!reason && !status) reason = err?.code;
    return { status, reason: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(reason || '') ? reason : '' };
}

function testFailureStep({ status, reason }) {
    if (reason === 'UnknownPushService') return 'rejected';
    if (status === 404 || status === 410) return 'subscription_gone';
    if (status === 401 || status === 403
        || ['VapidPkHashMismatch', 'BadJwtToken', 'BadVapidPublicKey'].includes(reason)) return 'key_rejected';
    if (status === 429) return 'provider_busy';
    if (!status || status >= 500) return 'provider_unavailable';
    return 'rejected';
}

function defaultWebpush() {
    return require('web-push');
}

function defaultPool() {
    return require('../db').pool;
}

function createChatPush(deps = {}) {
    const env = deps.env || process.env;
    const getWebpush = deps.getWebpush || defaultWebpush;
    const getPool = deps.getPool || defaultPool;
    const logger = deps.log || log;
    const loadRecipients = deps.loadRecipients
        || ((pool) => require('./parkWorkModuleAccess').loadParkWorkParticipants(pool, 'chat'));
    const canReadChannel = deps.canReadChannel
        || ((pool, recipient, channelId) => require('./parkChatAccess').canReadParkChatChannel(pool, recipient, channelId));

    const now = deps.now || Date.now;

    const state = { ready: false, initialized: false, ephemeralKeys: false, publicKey: '', problem: null };
    const failureLoggedAt = new Map();
    const testPushTimes = new Map();

    function initChatPush() {
        if (state.initialized) return state.ready;
        state.initialized = true;
        try {
            const webpush = getWebpush();
            let publicKey = normalizeVapidKey(env.VAPID_PUBLIC_KEY);
            let privateKey = normalizeVapidKey(env.VAPID_PRIVATE_KEY);
            if (!publicKey || !privateKey) {
                // Keys made here die with the process: every restart breaks every existing subscription.
                const keys = webpush.generateVAPIDKeys();
                publicKey = keys.publicKey;
                privateKey = keys.privateKey;
                env.VAPID_PUBLIC_KEY = publicKey;
                env.VAPID_PRIVATE_KEY = privateKey;
                state.ephemeralKeys = true;
                logger.warn('VAPID keys auto-generated (set VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY env vars for persistence)');
            }
            if (!isVapidKeyPair(publicKey, privateKey)) {
                state.problem = 'key_pair_mismatch';
                logger.error('Push is off: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not one pair');
                return false;
            }
            webpush.setVapidDetails(normalizeVapidSubject(env.VAPID_EMAIL), publicKey, privateKey);
            state.publicKey = publicKey;
            state.ready = true;
        } catch (err) {
            // web-push error texts can quote the subject or a key, so only the kind of problem is logged.
            state.problem = err?.code === 'MODULE_NOT_FOUND' ? 'library_missing' : 'bad_keys';
            logger.error(`Push is off: ${state.problem}`);
            state.ready = false;
        }
        return state.ready;
    }

    /** A subscription that keeps failing the same way is logged once per interval, not once per message. */
    function logFailure(sub, { status, reason }) {
        const key = crypto.createHash('sha256').update(`${sub.endpoint}|${status}|${reason}`).digest('base64');
        const at = now();
        if (at - (failureLoggedAt.get(key) ?? -Infinity) < FAILURE_LOG_INTERVAL_MS) return;
        if (failureLoggedAt.size >= FAILURE_LOG_MAX_KEYS) failureLoggedAt.clear();
        failureLoggedAt.set(key, at);
        logger.warn(`Push not accepted: status=${status} host=${pushHost(sub.endpoint)} reason=${reason || 'unknown'}`);
    }

    async function deliver(pool, webpush, sub, payload) {
        if (!isPushServiceEndpoint(sub.endpoint)) {
            const failure = { status: 0, reason: 'UnknownPushService' };
            logFailure(sub, failure);
            return { accepted: false, ...failure };
        }
        try {
            await webpush.sendNotification({
                endpoint: sub.endpoint,
                keys: { p256dh: sub.p256dh, auth: sub.auth }
            }, payload, PUSH_OPTIONS);
            return { accepted: true };
        } catch (err) {
            const failure = pushFailure(err);
            logFailure(sub, failure);
            // Only 404/410 mean the subscription is gone. 401/403 is a problem with our keys: deleting
            // would silently sign phones off, so the row stays until the app re-subscribes with a new key.
            if (failure.status === 404 || failure.status === 410) {
                await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint])
                    .catch(() => logger.warn('Could not remove a dead push subscription'));
            }
            return { accepted: false, ...failure };
        }
    }

    /** Milliseconds the user must wait, or 0 after counting this attempt. */
    function takeTestPushSlot(userId) {
        const at = now();
        for (const [id, times] of testPushTimes) {
            if (at - times[times.length - 1] >= TEST_PUSH_WINDOW_MS) testPushTimes.delete(id);
        }
        const recent = (testPushTimes.get(userId) || []).filter((time) => at - time < TEST_PUSH_WINDOW_MS);
        const waitForGap = recent.length ? recent[recent.length - 1] + TEST_PUSH_MIN_GAP_MS - at : 0;
        const waitForWindow = recent.length >= TEST_PUSH_WINDOW_MAX ? recent[0] + TEST_PUSH_WINDOW_MS - at : 0;
        const wait = Math.max(waitForGap, waitForWindow, 0);
        if (!wait) testPushTimes.set(userId, [...recent, at]);
        return wait;
    }

    async function findOwnSubscription(userId, endpoint) {
        const id = positiveInt(userId);
        if (!id || typeof endpoint !== 'string' || !endpoint) return null;
        const result = await getPool().query(
            'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
            [id, endpoint]
        );
        return result.rows[0] || null;
    }

    /** Self-check for one device of the signed-in user. The public key is public by design. */
    async function checkSubscription({ userId, endpoint } = {}) {
        return {
            ready: state.ready,
            publicKey: state.publicKey,
            // A row saved before the address list existed may hold an address we never send to.
            saved: isPushServiceEndpoint(endpoint) && Boolean(await findOwnSubscription(userId, endpoint))
        };
    }

    /** Fixed-text push to one device. The endpoint must already be saved for this user. */
    async function sendTestPush({ userId, endpoint } = {}) {
        if (!state.ready) return { accepted: false, step: 'server_not_ready' };
        const sub = await findOwnSubscription(userId, endpoint);
        if (!sub) return { accepted: false, step: 'not_saved' };
        const waitMs = takeTestPushSlot(positiveInt(userId));
        if (waitMs) return { accepted: false, step: 'rate_limited', retryAfterSeconds: Math.ceil(waitMs / 1000) };
        const result = await deliver(getPool(), getWebpush(), sub, JSON.stringify(buildTestPushPayload()));
        return result.accepted ? { accepted: true } : { accepted: false, step: testFailureStep(result) };
    }

    /** For administrators: state and counts only, no endpoints or keys. */
    async function getPushStatus() {
        const result = await getPool().query(`
            SELECT COALESCE(NULLIF(u.name, ''), u.username) AS name, COUNT(*)::int AS devices
            FROM push_subscriptions ps
            JOIN users u ON u.id = ps.user_id
            GROUP BY u.id, u.name, u.username
            ORDER BY 1
        `);
        return {
            ready: state.ready,
            problem: state.problem,
            temporaryKeys: state.ephemeralKeys,
            users: result.rows.map(({ name, devices }) => ({ name, devices }))
        };
    }

    /** The sender's photo, or '' when there is none; a failed lookup only costs the photo. */
    // The photo and the short name «Іра К.», the same as in the chat.
    async function senderCard(pool, senderUserId, name) {
        try {
            const result = await pool.query(
                `SELECT upe.avatar_url, card.given_name, card.family_name FROM users u
                 LEFT JOIN user_profiles_ext upe ON upe.username = u.username
                 ${require('./chatService').staffCardJoin('u', 'card')}
                 WHERE u.id = $1`,
                [senderUserId]
            );
            const row = result.rows[0] || {};
            return {
                senderAvatar: row.avatar_url || '',
                senderName: shortPersonName(name, { givenName: row.given_name, familyName: row.family_name })
            };
        } catch (err) {
            logger.warn('Could not read the sender photo for a push');
            return { senderAvatar: '', senderName: shortPersonName(name) };
        }
    }

    /** Which of these people hide the text on their phone. When the choice cannot be read, all of them do. */
    async function loadTextHiders(pool, userIds) {
        try {
            const result = await pool.query(
                'SELECT user_id FROM chat_user_preferences WHERE user_id = ANY($1::int[]) AND push_hide_text',
                [userIds]
            );
            return new Set(result.rows.map((row) => Number(row.user_id)));
        } catch (err) {
            logger.warn('Could not read who hides push text: sending without it');
            return new Set(userIds);
        }
    }

    /**
     * Fire-and-forget push to channel members about a stored message (`content`, `contentType`, ...).
     * Mentioned members get the mention push instead of the ordinary one, also when they muted the chat.
     * `onlyUserIds` is the whole audience of a limited message (an event card in the general chat).
     */
    async function sendPushToChannel(channelId, senderUserId, senderName, message, { mentionedUserIds = [], urgent = false, onlyUserIds = null } = {}) {
        if (!state.ready) return { sent: 0, reason: 'not_ready' };
        try {
            const webpush = getWebpush();
            const pool = getPool();
            const id = positiveInt(channelId);
            if (!id) return { sent: 0, reason: 'bad_channel' };
            const subs = await pool.query(`
                SELECT ps.endpoint, ps.p256dh, ps.auth, ps.user_id
                FROM push_subscriptions ps
                JOIN chat_channel_members ccm ON ccm.user_id = ps.user_id
                WHERE ccm.channel_id = $1 AND ps.user_id != $2 
                  AND (NOT ${mutedSql('ccm')} OR ps.user_id = ANY($3::int[]))
            `, [id, senderUserId, mentionedUserIds]);
            if (!subs.rows.length) return { sent: 0 };
            const channelResult = await pool.query(
                'SELECT id, name, is_dm, linked_entity_type FROM chat_channels WHERE id = $1',
                [id]
            );
            const recipients = await loadRecipients(pool);
            const about = {
                channelId: id,
                channel: channelResult.rows[0] || null,
                ...await senderCard(pool, senderUserId, senderName)
            };
            const mentioned = new Set(mentionedUserIds.map(Number));
            const hiders = await loadTextHiders(pool, [...new Set(subs.rows.map((sub) => Number(sub.user_id)))]);
            const text = messagePreview(message);
            const silent = isSilentMessage(message);
            const payloadFor = (userId) => {
                const event = { ...about, silent, preview: hiders.has(userId) ? '' : text };
                return JSON.stringify(mentioned.has(userId)
                    ? buildMentionPushPayload({ ...event, urgent }) : buildChatPushPayload(event));
            };

            let sent = 0;
            const audience = onlyUserIds && new Set(onlyUserIds.map(Number));
            for (const sub of subs.rows) {
                if (audience && !audience.has(Number(sub.user_id))) continue;
                if (mayBeLimited(message) && !await canSeeCardMessage(pool, sub.user_id, message.id)) continue;
                const recipient = recipients.get(Number(sub.user_id));
                if (!recipient || !await canReadChannel(pool, recipient, id)) continue;
                deliver(pool, webpush, sub, payloadFor(Number(sub.user_id)));
                sent += 1;
            }
            return { sent };
        } catch (err) {
            if (err.code !== 'MODULE_NOT_FOUND') logger.error('Push notification error', err);
            return { sent: 0, reason: 'error' };
        }
    }

    /** One more push about an unread urgent mention. The caller has checked that the person may read the chat. */
    async function sendMentionPush({ userId, channelId, channel, senderUserId, senderName, message, repeat = false } = {}) {
        if (!state.ready) return { sent: 0, reason: 'not_ready' };
        const recipientId = positiveInt(userId);
        if (!recipientId || !positiveInt(channelId)) return { sent: 0, reason: 'bad_input' };
        try {
            const webpush = getWebpush();
            const pool = getPool();
            const subs = await pool.query(
                'SELECT endpoint, p256dh, auth, user_id FROM push_subscriptions WHERE user_id = $1',
                [recipientId]
            );
            if (!subs.rows.length) return { sent: 0 };
            const hidden = (await loadTextHiders(pool, [recipientId])).has(recipientId);
            const payload = JSON.stringify(buildMentionPushPayload({
                channelId, channel, repeat, urgent: true,
                preview: hidden ? '' : messagePreview(message),
                ...await senderCard(pool, senderUserId, senderName)
            }));
            for (const sub of subs.rows) deliver(pool, webpush, sub, payload);
            return { sent: subs.rows.length };
        } catch (err) {
            if (err.code !== 'MODULE_NOT_FOUND') logger.error('Mention push error', err);
            return { sent: 0, reason: 'error' };
        }
    }

    async function sendTaskAssignedPush({ recipientUserId, taskId, taskTitle, actorName, businessContext } = {}) {
        if (!state.ready) return { sent: 0, reason: 'not_ready' };
        const userId = positiveInt(recipientUserId);
        if (!userId || !positiveInt(taskId)) return { sent: 0, reason: 'bad_input' };
        try {
            const webpush = getWebpush();
            const pool = getPool();
            const subs = await pool.query(
                'SELECT endpoint, p256dh, auth, user_id FROM push_subscriptions WHERE user_id = $1',
                [userId]
            );
            if (!subs.rows.length) return { sent: 0 };
            const hidden = (await loadTextHiders(pool, [userId])).has(userId);
            const payload = JSON.stringify(buildTaskPushPayload({
                taskId, taskTitle: hidden ? '' : taskTitle, actorName, businessContext
            }));
            for (const sub of subs.rows) deliver(pool, webpush, sub, payload);
            return { sent: subs.rows.length };
        } catch (err) {
            if (err.code !== 'MODULE_NOT_FOUND') logger.error('Task push error', err);
            return { sent: 0, reason: 'error' };
        }
    }

    return {
        initChatPush,
        sendPushToChannel,
        sendMentionPush,
        sendTaskAssignedPush,
        sendTestPush,
        checkSubscription,
        getPushStatus,
        getPublicVapidKey: () => state.publicKey,
        isPushReady: () => state.ready,
        usesEphemeralVapidKeys: () => state.ephemeralKeys
    };
}

const defaultInstance = createChatPush();

module.exports = {
    ...defaultInstance,
    createChatPush,
    isPushSubscription,
    buildChatPushPayload,
    buildMentionPushPayload,
    messagePreview,
    mentionTitle,
    buildTaskPushPayload,
    buildTestPushPayload,
    normalizeVapidSubject,
    CHAT_PUSH_BODY,
    TASK_PUSH_TITLE
};
