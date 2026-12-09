'use strict';

const { createHash, randomBytes } = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');

async function handleStart(pool, message, send) {
    const match = /^\/start santa_([\w-]{32})$/.exec(message?.text || '');
    if (!match) return false;
    if (message.chat?.type !== 'private' || message.from?.id !== message.chat.id) return true;
    const code = randomBytes(6).toString('hex').toUpperCase();
    const { rowCount } = await pool.query(
        `INSERT INTO secret_santa_bot_codes (event_id, chat_id, code_hash, expires_at)
         SELECT id,$2,$3,now()+interval '15 minutes' FROM secret_santa_events
         WHERE invite_token=$1 AND guest_registration AND drawn_at IS NULL
           AND registration_closes >= (now() AT TIME ZONE 'Europe/Kyiv')::date
         ON CONFLICT (event_id,chat_id) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at`,
        [match[1], message.chat.id, hash(code)]
    );
    const result = await send('sendMessage', { chat_id: message.chat.id, text: rowCount
        ? `Ваш код для анкети Таємного Санти: ${code}. Вставте його протягом 15 хвилин.`
        : 'Запрошення більше не діє. Попросіть організатора перевірити реєстрацію.' });
    if (!result?.ok) throw new Error('Santa code delivery failed');
    return true;
}

async function bindCode(client, eventId, participantId, raw) {
    const { error } = require('./secretSanta');
    const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!/^[0-9A-F]{12}$/.test(code)) throw error(400, 'Вставте 12 символів коду від бота.');
    const { rows: [claim] } = await client.query(
        'DELETE FROM secret_santa_bot_codes WHERE event_id=$1 AND code_hash=$2 AND expires_at>now() RETURNING chat_id',
        [eventId, hash(code)]);
    if (!claim) throw error(400, 'Код недійсний або застарів. Отримайте новий код у боті.');
    const added = await client.query(
        `INSERT INTO secret_santa_bot_delivery(participant_id,event_id,chat_id)
         VALUES($1,$2,$3) ON CONFLICT(event_id,chat_id) DO NOTHING`, [participantId, eventId, claim.chat_id]);
    if (!added.rowCount) throw error(409, 'Цей Telegram уже зареєстровано у грі.');
}

async function deliverPending(pool, send, base) {
    if (!base) return;
    const origin = new URL(base);
    if (origin.protocol !== 'https:') return;
    for (let i = 0; i < 25; i++) {
        const { rows: [item] } = await pool.query(
            `WITH pending AS (
                 SELECT d.participant_id,e.invite_token FROM secret_santa_bot_delivery d
                 JOIN secret_santa_events e ON e.id=d.event_id
                 WHERE e.drawn_at IS NOT NULL AND d.sent_at IS NULL AND d.failed_at IS NULL AND d.retry_at<=now()
                 ORDER BY d.retry_at,d.participant_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
             ) UPDATE secret_santa_bot_delivery d SET attempts=d.attempts+1, retry_at=now()+interval '10 minutes'
               FROM pending p WHERE d.participant_id=p.participant_id
               RETURNING d.participant_id,d.chat_id,d.attempts,p.invite_token`);
        if (!item) break;
        const key = randomBytes(32).toString('hex');
        await pool.query('INSERT INTO secret_santa_delivery_keys(key_hash, participant_id) VALUES ($1,$2)', [hash(key), item.participant_id]);
        const url = new URL('/santa', origin);
        url.hash = 'join=' + item.invite_token + '&key=' + key;
        let result;
        try {
            result = await send('sendMessage', { chat_id: item.chat_id, text: 'Ваш особистий конверт Таємного Санти',
            reply_markup: { inline_keyboard: [[{ text: 'Відкрити конверт', url: url.href }]] } });
        } catch {
            // A transport failure follows the same bounded retry schedule.
        }
        if (result?.ok) await pool.query('UPDATE secret_santa_bot_delivery SET sent_at=now() WHERE participant_id=$1', [item.participant_id]);
        else if (result?.error_code === 403 || item.attempts >= 5) {
            await pool.query('UPDATE secret_santa_bot_delivery SET failed_at=now() WHERE participant_id=$1', [item.participant_id]);
        }
    }
}
module.exports = { handleStart, bindCode, deliverPending };
