/**
 * services/chatService.js — Team messenger business logic (Phase 1 MVP)
 */
const { pool } = require('../db');
const crypto = require('crypto');
const { createLogger } = require('../utils/logger');
const {
    removeChatUploadObject,
    removeLegacyLocalChatFile,
    storeChatUploadBlob
} = require('./chatUploadStorage');
const { isListedChatChannel } = require('./chatListing');
const { removeAlbumBlobs } = require('./chatAlbums');
const { attachPolls } = require('./chatPolls');
const { canSeeCardMessage, limitedCardSql, visibleCardSql } = require('./chatCards/visibility');
const { departmentLabel, staffPositionSql } = require('./staffPosition');
const { mutedSql } = require('./chatMute');
const { automaticMessageSql, forReader, isAutomaticMessage, quietMessageSql } = require('./chatAutomatic');
const { activeChatBlockSql } = require('./chatBlock');
const { lockChatQueue, nextChatSeq } = require('./chatSeq');
const { loadChatShiftStatus } = require('./chatShiftStatus');
const { loadParkWorkParticipants } = require('./parkWorkModuleAccess');
const { mentionedLogins, mentionsShift, quotedPart, shortPersonName } = require('../js/chat-ui-helpers');

const log = createLogger('Chat');

// Unread = messages after the member's read position that someone else wrote and
// nobody deleted, without the automatic ones of shared chats (chatAutomatic). `member` is the chat_channel_members alias, `userParam` the user.
function unreadCountSql(member, userParam) {
    return `(SELECT COUNT(*) FROM chat_messages ur
            WHERE ur.channel_id = ${member}.channel_id
              AND ur.seq > COALESCE(${member}.last_read_seq, 0)
              AND ur.deleted_at IS NULL
              AND ur.is_scheduled IS DISTINCT FROM TRUE
              AND ur.user_id <> ${userParam}
              AND NOT ${quietMessageSql('ur', userParam)}
              AND ${visibleCardSql('ur', userParam)})`;
}

function invalidateChannelsCache() {
    // Preserve the producer hook; channel lists no longer cache authorization or content.
}

// The staff card behind an account: the job title, and the name parts when the card keeps them.
function staffCardJoin(user, card) {
    return `LEFT JOIN LATERAL (
            SELECT ${staffPositionSql('s')} AS position,
                   CASE WHEN s.name = s.family_name || ' ' || s.given_name THEN s.given_name END AS given_name,
                   CASE WHEN s.name = s.family_name || ' ' || s.given_name THEN s.family_name END AS family_name
            FROM employee_profiles ep
            JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
            WHERE ep.user_id = ${user}.id AND ep.is_active IS TRUE
            ORDER BY ep.id LIMIT 1
        ) ${card} ON true`;
}

function shortName(name, givenName, familyName) {
    return shortPersonName(name, { givenName, familyName });
}

// The quoted message of a reply. A deleted original is still found, so the reply can say
// so, but its text and author never leave the database.
const REPLY_FIELDS = `CASE WHEN rm.deleted_at IS NULL THEN rm.content END AS reply_content,
            CASE WHEN rm.deleted_at IS NULL THEN ru.username END AS reply_username,
            CASE WHEN rm.deleted_at IS NULL THEN ru.id END AS reply_user_id,
            CASE WHEN rm.deleted_at IS NULL THEN ru.name END AS reply_name,
            CASE WHEN rm.deleted_at IS NULL THEN rs.given_name END AS reply_given_name,
            CASE WHEN rm.deleted_at IS NULL THEN rs.family_name END AS reply_family_name,
            CASE WHEN rm.deleted_at IS NULL THEN rs.position END AS reply_position,
            CASE WHEN rm.deleted_at IS NULL THEN
                (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = ru.username) END AS reply_avatar_url,
            (rm.deleted_at IS NOT NULL) AS reply_deleted`;
const REPLY_JOIN = `LEFT JOIN chat_messages rm ON rm.id = cm.reply_to AND rm.channel_id = cm.channel_id AND rm.is_scheduled IS DISTINCT FROM TRUE
        LEFT JOIN users ru ON ru.id = rm.user_id
        ${staffCardJoin('ru', 'rs')}`;

function messageMetadata(row, quoteHidden) {
    const metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
    if (!metadata || !metadata.quote) return metadata || null;
    // A query that did not read the original (REPLY_FIELDS) cannot vouch for the quote either.
    if (!quoteHidden && quotedPart(row.reply_content, metadata.quote.text)) return metadata;
    const { quote, ...rest } = metadata; // words taken out of the original leave its quotes too
    return Object.keys(rest).length ? rest : null;
}

// snake_case → camelCase for API responses. A deleted message keeps its place, not its content.
function mapMessageRow(row) {
    const deleted = Boolean(row.deleted_at);
    const replyDeleted = row.reply_deleted === true;
    const quoteHidden = deleted || replyDeleted;
    return {
        id: row.id,
        channelId: row.channel_id,
        userId: row.user_id,
        seq: row.seq,
        content: deleted ? '' : row.content,
        replyTo: row.reply_to || null,
        replyContent: quoteHidden ? null : row.reply_content || null,
        replyUsername: quoteHidden ? null : row.reply_username || null,
        replyUserId: quoteHidden ? null : row.reply_user_id || null,
        replyShortName: quoteHidden ? null
            : shortName(row.reply_name || row.reply_username, row.reply_given_name, row.reply_family_name) || null,
        replyPosition: quoteHidden ? null : row.reply_position || null,
        replyAvatarUrl: quoteHidden ? null : row.reply_avatar_url || null,
        replyDeleted,
        isBot: row.is_bot || false,
        // The pages leave it out of the sound and of the count, except in personal chats.
        ...(isAutomaticMessage(row) ? { automatic: true } : {}),
        contentType: row.content_type || 'text',
        editedAt: row.edited_at || null,
        deletedAt: row.deleted_at || null,
        createdAt: row.created_at,
        username: row.username,
        displayName: row.is_bot && (row.metadata?.personalCard || row.metadata?.dailyCard) ? 'CRM' : row.display_name || row.username,
        avatarUrl: row.avatar_url || null,
        metadata: deleted ? null : messageMetadata(row, quoteHidden),
        threadRootId: row.thread_root_id || null,
        threadReplyCount: row.thread_reply_count || 0,
        expiresAt: row.expires_at || null,
        // Lets the sender's outbox match the socket echo to its pending bubble.
        clientMessageId: row.client_message_id || null
    };
}

function mapChannelRow(row) {
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        avatarUrl: !row.is_dm && typeof row.avatar_url === 'string' && row.avatar_url.length <= 22000 &&
            /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(row.avatar_url) ? row.avatar_url : null,
        type: row.type || null,
        linkedEntityType: row.linked_entity_type || null,
        linkedEntityId: row.linked_entity_id || null,
        listed: isListedChatChannel(row),
        taskOutcomesEnabled: row.task_outcomes_enabled === true,
        createdAt: row.created_at || null,
        isDefault: row.is_default,
        createdBy: row.created_by == null ? null : Number(row.created_by),
        unreadCount: parseInt(row.unread_count || '0', 10),
        lastReadSeq: row.last_read_seq == null ? null : Number(row.last_read_seq),
        lastMessageAt: row.last_message_at || null,
        lastMessageContent: row.last_message_content || null,
        lastMessageContentType: row.last_message_content_type || null,
        lastMessageUserId: row.last_message_user_id || null,
        lastMessageUsername: row.last_message_username || null,
        lastMessageDisplayName: row.type === 'crm' ? row.name : row.last_message_display_name || row.last_message_username || null
    };
}

/**
 * Get all channels the user is a member of, with unread counts.
 */
