'use strict';

/**
 * services/chatPush.js — Web Push delivery for chat messages and task assignments.
 *
 * Privacy contract: a push payload never carries message text, file names,
 * voice/sticker previews or task titles. Lock screens are not private, so a
 * push only says who wrote and where; the app shows the content after the
 * user opens it and the server checks access again.
 */

const { createLogger } = require('../utils/logger');

const log = createLogger('ChatPush');

const CHAT_PUSH_TITLE = 'Нове повідомлення';
const TASK_PUSH_TITLE = 'Нова задача';
const MAX_NAME_LENGTH = 60;
const MAX_CHANNEL_NAME_LENGTH = 40;

function positiveInt(value) {
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function shortText(value, max) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function senderLabel(name) {
    return shortText(name, MAX_NAME_LENGTH) || 'колеги';
}

/**
 * Builds the chat push payload from routing metadata only.
 * channel: { id, name, is_dm, linked_entity_type } — the row from chat_channels.
 */
function buildChatPushPayload({ channelId, channel = null, senderName = '' } = {}) {
    const id = positiveInt(channelId ?? channel?.id);
    const sender = senderLabel(senderName);
    const isDm = Boolean(channel && (channel.is_dm || channel.isDm));
    // Channels linked to bookings/leads can be named after a client: keep those names off the lock screen.
    const linked = Boolean(channel && (channel.linked_entity_type || channel.linkedEntityType));
    const channelName = !isDm && !linked ? shortText(channel?.name, MAX_CHANNEL_NAME_LENGTH) : '';

    let body;
    if (isDm) body = `Особисте повідомлення від ${sender}`;
    else if (channelName) body = `від ${sender} у #${channelName}`;
    else body = `від ${sender} у робочому чаті`;

    return {
        v: 1,
        kind: 'chat',
        title: CHAT_PUSH_TITLE,
        body,
        tag: id ? `chat-${id}` : 'chat',
        renotify: true,
        url: id ? `/chat.html?channelId=${id}` : '/chat.html',
        channelId: id
    };
}

function buildTaskPushPayload({ taskId, actorName = '', businessContext = null } = {}) {
    const id = positiveInt(taskId);
    const query = new URLSearchParams({ tab: 'myday' });
    if (id) query.set('pushTask', String(id));
    if (/^[a-z][a-z0-9_]{0,63}$/.test(businessContext || '')) query.set('businessContext', businessContext);
    return {
        v: 1,
        kind: 'task',
        title: TASK_PUSH_TITLE,
        body: `Нова задача від ${senderLabel(actorName)}`,
        tag: id ? `task-${id}` : 'task',
        renotify: true,
        url: `/profile?${query}`,
        taskId: id
    };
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

    const state = { ready: false, initialized: false, ephemeralKeys: false };

    function initChatPush() {
        if (state.initialized) return state.ready;
        state.initialized = true;
        try {
            const webpush = getWebpush();
            if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
                // Keys made here die with the process: every restart breaks every existing subscription.
                const keys = webpush.generateVAPIDKeys();
                env.VAPID_PUBLIC_KEY = keys.publicKey;
                env.VAPID_PRIVATE_KEY = keys.privateKey;
                state.ephemeralKeys = true;
                logger.warn('VAPID keys auto-generated (set VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY env vars for persistence)');
            }
            webpush.setVapidDetails(
                'mailto:' + (env.VAPID_EMAIL || 'admin@eventgenix.com'),
                env.VAPID_PUBLIC_KEY,
                env.VAPID_PRIVATE_KEY
            );
            state.ready = true;
        } catch (err) {
            logger.warn('web-push init failed:', err.message);
            state.ready = false;
        }
        return state.ready;
    }

    function deliver(pool, webpush, sub, payload) {
        return webpush.sendNotification({
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth }
        }, payload, { TTL: 3600 }).catch((err) => {
            const status = Number(err?.statusCode || 0);
            // 404/410: the browser dropped the subscription; 401/403: keys no longer match it.
            if ([401, 403, 404, 410].includes(status)) {
                return pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]).catch(() => {});
            }
            return undefined;
        });
    }

    /**
     * Fire-and-forget push to channel members. The fourth argument is the
     * message text from the legacy call site; it is accepted and dropped on purpose.
     */
    async function sendPushToChannel(channelId, senderUserId, senderName, _messageContent) {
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
                WHERE ccm.channel_id = $1 AND ps.user_id != $2 AND ccm.muted IS NOT TRUE
            `, [id, senderUserId]);
            if (!subs.rows.length) return { sent: 0 };
            const channelResult = await pool.query(
                'SELECT id, name, is_dm, linked_entity_type FROM chat_channels WHERE id = $1',
                [id]
            );
            const recipients = await loadRecipients(pool);
            const payload = JSON.stringify(buildChatPushPayload({
                channelId: id,
                channel: channelResult.rows[0] || null,
                senderName
            }));

            let sent = 0;
            for (const sub of subs.rows) {
                const recipient = recipients.get(Number(sub.user_id));
                if (!recipient || !await canReadChannel(pool, recipient, id)) continue;
                deliver(pool, webpush, sub, payload);
                sent += 1;
            }
            return { sent };
        } catch (err) {
            if (err.code !== 'MODULE_NOT_FOUND') logger.error('Push notification error', err);
            return { sent: 0, reason: 'error' };
        }
    }

    async function sendTaskAssignedPush({ recipientUserId, taskId, actorName, businessContext } = {}) {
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
            const payload = JSON.stringify(buildTaskPushPayload({ taskId, actorName, businessContext }));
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
        sendTaskAssignedPush,
        isPushReady: () => state.ready,
        usesEphemeralVapidKeys: () => state.ephemeralKeys
    };
}

const defaultInstance = createChatPush();

module.exports = {
    ...defaultInstance,
    createChatPush,
    buildChatPushPayload,
    buildTaskPushPayload,
    CHAT_PUSH_TITLE,
    TASK_PUSH_TITLE
};
