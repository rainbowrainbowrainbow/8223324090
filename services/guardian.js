/**
 * services/guardian.js — Guardian AI Agent 🛡️ v2.0
 *
 * Automatic message moderation (text checks, masking, auto-mutes) was removed: Guardian no longer
 * inspects chat messages. Manual director commands, reports, health and trust stay.
 * - NO public messages in channels
 * - DMs director with alerts and reports
 * - Broadcasts guardian:event for live security log panel
 * - Mood system: emoji changes periodically based on channel health
 * - Memory: stores context for AI analysis
 *
 * Uses the shared OpenRouter rail for daily reports.
 */

const { pool } = require('../db');
const crypto = require('node:crypto');
const { createLogger } = require('../utils/logger');
const { broadcastToChannel, sendToUser, broadcast } = require('./websocket');
const { provisionGuardianDirectorDm } = require('./guardianDmProvisioning');
const { callUnifiedChatCompletion, hasAnySharedAIKey, getAvailableProviders } = require('./ai-config');
const { guardianRecipientQuery } = require('./guardianDelivery');
const { companyTexts } = require('./companyCard');
const { visibleCardSql } = require('./chatCards/visibility');
const { nextChatSeq } = require('./chatSeq');

const { isTelegramWorkOn } = require('./telegramWork');
const log = createLogger('Guardian');

const GUARDIAN_USERNAME = 'guardian';
const MUTE_DURATION_MS = 1 * 60 * 1000; // 1 minute (escalation fallback)

function buildGuardianActionMetadata(actions) {
    const groupId = crypto.randomUUID();
    return (actions || []).map((action, index) => ({
        ...action,
        actionToken: `guardian-action:${groupId}:${index}`
    }));
}

// ==========================================
// EMERGENCY STOP — миттєве вимкнення Guardian
// ==========================================
let GUARDIAN_EMERGENCY_STOP = false;

// Per-channel settings cache
const _channelSettingsCache = {}; // { channelId: { guardian_enabled, contour2_enabled, ts } }
const CACHE_TTL_MS = 60 * 1000; // 1 хвилина

// Telegram alerts for critical events (Contour 2)
const BOSS_TELEGRAM_ID = process.env.BOSS_TELEGRAM_ID || '674972415';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

// Rate limiter for Telegram alerts (max 1 per 30s per type)
const _telegramAlertCooldowns = {};
const TELEGRAM_COOLDOWN_MS = 30 * 1000;

// AI setup — shared CRM AI key source with Guardian-specific provider/model overlay.
const AI_ENABLED = hasAnySharedAIKey();
if (AI_ENABLED) {
    log.info(`Guardian AI enabled via shared key source (${getAvailableProviders().join(', ')})`);
}

/**
 * Unified LLM call through the shared OpenRouter rail.
 * Returns text response or null on error.
 */
async function callLLM(systemPrompt, userMessage, maxTokens) {
    maxTokens = maxTokens || 300;

    const result = await callUnifiedChatCompletion({
        scope: 'guardian_ai',
        title: 'Event Genix Guardian AI',
        systemPrompt,
        userMessage,
        maxTokens
    });

    if (!result.ok) {
        log.warn('Guardian AI unavailable', {
            reason: result.reason,
            provider: result.provider,
            status: result.status
        });
        return null;
    }

    return result.text || null;
}

/**
 * Send critical alert to director via Telegram.
 * Only fires for: conflict high, sensitive data, 5+ blocks/hour, mass spam.
 */
async function alertDirectorTelegram(htmlContent, alertType) {
    if (!TELEGRAM_BOT_TOKEN || !isTelegramWorkOn()) return;

    // Rate limit: 1 alert per type per 30s
    const now = Date.now();
    const cooldownKey = alertType || 'generic';
    if (_telegramAlertCooldowns[cooldownKey] && now - _telegramAlertCooldowns[cooldownKey] < TELEGRAM_COOLDOWN_MS) {
        return;
    }
    _telegramAlertCooldowns[cooldownKey] = now;

    try {
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: BOSS_TELEGRAM_ID,
                text: htmlContent,
                parse_mode: 'HTML'
            })
        });
        log.info(`Telegram alert sent [${alertType}]: ${htmlContent.substring(0, 60)}...`);
    } catch (err) {
        log.error('Telegram alert failed', err.message);
    }
}

// Cache guardian user ID
let _guardianUserId = null;

// Guardian mood system
const MOODS = [
    { emoji: '😊', label: 'Все спокійно', level: 'calm' },
    { emoji: '🧐', label: 'Аналізую...', level: 'watching' },
    { emoji: '😴', label: 'Тихо тут...', level: 'idle' },
    { emoji: '🤨', label: 'Щось підозріле', level: 'alert' },
    { emoji: '😤', label: 'Порушення!', level: 'angry' },
    { emoji: '🫡', label: 'Все під контролем', level: 'salute' },
    { emoji: '👀', label: 'Спостерігаю', level: 'default' },
    { emoji: '🛡️', label: 'Захищаю', level: 'protect' },
    { emoji: '☕', label: 'Перерва', level: 'break' },
    { emoji: '🎯', label: 'Зосереджений', level: 'focused' }
];

let _currentMood = { emoji: '👀', label: 'Спостерігаю', level: 'default' };
let _moodHistory = []; // last 20 mood changes
let _channelHealth = {}; // { channelId: { score: 0-100, lastIncident: timestamp } }
const _guardianMemory = {}; // { channelId: { events: [], context: '' } }

// v38.4.0: Periodic cleanup of all in-memory caches to prevent memory leaks
setInterval(() => {
    const now = Date.now();
    // _channelSettingsCache — remove expired entries
    for (const k in _channelSettingsCache) {
        if (now - (_channelSettingsCache[k]?.ts || 0) > CACHE_TTL_MS) delete _channelSettingsCache[k];
    }
    // _telegramAlertCooldowns — remove expired
    for (const k in _telegramAlertCooldowns) {
        if (now - _telegramAlertCooldowns[k] > TELEGRAM_COOLDOWN_MS * 2) delete _telegramAlertCooldowns[k];
    }
    // _guardianMemory — cap events per channel
    for (const k in _guardianMemory) {
        if (_guardianMemory[k]?.events?.length > 100) {
            _guardianMemory[k].events = _guardianMemory[k].events.slice(-100);
        }
    }
    // _channelHealth — remove stale channels (>7d)
    for (const k in _channelHealth) {
        if (_channelHealth[k]?.lastIncident && now - _channelHealth[k].lastIncident > 7 * 24 * 60 * 60 * 1000) delete _channelHealth[k];
    }
    // _moodHistory — cap at 20
    if (_moodHistory.length > 20) _moodHistory = _moodHistory.slice(-20);
}, 5 * 60 * 1000).unref(); // every 5 min, doesn't prevent shutdown

// Director user ID cache
let _directorUserId = null;

async function getGuardianUserId() {
    if (_guardianUserId) return _guardianUserId;
    try {
        const result = await pool.query(
            "SELECT id FROM users WHERE username = $1", [GUARDIAN_USERNAME]
        );
        _guardianUserId = result.rows[0]?.id;
        if (!_guardianUserId) {
            // Create guardian user if missing
            const ins = await pool.query(
                "INSERT INTO users (username, password_hash, name, role) VALUES ($1, '$2b$10$placeholder', 'Guardian 🛡️', 'bot') ON CONFLICT (username) DO UPDATE SET name = 'Guardian 🛡️' RETURNING id",
                [GUARDIAN_USERNAME]
            );
            _guardianUserId = ins.rows[0].id;
        }
    } catch (e) {
        log.error('Failed to get guardian user ID', e);
        _guardianUserId = null;
    }
    return _guardianUserId;
}

// ==========================================
// 2. MANUAL MUTE CACHE
// ==========================================

// Track muted users: { `${channelId}:${userId}`: mutedUntilTimestamp }
const _activeMutes = {};

/**
 * Clear mute from in-memory cache (called on appeal/manual unmute).
 */
function clearMuteCache(channelId, userId) {
    const key = `${channelId}:${userId}`;
    delete _activeMutes[key];
}

/**
 * Get channel settings (guardian_enabled, contour2_enabled) with TTL cache.
 */
async function getChannelSettings(channelId) {
    const cached = _channelSettingsCache[channelId];
    if (cached && (Date.now() - cached.ts) < CACHE_TTL_MS) {
        return cached;
    }
    try {
        const result = await pool.query(
            'SELECT guardian_enabled, contour2_enabled FROM chat_channels WHERE id = $1',
            [channelId]
        );
        const row = result.rows[0] || {};
        const settings = {
            guardian_enabled: row.guardian_enabled !== false, // default true
            contour2_enabled: row.contour2_enabled !== false, // default true
            ts: Date.now()
        };
        _channelSettingsCache[channelId] = settings;
        return settings;
    } catch (err) {
        // Column might not exist yet — default to enabled
        return { guardian_enabled: true, contour2_enabled: true, ts: Date.now() };
    }
}

/**
 * Invalidate channel settings cache entry.
 */
function invalidateChannelSettingsCache(channelId) {
    delete _channelSettingsCache[channelId];
}

// ==========================================
// 3. DAILY REPORTS
// ==========================================

/**
 * Collect important messages from a channel for a date range.
 */
async function collectImportantMessages(channelId, dateStr) {
    try {
        const result = await pool.query(`
            SELECT cm.id, cm.content, cm.created_at, u.username, u.name AS display_name
            FROM chat_messages cm
            JOIN users u ON u.id = cm.user_id
            WHERE cm.channel_id = $1
              AND cm.created_at::date = $2::date
              AND cm.deleted_at IS NULL
              AND cm.is_bot = false
              AND LENGTH(cm.content) > 20
              AND ${visibleCardSql('cm', 'NULL')}
            ORDER BY cm.created_at
        `, [channelId, dateStr]);

        return result.rows;
    } catch (err) {
        log.error('Failed to collect messages', err);
        return [];
    }
}