async function getChannels(userId, allowedChannelIds = null) {
    // Channel membership is checked on every read; revoked ACLs cannot use a cached list.

    const result = await pool.query(`
        SELECT c.*, m.last_read_seq, ${mutedSql('m')} AS muted, m.muted AS muted_forever, m.muted_until, m.pinned_at,
            ${unreadCountSql('m', '$1')} AS unread_count,
            COALESCE(lm.created_at, (SELECT cm3.created_at FROM chat_messages cm3 WHERE cm3.channel_id = c.id AND cm3.is_scheduled IS DISTINCT FROM TRUE AND ${visibleCardSql('cm3', '$1')} ORDER BY cm3.seq DESC LIMIT 1)) AS last_message_at,
            lm.content AS last_message_content,
            lm.content_type AS last_message_content_type,
            lm.user_id AS last_message_user_id,
            lm.username AS last_message_username,
            lm.display_name AS last_message_display_name
        FROM chat_channels c
        JOIN chat_channel_members m ON m.channel_id = c.id AND m.user_id = $1
        -- One row for the latest visible message, so text, author and time always match.
        LEFT JOIN LATERAL (
            SELECT cm2.created_at, cm2.content, cm2.content_type, cm2.user_id, u.username, u.name AS display_name
            FROM chat_messages cm2
            JOIN users u ON u.id = cm2.user_id
            WHERE cm2.channel_id = c.id AND cm2.deleted_at IS NULL AND cm2.is_scheduled IS DISTINCT FROM TRUE
              AND ${visibleCardSql('cm2', '$1')}
            ORDER BY cm2.seq DESC
            LIMIT 1
        ) lm ON true
        WHERE ($2::integer[] IS NULL OR c.id = ANY($2::integer[])) AND COALESCE(c.is_archived, false) = false
        ORDER BY (m.pinned_at IS NULL), last_message_at DESC NULLS LAST, c.name
    `, [userId, allowedChannelIds]);

    // For DM channels, resolve the other user's name (batched — no N+1)
    const channels = result.rows.map(mapChannelRow);
    const dmOtherIds = [];
    for (const ch of channels) {
        const row = result.rows.find(r => r.id === ch.id);
        ch.isDm = row.is_dm || false;
        ch.isAnnounce = row.is_announce === true;
        ch.dmUserIds = row.dm_user_ids || null;
        ch.muted = row.muted || false;
        ch.mutedUntil = row.muted && !row.muted_forever ? row.muted_until : null;
        ch.pinned = Boolean(row.pinned_at);
        if (ch.isDm && ch.dmUserIds) {
            const otherId = ch.dmUserIds.find(id => id !== userId);
            if (otherId) {
                ch._dmOtherId = otherId;
                dmOtherIds.push(otherId);
            }
        }
    }

    // Batch-fetch all DM partner users in a single query
    if (dmOtherIds.length > 0) {
        const uRes = await pool.query(
            'SELECT id, username, name FROM users WHERE id = ANY($1)',
            [dmOtherIds]
        );
        const userMap = {};
        for (const u of uRes.rows) userMap[u.id] = u;
        for (const ch of channels) {
            if (ch._dmOtherId && userMap[ch._dmOtherId]) {
                const u = userMap[ch._dmOtherId];
                ch.name = u.name || u.username;
                ch.dmOtherUserId = ch._dmOtherId;
                ch.dmOtherUsername = u.username;
            }
            delete ch._dmOtherId;
        }
    }

    const mentions = await getUnreadMentions(userId, channels.map(ch => ch.id));
    for (const ch of channels) ch.unreadMentions = mentions.get(ch.id) || [];

    return channels;
}

/**
 * Mentions of the user after the read position of each channel, oldest first:
 * Map(channelId -> [{ id, seq, threadRootId }]). Ids only, the text comes with the messages.
 */
async function getUnreadMentions(userId, channelIds) {
    const byChannel = new Map();
    if (!channelIds.length) return byChannel;
    const result = await pool.query(`
        SELECT cm.id, cm.channel_id, cm.seq, cm.thread_root_id
        FROM chat_mentions mention
        JOIN chat_messages cm ON cm.id = mention.message_id
        JOIN chat_channel_members m ON m.channel_id = cm.channel_id AND m.user_id = mention.user_id
        WHERE mention.user_id = $1 AND cm.channel_id = ANY($2)
          AND cm.seq > COALESCE(m.last_read_seq, 0)
          AND cm.deleted_at IS NULL AND cm.is_scheduled IS DISTINCT FROM TRUE AND cm.user_id <> $1
          AND ${visibleCardSql('cm', '$1')}
        ORDER BY cm.seq
        LIMIT 500`, [userId, channelIds]);
    for (const row of result.rows) {
        if (!byChannel.has(row.channel_id)) byChannel.set(row.channel_id, []);
        byChannel.get(row.channel_id).push({ id: row.id, seq: Number(row.seq), threadRootId: row.thread_root_id || null });
    }
    return byChannel;
}

/**
 * Get paginated messages for a channel. `feedOnly` leaves replies in threads out: the
 * feed shows them as a counter under their root message, the thread itself as text.
 */
async function getChannelMessages(channelId, userId, { before, limit = 50, feedOnly = false } = {}) {
    const params = [channelId, Math.min(limit, 100), userId ?? null];
    let whereClause = `cm.channel_id = $1 AND cm.is_scheduled IS DISTINCT FROM TRUE AND ${visibleCardSql('cm', '$3::int')}`;
    if (feedOnly) whereClause += ' AND cm.thread_root_id IS NULL';
    if (before) {
        whereClause += ' AND cm.seq < $4';
        params.push(before);
    }

    const result = await pool.query(`
        SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url,
            ${REPLY_FIELDS}
        FROM chat_messages cm
        JOIN users u ON u.id = cm.user_id
        ${REPLY_JOIN}
        WHERE ${whereClause}
        ORDER BY cm.seq DESC
        LIMIT $2
    `, params);

    // Also fetch reactions for these messages
    const messageIds = result.rows.map(r => r.id);
    let reactionsMap = {};
    if (messageIds.length > 0) {
        const reactionsResult = await pool.query(`
            SELECT cr.message_id, cr.emoji, cr.user_id, u.username
            FROM chat_reactions cr
            JOIN users u ON u.id = cr.user_id
            WHERE cr.message_id = ANY($1)
        `, [messageIds]);
        for (const r of reactionsResult.rows) {
            if (!reactionsMap[r.message_id]) reactionsMap[r.message_id] = [];
            reactionsMap[r.message_id].push({ emoji: r.emoji, userId: r.user_id, username: r.username });
        }
    }

    const messages = await attachPolls(pool, result.rows.map(row => ({
        ...mapMessageRow(row),
        reactions: reactionsMap[row.id] || []
    })), userId);

    return (await forReader(pool, messages, userId)).reverse(); // Return oldest-first for display
}

// --- Catch-up after a realtime gap -------------------------------------------
// Edits and deletes are found by their timestamps; the cursor is the database's own
// clock, so client clock skew never hides a change. A short overlap re-sends changes
// that committed while the previous call ran; clients apply them idempotently.
const CHANGES_OVERLAP = "interval '5 seconds'";
const CHANGES_WINDOW_SEQ = 500;
const CURSOR_PATTERN = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

function parseChangesCursor(value) {
    const text = String(value || '').trim();
    return CURSOR_PATTERN.test(text) ? text : null;
}

// A deleted message travels without its content.
function mapChangedRow(row) {
    if (row.deleted_at) {
        return { id: row.id, channelId: row.channel_id, seq: row.seq, userId: row.user_id, deletedAt: row.deleted_at };
    }
    return mapMessageRow(row);
}

const MESSAGE_SELECT = `
        SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url,
            ${REPLY_FIELDS}
        FROM chat_messages cm
        JOIN users u ON u.id = cm.user_id
        ${REPLY_JOIN}`;

/**
 * New messages after `afterSeq` plus recent messages edited or deleted since `since`.
 * Returns { messages, changed, threads, cursor, hasMore }; pass `cursor` back as `since`.
 * Replies in threads are included: `threads` carries the reply counters they changed.
 */
async function getChannelChanges(channelId, { afterSeq = 0, since = null, limit = 200, userId = null } = {}) {
    const safeAfter = Math.max(0, Number.parseInt(afterSeq, 10) || 0);
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 200, 1), 200);
    const cursorResult = await pool.query('SELECT LOCALTIMESTAMP::text AS cursor');
    const cursor = cursorResult.rows[0].cursor;

    const fresh = await pool.query(`${MESSAGE_SELECT}
        WHERE cm.channel_id = $1 AND cm.seq > $2 AND cm.is_scheduled IS DISTINCT FROM TRUE
          AND ${visibleCardSql('cm', '$4::int')}
        ORDER BY cm.seq ASC
        LIMIT $3`, [channelId, safeAfter, safeLimit + 1, userId]);
    const hasMore = fresh.rows.length > safeLimit;
    const messages = await forReader(pool, await attachPolls(pool, fresh.rows.slice(0, safeLimit).map(mapChangedRow), userId), userId);
    const threadRoots = fresh.rows.slice(0, safeLimit).map(row => row.thread_root_id);

    let changed = [];
    const sinceCursor = parseChangesCursor(since);
    if (sinceCursor && safeAfter > 0) {
        const result = await pool.query(`${MESSAGE_SELECT}
            WHERE cm.channel_id = $1
              AND cm.seq <= $2 AND cm.seq > $2 - ${CHANGES_WINDOW_SEQ}
              AND cm.is_scheduled IS DISTINCT FROM TRUE
              AND (cm.edited_at > $3::timestamp - ${CHANGES_OVERLAP}
                OR cm.deleted_at > $3::timestamp - ${CHANGES_OVERLAP})
              AND ${visibleCardSql('cm', '$4::int')}
            ORDER BY cm.seq ASC
            LIMIT 500`, [channelId, safeAfter, sinceCursor, userId]);
        changed = result.rows.map(mapChangedRow);
        threadRoots.push(...result.rows.map(row => row.thread_root_id));
    }
    const rootIds = [...new Set(threadRoots.filter(Boolean))];
    let threads = [];
    if (rootIds.length) {
        const counts = await pool.query(
            'SELECT id, thread_reply_count FROM chat_messages WHERE channel_id = $1 AND id = ANY($2)', [channelId, rootIds]);
        threads = counts.rows.map(row => ({ rootId: row.id, count: row.thread_reply_count || 0 }));
    }
    return { messages, changed, threads, cursor, hasMore };
}

