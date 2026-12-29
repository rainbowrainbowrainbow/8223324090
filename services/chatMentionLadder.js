'use strict';

/**
 * An unread urgent @mention is told about again: the first push leaves with the message (chatPush),
 * then this job repeats the push, then it writes to Telegram. An ordinary mention has no
 * `ladder_step` and gets the first push only (owner's decision, 2026-12-26). `chat_mentions.ladder_step` is how far a
 * mention has gone, so a restart or a second server instance never repeats a step: a step is claimed
 * in the database before anything is sent, and a send that fails is not tried again.
 */
const { createLogger } = require('../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { settingsCache } = require('./cache');

const log = createLogger('ChatMentionLadder');

const MENTION_LADDER_SETTING_KEY = 'chat_mention_ladder';
// 0 turns a step off.
const DEFAULT_MENTION_LADDER = Object.freeze({ repeatMinutes: 5, telegramMinutes: 10 });
const MAX_STEP_MINUTES = 240;
const CLAIM_LIMIT = 50;

// A step found this late (the server was down) is closed without a message.
const CLAIM_SQL = `
    WITH due AS (
        SELECT id, ladder_at FROM chat_mentions
        WHERE ladder_step = $1 AND ladder_at <= NOW() - make_interval(mins => $2)
        ORDER BY ladder_at
        LIMIT ${CLAIM_LIMIT}
        FOR UPDATE SKIP LOCKED
    )
    UPDATE chat_mentions mention
    SET ladder_step = $1 + 1, ladder_at = CASE WHEN $3 THEN NOW() ELSE due.ladder_at END
    FROM due
    WHERE mention.id = due.id
    RETURNING mention.id, due.ladder_at < NOW() - INTERVAL '24 hours' AS stale`;

const UNREAD_SQL = `
    SELECT mention.user_id, message.channel_id, message.user_id AS sender_id,
           message.content, message.content_type, message.metadata, message.expires_at,
           COALESCE(NULLIF(sender.name, ''), sender.username) AS sender_name,
           channel.id, channel.name, channel.is_dm, channel.linked_entity_type,
           person.telegram_chat_id
    FROM chat_mentions mention
    JOIN chat_messages message ON message.id = mention.message_id
    JOIN chat_channels channel ON channel.id = message.channel_id
    JOIN chat_channel_members member ON member.channel_id = message.channel_id AND member.user_id = mention.user_id
    JOIN users person ON person.id = mention.user_id
    LEFT JOIN users sender ON sender.id = message.user_id
    WHERE mention.id = ANY($1)
      AND message.deleted_at IS NULL
      AND (message.expires_at IS NULL OR message.expires_at > NOW())
      AND COALESCE(member.last_read_seq, 0) < message.seq`;

function stepMinutes(value) {
    return Number.isInteger(value) && value >= 0 && value <= MAX_STEP_MINUTES ? value : null;
}

/** The two intervals, or null when one of them is not a whole number of minutes in range. */
function normalizeMentionLadder(value) {
    const repeatMinutes = stepMinutes(value?.repeatMinutes);
    const telegramMinutes = stepMinutes(value?.telegramMinutes);
    return repeatMinutes === null || telegramMinutes === null ? null : { repeatMinutes, telegramMinutes };
}

async function loadMentionLadder(db) {
    let raw = settingsCache.get(MENTION_LADDER_SETTING_KEY);
    if (raw == null) {
        const result = await db.query('SELECT value FROM settings WHERE key = $1', [MENTION_LADDER_SETTING_KEY]);
        raw = result.rows[0]?.value || '';
        settingsCache.set(MENTION_LADDER_SETTING_KEY, raw);
    }
    let stored = null;
    try { stored = JSON.parse(raw); } catch (err) { stored = null; }
    return normalizeMentionLadder(stored) || { ...DEFAULT_MENTION_LADDER };
}

async function saveMentionLadder(db, value) {
    const ladder = normalizeMentionLadder(value);
    if (!ladder) throw Object.assign(new Error('Invalid mention ladder'), { statusCode: 400 });
    await db.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        [MENTION_LADDER_SETTING_KEY, JSON.stringify(ladder)]
    );
    settingsCache.invalidate(MENTION_LADDER_SETTING_KEY);
    return ladder;
}

/** Who and where only: message text stays inside the CRM and the person's own push. */
function buildMentionTelegramText({ channel, senderName, origin }) {
    const { mentionTitle } = require('./chatPush');
    const link = origin ? `\n${origin}/chat.html?channelId=${channel.id}` : '';
    return `${mentionTitle(channel, { urgent: true })}\n${senderName || 'Колега'} чекає: повідомлення ще не прочитано.${link}`;
}

function defaultTelegram(chatId, text) {
    return require('./telegram').sendTelegramMessage(chatId, text, { company: DEFAULT_BUSINESS_CONTEXT, skipThread: true, plainText: true, silent: false });
}

async function checkChatMentionLadder(deps = {}) {
    const pool = deps.pool || require('../db').pool;
    const sendPush = deps.sendPush || ((event) => require('./chatPush').sendMentionPush(event));
    const sendTelegram = deps.sendTelegram || defaultTelegram;
    const loadRecipients = deps.loadRecipients
        || ((ids) => require('./parkWorkModuleAccess').loadParkWorkParticipants(pool, 'chat', ids));
    const canReadChannel = deps.canReadChannel
        || ((person, channelId) => require('./parkChatAccess').canReadParkChatChannel(pool, person, channelId));

    const { repeatMinutes, telegramMinutes } = await loadMentionLadder(pool);
    const origin = require('./secretSanta').santaPublicOrigin(process.env);
    const steps = [
        // Telegram first, so a mention never climbs two steps in one run.
        {
            from: 1,
            minutes: telegramMinutes,
            send: (row) => row.telegram_chat_id && sendTelegram(row.telegram_chat_id, buildMentionTelegramText({
                channel: row, senderName: row.sender_name, origin
            }))
        },
        {
            from: 0,
            minutes: repeatMinutes,
            send: (row) => sendPush({
                userId: row.user_id, channelId: row.channel_id, channel: row,
                senderUserId: row.sender_id, senderName: row.sender_name, repeat: true,
                message: { content: row.content, contentType: row.content_type, metadata: row.metadata, expiresAt: row.expires_at }
            })
        }
    ];

    for (const step of steps) {
        const on = step.minutes > 0;
        // A step that is off passes the mention on at once and keeps its time, so the next one is not delayed.
        const claimed = await pool.query(CLAIM_SQL, [step.from, step.minutes, on]);
        const ids = claimed.rows.filter((row) => on && !row.stale).map((row) => row.id);
        if (!ids.length) continue;
        const unread = (await pool.query(UNREAD_SQL, [ids])).rows;
        if (!unread.length) continue;
        const people = await loadRecipients([...new Set(unread.map((row) => Number(row.user_id)))]);
        for (const row of unread) {
            try {
                const person = people.get(Number(row.user_id));
                if (person && await canReadChannel(person, row.channel_id)) await step.send(row);
            } catch (err) {
                log.warn(`Mention in chat ${row.channel_id}: step ${step.from + 1} was not sent: ${err.message}`);
            }
        }
    }
}

module.exports = {
    DEFAULT_MENTION_LADDER,
    MAX_STEP_MINUTES,
    MENTION_LADDER_SETTING_KEY,
    buildMentionTelegramText,
    checkChatMentionLadder,
    loadMentionLadder,
    normalizeMentionLadder,
    saveMentionLadder
};