/**
 * Generate daily report for a channel using AI.
 */
async function generateDailyReport(channelId, dateStr) {
    const messages = await collectImportantMessages(channelId, dateStr);
    if (messages.length === 0) return null;

    // Get channel info
    const chResult = await pool.query('SELECT name, slug FROM chat_channels WHERE id = $1', [channelId]);
    const channel = chResult.rows[0];

    // Get guardian actions for this day
    const actionsResult = await pool.query(`
        SELECT action_type, COUNT(*) cnt
        FROM guardian_actions
        WHERE channel_id = $1 AND created_at::date = $2::date
        GROUP BY action_type
    `, [channelId, dateStr]);
    const actionCounts = {};
    actionsResult.rows.forEach(r => { actionCounts[r.action_type] = parseInt(r.cnt); });

    if (!AI_ENABLED) {
        // Simple report without AI
        const summary = `📊 Звіт за ${dateStr} | #${channel?.slug || channelId}\n` +
            `Повідомлень: ${messages.length}\n` +
            `Блокувань: ${actionCounts.mute || 0}\n` +
            `Замасковано: ${actionCounts.mask || 0}`;

        await saveReport(channelId, dateStr, summary, [], actionCounts.mute || 0, actionCounts.mask || 0);
        return summary;
    }

    // AI-powered report
    try {
        const chatLog = messages.map(m =>
            `[${new Date(m.created_at).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })}] ${m.username}: ${m.content}`
        ).join('\n');

        // Count unique participants
        const uniqueUsers = [...new Set(messages.map(m => m.username))];
        const totalUsers = uniqueUsers.length;
        const userMsgCounts = {};
        messages.forEach(m => { userMsgCounts[m.username] = (userMsgCounts[m.username] || 0) + 1; });
        const sortedUsers = Object.entries(userMsgCounts).sort((a, b) => b[1] - a[1]);
        const mostActive = sortedUsers[0] ? `@${sortedUsers[0][0]} (${sortedUsers[0][1]} msg)` : 'н/д';
        const leastActive = sortedUsers.length > 1 ? `@${sortedUsers[sortedUsers.length - 1][0]} (${sortedUsers[sortedUsers.length - 1][1]} msg)` : 'н/д';

        const summary = await callLLM(
            `Ти — Guardian, AI-модератор корпоративного чату ${companyTexts().brandWithKind}.
Створи щоденний звіт з чату для директора. Формат:

📊 <b>Звіт по командному чату — ${dateStr}</b>

<b>👥 Активність:</b>
• Всього повідомлень: ${messages.length}
• Активних учасників: ${totalUsers}
• Найактивніший: ${mostActive}
• Найтихіший: ${leastActive}

<b>💬 Теми розмов (по учасниках):</b>
- @username1 — обговорював [тема], запитував про [тема]
- @username2 — повідомив про [тема], домовився з @username3 про [тема]
(перелічи КОЖНОГО активного учасника та коротко що він обговорював/робив)

<b>📌 Головне:</b>
- Ключові теми та рішення (2-3 пункти)

<b>⚠️ Важливе:</b>
- Рішення, домовленості, дедлайни, задачі (якщо є)

<b>🛡️ Модерація:</b>
• Заблоковано: ${actionCounts.mute || 0} повідомлень
• Замасковано: ${actionCounts.mask || 0}

<b>⚠️ Незвичайне:</b>
- Вкажи незвичайну активність: спам, великі паузи, раптові теми (якщо були)

Пиши українською, лаконічно. Ігноруй дрібні привітання. Фокусуйся на робочих темах та хто чим займався.`,
            `Повідомлення за ${dateStr}:\n\n${chatLog}`, 800
        ) || 'Не вдалось згенерувати звіт';

        // Extract important messages (mentioned decisions/deadlines)
        const important = messages.filter(m =>
            /терміново|дедлайн|завтра до|домовились|вирішили|треба зробити|план|бронюван/i.test(m.content)
        ).map(m => ({
            id: m.id,
            username: m.username,
            content: m.content.substring(0, 200),
            time: m.created_at
        }));

        await saveReport(channelId, dateStr, summary, important, actionCounts.mute || 0, actionCounts.mask || 0);

        log.info(`Daily report generated for ch:${channelId} date:${dateStr}, ${messages.length} messages analyzed`);
        return summary;
    } catch (err) {
        log.error('Failed to generate AI report', err);
        return null;
    }
}

async function saveReport(channelId, dateStr, summary, importantMessages, conflicts, masked) {
    try {
        await pool.query(`
            INSERT INTO guardian_reports (report_date, channel_id, summary, important_messages, conflicts_detected, sensitive_masked)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (report_date, channel_id) DO UPDATE SET
                summary = EXCLUDED.summary,
                important_messages = EXCLUDED.important_messages,
                conflicts_detected = EXCLUDED.conflicts_detected,
                sensitive_masked = EXCLUDED.sensitive_masked
        `, [dateStr, channelId, summary, JSON.stringify(importantMessages), conflicts, masked]);
    } catch (err) {
        log.error('Failed to save report', err);
    }
}

/**
 * Generate and post daily reports for all channels with the guardian.
 * Called by scheduler at end of day.
 */
async function runDailyReports() {
    const dateStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    log.info(`Running daily reports for ${dateStr}`);

    try {
        // Find channels where guardian is a member
        const guardianId = await getGuardianUserId();
        if (!guardianId) return;

        const channels = await pool.query(`
            SELECT c.id, c.name, c.slug
            FROM chat_channels c
            JOIN chat_channel_members m ON m.channel_id = c.id AND m.user_id = $1
            WHERE c.is_dm = false OR c.is_dm IS NULL
        `, [guardianId]);

        const allReports = [];
        for (const ch of channels.rows) {
            const report = await generateDailyReport(ch.id, dateStr);
            if (report) {
                await sendGuardianMessage(ch.id, report);
                allReports.push({ channel: ch.name || ch.slug, report });
            }
        }

        // Send consolidated digest to director as DM
        if (allReports.length > 0) {
            await sendDirectorDigest(allReports, dateStr);
        }

        log.info(`Daily reports completed for ${channels.rows.length} channels`);
    } catch (err) {
        log.error('Daily reports failed', err);
    }
}

/**
 * Send consolidated daily digest to director as DM.
 * Combines all channel reports + the totals of the day's moderation actions.
 */
async function sendDirectorDigest(allReports, dateStr) {
    try {
        // Count total actions today
        const actionsResult = await pool.query(`
            SELECT action_type, COUNT(*) cnt FROM guardian_actions
            WHERE created_at::date = $1::date
            GROUP BY action_type
        `, [dateStr]);
        const totalActions = {};
        actionsResult.rows.forEach(r => { totalActions[r.action_type] = parseInt(r.cnt); });

        let digestHtml = `🛡️ <b>Вечірній дайджест Guardian</b>\n📅 ${dateStr}\n\n`;

        for (const r of allReports) {
            digestHtml += `━━━ <b>#${r.channel}</b> ━━━\n${r.report}\n\n`;
        }

        digestHtml += `━━━ <b>Загальна статистика</b> ━━━\n`;
        digestHtml += `🛡️ Блокувань: ${totalActions.mute || 0}\n`;
        digestHtml += `🔒 Замасковано: ${totalActions.mask || 0}\n`;
        digestHtml += `🗑️ Видалено: ${totalActions.delete || 0}\n`;

        await alertDirector(digestHtml);
        log.info(`Director digest sent for ${dateStr}, ${allReports.length} channels`);
    } catch (err) {
        log.error('Failed to send director digest', err);
    }
}

// ==========================================
// GUARDIAN MESSAGE SENDING
// ==========================================

/**
 * Send a message as the Guardian bot.
 */
async function sendGuardianMessage(channelId, content) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const guardianId = await getGuardianUserId();
        if (!guardianId) {
            await client.query('ROLLBACK');
            return null;
        }
        const seq = await nextChatSeq(client, channelId);

        const result = await client.query(`
            INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, content_type, metadata)
            VALUES ($1, $2, $3, $4, true, 'bot', '{"source":"guardian"}')
            RETURNING *
        `, [channelId, guardianId, seq, content]);
        await client.query('COMMIT');

        const msg = result.rows[0];
        const full = await client.query(`
            SELECT cm.*, u.username, u.name AS display_name
            FROM chat_messages cm JOIN users u ON u.id = cm.user_id
            WHERE cm.id = $1
        `, [msg.id]);

        const mapped = {
            id: full.rows[0].id,
            channelId: full.rows[0].channel_id,
            userId: full.rows[0].user_id,
            seq: full.rows[0].seq,
            content: full.rows[0].content,
            isBot: true,
            contentType: 'bot',
            createdAt: full.rows[0].created_at,
            automatic: true,
            username: GUARDIAN_USERNAME,
            displayName: 'Guardian 🛡️'
        };

        broadcastToChannel(channelId, 'chat:message', { channelId, message: mapped });
        return mapped;
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('Failed to send guardian message', err);
        return null;
    } finally {
        client.release();
    }
}

// ==========================================
// MAIN ENTRY: Process each message
// ==========================================

// ==========================================
// ACTION LOGGING
// ==========================================

async function logAction(actionType, channelId, targetUserId, messageId, details) {
    try {
        await pool.query(
            'INSERT INTO guardian_actions (action_type, channel_id, target_user_id, message_id, details) VALUES ($1, $2, $3, $4, $5)',
            [actionType, channelId, targetUserId, messageId, JSON.stringify(details)]
        );
    } catch (err) {
        log.error('Failed to log guardian action', err);
    }
}