/**
 * The latest visible message of a channel, in the channel list's preview fields.
 */
async function getChannelPreview(channelId, userId = null) {
    const result = await pool.query(`
        SELECT cm.created_at, cm.content, cm.content_type, cm.user_id, u.username, u.name AS display_name
        FROM chat_messages cm
        JOIN users u ON u.id = cm.user_id
        WHERE cm.channel_id = $1 AND cm.deleted_at IS NULL AND cm.is_scheduled IS DISTINCT FROM TRUE
          AND ${visibleCardSql('cm', '$2::int')}
        ORDER BY cm.seq DESC
        LIMIT 1`, [channelId, userId]);
    const row = result.rows[0];
    if (!row) {
        return { lastMessageAt: null, lastMessageContent: null, lastMessageContentType: null, lastMessageUserId: null, lastMessageUsername: null, lastMessageDisplayName: null };
    }
    return {
        lastMessageAt: row.created_at,
        lastMessageContent: row.content,
        lastMessageContentType: row.content_type || 'text',
        lastMessageUserId: row.user_id,
        lastMessageUsername: row.username,
        lastMessageDisplayName: row.display_name || row.username
    };
}

// --- Idempotent sends -------------------------------------------------------
// A client may resend the same message (retry after a timeout, outbox drain after
// reload, two tabs). One (channel, sender, client_message_id) must produce one row.
// chat_messages may already hold duplicate client ids from before this guard, so the
// guard is a transaction-scoped advisory lock plus a lookup, not a UNIQUE index.
const CLIENT_MESSAGE_ID_MAX_LENGTH = 64; // chat_messages.client_message_id is VARCHAR(64)
const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/;

const FULL_MESSAGE_SQL = `
    SELECT cm.*, u.username, u.name AS display_name,
           (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url,
           ${REPLY_FIELDS}
    FROM chat_messages cm
    JOIN users u ON u.id = cm.user_id
    ${REPLY_JOIN}
    WHERE cm.id = $1
`;

/**
 * Returns the trimmed client id, null when absent, or throws a 400 error when it
 * cannot be stored (too long or unexpected characters).
 */
function normalizeClientMessageId(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' && typeof value !== 'number') {
        throw Object.assign(new Error('Invalid clientMessageId'), { statusCode: 400 });
    }
    const id = String(value).trim();
    if (!id) return null;
    if (id.length > CLIENT_MESSAGE_ID_MAX_LENGTH || !CLIENT_MESSAGE_ID_PATTERN.test(id)) {
        throw Object.assign(new Error('Invalid clientMessageId'), { statusCode: 400 });
    }
    return id;
}

/** Serializes concurrent sends of one client id until the surrounding transaction ends. */
async function lockClientMessageKey(client, channelId, userId, clientMessageId) {
    if (!clientMessageId) return;
    await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        ['chat-cmid:' + channelId + ':' + userId + ':' + clientMessageId]
    );
}

async function findClientMessageRowId(db, channelId, userId, clientMessageId) {
    if (!clientMessageId) return null;
    const dup = await db.query(
        `SELECT id FROM chat_messages
         WHERE channel_id = $1 AND user_id = $2 AND client_message_id = $3
         ORDER BY id LIMIT 1`,
        [channelId, userId, clientMessageId]
    );
    return dup.rows[0]?.id ?? null;
}

/** Takes the lock of a client id; true when its message is already stored. */
async function isClientMessageStored(client, channelId, userId, clientMessageId) {
    await lockClientMessageKey(client, channelId, userId, clientMessageId);
    return Boolean(await findClientMessageRowId(client, channelId, userId, clientMessageId));
}

async function loadFullMessage(db, messageId) {
    const full = await db.query(FULL_MESSAGE_SQL, [messageId]);
    return full.rows[0] ? mapMessageRow(full.rows[0]) : null;
}

/**
 * The message this sender already stored under clientMessageId in the channel, or null.
 * Lets a route answer a resend before rate limits and side effects.
 */
async function findExistingClientMessage(channelId, userId, clientMessageId, db = pool) {
    const id = await findClientMessageRowId(db, channelId, userId, normalizeClientMessageId(clientMessageId));
    return id ? loadFullMessage(db, id) : null;
}

/**
 * An active manual chat block (chat_mutes) for the user in the channel, or null.
 * Manual blocks come from admins and directors; automatic moderation is off.
 */
async function getActiveChatBlock(channelId, userId, db = pool) {
    // Only the CRM writes in a personal «CRM» conversation, whatever way of sending is tried.
    const personal = await db.query("SELECT 1 FROM chat_channels WHERE id = $1 AND type = 'crm'", [channelId]);
    if (personal.rows.length) return { readOnly: true, mutedUntil: null, reason: null };
    try {
        const result = await db.query(
            `SELECT muted_until, reason ${activeChatBlockSql({ channel: '$1', user: '$2' })}
             ORDER BY muted_until DESC LIMIT 1`,
            [channelId, userId]
        );
        const row = result.rows[0];
        return row ? { mutedUntil: row.muted_until, reason: row.reason || null } : null;
    } catch (err) {
        if (err && err.code === '42P01') return null; // chat_mutes not migrated
        throw err;
    }
}

/**
 * A quote must point at a live message of the same channel, checked inside the send transaction.
 * Returns the metadata to store: a quoted piece stays only when the message really contains it.
 */
async function requireLiveReply(client, channelId, replyTo, { metadata = null, replyQuote = null } = {}) {
    if (replyTo == null) return metadata;
    const parent = await client.query(`SELECT id, content FROM chat_messages
        WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL AND is_scheduled IS DISTINCT FROM TRUE
          AND (expires_at IS NULL OR expires_at > NOW())
          -- A reply under a limited event card may not be quoted into the feed, where everybody reads the quote.
          AND NOT ${limitedCardSql('chat_messages.thread_root_id')}`,
    [replyTo, channelId]);
    if (parent.rows.length !== 1) {
        throw Object.assign(new Error('Invalid channel reply'), { statusCode: 400, code: 'reply_unavailable' });
    }
    const text = quotedPart(parent.rows[0].content, replyQuote);
    return text ? { ...metadata, quote: { text } } : metadata;
}

/** «@зміна»: the members of this chat who are on shift right now, by the staff schedule. */
async function loadMembersOnShift(db, channelId) {
    const { rows } = await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1 LIMIT 1000', [channelId]);
    const participants = await loadParkWorkParticipants(db, 'chat', rows.map(row => Number(row.user_id)));
    const status = await loadChatShiftStatus(db, participants);
    return Object.keys(status).filter(id => status[id]).map(Number);
}

/**
 * Saves the @mentions of active channel members other than the author; returns their ids.
 * Only an urgent mention enters the reminder ladder (chatMentionLadder): a NULL step never does.
 */
async function storeMentions(db, { messageId, channelId, userId, content, urgent = false, threadRootId = null }) {
    const logins = mentionedLogins(content);
    const onShift = mentionsShift(content) ? await loadMembersOnShift(db, channelId) : [];
    if (!logins.length && !onShift.length) return [];
    const usersResult = await db.query(
        `SELECT u.id, u.username FROM users u JOIN chat_channel_members member ON member.user_id = u.id
         WHERE (u.username = ANY($1) OR u.id = ANY($3::int[])) AND member.channel_id = $2 AND u.is_active IS TRUE`,
        [logins, channelId, onShift]
    );
    const mentionedUserIds = [];
    for (const user of usersResult.rows) {
        if (user.id === userId) continue;
        // A reply under an event card reaches only the people of the card.
        if (threadRootId && !await canSeeCardMessage(db, user.id, messageId)) continue;
        await db.query(
            'INSERT INTO chat_mentions (message_id, user_id, ladder_step) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [messageId, user.id, urgent ? 0 : null]
        );
        mentionedUserIds.push(user.id);
    }
    return mentionedUserIds;
}

/**
 * Send a message in a channel. Uses transaction for seq atomicity.
 * A repeated clientMessageId from the same sender returns the stored message
 * with duplicate: true and writes nothing.
 */
const CLIENT_MESSAGE_CONTENT_TYPES = new Set(['text', 'gif', 'sticker']);

