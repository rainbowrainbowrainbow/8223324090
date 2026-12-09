'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { envelopeDetails } = require('./secretSanta');
const hash = value => createHash('sha256').update(value).digest('hex');

async function handleStart(pool, message, send) {
    const match = /^\/start santa_([\w-]{32})$/.exec(message?.text || '');
    if (!match) return false;
    if (message.chat?.type !== 'private' || message.from?.id !== message.chat.id) return true;
    const code = randomBytes(6).toString('hex').toUpperCase();
    const base = process.env.PUBLIC_BASE_URL || process.env.CRM_PUBLIC_URL || process.env.APP_URL ||
        (process.env.RAILWAY_PUBLIC_DOMAIN && 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN);
    const key = randomBytes(32).toString('hex');
    const url = base && new URL('/santa', base);
    if (url) url.hash = new URLSearchParams({ join: match[1], form: key }).toString();
    const keyboard = url?.protocol === 'https:' ? { inline_keyboard: [[{ text: 'Моя анкета', url: url.href }]] } : undefined;
    const existing = keyboard && await pool.query(
        `INSERT INTO secret_santa_bot_forms(key_hash,participant_id)
         SELECT $1,d.participant_id FROM secret_santa_bot_delivery d JOIN secret_santa_events e ON e.id=d.event_id
         WHERE e.invite_token=$2 AND d.chat_id=$3 RETURNING participant_id`, [hash(key), match[1], message.chat.id]);
    if (existing?.rowCount) {
        const reply = await send('sendMessage', {chat_id: message.chat.id, text: 'Ви вже у грі. Відкрийте свою анкету.', reply_markup: keyboard});
        if (!reply?.ok) throw new Error('Santa form delivery failed');
        return true;
    }
    const { rowCount } = await pool.query(
        `INSERT INTO secret_santa_bot_codes (event_id, chat_id, code_hash, form_hash, expires_at)
         SELECT id,$2,$3,$4,now()+interval '30 minutes' FROM secret_santa_events
         WHERE invite_token=$1 AND guest_registration AND drawn_at IS NULL
           AND (draw_time IS NULL OR draw_date + draw_time > (now() AT TIME ZONE 'Europe/Kyiv'))
           AND registration_closes >= (now() AT TIME ZONE 'Europe/Kyiv')::date
         ON CONFLICT (event_id,chat_id) DO UPDATE SET code_hash=EXCLUDED.code_hash, form_hash=EXCLUDED.form_hash, expires_at=EXCLUDED.expires_at`,
        [match[1], message.chat.id, hash(code), keyboard ? hash(key) : null]
    );
    const result = await send('sendMessage', { chat_id: message.chat.id, text: rowCount
        ? `Ваш код для анкети Таємного Санти: ${code}. Вставте його протягом 30 хвилин.${keyboard ? ' Після реєстрації кнопка «Моя анкета» поверне вас до відповідей.' : ''}`
        : 'Запрошення більше не діє. Попросіть організатора перевірити реєстрацію.', reply_markup: rowCount ? keyboard : undefined });
    if (!result?.ok) throw new Error('Santa code delivery failed');
    return true;
}

async function bindCode(client, eventId, participantId, raw) {
    const { error } = require('./secretSanta');
    const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!/^[0-9A-F]{12}$/.test(code)) throw error(400, 'Вставте 12 символів коду від бота.');
    const { rows: [claim] } = await client.query(
        'DELETE FROM secret_santa_bot_codes WHERE event_id=$1 AND code_hash=$2 AND expires_at>now() RETURNING chat_id,form_hash',
        [eventId, hash(code)]);
    if (!claim) throw error(400, 'Код недійсний або застарів. Отримайте новий код у боті.');
    const added = await client.query(
        `INSERT INTO secret_santa_bot_delivery(participant_id,event_id,chat_id)
         VALUES($1,$2,$3) ON CONFLICT(event_id,chat_id) DO NOTHING`, [participantId, eventId, claim.chat_id]);
    if (!added.rowCount) throw error(409, 'Цей Telegram уже зареєстровано у грі.');
    if (claim.form_hash) await client.query('INSERT INTO secret_santa_bot_forms(key_hash,participant_id) VALUES($1,$2)', [claim.form_hash, participantId]);
}

async function deliverPending(pool, send, base) {
    if (!base) return;
    const origin = new URL(base);
    if (origin.protocol !== 'https:') return;
    for (let i = 0; i < 25; i++) {
        const { rows: [item] } = await pool.query(
            `WITH pending AS (
                 SELECT d.participant_id,e.invite_token,e.title,e.gift_date::text,e.budget,
                        r.full_name,r.wishes,r.interests,r.avoid_gifts FROM secret_santa_bot_delivery d
                 JOIN secret_santa_events e ON e.id=d.event_id
                 JOIN secret_santa_participants giver ON giver.id=d.participant_id
                 JOIN secret_santa_participants r ON r.id=giver.recipient_id AND r.event_id=e.id
                 WHERE e.drawn_at IS NOT NULL AND d.sent_at IS NULL AND d.failed_at IS NULL AND d.retry_at<=now()
                 ORDER BY d.retry_at,d.participant_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
             ) UPDATE secret_santa_bot_delivery d SET attempts=d.attempts+1, retry_at=now()+interval '10 minutes'
               FROM pending p WHERE d.participant_id=p.participant_id
               RETURNING d.participant_id,d.chat_id,d.attempts,p.invite_token,p.title,p.gift_date,p.budget,p.full_name,p.wishes,p.interests,p.avoid_gifts`);
        if (!item) break;
        const key = randomBytes(32).toString('hex');
        await pool.query('INSERT INTO secret_santa_delivery_keys(key_hash, participant_id) VALUES ($1,$2)', [hash(key), item.participant_id]);
        const url = new URL('/santa', origin);
        url.hash = 'join=' + item.invite_token + '&key=' + key;
        let result;
        try {
            result = await send('sendMessage', { chat_id: item.chat_id, text: [item.title, 'Ви готуєте подарунок для ' + item.full_name,
                ...envelopeDetails(item, item).map(([label, value]) => label + '\n' + value)].join('\n\n'),
            link_preview_options: { is_disabled: true },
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
let cachedName;
let validUntil = 0;
async function botName() {
    if (Date.now() < validUntil) return cachedName;
    const { telegramRequest } = require('./telegram');
    const me = await telegramRequest('getMe').catch(() => null);
    cachedName = me?.ok && /^[a-z0-9_]{5,32}$/i.test(me.result?.username || '') ? me.result.username : null;
    validUntil = Date.now() + (cachedName ? 300000 : 15000);
    return cachedName;
}
module.exports = { handleStart, bindCode, deliverPending, botName };