// ==========================================
// ENSURE GUARDIAN MEMBERSHIPS
// ==========================================

async function ensureGuardianMemberships() {
    try {
        const guardianId = await getGuardianUserId();
        if (!guardianId) return;

        await pool.query(`
            INSERT INTO chat_channel_members (channel_id, user_id)
            SELECT c.id, $1 FROM chat_channels c WHERE c.is_default = true
            ON CONFLICT (channel_id, user_id) DO NOTHING
        `, [guardianId]);

        log.info(`Guardian memberships ensured (id: ${guardianId})`);
    } catch (err) {
        log.error('Failed to ensure guardian memberships', err);
    }
}

// ==========================================
// MOOD SYSTEM
// ==========================================

function setMood(level, channelId) {
    const mood = MOODS.find(m => m.level === level) || MOODS.find(m => m.level === 'default');
    const prev = _currentMood;
    _currentMood = mood;
    _moodHistory.push({ ...mood, ts: Date.now(), channelId });
    if (_moodHistory.length > 20) _moodHistory = _moodHistory.slice(-20);

    // Broadcast mood change to all clients
    broadcast('guardian:mood', {
        emoji: mood.emoji,
        label: mood.label,
        level: mood.level,
        prevEmoji: prev.emoji
    });

    // Auto-reset to calm/watching after 30s if angry/alert
    if (level === 'angry' || level === 'alert' || level === 'protect') {
        setTimeout(() => {
            if (_currentMood.level === level) {
                setMood('salute', channelId);
            }
        }, 30000);
    }
}

function getMood() {
    return _currentMood;
}

// Periodic mood changes based on channel activity
function startMoodCycle() {
    setInterval(() => {
        // If no incidents for 5 min → calm/idle
        const now = Date.now();
        const lastEvent = _moodHistory.length > 0 ? _moodHistory[_moodHistory.length - 1].ts : 0;
        const elapsed = now - lastEvent;

        if (_currentMood.level === 'angry' || _currentMood.level === 'protect') return; // Don't override active states

        if (elapsed > 10 * 60 * 1000) {
            // 10+ min idle
            const idleMoods = ['idle', 'break', 'calm'];
            setMood(idleMoods[Math.floor(Math.random() * idleMoods.length)]);
        } else if (elapsed > 3 * 60 * 1000) {
            // 3-10 min → watching
            const watchMoods = ['default', 'focused', 'calm'];
            setMood(watchMoods[Math.floor(Math.random() * watchMoods.length)]);
        }
    }, 60000); // Check every minute
}

// ==========================================
// DIRECTOR ALERTS (DM)
// ==========================================

async function getDirectorUserId() {
    if (_directorUserId) return _directorUserId;
    try {
        // Director = first admin user (by id)
        const recipient = guardianRecipientQuery();
        const result = await pool.query(recipient.text, recipient.params);
        if (result.rows.length > 0) {
            _directorUserId = result.rows[0].id;
        }
        return _directorUserId;
    } catch (err) {
        log.error('Failed to find director', err);
        return null;
    }
}

/**
 * Send DM to director with inline action buttons (metadata).
 * Frontend renders buttons based on message metadata.actions array.
 */
async function alertDirectorWithActions(content, actions) {
    try {
        const directorId = await getDirectorUserId();
        if (!directorId) return;

        const guardianId = await getGuardianUserId();
        if (!guardianId) return;

        const { channelId } = await provisionGuardianDirectorDm({ pool, guardianId, directorId });

        // Send message with action metadata
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const seq = await nextChatSeq(client, channelId);

            const actionMetadata = buildGuardianActionMetadata(actions);
            const metadata = JSON.stringify({ source: 'guardian', actions: actionMetadata });
            const result = await client.query(`
                INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, content_type, metadata)
                VALUES ($1, $2, $3, $4, true, 'bot', $5)
                RETURNING *
            `, [channelId, guardianId, seq, content, metadata]);
            await client.query('COMMIT');

            const msg = result.rows[0];
            broadcastToChannel(channelId, 'chat:message', {
                channelId,
                message: {
                    id: msg.id,
                    channelId: msg.channel_id,
                    userId: msg.user_id,
                    seq: msg.seq,
                    content: msg.content,
                    isBot: true,
                    contentType: 'bot',
                    metadata: { source: 'guardian', actions: actionMetadata },
                    createdAt: msg.created_at,
                    username: GUARDIAN_USERNAME,
                    displayName: 'Guardian 🛡️'
                }
            });
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }

        log.info(`Alert with actions sent to director: ${content.substring(0, 50)}...`);
    } catch (err) {
        log.error('Failed to alert director with actions', err);
    }
}

async function alertDirector(content) {
    try {
        const directorId = await getDirectorUserId();
        if (!directorId) return;

        const guardianId = await getGuardianUserId();
        if (!guardianId) return;

        const { channelId } = await provisionGuardianDirectorDm({ pool, guardianId, directorId });

        // Send DM message
        await sendGuardianMessage(channelId, content);

        log.info(`Alert sent to director: ${content.substring(0, 50)}...`);
    } catch (err) {
        log.error('Failed to alert director', err);
    }
}

// ==========================================
// GUARDIAN EVENT BROADCASTING (Security Log)
// ==========================================

function broadcastGuardianEvent(event) {
    const payload = {
        ...event,
        timestamp: new Date().toISOString(),
        mood: _currentMood
    };

    // Store in memory for channel context
    if (event.channelId) {
        if (!_guardianMemory[event.channelId]) {
            _guardianMemory[event.channelId] = { events: [], context: '' };
        }
        _guardianMemory[event.channelId].events.push(payload);
        // Keep last 50 events per channel
        if (_guardianMemory[event.channelId].events.length > 50) {
            _guardianMemory[event.channelId].events = _guardianMemory[event.channelId].events.slice(-50);
        }
    }

    // Broadcast to all connected admins via WebSocket
    broadcast('guardian:event', payload);
}

async function getChannelSlug(channelId) {
    try {
        const r = await pool.query('SELECT slug FROM chat_channels WHERE id = $1', [channelId]);
        return r.rows[0]?.slug || String(channelId);
    } catch { return String(channelId); }
}

function getGuardianState() {
    return {
        mood: _currentMood,
        moodHistory: _moodHistory.slice(-10),
        channelHealth: _channelHealth,
        memory: Object.fromEntries(
            Object.entries(_guardianMemory).map(([k, v]) => [k, { eventCount: v.events.length, lastEvent: v.events[v.events.length - 1] }])
        )
    };
}

// Start mood cycle on load
startMoodCycle();

// ==========================================
// GUARDIAN CHAT COMMANDS (/g or /guardian)
// ==========================================

/**
 * Log a guardian command execution to the database.
 */
async function logGuardianCommand(channelId, userId, username, command, args) {
    try {
        await pool.query(
            `INSERT INTO guardian_commands_log (channel_id, user_id, username, command, args)
             VALUES ($1, $2, $3, $4, $5)`,
            [channelId, userId, username, command, JSON.stringify(args)]
        );
    } catch (err) {
        log.error('Failed to log guardian command', err);
    }
}

/**
 * Handle /g or /guardian chat commands.
 * Returns { handled: true, response: "..." } if the command was recognized,
 * or { handled: false } if not a guardian command.
 */
async function handleGuardianCommand(channelId, userId, username, commandText, isAdmin) {
    // Parse command: strip /g or /guardian prefix
    const trimmed = commandText.trim();
    let body = '';
    if (trimmed.startsWith('/guardian ')) {
        body = trimmed.slice('/guardian '.length).trim();
    } else if (trimmed === '/guardian') {
        body = 'help';
    } else if (trimmed.startsWith('/g ')) {
        body = trimmed.slice('/g '.length).trim();
    } else if (trimmed === '/g') {
        body = 'help';
    } else {
        return { handled: false };
    }

    const parts = body.split(/\s+/);
    const cmd = (parts[0] || 'help').toLowerCase();
    const args = parts.slice(1);

    // Log every command
    await logGuardianCommand(channelId, userId, username, cmd, args);

    try {
        switch (cmd) {
            case 'help':
                return { handled: true, response: cmdHelp(isAdmin) };
            case 'status':
                return { handled: true, response: await cmdStatus(channelId) };
            case 'stats':
                return { handled: true, response: await cmdStats(channelId, args[0]) };
            case 'mood':
                return { handled: true, response: await cmdMood(channelId) };
            case 'health':
                return { handled: true, response: await cmdHealth(channelId) };
            case 'top':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: await cmdTop(channelId, args[0]) };
            case 'history':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: await cmdHistory(args[0]) };
            case 'mute':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: await cmdMute(channelId, args[0], args[1]) };
            case 'unmute':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: await cmdUnmute(channelId, args[0]) };
            case 'trust':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: await cmdTrust(args) };
            case 'report':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: await cmdReport(channelId) };
            case 'config':
                if (!isAdmin) return { handled: true, response: '🔒 Ця команда доступна тільки адміністраторам.' };
                return { handled: true, response: cmdConfig() };
            default:
                return { handled: true, response: `❓ Невідома команда: "${cmd}". Введіть /g help для списку команд.` };
        }
    } catch (err) {
        log.error(`Guardian command error [${cmd}]`, err);
        return { handled: true, response: `⚠️ Помилка виконання команди "${cmd}": ${err.message}` };
    }
}

// --- Command implementations ---