async function sendMessage(channelId, userId, options) {
    const { content, replyTo, metadata, contentType } = options;
    const clientMessageId = normalizeClientMessageId(options.clientMessageId);
    const storedContentType = CLIENT_MESSAGE_CONTENT_TYPES.has(contentType) ? contentType : 'text';
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        await lockClientMessageKey(client, channelId, userId, clientMessageId);
        const existingId = await findClientMessageRowId(client, channelId, userId, clientMessageId);
        if (existingId) {
            await client.query('COMMIT');
            return { message: await loadFullMessage(client, existingId), mentionedUserIds: [], duplicate: true };
        }

        const storedMetadata = await requireLiveReply(client, channelId, replyTo, { metadata, replyQuote: options?.replyQuote });

        const seq = await nextChatSeq(client, channelId);

        // Insert message
        const msgResult = await client.query(`
            INSERT INTO chat_messages (channel_id, user_id, seq, content, reply_to, client_message_id, metadata, content_type)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `, [channelId, userId, seq, content, replyTo || null, clientMessageId, storedMetadata ? JSON.stringify(storedMetadata) : null, storedContentType]);
        const msg = msgResult.rows[0];
        // What belongs to this message is stored with it or not at all.
        if (options.withStored) await options.withStored(client, msg);

        const mentionedUserIds = await storeMentions(client, {
            messageId: msg.id, channelId, userId, content, urgent: metadata?.urgentMention === true
        });

        // Update sender's last_read_seq
        await client.query(
            'UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3',
            [seq, channelId, userId]
        );

        await client.query('COMMIT');

        // Read with the connection we hold: many sends at once would otherwise wait for each other's connections.
        const message = await loadFullMessage(client, msg.id);

        // Invalidate channel cache for all members
        invalidateChannelsCache();

        return {
            message,
            mentionedUserIds
        };
    } catch (err) {
        await client.query('ROLLBACK');
        // Retry once on unique violation (seq race condition); keep every field.
        if (err.code === '23505' && err.constraint === 'chat_messages_channel_id_seq_key') {
            log.warn('Seq collision, retrying sendMessage');
            return sendMessage(channelId, userId, { ...options, clientMessageId });
        }
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Send a file message to a channel.
 */
async function sendFileMessage(channelId, userId, content, contentType, metadata, options = {}) {
    const clientMessageId = normalizeClientMessageId(options && options.clientMessageId);
    const replyTo = (options && options.replyTo) || null;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        await lockClientMessageKey(client, channelId, userId, clientMessageId);
        const existingId = await findClientMessageRowId(client, channelId, userId, clientMessageId);
        if (existingId) {
            await client.query('COMMIT');
            return { message: await loadFullMessage(client, existingId), mentionedUserIds: [], duplicate: true };
        }

        metadata = await requireLiveReply(client, channelId, replyTo, { metadata, replyQuote: options?.replyQuote });

        const seq = await nextChatSeq(client, channelId);

        const msgResult = await client.query(`
            INSERT INTO chat_messages (channel_id, user_id, seq, content, content_type, metadata, client_message_id, reply_to)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `, [channelId, userId, seq, content, contentType, JSON.stringify(metadata), clientMessageId, replyTo]);
        const msg = msgResult.rows[0];

        // Update sender's last_read_seq
        await client.query(
            'UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3',
            [seq, channelId, userId]
        );

        await client.query('COMMIT');

        const fullMsg = await client.query(FULL_MESSAGE_SQL, [msg.id]);

        return {
            message: mapMessageRow(fullMsg.rows[0]),
            mentionedUserIds: []
        };
    } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505' && err.constraint === 'chat_messages_channel_id_seq_key') {
            return sendFileMessage(channelId, userId, content, contentType, metadata, options);
        }
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Send a file message and persist the upload blob in the same transaction.
 * An album brings `upload.attach(client, messageId)` instead of a file: it hands the stored photos
 * over to the message and returns the metadata that names them.
 */
async function sendFileMessageWithUpload(channelId, userId, content, contentType, metadata, upload = {}, {
    database = pool, authorize
} = {}) {
    const clientMessageId = normalizeClientMessageId(upload && upload.clientMessageId);
    const replyTo = (upload && upload.replyTo) || null;
    const client = await database.connect();
    try {
        await client.query('BEGIN');

        if (authorize) await authorize(client);
        await lockClientMessageKey(client, channelId, userId, clientMessageId);
        const existingId = await findClientMessageRowId(client, channelId, userId, clientMessageId);
        if (existingId) {
            await client.query('COMMIT');
            return { message: await loadFullMessage(client, existingId), mentionedUserIds: [], storage: null, duplicate: true };
        }

        metadata = await requireLiveReply(client, channelId, replyTo, { metadata, replyQuote: upload?.replyQuote });

        const seq = await nextChatSeq(client, channelId);

        const msgResult = await client.query(`
            INSERT INTO chat_messages (channel_id, user_id, seq, content, content_type, metadata, client_message_id, reply_to)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
        `, [channelId, userId, seq, content, contentType, JSON.stringify(metadata), clientMessageId, replyTo]);
        const msg = msgResult.rows[0];

        let stored = upload.storage || null;
        if (upload.file) {
            stored = await storeChatUploadBlob(client, upload.file, upload.storage || {}, {
                channelId,
                userId,
                messageId: msg.id
            });
            const nextMetadata = {
                ...metadata,
                file: {
                    ...(metadata?.file || {}),
                    url: stored.publicUrl,
                    mimeType: stored.contentType || metadata?.file?.mimeType,
                    storageProvider: stored.provider,
                    storageBucket: stored.bucket,
                    storageKey: stored.key,
                    storagePath: stored.path,
                    storageUrl: stored.publicUrl
                }
            };
            await client.query(
                'UPDATE chat_messages SET metadata = $1 WHERE id = $2',
                [JSON.stringify(nextMetadata), msg.id]
            );
        }

        if (upload.attach) {
            const attached = await upload.attach(client, msg.id);
            await client.query('UPDATE chat_messages SET metadata = $1 WHERE id = $2',
                [JSON.stringify({ ...metadata, ...attached }), msg.id]);
        }

        await client.query(
            'UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3',
            [seq, channelId, userId]
        );

        await client.query('COMMIT');

        const fullMsg = await client.query(FULL_MESSAGE_SQL, [msg.id]);

        invalidateChannelsCache();
        return {
            message: mapMessageRow(fullMsg.rows[0]),
            mentionedUserIds: [],
            storage: stored
        };
    } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505' && err.constraint === 'chat_messages_channel_id_seq_key') {
            return sendFileMessageWithUpload(channelId, userId, content, contentType, metadata, upload, { database, authorize });
        }
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Mark channel as read up to a sequence number. Replies in threads that follow it before the
 * next feed message are read with it: the feed shows them only as a counter, so without this
 * they would stay unread for good.
 */
async function markAsRead(channelId, userId, seq) {
    // Returns the position before and after the update, so callers can tell which messages were newly read.
    const result = await pool.query(
        `UPDATE chat_channel_members m SET last_read_seq = GREATEST(m.last_read_seq, $1, (
            SELECT MAX(reply.seq) FROM chat_messages reply
            WHERE reply.channel_id = $2 AND reply.seq > $1 AND reply.thread_root_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM chat_messages feed
                WHERE feed.channel_id = $2 AND feed.seq > $1 AND feed.seq < reply.seq
                  AND feed.thread_root_id IS NULL AND feed.is_scheduled IS DISTINCT FROM TRUE
              )))
         FROM (SELECT last_read_seq FROM chat_channel_members WHERE channel_id = $2 AND user_id = $3 FOR UPDATE) old
         WHERE m.channel_id = $2 AND m.user_id = $3
         RETURNING COALESCE(old.last_read_seq, 0) AS prev_seq, m.last_read_seq AS new_seq`,
        [seq, channelId, userId]
    );
    const row = result && result.rows && result.rows[0];
    return row ? { prevSeq: Number(row.prev_seq) || 0, newSeq: Number(row.new_seq) || 0 } : null;
}

/**
 * Get read receipts for a channel — who read up to what seq.
 */
async function getReadReceipts(channelId) {
    const result = await pool.query(
        `SELECT m.user_id, m.last_read_seq, u.username, u.name AS display_name
         FROM chat_channel_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.channel_id = $1 AND m.last_read_seq > 0`,
        [channelId]
    );
    return result.rows.map(r => ({
        userId: r.user_id,
        username: r.username,
        displayName: r.display_name || r.username,
        lastReadSeq: r.last_read_seq
    }));
}

/**
 * Read receipts as one author may see them: every other member's read position is cut back to
 * the author's own latest message that member has reached, so it says nothing about other people's
 * messages. The author's own row keeps their real position.
 */
async function getReadReceiptsForAuthor(channelId, authorId) {
    const result = await pool.query(
        `SELECT m.user_id, u.username, u.name AS display_name,
                CASE WHEN m.user_id = $2 THEN m.last_read_seq ELSE COALESCE((
                    SELECT MAX(cm.seq) FROM chat_messages cm
                    WHERE cm.channel_id = m.channel_id AND cm.user_id = $2 AND cm.deleted_at IS NULL
                      AND cm.is_scheduled IS DISTINCT FROM TRUE AND cm.seq <= m.last_read_seq), 0) END AS last_read_seq
         FROM chat_channel_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.channel_id = $1`,
        [channelId, authorId]
    );
    return result.rows
        .filter(r => Number(r.last_read_seq) > 0)
        .map(r => ({
            userId: r.user_id,
            username: r.username,
            displayName: r.display_name || r.username,
            lastReadSeq: Number(r.last_read_seq)
        }));
}

