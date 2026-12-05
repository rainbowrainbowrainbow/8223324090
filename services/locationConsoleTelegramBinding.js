'use strict';

const columns = 'enabled, sender_id AS "senderId", chat_id AS "chatId", revision';
const manager = `SELECT 1 FROM location_console_audio_permissions p JOIN users u ON u.id = p.user_id
    WHERE p.scope_id=$1 AND p.user_id=$2 AND p.can_manage AND u.is_active IS NOT FALSE`;

function validBinding(value) {
    return typeof value?.enabled === 'boolean' && typeof value.senderId === 'string' && typeof value.chatId === 'string'
        && /^[1-9]\d{0,15}$/.test(value.senderId) && /^-?[1-9]\d{0,15}$/.test(value.chatId)
        && Number.isSafeInteger(Number(value.senderId)) && Number.isSafeInteger(Number(value.chatId));
}

function createLocationConsoleTelegramBinding(pool, { webhookChatId } = {}) {
    function withWebhookStatus(binding) {
        if (webhookChatId === undefined || !binding.enabled) return binding;
        const botStatus = binding.chatId === webhookChatId ? 'webhook-configured' : 'webhook-chat-mismatch';
        return { ...binding, botStatus };
    }
    return {
        async read(scopeId) {
            const { rows: [row] } = await pool.query(
                `SELECT ${columns} FROM location_console_telegram_binding WHERE scope_id=$1`, [scopeId]);
            return row ?? null;
        },
        async seed(scopeId, binding) {
            if (!validBinding(binding)) throw new Error('Invalid initial staging Telegram binding.');
            await pool.query(`INSERT INTO location_console_telegram_binding (scope_id,enabled,sender_id,chat_id,revision)
                VALUES ($1,$2,$3,$4,1) ON CONFLICT DO NOTHING`, [scopeId, binding.enabled, binding.senderId, binding.chatId]);
        },
        async readForManager(scopeId, actorId) {
            const { rows: [row] } = await pool.query(`SELECT ${columns},
                CASE WHEN s.observed_at IS NULL OR s.observed_at < now() - interval '90 seconds' THEN 'offline'
                    WHEN s.binding_revision <> b.revision THEN 'connecting' ELSE s.state END AS "botStatus"
                FROM (SELECT 1 FROM (${manager}) allowed) AS manager
                LEFT JOIN location_console_telegram_binding b ON b.scope_id=$1
                LEFT JOIN location_console_telegram_status s ON s.scope_id=b.scope_id`, [scopeId, actorId]);
            if (!row) return null;
            return row.revision === null ? { enabled: false, senderId: '', chatId: '', revision: 0, botStatus: row.botStatus }
                : withWebhookStatus(row);
        },
        async recordStatus(scopeId, revision, state) {
            await pool.query(`INSERT INTO location_console_telegram_status (scope_id,binding_revision,state)
                SELECT scope_id,revision,$3 FROM location_console_telegram_binding WHERE scope_id=$1 AND revision=$2
                ON CONFLICT (scope_id) DO UPDATE SET binding_revision=EXCLUDED.binding_revision,
                    state=EXCLUDED.state, observed_at=now()
                WHERE location_console_telegram_status.binding_revision <= EXCLUDED.binding_revision`, [scopeId, revision, state]);
        },
        async replace(scopeId, actorId, binding) {
            if (!validBinding(binding) || !Number.isInteger(binding.revision) || binding.revision < 0
                || binding.revision >= 2147483647) return { status: 'invalid' };
            const { rows: [result] } = await pool.query(`WITH permitted AS (${manager}),
                changed AS (
                    INSERT INTO location_console_telegram_binding (scope_id,enabled,sender_id,chat_id,revision,updated_by)
                    SELECT $1,$3,$4,$5,1,$2 FROM permitted
                    WHERE $6::integer=0 OR EXISTS (SELECT 1 FROM location_console_telegram_binding WHERE scope_id=$1)
                    ON CONFLICT (scope_id) DO UPDATE SET enabled=EXCLUDED.enabled, sender_id=EXCLUDED.sender_id,
                        chat_id=EXCLUDED.chat_id, revision=location_console_telegram_binding.revision+1,
                        updated_by=EXCLUDED.updated_by, updated_at=now()
                    WHERE location_console_telegram_binding.revision=$6
                    RETURNING ${columns}
                )
                SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM permitted) THEN 'forbidden'
                    WHEN changed.revision IS NULL THEN 'conflict' ELSE 'ok' END AS status,
                    to_jsonb(changed) AS binding FROM (SELECT 1) one LEFT JOIN changed ON true`,
            [scopeId, actorId, binding.enabled, binding.senderId, binding.chatId, binding.revision]);
            return result.status === 'ok' ? { ...result, binding: withWebhookStatus(result.binding) } : result;
        },
    };
}

module.exports = { createLocationConsoleTelegramBinding };