function cmdHelp(isAdmin) {
    let text = `🛡️ **Guardian — Команди**\n\n`;
    text += `📋 Доступні всім:\n`;
    text += `  /g help — Показати цю довідку\n`;
    text += `  /g status — Стан Guardian: настрій, мьюти, дії\n`;
    text += `  /g stats [today|week|month] — Статистика за період\n`;
    text += `  /g mood — Настрій команди в каналі\n`;
    text += `  /g health — Здоров'я каналу з розбивкою\n`;
    if (isAdmin) {
        text += `\n🔐 Тільки для адмінів:\n`;
        text += `  /g top [offenders|helpers] — Топ-5 порушників або помічників\n`;
        text += `  /g history @username — Історія модерації користувача\n`;
        text += `  /g mute @username [хвилини] — Замʼютити (за замовч. 5 хв)\n`;
        text += `  /g unmute @username — Зняти мʼют\n`;
        text += `  /g trust @username [+|-] [причина] — Змінити рівень довіри\n`;
        text += `  /g report — Згенерувати звіт за сьогодні\n`;
        text += `  /g config — Поточна конфігурація Guardian\n`;
    }
    return text;
}

async function cmdStatus(channelId) {
    const state = getGuardianState();
    const mood = getMood();

    // Count active mutes
    const now = Date.now();
    let activeMutes = 0;
    for (const key of Object.keys(_activeMutes)) {
        if (_activeMutes[key] > now) activeMutes++;
    }

    // Today's actions count
    let todayActions = 0;
    try {
        const r = await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM guardian_actions
             WHERE created_at >= CURRENT_DATE`
        );
        todayActions = r.rows[0]?.cnt || 0;
    } catch { /* ignore */ }

    // Channel health
    const health = _channelHealth[channelId];
    const healthStr = health
        ? `${health.score}/100 (останній інцидент: ${health.lastIncident ? new Date(health.lastIncident).toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv' }) : 'немає'})`
        : 'немає даних';

    return `🛡️ **Guardian Status**\n\n` +
        `${mood.emoji} Настрій: ${mood.label} (${mood.level})\n` +
        `🔇 Активних мʼютів: ${activeMutes}\n` +
        `📊 Дій сьогодні: ${todayActions}\n` +
        `💚 Здоровʼя каналу: ${healthStr}`;
}

async function cmdStats(channelId, period) {
    const validPeriods = { today: 'CURRENT_DATE', week: "CURRENT_DATE - INTERVAL '7 days'", month: "CURRENT_DATE - INTERVAL '30 days'" };
    const periodKey = (period && validPeriods[period]) ? period : 'today';
    const since = validPeriods[periodKey];

    try {
        const r = await pool.query(
            `SELECT action_type, COUNT(*)::int AS cnt
             FROM guardian_actions
             WHERE created_at >= ${since}
               AND ($1::int IS NULL OR channel_id = $1)
             GROUP BY action_type
             ORDER BY cnt DESC`,
            [channelId || null]
        );

        const stats = {};
        let total = 0;
        for (const row of r.rows) {
            stats[row.action_type] = row.cnt;
            total += row.cnt;
        }

        const periodLabels = { today: 'сьогодні', week: 'за тиждень', month: 'за місяць' };
        let text = `📊 **Статистика Guardian (${periodLabels[periodKey]})**\n\n`;
        text += `Всього дій: ${total}\n`;
        text += `🔍 Просканованих: ${stats['scan'] || 0}\n`;
        text += `🚫 Заблокованих: ${stats['block'] || 0}\n`;
        text += `🔇 Замʼючених: ${stats['mute'] || 0}\n`;
        text += `🎭 Замаскованих: ${stats['mask'] || 0}\n`;
        if (stats['warn']) text += `⚠️ Попереджень: ${stats['warn']}\n`;
        if (stats['escalate']) text += `🚨 Ескалацій: ${stats['escalate']}\n`;
        return text;
    } catch (err) {
        return `⚠️ Не вдалося отримати статистику: ${err.message}`;
    }
}

async function cmdMood(channelId) {
    try {
        const r = await pool.query(
            `SELECT AVG(sentiment)::numeric(3,2) AS avg_sentiment,
                    COUNT(*)::int AS total,
                    mode() WITHIN GROUP (ORDER BY emoji) AS top_emoji
             FROM guardian_mood_tracking
             WHERE channel_id = $1
               AND created_at >= CURRENT_DATE - INTERVAL '24 hours'`,
            [channelId]
        );

        const row = r.rows[0];
        const avgSentiment = row?.avg_sentiment ? parseFloat(row.avg_sentiment) : null;
        const topEmoji = row?.top_emoji || '—';
        const total = row?.total || 0;

        // Mood trend
        let trend = '➡️ Стабільний';
        if (avgSentiment !== null) {
            if (avgSentiment > 0.5) trend = '📈 Позитивний';
            else if (avgSentiment > 0.2) trend = '🙂 Добрий';
            else if (avgSentiment < -0.3) trend = '📉 Негативний';
            else if (avgSentiment < -0.1) trend = '😐 Нейтральний';
        }

        // Top emojis
        let topEmojis = topEmoji;
        try {
            const re = await pool.query(
                `SELECT emoji, COUNT(*)::int AS cnt
                 FROM guardian_mood_tracking
                 WHERE channel_id = $1 AND created_at >= CURRENT_DATE - INTERVAL '24 hours'
                   AND emoji IS NOT NULL
                 GROUP BY emoji ORDER BY cnt DESC LIMIT 5`,
                [channelId]
            );
            if (re.rows.length > 0) {
                topEmojis = re.rows.map(r => `${r.emoji} (${r.cnt})`).join(', ');
            }
        } catch { /* ignore */ }

        return `😊 **Настрій каналу**\n\n` +
            `📊 Середній сентимент: ${avgSentiment !== null ? avgSentiment.toFixed(2) : 'немає даних'}\n` +
            `${trend}\n` +
            `💬 Повідомлень проаналізовано: ${total}\n` +
            `🏆 Топ емоджі: ${topEmojis}`;
    } catch (err) {
        return `⚠️ Не вдалося отримати настрій: ${err.message}`;
    }
}

async function cmdHealth(channelId) {
    try {
        const r = await pool.query(
            `SELECT
                score,
                COALESCE((factors->>'masksToday')::int, 0) AS masks_today,
                COALESCE((factors->>'spamToday')::int, 0) AS spam_today,
                COALESCE((factors->>'conflictsToday')::int, 0) AS conflicts_today,
                COALESCE((factors->>'cleanMessages')::int, 0) AS clean_messages,
                calculated_at AS updated_at
             FROM guardian_channel_health
             WHERE channel_id = $1
             ORDER BY calculated_at DESC LIMIT 1`,
            [channelId]
        );

        if (!r.rows.length) {
            // Fallback to in-memory health
            const health = _channelHealth[channelId];
            if (health) {
                return `💚 **Здоровʼя каналу**: ${health.score}/100\n(дані з памʼяті)`;
            }
            return `💚 **Здоровʼя каналу**: немає даних для цього каналу.`;
        }

        const h = r.rows[0];
        const scoreEmoji = h.score >= 80 ? '💚' : h.score >= 50 ? '💛' : '❤️';

        return `${scoreEmoji} **Здоровʼя каналу: ${h.score}/100**\n\n` +
            `🧪 Маски: ${h.masks_today ?? '—'}\n` +
            `📨 Спам: ${h.spam_today ?? '—'}\n` +
            `⚔️ Конфлікти: ${h.conflicts_today ?? '—'}\n` +
            `💬 Чисті повідомлення: ${h.clean_messages ?? '—'}\n` +
            `🕐 Оновлено: ${h.updated_at ? new Date(h.updated_at).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' }) : '—'}`;
    } catch (err) {
        return `⚠️ Не вдалося отримати здоровʼя каналу: ${err.message}`;
    }
}

async function cmdTop(channelId, type) {
    const category = (type || 'offenders').toLowerCase();

    if (category === 'helpers') {
        try {
            const r = await pool.query(
                `SELECT u.username, AVG(gmt.score)::numeric(3,2) AS avg_sent, COUNT(*)::int AS cnt
                 FROM guardian_mood_tracking gmt
                 JOIN users u ON u.id = gmt.user_id
                 WHERE gmt.analyzed_at >= CURRENT_DATE - INTERVAL '7 days'
                   AND gmt.score > 0
                 GROUP BY u.username
                 ORDER BY avg_sent DESC, cnt DESC
                 LIMIT 5`
            );
            if (!r.rows.length) return `🌟 Немає даних про помічників за цей тиждень.`;

            let text = `🌟 **Топ-5 помічників (тиждень)**\n\n`;
            r.rows.forEach((row, i) => {
                text += `${i + 1}. @${row.username} — сентимент: ${row.avg_sent}, повідомлень: ${row.cnt}\n`;
            });
            return text;
        } catch (err) {
            return `⚠️ Не вдалося отримати топ помічників: ${err.message}`;
        }
    }

    // Default: offenders
    try {
        const r = await pool.query(
            `SELECT ga.target_user_id, u.username, COUNT(*)::int AS cnt
             FROM guardian_actions ga
             LEFT JOIN users u ON u.id = ga.target_user_id
             WHERE ga.action_type IN ('mute', 'block', 'warn')
               AND ga.created_at >= CURRENT_DATE - INTERVAL '7 days'
             GROUP BY ga.target_user_id, u.username
             ORDER BY cnt DESC
             LIMIT 5`
        );
        if (!r.rows.length) return `😇 Немає порушників за цей тиждень!`;

        let text = `🚨 **Топ-5 порушників (тиждень)**\n\n`;
        r.rows.forEach((row, i) => {
            text += `${i + 1}. @${row.username || 'ID:' + row.target_user_id} — порушень: ${row.cnt}\n`;
        });
        return text;
    } catch (err) {
        return `⚠️ Не вдалося отримати топ порушників: ${err.message}`;
    }
}

async function cmdHistory(usernameArg) {
    if (!usernameArg) return `⚠️ Вкажіть імʼя користувача: /g history @username`;
    const uname = usernameArg.replace(/^@/, '');

    try {
        // Find user
        const ur = await pool.query('SELECT id FROM users WHERE username = $1', [uname]);
        if (!ur.rows.length) return `⚠️ Користувача @${uname} не знайдено.`;
        const targetId = ur.rows[0].id;

        // Actions history
        const ar = await pool.query(
            `SELECT action_type, COUNT(*)::int AS cnt
             FROM guardian_actions
             WHERE target_user_id = $1
             GROUP BY action_type
             ORDER BY cnt DESC`,
            [targetId]
        );

        // Trust score
        let trustScore = null;
        try {
            const tr = await pool.query(
                `SELECT gts.trust_score AS score, th.reason, gts.updated_at
                 FROM guardian_trust_scores gts
                 LEFT JOIN LATERAL (
                    SELECT reason
                    FROM guardian_trust_history
                    WHERE user_id = gts.user_id
                    ORDER BY created_at DESC
                    LIMIT 1
                 ) th ON true
                 WHERE gts.user_id = $1`,
                [targetId]
            );
            if (tr.rows.length) trustScore = tr.rows[0];
        } catch { /* table may not exist */ }

        let text = `📋 **Історія модерації: @${uname}**\n\n`;

        if (ar.rows.length) {
            text += `📊 Дії:\n`;
            for (const row of ar.rows) {
                const icons = { mute: '🔇', block: '🚫', warn: '⚠️', mask: '🎭', escalate: '🚨' };
                text += `  ${icons[row.action_type] || '•'} ${row.action_type}: ${row.cnt}\n`;
            }
        } else {
            text += `✅ Порушень не зафіксовано.\n`;
        }

        if (trustScore) {
            text += `\n🤝 Рівень довіри: ${trustScore.score}\n`;
            if (trustScore.reason) text += `   Причина: ${trustScore.reason}\n`;
            text += `   Оновлено: ${new Date(trustScore.updated_at).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' })}`;
        }

        return text;
    } catch (err) {
        return `⚠️ Не вдалося отримати історію: ${err.message}`;
    }
}

async function cmdMute(channelId, usernameArg, minutesArg) {
    if (!usernameArg) return `⚠️ Вкажіть імʼя: /g mute @username [хвилини]`;
    const uname = usernameArg.replace(/^@/, '');
    const minutes = parseInt(minutesArg) || 5;

    try {
        const ur = await pool.query('SELECT id FROM users WHERE username = $1', [uname]);
        if (!ur.rows.length) return `⚠️ Користувача @${uname} не знайдено.`;
        const targetId = ur.rows[0].id;

        // Custom duration mute
        const mutedUntil = new Date(Date.now() + minutes * 60 * 1000);
        const key = `${channelId}:${targetId}`;
        _activeMutes[key] = mutedUntil.getTime();

        await pool.query(
            'INSERT INTO chat_mutes (channel_id, user_id, reason, muted_until) VALUES ($1, $2, $3, $4)',
            [channelId, targetId, `Ручний мʼют через /g mute (${minutes} хв)`, mutedUntil]
        );

        await logAction('mute', channelId, targetId, null, { reason: `Manual mute via /g command`, minutes, username: uname });

        broadcastToChannel(channelId, 'chat:user-muted', {
            channelId,
            userId: targetId,
            username: uname,
            mutedUntil: mutedUntil.toISOString(),
            reason: `Ручний мʼют (${minutes} хв)`
        });

        return `🔇 @${uname} замʼючено на ${minutes} хв (до ${mutedUntil.toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' })}).`;
    } catch (err) {
        return `⚠️ Не вдалося замʼютити: ${err.message}`;
    }
}

async function cmdUnmute(channelId, usernameArg) {
    if (!usernameArg) return `⚠️ Вкажіть імʼя: /g unmute @username`;
    const uname = usernameArg.replace(/^@/, '');

    try {
        const ur = await pool.query('SELECT id FROM users WHERE username = $1', [uname]);
        if (!ur.rows.length) return `⚠️ Користувача @${uname} не знайдено.`;
        const targetId = ur.rows[0].id;

        clearMuteCache(channelId, targetId);

        await pool.query(
            'UPDATE chat_mutes SET muted_until = NOW() WHERE channel_id = $1 AND user_id = $2 AND muted_until > NOW()',
            [channelId, targetId]
        );

        broadcastToChannel(channelId, 'chat:user-unmuted', {
            channelId,
            userId: targetId,
            username: uname
        });

        return `🔊 @${uname} розмʼючено.`;
    } catch (err) {
        return `⚠️ Не вдалося розмʼютити: ${err.message}`;
    }
}

async function cmdTrust(args) {
    // /g trust @username [+|-] [reason...]
    if (!args.length) return `⚠️ Формат: /g trust @username [+|-] [причина]`;
    const uname = args[0].replace(/^@/, '');
    const direction = args[1]; // '+' or '-'
    const reason = args.slice(2).join(' ') || null;

    if (direction !== '+' && direction !== '-') {
        return `⚠️ Вкажіть напрямок: + (підвищити) або - (знизити). Приклад: /g trust @${uname} + Допомагає новачкам`;
    }

    const delta = direction === '+' ? 10 : -10;

    try {
        const ur = await pool.query('SELECT id FROM users WHERE username = $1', [uname]);
        if (!ur.rows.length) return `⚠️ Користувача @${uname} не знайдено.`;
        const targetId = ur.rows[0].id;

        const r = await pool.query(
            `INSERT INTO guardian_trust_scores (user_id, trust_score, level, updated_at)
             VALUES ($1, GREATEST(0, LEAST(100, 50 + $2)), $3, NOW())
             ON CONFLICT (user_id)
             DO UPDATE SET trust_score = GREATEST(0, LEAST(100, guardian_trust_scores.trust_score + $2)),
                           updated_at = NOW()
             RETURNING trust_score AS score`,
            [targetId, delta, getTrustLevel(50 + delta)]
        );

        const newScore = parseInt(r.rows[0].score);
        await pool.query(
            'UPDATE guardian_trust_scores SET level = $1 WHERE user_id = $2',
            [getTrustLevel(newScore), targetId]
        );
        await pool.query(
            'INSERT INTO guardian_trust_history (user_id, delta, reason) VALUES ($1, $2, $3)',
            [targetId, delta, reason || (direction === '+' ? 'manual_increase' : 'manual_decrease')]
        );
        const emoji = direction === '+' ? '📈' : '📉';
        return `${emoji} Довіра @${uname}: ${newScore} (${direction === '+' ? '+' : ''}${delta})${reason ? `\nПричина: ${reason}` : ''}`;
    } catch (err) {
        return `⚠️ Не вдалося оновити довіру: ${err.message}`;
    }
}

async function cmdReport(channelId) {
    try {
        const report = await generateDailyReport(channelId);
        if (report) {
            return `📝 **Звіт згенеровано:**\n\n${report}`;
        }
        return `📝 Звіт згенеровано та відправлено директору.`;
    } catch (err) {
        return `⚠️ Не вдалося згенерувати звіт: ${err.message}`;
    }
}

function cmdConfig() {
    const state = getGuardianState();
    const aiProviders = getAvailableProviders();
    const aiEnabled = aiProviders.length > 0;

    let text = `⚙️ **Конфігурація Guardian**\n\n`;
    text += `🤖 AI аналіз: ${aiEnabled ? '✅ Увімкнено' : '❌ Вимкнено'}${aiEnabled ? ` (${aiProviders.join(', ')})` : ''}\n`;
    text += `${state.mood.emoji} Поточний настрій: ${state.mood.label}\n`;
    text += `🔇 Тривалість ручного мʼюту за замовчуванням: 5 хв\n`;
    text += `📱 Telegram алерти: ${TELEGRAM_BOT_TOKEN ? '✅' : '❌'}\n`;
    text += `👤 Boss Telegram ID: ${BOSS_TELEGRAM_ID}\n`;
    text += `🧠 Каналів у памʼяті: ${Object.keys(state.memory).length}\n`;
    text += `📊 Історія настрою: ${state.moodHistory.length} записів`;
    return text;
}

// ==========================================
// CHANNEL HEALTH SCORE SYSTEM
// ==========================================

/**
 * Calculate health score (0-100) for a channel based on incidents.
 */
async function calculateChannelHealth(channelId) {
    try {
        const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });

        // Count conflicts today (mutes)
        const conflictsRes = await pool.query(
            `SELECT COUNT(*) cnt FROM guardian_actions
             WHERE channel_id = $1 AND action_type = 'mute' AND created_at::date = $2::date`,
            [channelId, todayStr]
        );
        const conflicts = parseInt(conflictsRes.rows[0]?.cnt || 0);

        // Count mask events today
        const masksRes = await pool.query(
            `SELECT COUNT(*) cnt FROM guardian_actions
             WHERE channel_id = $1 AND action_type = 'mask' AND created_at::date = $2::date`,
            [channelId, todayStr]
        );
        const masks = parseInt(masksRes.rows[0]?.cnt || 0);

        // Count spam detections today
        const spamRes = await pool.query(
            `SELECT COUNT(*) cnt FROM guardian_actions
             WHERE channel_id = $1 AND action_type IN ('block_precheck', 'delete') AND created_at::date = $2::date`,
            [channelId, todayStr]
        );
        const spamIncidents = parseInt(spamRes.rows[0]?.cnt || 0);

        // Count active mutes
        const activeMutesRes = await pool.query(
            `SELECT COUNT(*) cnt FROM chat_mutes
             WHERE channel_id = $1 AND muted_until > NOW()`,
            [channelId]
        );
        const activeMutes = parseInt(activeMutesRes.rows[0]?.cnt || 0);

        // Count total messages today (for positive factor)
        const messagesRes = await pool.query(
            `SELECT COUNT(*) cnt FROM chat_messages
             WHERE channel_id = $1 AND created_at::date = $2::date AND deleted_at IS NULL AND is_bot = false`,
            [channelId, todayStr]
        );
        const totalMessages = parseInt(messagesRes.rows[0]?.cnt || 0);
        const totalIncidents = conflicts + masks + spamIncidents;
        const cleanMessages = Math.max(0, totalMessages - totalIncidents);

        // Calculate score
        let score = 100;
        score -= conflicts * 15;
        score -= masks * 10;
        score -= spamIncidents * 20;
        score -= activeMutes * 10;
        score += Math.floor(cleanMessages / 50) * 5;
        score = Math.max(0, Math.min(100, score));

        const level = getChannelHealthLevel(score);
        const prevScore = _channelHealth[channelId]?.score;

        // Update in-memory cache
        _channelHealth[channelId] = { score, level, updatedAt: new Date().toISOString() };

        const factors = {
            conflictsToday: conflicts,
            masksToday: masks,
            spamToday: spamIncidents,
            activeMutes,
            cleanMessages
        };

        // Upsert into guardian_channel_health
        await pool.query(`
            INSERT INTO guardian_channel_health (channel_id, score, level, factors, calculated_at)
            VALUES ($1, $2, $3, $4, NOW())
            ON CONFLICT (channel_id) DO UPDATE SET
                score = EXCLUDED.score, level = EXCLUDED.level,
                factors = EXCLUDED.factors,
                calculated_at = NOW()
        `, [channelId, score, level, JSON.stringify(factors)]);

        // Store history
        await pool.query(`
            INSERT INTO guardian_health_history (channel_id, score, level)
            VALUES ($1, $2, $3)
        `, [channelId, score, level]);

        // Alert if score drops below 40
        if (score < 40 && (prevScore === undefined || prevScore >= 40)) {
            const slug = await getChannelSlug(channelId);
            alertDirectorTelegram(
                `🔴 <b>Здоров'я каналу критичне!</b>\n` +
                `Канал: #${slug}\n` +
                `Бал: ${score}/100 (${level})\n` +
                `Конфлікти: ${conflicts}, Маски: ${masks}, Спам: ${spamIncidents}`,
                `channel-health-${channelId}`
            );
        }

        // Broadcast WebSocket event if score changed
        if (prevScore === undefined || prevScore !== score) {
            broadcast('guardian:health', {
                channelId,
                score,
                level,
                prevScore: prevScore || null
            });
        }

        return { score, level, conflicts, masks, spamIncidents, activeMutes, cleanMessages };
    } catch (err) {
        log.error('Failed to calculate channel health', err);
        return null;
    }
}

/**
 * Update health scores for all channels (called by scheduler).
 */
async function updateAllChannelHealth() {
    try {
        const guardianId = await getGuardianUserId();
        if (!guardianId) return;

        const channels = await pool.query(`
            SELECT c.id FROM chat_channels c
            JOIN chat_channel_members m ON m.channel_id = c.id AND m.user_id = $1
            WHERE c.is_dm = false OR c.is_dm IS NULL
        `, [guardianId]);

        for (const ch of channels.rows) {
            await calculateChannelHealth(ch.id);
        }
        log.info(`Channel health updated for ${channels.rows.length} channels`);
    } catch (err) {
        log.error('Failed to update all channel health', err);
    }
}

/**
 * Get health level label from score.
 */
function getChannelHealthLevel(score) {
    if (score >= 80) return 'green';
    if (score >= 40) return 'yellow';
    return 'red';
}

// ==========================================
// TEAM MOOD / SENTIMENT TRACKING
// ==========================================

/**
 * Get mood summary for a channel over a period.
 */
async function getChannelMoodSummary(channelId, period) {
    try {
        let dateFilter;
        if (period === 'today') {
            dateFilter = "analyzed_at::date = CURRENT_DATE";
        } else if (period === 'week') {
            dateFilter = "analyzed_at >= NOW() - INTERVAL '7 days'";
        } else {
            dateFilter = "analyzed_at::date = CURRENT_DATE";
        }

        const result = await pool.query(`
            SELECT
                COUNT(*) AS total_messages,
                AVG(score) AS avg_sentiment,
                COUNT(*) FILTER (WHERE score > 0.3) AS positive_count,
                COUNT(*) FILTER (WHERE score < -0.3) AS negative_count,
                COUNT(*) FILTER (WHERE score BETWEEN -0.3 AND 0.3) AS neutral_count
            FROM guardian_mood_tracking
            WHERE channel_id = $1 AND ${dateFilter}
        `, [channelId]);

        const row = result.rows[0];

        // Get top emotions
        const emotionsResult = await pool.query(`
            SELECT emotions FROM guardian_mood_tracking
            WHERE channel_id = $1 AND ${dateFilter}
        `, [channelId]);

        const emotionCounts = {};
        for (const r of emotionsResult.rows) {
            const emo = typeof r.emotions === 'string' ? JSON.parse(r.emotions) : r.emotions;
            if (Array.isArray(emo)) {
                for (const e of emo) {
                    emotionCounts[e] = (emotionCounts[e] || 0) + 1;
                }
            }
        }

        return {
            totalMessages: parseInt(row.total_messages || 0),
            avgSentiment: parseFloat(row.avg_sentiment || 0),
            positiveCount: parseInt(row.positive_count || 0),
            negativeCount: parseInt(row.negative_count || 0),
            neutralCount: parseInt(row.neutral_count || 0),
            topEmotions: Object.entries(emotionCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([emotion, count]) => ({ emotion, count })),
            period
        };
    } catch (err) {
        log.error('Failed to get channel mood summary', err);
        return null;
    }
}

/**
 * Get mood profile for a specific user.
 */
async function getUserMoodProfile(userId) {
    try {
        const result = await pool.query(`
            SELECT
                COUNT(*) AS total_messages,
                AVG(score) AS avg_sentiment,
                MIN(score) AS min_sentiment,
                MAX(score) AS max_sentiment,
                COUNT(*) FILTER (WHERE score > 0.3) AS positive_count,
                COUNT(*) FILTER (WHERE score < -0.3) AS negative_count
            FROM guardian_mood_tracking
            WHERE user_id = $1
        `, [userId]);

        const row = result.rows[0];

        // Recent trend (last 7 days vs previous 7 days)
        const trendResult = await pool.query(`
            SELECT
                AVG(score) FILTER (WHERE analyzed_at >= NOW() - INTERVAL '7 days') AS recent_avg,
                AVG(score) FILTER (WHERE analyzed_at >= NOW() - INTERVAL '14 days' AND analyzed_at < NOW() - INTERVAL '7 days') AS prev_avg
            FROM guardian_mood_tracking
            WHERE user_id = $1
        `, [userId]);

        const trend = trendResult.rows[0];
        const recentAvg = parseFloat(trend.recent_avg || 0);
        const prevAvg = parseFloat(trend.prev_avg || 0);

        return {
            totalMessages: parseInt(row.total_messages || 0),
            avgSentiment: parseFloat(row.avg_sentiment || 0),
            minSentiment: parseFloat(row.min_sentiment || 0),
            maxSentiment: parseFloat(row.max_sentiment || 0),
            positiveCount: parseInt(row.positive_count || 0),
            negativeCount: parseInt(row.negative_count || 0),
            trend: recentAvg - prevAvg,
            trendLabel: recentAvg > prevAvg ? 'improving' : recentAvg < prevAvg ? 'declining' : 'stable'
        };
    } catch (err) {
        log.error('Failed to get user mood profile', err);
        return null;
    }
}

// ==========================================
// WEEKLY REPORT SYSTEM
// ==========================================

/**
 * Generate weekly report (called Monday 9:00 AM).
 */
async function generateWeeklyReport() {
    try {
        // Previous Monday-Sunday
        const now = new Date();
        const kyivNow = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Kyiv' }));
        const dayOfWeek = kyivNow.getDay(); // 0=Sun, 1=Mon
        const lastSunday = new Date(kyivNow);
        lastSunday.setDate(kyivNow.getDate() - (dayOfWeek === 0 ? 0 : dayOfWeek));
        lastSunday.setHours(23, 59, 59, 999);
        const lastMonday = new Date(lastSunday);
        lastMonday.setDate(lastSunday.getDate() - 6);
        lastMonday.setHours(0, 0, 0, 0);

        const periodStart = lastMonday.toLocaleDateString('sv-SE');
        const periodEnd = lastSunday.toLocaleDateString('sv-SE');

        // Previous week for comparison
        const prevSunday = new Date(lastMonday);
        prevSunday.setDate(lastMonday.getDate() - 1);
        const prevMonday = new Date(prevSunday);
        prevMonday.setDate(prevSunday.getDate() - 6);
        const prevStart = prevMonday.toLocaleDateString('sv-SE');
        const prevEnd = prevSunday.toLocaleDateString('sv-SE');

        // Stats for current week
        const statsRes = await pool.query(`
            SELECT
                (SELECT COUNT(*) FROM chat_messages WHERE created_at::date BETWEEN $1 AND $2 AND deleted_at IS NULL AND is_bot = false) AS total_messages,
                (SELECT COUNT(*) FROM guardian_actions WHERE action_type = 'mute' AND created_at::date BETWEEN $1 AND $2) AS conflicts,
                (SELECT COUNT(*) FROM guardian_actions WHERE action_type = 'mask' AND created_at::date BETWEEN $1 AND $2) AS masks
        `, [periodStart, periodEnd]);

        const stats = statsRes.rows[0];
        const totalMessages = parseInt(stats.total_messages || 0);
        const conflicts = parseInt(stats.conflicts || 0);
        const masks = parseInt(stats.masks || 0);

        // Count mutes for the week
        const mutesRes = await pool.query(`
            SELECT COUNT(*) cnt FROM chat_mutes
            WHERE created_at::date BETWEEN $1 AND $2
        `, [periodStart, periodEnd]);
        const mutes = parseInt(mutesRes.rows[0]?.cnt || 0);

        // Stats for previous week (comparison)
        const prevStatsRes = await pool.query(`
            SELECT
                (SELECT COUNT(*) FROM chat_messages WHERE created_at::date BETWEEN $1 AND $2 AND deleted_at IS NULL AND is_bot = false) AS total_messages,
                (SELECT COUNT(*) FROM guardian_actions WHERE action_type = 'mute' AND created_at::date BETWEEN $1 AND $2) AS conflicts,
                (SELECT COUNT(*) FROM guardian_actions WHERE action_type = 'mask' AND created_at::date BETWEEN $1 AND $2) AS masks
        `, [prevStart, prevEnd]);

        const prevStats = prevStatsRes.rows[0];
        const prevMessages = parseInt(prevStats.total_messages || 0);
        const prevConflicts = parseInt(prevStats.conflicts || 0);

        // Trend calculation
        const msgTrend = prevMessages > 0 ? ((totalMessages - prevMessages) / prevMessages * 100).toFixed(1) : 'N/A';
        const conflictTrend = prevConflicts > 0 ? ((conflicts - prevConflicts) / prevConflicts * 100).toFixed(1) : 'N/A';

        // Channel breakdown
        const channelBreakdown = await pool.query(`
            SELECT c.id, c.name, c.slug,
                (SELECT COUNT(*) FROM chat_messages cm WHERE cm.channel_id = c.id AND cm.created_at::date BETWEEN $1 AND $2 AND cm.deleted_at IS NULL AND cm.is_bot = false) AS msg_count,
                (SELECT COUNT(*) FROM guardian_actions ga WHERE ga.channel_id = c.id AND ga.action_type = 'mute' AND ga.created_at::date BETWEEN $1 AND $2) AS mute_count
            FROM chat_channels c
            WHERE (c.is_dm = false OR c.is_dm IS NULL)
            ORDER BY msg_count DESC
        `, [periodStart, periodEnd]);

        // Top 5 offenders
        const offendersRes = await pool.query(`
            SELECT u.username, COUNT(*) cnt
            FROM chat_mutes cm
            JOIN users u ON u.id = cm.user_id
            WHERE cm.created_at::date BETWEEN $1 AND $2
            GROUP BY u.username
            ORDER BY cnt DESC
            LIMIT 5
        `, [periodStart, periodEnd]);

        // Top 5 positive contributors
        const positiveRes = await pool.query(`
            SELECT u.username, AVG(gmt.score) avg_score, COUNT(*) msg_count
            FROM guardian_mood_tracking gmt
            JOIN users u ON u.id = gmt.user_id
            WHERE gmt.analyzed_at::date BETWEEN $1 AND $2
            GROUP BY u.username
            HAVING COUNT(*) >= 5
            ORDER BY avg_score DESC
            LIMIT 5
        `, [periodStart, periodEnd]);

        // Build report
        let report = `📊 <b>Тижневий звіт Guardian</b>\n`;
        report += `📅 ${periodStart} — ${periodEnd}\n\n`;

        report += `<b>📈 Загальна статистика:</b>\n`;
        report += `• Повідомлень: ${totalMessages} (${msgTrend !== 'N/A' ? (parseFloat(msgTrend) >= 0 ? '+' : '') + msgTrend + '%' : 'перший тиждень'})\n`;
        report += `• Конфліктів: ${conflicts} (${conflictTrend !== 'N/A' ? (parseFloat(conflictTrend) >= 0 ? '+' : '') + conflictTrend + '%' : 'перший тиждень'})\n`;
        report += `• Блокувань (mute): ${mutes}\n`;
        report += `• Замасковано даних: ${masks}\n\n`;

        report += `<b>📋 Канали:</b>\n`;
        for (const ch of channelBreakdown.rows) {
            if (parseInt(ch.msg_count) === 0) continue;
            const healthData = _channelHealth[ch.id];
            const healthStr = healthData ? ` | Здоров'я: ${healthData.score}/100` : '';
            report += `• #${ch.slug || ch.name}: ${ch.msg_count} msg, ${ch.mute_count} mutes${healthStr}\n`;
        }

        if (offendersRes.rows.length > 0) {
            report += `\n<b>⚠️ Топ-5 порушників:</b>\n`;
            for (const o of offendersRes.rows) {
                report += `• @${o.username}: ${o.cnt} блокувань\n`;
            }
        }

        if (positiveRes.rows.length > 0) {
            report += `\n<b>🌟 Топ-5 позитивних:</b>\n`;
            for (const p of positiveRes.rows) {
                report += `• @${p.username}: настрій ${parseFloat(p.avg_score).toFixed(2)} (${p.msg_count} msg)\n`;
            }
        }

        // Recommendations
        if (AI_ENABLED) {
            const aiRecommendation = await callLLM(
                `Ти — Guardian AI, модератор чату дитячого парку. На основі тижневої статистики дай 2-3 коротких рекомендації для покращення атмосфери у чаті. Відповідай українською, лаконічно.`,
                `Повідомлень: ${totalMessages}, Конфлікти: ${conflicts}, Блокувань: ${mutes}, Замасковано: ${masks}, Тренд повідомлень: ${msgTrend}%, Тренд конфліктів: ${conflictTrend}%`,
                200
            );
            if (aiRecommendation) {
                report += `\n<b>💡 Рекомендації AI:</b>\n${aiRecommendation}\n`;
            }
        } else {
            report += `\n<b>💡 Рекомендації:</b>\n`;
            if (conflicts > 5) report += `• Високий рівень конфліктів — розглянути профілактичні заходи\n`;
            if (masks > 10) report += `• Багато витоків даних — нагадати команді про безпеку\n`;
            if (totalMessages < 50) report += `• Низька активність — перевірити залученість команди\n`;
            if (conflicts === 0 && masks === 0) report += `• Відмінний тиждень! Продовжувати в тому ж дусі\n`;
        }

        // Save to DB
        const statsPayload = {
            totalMessages,
            conflicts,
            mutes,
            masks,
            trends: { messages: msgTrend, conflicts: conflictTrend }
        };
        await pool.query(`
            INSERT INTO guardian_weekly_reports (week_start, week_end, summary, stats, channel_breakdown, top_offenders, recommendations)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (week_start) DO UPDATE SET
                week_end = EXCLUDED.week_end,
                summary = EXCLUDED.summary,
                stats = EXCLUDED.stats,
                channel_breakdown = EXCLUDED.channel_breakdown,
                top_offenders = EXCLUDED.top_offenders,
                recommendations = EXCLUDED.recommendations,
                created_at = NOW()
        `, [
            periodStart,
            periodEnd,
            report,
            JSON.stringify(statsPayload),
            JSON.stringify(channelBreakdown.rows),
            JSON.stringify(offendersRes.rows),
            JSON.stringify([])
        ]);

        // Send via Telegram
        await sendWeeklyReportTelegram(report);

        log.info(`Weekly report generated for ${periodStart} — ${periodEnd}`);
        return report;
    } catch (err) {
        log.error('Failed to generate weekly report', err);
        return null;
    }
}

/**
 * Send weekly report to director via Telegram.
 */
async function sendWeeklyReportTelegram(report) {
    try {
        // Telegram has 4096 char limit, split if needed
        if (report.length <= 4000) {
            await alertDirectorTelegram(report, 'weekly-report');
        } else {
            // Split into chunks
            const chunks = [];
            let remaining = report;
            while (remaining.length > 0) {
                const chunk = remaining.substring(0, 4000);
                const lastNewline = chunk.lastIndexOf('\n');
                if (lastNewline > 3000 && remaining.length > 4000) {
                    chunks.push(remaining.substring(0, lastNewline));
                    remaining = remaining.substring(lastNewline);
                } else {
                    chunks.push(chunk);
                    remaining = remaining.substring(4000);
                }
            }
            for (const chunk of chunks) {
                await alertDirectorTelegram(chunk, 'weekly-report');
            }
        }

        // Also send as DM in chat
        await alertDirector(report);
    } catch (err) {
        log.error('Failed to send weekly report via Telegram', err);
    }
}

// ==========================================
// ACTIVITY HEATMAP DATA
// ==========================================

/**
 * Update activity heatmap for a channel (hourly buckets).
 */
async function updateActivityHeatmap(channelId, eventType) {
    try {
        const now = new Date();
        const kyivStr = now.toLocaleString('en-US', { timeZone: 'Europe/Kyiv' });
        const kyivDate = new Date(kyivStr);
        kyivDate.setMinutes(0, 0, 0);

        // Determine which column to increment
        let messageInc = 0, conflictInc = 0, muteInc = 0;
        if (eventType === 'message') messageInc = 1;
        else if (eventType === 'conflict') conflictInc = 1;
        else if (eventType === 'mute') muteInc = 1;

        await pool.query(`
            INSERT INTO guardian_activity_heatmap (channel_id, hour_bucket, message_count, conflict_count, mute_count)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (channel_id, hour_bucket) DO UPDATE SET
                message_count = guardian_activity_heatmap.message_count + EXCLUDED.message_count,
                conflict_count = guardian_activity_heatmap.conflict_count + EXCLUDED.conflict_count,
                mute_count = guardian_activity_heatmap.mute_count + EXCLUDED.mute_count
        `, [channelId, kyivDate, messageInc, conflictInc, muteInc]);
    } catch (err) {
        log.error('Failed to update activity heatmap', err);
    }
}

/**
 * Get activity heatmap data for a channel.
 */
async function getActivityHeatmap(channelId, days) {
    try {
        days = days || 7;
        const result = await pool.query(`
            SELECT
                TO_CHAR(hour_bucket AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS date,
                EXTRACT(HOUR FROM hour_bucket AT TIME ZONE 'Europe/Kyiv')::int AS hour,
                message_count,
                conflict_count,
                mute_count,
                avg_sentiment
            FROM guardian_activity_heatmap
            WHERE channel_id = $1 AND hour_bucket >= NOW() - ($2 || ' days')::interval
            ORDER BY hour_bucket
        `, [channelId, days]);

        // Also get avg sentiment per hour bucket from mood tracking
        const sentimentResult = await pool.query(`
            SELECT
                TO_CHAR(analyzed_at AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS date,
                EXTRACT(HOUR FROM analyzed_at AT TIME ZONE 'Europe/Kyiv')::int AS hour,
                AVG(score) AS avg_sentiment
            FROM guardian_mood_tracking
            WHERE channel_id = $1 AND analyzed_at >= NOW() - ($2 || ' days')::interval
            GROUP BY TO_CHAR(analyzed_at AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD'), EXTRACT(HOUR FROM analyzed_at AT TIME ZONE 'Europe/Kyiv')
            ORDER BY date, hour
        `, [channelId, days]);

        // Merge sentiment data into heatmap
        const sentimentMap = {};
        for (const r of sentimentResult.rows) {
            const key = `${r.date}:${r.hour}`;
            sentimentMap[key] = parseFloat(r.avg_sentiment || 0);
        }

        return result.rows.map(r => ({
            date: r.date,
            hour: r.hour,
            messageCount: parseInt(r.message_count || 0),
            conflictCount: parseInt(r.conflict_count || 0),
            muteCount: parseInt(r.mute_count || 0),
            avgSentiment: sentimentMap[`${r.date}:${r.hour}`] || parseFloat(r.avg_sentiment || 0)
        }));
    } catch (err) {
        log.error('Failed to get activity heatmap', err);
        return [];
    }
}

// ==========================================
// AUTO-ESCALATION SYSTEM
// ==========================================

/**
 * Check escalation level for a user based on recent incidents.
 */
async function checkEscalation(userId, channelId) {
    try {
        // Count incidents in last 24 hours
        const incidentsRes = await pool.query(`
            SELECT COUNT(*) cnt FROM guardian_actions
            WHERE target_user_id = $1 AND action_type IN ('mute', 'block_precheck')
              AND created_at >= NOW() - INTERVAL '24 hours'
        `, [userId]);
        const incidentCount = parseInt(incidentsRes.rows[0]?.cnt || 0);

        // Get escalation config from DB (seeded in migration)
        let levels;
        try {
            const configRes = await pool.query(`
                SELECT level, threshold AS min_incidents, action, mute_duration_minutes, notify_telegram
                FROM guardian_escalation_config
                ORDER BY level ASC
            `);
            levels = configRes.rows;
        } catch (e) {
            // Fallback if table doesn't exist
            levels = [
                { level: 1, min_incidents: 1, action: 'warn', mute_duration_minutes: 0, notify_telegram: false },
                { level: 2, min_incidents: 2, action: 'mute', mute_duration_minutes: 1, notify_telegram: false },
                { level: 3, min_incidents: 3, action: 'mute', mute_duration_minutes: 10, notify_telegram: false },
                { level: 4, min_incidents: 4, action: 'mute', mute_duration_minutes: 30, notify_telegram: true },
                { level: 5, min_incidents: 5, action: 'mute', mute_duration_minutes: 1440, notify_telegram: true }
            ];
        }

        // Find matching escalation level (highest that matches)
        let matchedLevel = null;
        for (const lvl of levels) {
            if (incidentCount >= parseInt(lvl.min_incidents)) {
                matchedLevel = lvl;
            }
        }

        if (!matchedLevel) {
            return { level: 0, action: 'none', muteDurationMs: MUTE_DURATION_MS, notifyTelegram: false, incidentCount };
        }

        const muteDurationMs = parseInt(matchedLevel.mute_duration_minutes) * 60 * 1000 || MUTE_DURATION_MS;

        return {
            level: parseInt(matchedLevel.level),
            action: matchedLevel.action,
            muteDurationMs,
            notifyTelegram: matchedLevel.notify_telegram,
            incidentCount
        };
    } catch (err) {
        log.error('Failed to check escalation', err);
        return { level: 0, action: 'none', muteDurationMs: MUTE_DURATION_MS, notifyTelegram: false, incidentCount: 0 };
    }
}

/**
 * Get current escalation level for a user (info only).
 */
async function getEscalationLevel(userId) {
    try {
        const incidentsRes = await pool.query(`
            SELECT COUNT(*) cnt FROM guardian_actions
            WHERE target_user_id = $1 AND action_type IN ('mute', 'block_precheck')
              AND created_at >= NOW() - INTERVAL '24 hours'
        `, [userId]);
        const incidentCount = parseInt(incidentsRes.rows[0]?.cnt || 0);

        if (incidentCount >= 5) return { level: 5, incidentCount };
        if (incidentCount >= 4) return { level: 4, incidentCount };
        if (incidentCount >= 3) return { level: 3, incidentCount };
        if (incidentCount >= 2) return { level: 2, incidentCount };
        if (incidentCount >= 1) return { level: 1, incidentCount };
        return { level: 0, incidentCount };
    } catch (err) {
        log.error('Failed to get escalation level', err);
        return { level: 0, incidentCount: 0 };
    }
}

// ==========================================
// TRUST SCORE SYSTEM
// ==========================================

/**
 * Update trust score for a user.
 * delta: positive or negative change
 * reason: 'mute', 'repeated_offense', 'clean_messages', 'positive_mood'
 */
async function updateTrustScore(userId, delta, reason) {
    try {
        // For positive_mood: max once per day
        if (reason === 'positive_mood') {
            const todayCheck = await pool.query(`
                SELECT id FROM guardian_trust_history
                WHERE user_id = $1 AND reason = 'positive_mood' AND created_at::date = CURRENT_DATE
                LIMIT 1
            `, [userId]);
            if (todayCheck.rows.length > 0) return; // Already awarded today
        }

        // Upsert trust score
        await pool.query(`
            INSERT INTO guardian_trust_scores (user_id, trust_score, level)
            VALUES ($1, GREATEST(0, LEAST(100, 50 + $2)), $3)
            ON CONFLICT (user_id) DO UPDATE SET
                trust_score = GREATEST(0, LEAST(100, guardian_trust_scores.trust_score + $2)),
                level = $3,
                updated_at = NOW()
        `, [userId, delta, getTrustLevel(50 + delta)]);

        // Update the level based on actual score
        const currentRes = await pool.query(
            'SELECT trust_score AS score FROM guardian_trust_scores WHERE user_id = $1',
            [userId]
        );
        if (currentRes.rows.length > 0) {
            const currentScore = parseInt(currentRes.rows[0].score);
            const level = getTrustLevel(currentScore);
            await pool.query(
                'UPDATE guardian_trust_scores SET level = $1 WHERE user_id = $2',
                [level, userId]
            );
        }

        // Log history
        await pool.query(`
            INSERT INTO guardian_trust_history (user_id, delta, reason)
            VALUES ($1, $2, $3)
        `, [userId, delta, reason]);

        log.info(`Trust score updated for user ${userId}: ${delta > 0 ? '+' : ''}${delta} (${reason})`);
    } catch (err) {
        log.error('Failed to update trust score', err);
    }
}

/**
 * Get trust score for a user.
 */
async function getTrustScore(userId) {
    try {
        const result = await pool.query(
            'SELECT trust_score AS score, level, updated_at FROM guardian_trust_scores WHERE user_id = $1',
            [userId]
        );
        if (result.rows.length === 0) {
            return { score: 50, level: 'normal', userId };
        }
        const row = result.rows[0];
        return {
            score: parseInt(row.score),
            level: row.level,
            updatedAt: row.updated_at,
            userId
        };
    } catch (err) {
        log.error('Failed to get trust score', err);
        return { score: 50, level: 'normal', userId };
    }
}

/**
 * Get trust level label from score.
 */
function getTrustLevel(score) {
    if (score >= 80) return 'trusted';
    if (score >= 40) return 'normal';
    if (score >= 20) return 'watched';
    return 'restricted';
}

module.exports = {
    clearMuteCache,
    generateDailyReport,
    runDailyReports,
    ensureGuardianMemberships,
    sendGuardianMessage,
    getMood,
    getGuardianState,
    broadcastGuardianEvent,
    alertDirector,
    alertDirectorWithActions,
    alertDirectorTelegram,
    handleGuardianCommand,
    GUARDIAN_USERNAME,
    // Channel Health
    calculateChannelHealth,
    updateAllChannelHealth,
    getChannelHealthLevel,
    // Mood history (nothing writes new rows since the text analysis was removed)
    getChannelMoodSummary,
    getUserMoodProfile,
    // Weekly Reports
    generateWeeklyReport,
    sendWeeklyReportTelegram,
    // Activity Heatmap
    updateActivityHeatmap,
    getActivityHeatmap,
    // Auto-Escalation
    checkEscalation,
    getEscalationLevel,
    // Trust Score
    updateTrustScore,
    getTrustScore,
    getTrustLevel,
    // Channel toggle + Emergency Stop
    getChannelSettings,
    invalidateChannelSettingsCache,
    setEmergencyStop: (val) => {
        GUARDIAN_EMERGENCY_STOP = !!val;
        log.info(`Guardian Emergency Stop: ${GUARDIAN_EMERGENCY_STOP}`);
    },
    getEmergencyStop: () => GUARDIAN_EMERGENCY_STOP
};