/**
 * Authors of the messages a reader has just reached (prevSeq < seq <= newSeq), with each author's
 * latest such message. Used to tell an author that their own messages were read, and nothing more.
 */
async function getNewlyReadAuthorSeqs(channelId, readerId, prevSeq, newSeq) {
    const result = await pool.query(
        `SELECT user_id, MAX(seq) AS seq FROM chat_messages
         WHERE channel_id = $1 AND seq > $2 AND seq <= $3 AND user_id <> $4
           AND deleted_at IS NULL AND is_scheduled IS DISTINCT FROM TRUE
         GROUP BY user_id`,
        [channelId, prevSeq, newSeq, readerId]
    );
    return result.rows.map(r => ({ userId: Number(r.user_id), seq: Number(r.seq) }));
}

/**
 * Members of a channel with their read position, for the «Хто прочитав» list of one message.
 * The author is never listed; the caller decides who may see the answer.
 */
async function getMessageReaders(channelId, authorId) {
    const result = await pool.query(
        `SELECT m.user_id, m.last_read_seq, u.username, u.name AS display_name
         FROM chat_channel_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.channel_id = $1 AND m.user_id <> $2`,
        [channelId, authorId]
    );
    return result.rows.map(r => ({
        userId: r.user_id,
        username: r.username,
        displayName: r.display_name || r.username,
        lastReadSeq: Number(r.last_read_seq) || 0
    }));
}

/**
 * Add a reaction to a message.
 */
async function addReaction(messageId, userId, emoji) {
    await pool.query(
        'INSERT INTO chat_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [messageId, userId, emoji]
    );
    return getMessageReactions(messageId);
}

/**
 * Remove a reaction from a message.
 */
async function removeReaction(messageId, userId, emoji) {
    await pool.query(
        'DELETE FROM chat_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
        [messageId, userId, emoji]
    );
    return getMessageReactions(messageId);
}

/**
 * Get all reactions for a message (grouped).
 */
async function getMessageReactions(messageId) {
    const result = await pool.query(`
        SELECT cr.emoji, cr.user_id, u.username
        FROM chat_reactions cr
        JOIN users u ON u.id = cr.user_id
        WHERE cr.message_id = $1
    `, [messageId]);
    return result.rows.map(r => ({ emoji: r.emoji, userId: r.user_id, username: r.username }));
}

/**
 * Get unread counts across all channels for a user.
 */
async function getUnreadCounts(userId, allowedChannelIds = null) {
    const result = await pool.query(`
        SELECT m.channel_id, COALESCE(c.is_dm, false) AS is_dm, ${mutedSql('m')} AS muted,
            CASE WHEN m.muted IS NOT TRUE AND m.muted_until > NOW() THEN m.muted_until END AS muted_until,
            c.type, c.linked_entity_type, c.slug, c.name,
            ${unreadCountSql('m', '$1')} AS unread_count
        FROM chat_channel_members m
        JOIN chat_channels c ON c.id = m.channel_id
        WHERE m.user_id = $1 AND COALESCE(c.is_archived, false) = false
          AND ($2::integer[] IS NULL OR m.channel_id = ANY($2::integer[]))
    `, [userId, allowedChannelIds]);
    const counts = {};
    // Per-channel flags let callers split the badge into direct and group chats.
    const kinds = {};
    let total = 0;
    let nextUnmuteAt = null;
    for (const r of result.rows) {
        if (!isListedChatChannel(r)) continue;
        if (r.muted_until && !(nextUnmuteAt <= r.muted_until && nextUnmuteAt)) nextUnmuteAt = r.muted_until;
        const count = parseInt(r.unread_count, 10);
        counts[r.channel_id] = count;
        kinds[r.channel_id] = { dm: Boolean(r.is_dm), muted: Boolean(r.muted) };
        total += count;
    }
    return { channels: counts, kinds, total, nextUnmuteAt };
}

/**
 * Auto-join user to all default channels.
 */
async function ensureDefaultMemberships(userId) {
    await pool.query(`
        INSERT INTO chat_channel_members (channel_id, user_id)
        SELECT c.id, $1 FROM chat_channels c WHERE c.is_default = true
          AND COALESCE(c.is_archived, false) = false AND COALESCE(c.is_dm, false) = false
          AND c.type IS DISTINCT FROM 'assistant' AND c.type IS DISTINCT FROM 'crm' AND c.type IS DISTINCT FROM 'booking'
          AND c.linked_booking_id IS NULL AND c.linked_entity_id IS NULL
        ON CONFLICT (channel_id, user_id) DO NOTHING
    `, [userId]);
}

/**
 * Get users list for @mention autocomplete.
 */
async function getChatUsers() {
    const result = await pool.query(
        `SELECT u.id, u.username, u.name AS display_name, u.role, p.avatar_url,
                card.position, card.given_name, card.family_name,
                CASE WHEN chat_status_until IS NOT NULL AND chat_status_until < NOW()
                     THEN NULL ELSE chat_status END AS chat_status,
                CASE WHEN chat_status_until IS NOT NULL AND chat_status_until < NOW()
                     THEN NULL ELSE chat_status_emoji END AS chat_status_emoji,
                CASE WHEN chat_status IS NOT NULL AND chat_status_until > NOW()
                     THEN chat_status_until::timestamptz END AS chat_status_until
         FROM users u LEFT JOIN user_profiles_ext p ON p.username = u.username
         ${staffCardJoin('u', 'card')}
         WHERE u.is_active = true ORDER BY u.username`
    );
    return result.rows.map(r => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name || r.username,
        shortName: shortName(r.display_name || r.username, r.given_name, r.family_name),
        position: r.position || null,
        role: r.role,
        avatarUrl: r.avatar_url || null,
        chatStatus: r.chat_status || null,
        chatStatusEmoji: r.chat_status_emoji || null,
        chatStatusUntil: r.chat_status_until || null
    }));
}

/**
 * Get channel info by id (for validation).
 */
async function getChannelById(channelId) {
    const result = await pool.query('SELECT * FROM chat_channels WHERE id = $1', [channelId]);
    return result.rows[0] || null;
}

/**
 * Check if user is member of a channel.
 */
async function isMember(channelId, userId, db = pool) {
    const result = await db.query(
        'SELECT 1 FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2',
        [channelId, userId]
    );
    return result.rows.length > 0;
}

/**
 * Get message by id (for reactions validation).
 */
async function getMessageById(messageId) {
    const result = await pool.query('SELECT * FROM chat_messages WHERE id = $1', [messageId]);
    return result.rows[0] || null;
}

/**
 * Create a new channel.
 */
async function createChannel(slug, name, description, createdBy) {
    const result = await pool.query(`
        INSERT INTO chat_channels (slug, name, description, is_default, created_by)
        VALUES ($1, $2, $3, false, $4)
        RETURNING *
    `, [slug, name, description || '', createdBy]);
    const ch = result.rows[0];
    // Auto-join the creator
    await pool.query(
        'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [ch.id, createdBy]
    );
    return mapChannelRow({ ...ch, unread_count: '0' });
}

async function getOrCreateAssistantChannel(userId) {
    const slug = `assistant-dialog-${userId}`;
    const result = await pool.query(`
        INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_id, created_by)
        VALUES ($1, $2, $3, false, 'assistant', 'assistant_dialog', $4, $4)
        ON CONFLICT (slug) DO UPDATE SET
            name = EXCLUDED.name,
            description = EXCLUDED.description,
            type = 'assistant',
            linked_entity_type = COALESCE(chat_channels.linked_entity_type, EXCLUDED.linked_entity_type),
            linked_entity_id = COALESCE(chat_channels.linked_entity_id, EXCLUDED.linked_entity_id),
            updated_at = NOW()
        RETURNING *
    `, [slug, '# Помічник', 'Особистий діалог з AI-провідником CRM', userId]);
    const channel = result.rows[0];
    await pool.query(
        'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [channel.id, userId]
    );
    invalidateChannelsCache(userId);
    return mapChannelRow({ ...channel, unread_count: '0' });
}

function normalizeAssistantTranscriptMessage(item = {}, index = 0) {
    const role = String(item.role || '').toLowerCase() === 'user' ? 'user' : 'assistant';
    const text = String(item.text || item.content || '').trim().slice(0, 3800);
    if (!text) return null;
    return {
        role,
        text,
        at: item.at || null,
        sourceId: String(item.id || item.messageId || index),
        sessionId: String(item.sessionId || item.assistantSessionId || '').slice(0, 120),
        conversationId: String(item.conversationId || '').slice(0, 120),
        page: String(item.page || '').slice(0, 80)
    };
}

function assistantTranscriptClientId(conversationId, item, index) {
    const digest = crypto
        .createHash('sha1')
        .update(`${conversationId}:${item.sourceId}:${item.role}:${item.text}`)
        .digest('hex')
        .slice(0, 40);
    return `asst:${digest}`;
}

async function importAssistantTranscript(userId, payload = {}) {
    const conversationId = String(payload.conversationId || `assistant-${userId}`).slice(0, 80);
    const messages = Array.isArray(payload.messages)
        ? payload.messages.slice(-80).map(normalizeAssistantTranscriptMessage).filter(Boolean)
        : [];
    const channel = await getOrCreateAssistantChannel(userId);
    if (!messages.length) {
        return { channel, imported: 0, skipped: 0, messages: [] };
    }

    const client = await pool.connect();
    const imported = [];
    let skipped = 0;
    try {
        await client.query('BEGIN');
        const botUser = await client.query("SELECT id FROM users WHERE username = 'openclaw' OR role = 'admin' ORDER BY (username = 'openclaw') DESC, id LIMIT 1");
        const botUserId = botUser.rows[0]?.id || userId;
        // Before the check for repeats below: the same transcript may arrive from two tabs.
        await lockChatQueue(client, channel.id);
        let lastSeq = null;

        for (let i = 0; i < messages.length; i++) {
            const item = messages[i];
            const clientMessageId = assistantTranscriptClientId(conversationId, item, i);
            const duplicate = await client.query(
                'SELECT id FROM chat_messages WHERE channel_id = $1 AND client_message_id = $2',
                [channel.id, clientMessageId]
            );
            if (duplicate.rows.length) {
                skipped++;
                continue;
            }

            const seq = await nextChatSeq(client, channel.id);
            lastSeq = seq;
            const isAssistant = item.role !== 'user';
            const metadata = {
                source: 'crm_assistant_transcript',
                conversationId,
                assistantSessionId: item.sessionId || payload.sessionId || '',
                role: item.role,
                originalAt: item.at || null,
                pageTitle: payload.pageTitle || '',
                page: item.page || payload.page || '',
                returnUrl: payload.returnUrl || ''
            };
            const inserted = await client.query(`
                INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, content_type, client_message_id, metadata)
                VALUES ($1, $2, $3, $4, $5, 'text', $6, $7)
                RETURNING *
            `, [
                channel.id,
                isAssistant ? botUserId : userId,
                seq,
                item.text,
                isAssistant,
                clientMessageId,
                JSON.stringify(metadata)
            ]);
            imported.push(inserted.rows[0]);
        }

        if (lastSeq !== null) {
            await client.query(
                'UPDATE chat_channel_members SET last_read_seq = GREATEST(COALESCE(last_read_seq, 0), $1) WHERE channel_id = $2 AND user_id = $3',
                [lastSeq, channel.id, userId]
            );
        }
        await client.query('COMMIT');
        invalidateChannelsCache(userId);
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const fullMessages = imported.length
        ? await pool.query(`
            SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url
            FROM chat_messages cm
            JOIN users u ON u.id = cm.user_id
            WHERE cm.id = ANY($1::int[])
            ORDER BY cm.seq ASC
        `, [imported.map(row => row.id)])
        : { rows: [] };
    return {
        channel,
        imported: imported.length,
        skipped,
        messages: fullMessages.rows.map(mapMessageRow)
    };
}

/**
 * Edit a message (only owner can edit). Mentions the new text no longer has leave in the same statement, together
 * with their reminders; their people come back as `unmentionedUserIds`. A mention added by an edit tells nobody.
 */
async function editMessage(original, userId, newContent) {
    const messageId = original.id;
    const logins = mentionedLogins(newContent);
    const removedLogins = mentionedLogins(original.content).filter(login => !logins.includes(login));
    const shift = mentionsShift(newContent);
    // While «@зміна» stays, a person taken out by name is still called when on shift.
    const onShift = shift && removedLogins.length ? await loadMembersOnShift(pool, original.channel_id) : [];
    const result = await pool.query(`
        WITH edited AS (
            UPDATE chat_messages SET content = $1, edited_at = NOW()
            WHERE id = $2 AND user_id = $3 AND deleted_at IS NULL
              AND COALESCE(content_type, 'text') NOT IN ('gif', 'sticker', 'poll')
            RETURNING *
        ), unmentioned AS (
            DELETE FROM chat_mentions mention USING edited, users person
            WHERE mention.message_id = edited.id AND person.id = mention.user_id
              AND person.username <> ALL($4::text[])
              AND (NOT $5::boolean OR (person.username = ANY($6::text[]) AND person.id <> ALL($7::int[])))
            RETURNING mention.user_id
        )
        SELECT edited.*, ARRAY(SELECT user_id FROM unmentioned) AS unmentioned_user_ids FROM edited
    `, [newContent, messageId, userId, logins, shift, removedLogins, onShift]);
    if (result.rows.length === 0) return null;
    const msg = result.rows[0];
    const full = await pool.query(`
        SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url,
            ${REPLY_FIELDS}
        FROM chat_messages cm
        JOIN users u ON u.id = cm.user_id
        ${REPLY_JOIN}
        WHERE cm.id = $1
    `, [msg.id]);
    return { message: mapMessageRow(full.rows[0]), unmentionedUserIds: msg.unmentioned_user_ids.map(Number) };
}

/**
 * Soft-delete a message (only its author, or a holder of chat.messages.moderate).
 * A deleted thread reply lowers the counter of its root in the same statement;
 * the new value comes back as thread_root_reply_count.
 */
async function deleteMessage(messageId, userId, canModerate) {
    const result = await pool.query(`
        WITH deleted AS (
            UPDATE chat_messages SET deleted_at = NOW()
            WHERE id = $1 AND ($2::integer IS NULL OR user_id = $2) AND deleted_at IS NULL
            RETURNING *
        ), thread AS (
            UPDATE chat_messages root
            SET thread_reply_count = GREATEST(COALESCE(root.thread_reply_count, 0) - 1, 0)
            FROM deleted WHERE root.id = deleted.thread_root_id
            RETURNING root.thread_reply_count
        )
        SELECT deleted.*, (SELECT username FROM users WHERE id = deleted.user_id) AS username,
               (SELECT thread_reply_count FROM thread) AS thread_root_reply_count FROM deleted
    `, [messageId, canModerate === true ? null : userId]);
    const deleted = result.rows[0] || null;
    await removeAlbumBlobs(pool, deleted);
    // v38.4.0: Clean up uploaded file on message delete
    const file = deleted?.metadata?.file;
    if (file?.storageProvider === 'postgres' && file?.storageKey) {
        await removeChatUploadObject(file.storageKey, { query: pool });
    } else if (file?.storageProvider === 'local' && file?.storageKey) {
        await removeChatUploadObject(file.storageKey);
    } else if (file?.url) {
        try {
            removeLegacyLocalChatFile(file.url);
        } catch (e) { /* file may already be gone */ }
    }
    return deleted;
}

/**
 * Pin/unpin a message in a channel.
 */
async function pinMessage(channelId, messageId, userId) {
    await pool.query(`
        INSERT INTO chat_pinned (channel_id, message_id, pinned_by)
        VALUES ($1, $2, $3)
        ON CONFLICT (channel_id, message_id) DO NOTHING
    `, [channelId, messageId, userId]);
}

async function unpinMessage(channelId, messageId) {
    await pool.query(
        'DELETE FROM chat_pinned WHERE channel_id = $1 AND message_id = $2',
        [channelId, messageId]
    );
}

async function getPinnedMessages(channelId, userId = null) {
    const result = await pool.query(`
        SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url, cp.pinned_at, pu.username AS pinned_by_username,
            ${REPLY_FIELDS}
        FROM chat_pinned cp
        JOIN chat_messages cm ON cm.id = cp.message_id
        JOIN users u ON u.id = cm.user_id
        JOIN users pu ON pu.id = cp.pinned_by
        ${REPLY_JOIN}
        WHERE cp.channel_id = $1 AND cm.channel_id = cp.channel_id AND cm.deleted_at IS NULL
          AND cm.is_scheduled IS DISTINCT FROM TRUE AND ${visibleCardSql('cm', '$2::int')}
        ORDER BY cp.pinned_at DESC
    `, [channelId, userId]);
    return result.rows.map(row => ({
        ...mapMessageRow(row),
        pinnedAt: row.pinned_at,
        pinnedByUsername: row.pinned_by_username
    }));
}

/**
 * Toggle mute for a channel member. Without `muted` it flips the state; with a boolean it sets
 * exactly that, so a stale UI cannot invert the user's choice. `until` makes the silence end by itself.
 */
async function toggleMute(channelId, userId, muted, until = null) {
    const result = await pool.query(`
        UPDATE chat_channel_members m SET muted = COALESCE($3::boolean, NOT ${mutedSql('m')}) AND $4::timestamptz IS NULL, muted_until = $4::timestamptz
        WHERE m.channel_id = $1 AND m.user_id = $2 RETURNING ${mutedSql('m')} AS muted, m.muted_until`,
    [channelId, userId, typeof muted === 'boolean' ? muted : null, until]);
    const row = result.rows[0];
    return { muted: Boolean(row?.muted), mutedUntil: row?.muted_until || null };
}

/**
 * Pin a chat to the top of one person's conversation list (or unpin it).
 */
async function setChannelPinned(channelId, userId, pinned) {
    const result = await pool.query(
        `UPDATE chat_channel_members
         SET pinned_at = CASE WHEN $3::boolean THEN COALESCE(pinned_at, NOW()) END
         WHERE channel_id = $1 AND user_id = $2
         RETURNING pinned_at`,
        [channelId, userId, pinned]
    );
    return Boolean(result.rows[0] && result.rows[0].pinned_at);
}

/**
 * Get channel members list.
 */
async function getChannelMembers(channelId) {
    const result = await pool.query(`
        SELECT u.id, u.username, u.name AS display_name, u.role, m.joined_at, ${mutedSql('m')} AS muted, p.avatar_url, card.position
        FROM chat_channel_members m
        JOIN users u ON u.id = m.user_id
        LEFT JOIN user_profiles_ext p ON p.username = u.username
        ${staffCardJoin('u', 'card')}
        WHERE m.channel_id = $1 AND u.is_active = true
        ORDER BY u.username
    `, [channelId]);
    return result.rows.map(r => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name || r.username,
        role: r.role,
        position: r.position || null,
        avatarUrl: r.avatar_url || null,
        joinedAt: r.joined_at,
        muted: r.muted
    }));
}

/**
 * Join a user to a channel.
 */
async function joinChannel(channelId, userId) {
    await pool.query(
        'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [channelId, userId]
    );
}

async function findDM(ids) {
    const existing = await pool.query('SELECT * FROM chat_channels WHERE is_dm = true AND dm_user_ids = $1', [ids]);
    return existing.rows[0] || null;
}

/**
 * Creates the dialog together with both members, so nobody finds it without them. Of several first presses at once
 * one creates it; the others wait on the unique slug, insert nothing and get null.
 */
async function createDM(ids, createdBy) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const created = await client.query(`
            INSERT INTO chat_channels (slug, name, description, is_default, is_dm, dm_user_ids, created_by)
            VALUES ($1, 'DM', '', false, true, $2, $3)
            ON CONFLICT (slug) DO NOTHING
            RETURNING *
        `, [`dm-${ids[0]}-${ids[1]}`, ids, createdBy]);
        if (created.rows[0]) {
            await client.query(
                'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING',
                [created.rows[0].id, ids[0], ids[1]]
            );
        }
        await client.query('COMMIT');
        return created.rows[0] || null;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Get or create a DM channel between two users.
 */
async function getOrCreateDM(userId1, userId2) {
    const ids = [Math.min(userId1, userId2), Math.max(userId1, userId2)];
    const ch = await findDM(ids) || await createDM(ids, userId1) || await findDM(ids);
    if (!ch) throw new Error(`Direct chat ${ids.join('-')} was neither found nor created`);

    // Resolve other user's name for the DM channel
    const otherId = ids[0] === userId1 ? ids[1] : ids[0];
    const uRes = await pool.query('SELECT id, username, name FROM users WHERE id = $1', [otherId]);
    const mapped = mapChannelRow({ ...ch, unread_count: '0' });
    mapped.isDm = true;
    mapped.dmUserIds = ch.dm_user_ids;
    mapped.dmOtherUserId = otherId;
    if (uRes.rows[0]) {
        mapped.name = uRes.rows[0].name || uRes.rows[0].username;
        mapped.dmOtherUsername = uRes.rows[0].username;
    }
    return mapped;
}

/**
 * Add a member to a channel.
 */
async function addMember(channelId, userId) {
    await pool.query(
        'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [channelId, userId]
    );
}

/**
 * Remove a member from a channel.
 */
async function removeMember(channelId, userId) {
    await pool.query(
        'DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2',
        [channelId, userId]
    );
}

/**
 * Get user profile (linked to users table).
 */
async function getUserProfile(userId) {
    const result = await pool.query(`
        SELECT u.id, u.username, u.name, u.role, u.created_at,
            u.avatar_emoji, u.avatar_color, u.last_seen_at, p.avatar_url,
            s.department, ${staffPositionSql('s')} AS position, s.phone, s.telegram_username
        FROM users u
        LEFT JOIN user_profiles_ext p ON p.username = u.username
        LEFT JOIN employee_profiles profile ON profile.user_id = u.id AND profile.is_active IS TRUE
        LEFT JOIN staff s ON s.id = profile.staff_id AND s.is_active IS TRUE
        WHERE u.id = $1
    `, [userId]);
    if (result.rows.length !== 1) return null;
    const r = result.rows[0];
    return {
        id: r.id,
        username: r.username,
        displayName: r.name || r.username,
        role: r.role,
        avatarUrl: r.avatar_url || null,
        avatarEmoji: r.avatar_emoji || null,
        avatarColor: r.avatar_color || null,
        department: departmentLabel(r.department),
        position: r.position || null,
        phone: r.phone || null,
        telegram: r.telegram_username || null,
        joinedAt: r.created_at,
        lastSeenAt: r.last_seen_at || null
    };
}

/**
 * Update channel name/description.
 */
async function updateChannel(channelId, { name, description, avatarUrl, taskOutcomesEnabled }) {
    const fields = [];
    const params = [];
    let idx = 1;
    if (name !== undefined) { fields.push(`name = $${idx++}`); params.push(name); }
    if (description !== undefined) { fields.push(`description = $${idx++}`); params.push(description); }
    if (avatarUrl !== undefined) { fields.push(`avatar_url = $${idx++}`); params.push(avatarUrl); }
    if (taskOutcomesEnabled !== undefined) { fields.push(`task_outcomes_enabled = $${idx++}`); params.push(taskOutcomesEnabled); }
    if (fields.length === 0) return null;
    fields.push(`updated_at = NOW()`);
    params.push(channelId);
    const result = await pool.query(
        `UPDATE chat_channels SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
        params
    );
    return result.rows[0] ? mapChannelRow({ ...result.rows[0], unread_count: '0' }) : null;
}

/**
 * Archive a channel (soft delete).
 */
async function archiveChannel(channelId) {
    await pool.query(
        'UPDATE chat_channels SET is_archived = true, updated_at = NOW() WHERE id = $1',
        [channelId]
    );
}

// The start of a calendar day in Kyiv, as created_at keeps it: without a zone, in the zone of the database.
const kyivDayStartSql = (param, plusDays) =>
    `(($${param}::date + ${plusDays})::timestamp AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE current_setting('TimeZone'))`;

/** The database itself stops a query that takes longer than `timeoutMs`; without a limit it is an ordinary query. */
async function queryWithin(timeoutMs, sql, params) {
    if (!timeoutMs) return pool.query(sql, params);
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        await client.query("SELECT set_config('statement_timeout', $1, true)", [String(timeoutMs)]);
        const result = await client.query(sql, params);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Search messages across channels the user has access to. An empty query finds everything
 * the filters allow; dateFrom and dateTo are days (YYYY-MM-DD) in Kyiv, both included.
 */
async function searchMessages(userId, query, channelId, filters = {}) {
    const params = [userId, '%' + query.replace(/[\\%_]/g, '\\$&') + '%'];
    let extraFilters = '';
    let paramIdx = 3;

    if (Array.isArray(filters.allowedChannelIds)) {
        extraFilters += ' AND cm.channel_id = ANY($' + paramIdx + '::integer[])';
        params.push(filters.allowedChannelIds);
        paramIdx++;
    }

    if (channelId) {
        extraFilters += ' AND cm.channel_id = $' + paramIdx;
        params.push(channelId);
        paramIdx++;
    }
    if (filters.fromUser) {
        extraFilters += ' AND u.username = $' + paramIdx;
        params.push(filters.fromUser);
        paramIdx++;
    }
    if (filters.dateFrom) {
        extraFilters += ' AND cm.created_at >= ' + kyivDayStartSql(paramIdx, 0);
        params.push(filters.dateFrom);
        paramIdx++;
    }
    if (filters.dateTo) {
        extraFilters += ' AND cm.created_at < ' + kyivDayStartSql(paramIdx, 1);
        params.push(filters.dateTo);
        paramIdx++;
    }
    if (filters.type === 'files') {
        extraFilters += " AND cm.content_type IN ('image', 'file', 'video')";
    } else if (filters.type === 'links') {
        extraFilters += " AND cm.content ~ 'https?://'";
    } else if (filters.type === 'mentions') {
        extraFilters += " AND cm.content ~ '@\\w+'";
    }
    if (filters.skipAutomatic) extraFilters += ` AND NOT ${automaticMessageSql('cm')}`;
    params.push(filters.limit || 50);

    const result = await queryWithin(filters.timeoutMs, `
        SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url, c.name AS channel_name, c.slug AS channel_slug,
            ${REPLY_FIELDS}
        FROM chat_messages cm
        JOIN users u ON u.id = cm.user_id
        JOIN chat_channels c ON c.id = cm.channel_id
        JOIN chat_channel_members ccm ON ccm.channel_id = cm.channel_id AND ccm.user_id = $1
        ${REPLY_JOIN}
        WHERE cm.deleted_at IS NULL AND cm.is_scheduled IS DISTINCT FROM TRUE AND cm.content ILIKE $2${extraFilters}
          AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
          AND ${visibleCardSql('cm', '$1')}
        ORDER BY cm.created_at DESC
        LIMIT $${params.length}
    `, params);
    return result.rows.map(row => ({
        ...mapMessageRow(row),
        channelName: row.channel_name,
        channelSlug: row.channel_slug
    }));
}

/**
 * Send a system/bot message (no user auth needed).
 */
// `beforeInsert(client)` runs first in the transaction and may refuse the message.
// `withStored(client, message)` runs in the same transaction, before anybody can read the message.
async function sendBotMessage(channelId, content, { contentType = 'system', metadata = null, clientMessageId = null, beforeInsert = null, withStored = null, sender = null } = {}) {
    const messageKey = normalizeClientMessageId(clientMessageId);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // The account asked for, then openclaw, then the first admin.
        const botUser = await client.query("SELECT id FROM users WHERE username IN ('openclaw', $1) OR role = 'admin' ORDER BY (username = $1) DESC, (username = 'openclaw') DESC, id LIMIT 1", [sender || 'openclaw']);
        const botUserId = botUser.rows[0]?.id || 1;
        // A keyed message is posted once per channel, however often the caller repeats it.
        await lockClientMessageKey(client, channelId, botUserId, messageKey);
        const existingId = await findClientMessageRowId(client, channelId, botUserId, messageKey);
        if (existingId) {
            await client.query('COMMIT');
            return { ...await loadFullMessage(client, existingId), duplicate: true };
        }
        if (beforeInsert && await beforeInsert(client) !== true) {
            await client.query('ROLLBACK');
            return null;
        }
        const seq = await nextChatSeq(client, channelId);
        const result = await client.query(`
            INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, content_type, metadata, client_message_id)
            VALUES ($1, $2, $3, $4, true, $5, $6, $7)
            RETURNING *
        `, [channelId, botUserId, seq, content, contentType, metadata ? JSON.stringify(metadata) : null, messageKey]);
        if (withStored) await withStored(client, result.rows[0]);
        await client.query('COMMIT');
        const msg = result.rows[0];
        const full = await client.query(`
            SELECT cm.*, u.username, u.name AS display_name,
                   (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS avatar_url
            FROM chat_messages cm JOIN users u ON u.id = cm.user_id
            WHERE cm.id = $1
        `, [msg.id]);
        return mapMessageRow(full.rows[0]);
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// ==========================================
// CHAT TASKS
// ==========================================

const CHAT_TASK_MANAGER_ROLES = new Set(['creator', 'director', 'admin', 'senior_manager']);

function canManageAllChatTasks(role) {
    return CHAT_TASK_MANAGER_ROLES.has(String(role || '').trim());
}

/**
 * Create a task from chat.
 *
 * Message-scoped tasks are protected from duplicate double-submit by an
 * advisory transaction lock plus an active-task lookup. Channel-only tasks
 * stay repeatable because the product may legitimately need repeated titles.
 */
async function createTask({ channelId, messageId, assignedTo, assignedBy, title, deadline }) {
    const normalizedTitle = String(title || '').trim();
    const normalizedAssignedTo = assignedTo || null;
    const normalizedMessageId = messageId || null;
    const normalizedChannelId = channelId || null;

    if (!normalizedMessageId) {
        const result = await pool.query(`
            INSERT INTO chat_tasks (channel_id, message_id, assigned_to, assigned_by, title, deadline)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *
        `, [normalizedChannelId, null, normalizedAssignedTo, assignedBy, normalizedTitle, deadline || null]);
        return { task: result.rows[0], created: true };
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const dedupeKey = [
            'chat_task',
            normalizedMessageId,
            assignedBy,
            normalizedAssignedTo || '',
            normalizedTitle.toLowerCase()
        ].join(':');
        await client.query(
            'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
            ['chat_task', dedupeKey]
        );

        const duplicate = await client.query(`
            SELECT *
            FROM chat_tasks
            WHERE message_id = $1
              AND assigned_by = $2
              AND assigned_to IS NOT DISTINCT FROM $3
              AND LOWER(BTRIM(title)) = LOWER(BTRIM($4))
              AND status IN ('open', 'in_progress')
            ORDER BY id DESC
            LIMIT 1
        `, [normalizedMessageId, assignedBy, normalizedAssignedTo, normalizedTitle]);

        if (duplicate.rows.length > 0) {
            await client.query('COMMIT');
            return { task: duplicate.rows[0], created: false };
        }

        const result = await client.query(`
            INSERT INTO chat_tasks (channel_id, message_id, assigned_to, assigned_by, title, deadline)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *
        `, [normalizedChannelId, normalizedMessageId, normalizedAssignedTo, assignedBy, normalizedTitle, deadline || null]);

        await client.query('COMMIT');
        return { task: result.rows[0], created: true };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Get tasks for a user.
 */
async function getTasks(userId) {
    const result = await pool.query(`
        SELECT t.*,
            au.username AS assigned_to_username, au.name AS assigned_to_name,
            bu.username AS assigned_by_username, bu.name AS assigned_by_name,
            c.name AS channel_name
        FROM chat_tasks t
        LEFT JOIN users au ON au.id = t.assigned_to
        LEFT JOIN users bu ON bu.id = t.assigned_by
        LEFT JOIN chat_channels c ON c.id = t.channel_id
        WHERE t.assigned_to = $1 OR t.assigned_by = $1
        ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, t.created_at DESC
    `, [userId]);
    return result.rows;
}

/**
 * Update task status.
 */
async function updateTask(taskId, userId, { status, canManage = false } = {}) {
    const updates = ['status = $2'];
    const params = [taskId, status];
    if (status === 'done') {
        updates.push('completed_at = NOW()');
    }

    let authClause = '';
    if (!canManage) {
        params.push(userId);
        authClause = ` AND (assigned_to = $${params.length} OR assigned_by = $${params.length})`;
    }

    const result = await pool.query(
        `UPDATE chat_tasks SET ${updates.join(', ')} WHERE id = $1${authClause} RETURNING *`,
        params
    );
    return result.rows[0] || null;
}

/**
 * Find channel by linked entity (for CRM integration).
 */
async function findChannelByEntity(entityType, entityId) {
    const result = await pool.query(
        'SELECT * FROM chat_channels WHERE linked_entity_type = $1 AND linked_entity_id = $2 AND is_archived = false',
        [entityType, entityId]
    );
    return result.rows[0] || null;
}

/**
 * Create a booking event channel.
 */
async function createBookingChannel(bookingId, bookingDate, memberIds) {
    const slug = 'event-' + bookingDate + '-' + bookingId;
    const name = '#event-' + bookingDate + '-' + bookingId;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(`
            INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_id, created_by)
            VALUES ($1, $2, '', false, 'booking', 'booking', $3, $4)
            ON CONFLICT (slug) DO UPDATE SET updated_at = NOW()
            RETURNING *
        `, [slug, name, bookingId, memberIds[0] || 1]);
        const ch = result.rows[0];
        for (const uid of memberIds) {
            await client.query(
                'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                [ch.id, uid]
            );
        }
        await client.query('COMMIT');
        return mapChannelRow({ ...ch, unread_count: '0' });
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

module.exports = {
    staffCardJoin,
    getChannels,
    getChannelMessages,
    getChannelChanges,
    getChannelPreview,
    parseChangesCursor,
    sendMessage,
    loadFullMessage,
    requireLiveReply,
    storeMentions,
    invalidateChannelsCache,
    markAsRead,
    addReaction,
    removeReaction,
    getUnreadCounts,
    ensureDefaultMemberships,
    getChatUsers,
    getChannelById,
    isMember,
    getMessageById,
    mapMessageRow,
    REPLY_FIELDS,
    REPLY_JOIN,
    createChannel,
    getOrCreateAssistantChannel,
    importAssistantTranscript,
    editMessage,
    deleteMessage,
    pinMessage,
    unpinMessage,
    getPinnedMessages,
    toggleMute,
    setChannelPinned,
    getChannelMembers,
    joinChannel,
    getOrCreateDM,
    addMember,
    removeMember,
    getUserProfile,
    updateChannel,
    archiveChannel,
    searchMessages,
    sendBotMessage,
    createTask,
    getTasks,
    updateTask,
    canManageAllChatTasks,
    findChannelByEntity,
    createBookingChannel,
    getReadReceipts,
    getReadReceiptsForAuthor,
    getNewlyReadAuthorSeqs,
    getMessageReaders,
    sendFileMessage,
    sendFileMessageWithUpload,
    normalizeClientMessageId,
    lockClientMessageKey,
    findClientMessageRowId,
    findExistingClientMessage,
    isClientMessageStored,
    getActiveChatBlock
};
