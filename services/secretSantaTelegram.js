'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { envelopeDetails } = require('./secretSanta');
const hash = value => createHash('sha256').update(value).digest('hex');
const BOT_NAME = 'EventGenixSantaPostBot';
async function dedicatedRequest(method, body = {}) {
    const token = process.env.SANTA_TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error('Santa bot is not configured');
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12000)
    });
    return response.json();
}

async function handleStart(pool, message, send) {
    const match = /^\/start santa_([\w-]{32})$/.exec(message?.text || '');
    if (!match && !/^\/start(?:@EventGenixSantaPostBot)?\s*$/i.test(message?.text || '')) return false;
    if (message.chat?.type !== 'private' || message.from?.id !== message.chat.id) return true;
    if (!match) {
        const result = await send('sendMessage', { chat_id: message.chat.id,
            text: 'Щоб отримати код для своєї гри, відкрийте запрошення від організатора й натисніть «Відкрити бота» в анкеті.' });
        if (!result?.ok) throw new Error('Santa start reply failed');
        return true;
    }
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
        `INSERT INTO secret_santa_bot_codes (event_id, chat_id, code_hash, form_hash, expires_at, dedicated_bot)
         SELECT id,$2,$3,NULL,now()+interval '30 minutes',true FROM secret_santa_events
         WHERE invite_token=$1 AND guest_registration AND drawn_at IS NULL
           AND (draw_time IS NULL OR draw_date + draw_time > (now() AT TIME ZONE 'Europe/Kyiv'))
           AND registration_closes >= (now() AT TIME ZONE 'Europe/Kyiv')::date
         ON CONFLICT (event_id,chat_id) DO UPDATE SET code_hash=EXCLUDED.code_hash, form_hash=EXCLUDED.form_hash, expires_at=EXCLUDED.expires_at, dedicated_bot=true`,
        [match[1], message.chat.id, hash(code)]
    );
    const result = await send('sendMessage', { chat_id: message.chat.id, text: rowCount
        ? `Ваш код для анкети Таємного Санти: ${code}. Поверніться до анкети та вставте його протягом 30 хвилин.`
        : 'Запрошення більше не діє. Попросіть організатора перевірити реєстрацію.' });
    if (!result?.ok) throw new Error('Santa code delivery failed');
    return true;
}

async function bindCode(client, eventId, participantId, raw) {
    const { error } = require('./secretSanta');
    const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!/^[0-9A-F]{12}$/.test(code)) throw error(400, 'Вставте 12 символів коду від бота.');
    const { rows: [claim] } = await client.query(
        'DELETE FROM secret_santa_bot_codes WHERE event_id=$1 AND code_hash=$2 AND expires_at>now() RETURNING chat_id,form_hash,dedicated_bot',
        [eventId, hash(code)]);
    if (!claim) throw error(400, 'Код недійсний або застарів. Отримайте новий код у боті.');
    const added = await client.query(
        `INSERT INTO secret_santa_bot_delivery(participant_id,event_id,chat_id,dedicated_bot,notice_due)
         VALUES($1,$2,$3,$4,now()) ON CONFLICT(event_id,chat_id) DO NOTHING`, [participantId, eventId, claim.chat_id, claim.dedicated_bot]);
    if (!added.rowCount) throw error(409, 'Цей Telegram уже зареєстровано у грі.');
    if (claim.form_hash) await client.query('INSERT INTO secret_santa_bot_forms(key_hash,participant_id) VALUES($1,$2)', [claim.form_hash, participantId]);
}

async function deliverRegistrationNotices(pool, send, sendDedicated = dedicatedRequest) {
    for (let count = 0; count < 25; count++) {
        const { rows: [item] } = await pool.query(
            `WITH pending AS (
                SELECT d.participant_id,e.title,e.draw_date::text,e.gift_date::text,e.postal,
                       to_char(e.draw_time,'HH24:MI') AS draw_time
                  FROM secret_santa_bot_delivery d JOIN secret_santa_events e ON e.id=d.event_id
                 WHERE d.notice_due <= now() AND d.notice_attempts < 5 AND
                   (NOT d.signup_notified OR NOT e.guest_registration OR e.drawn_at IS NOT NULL OR
                    (now() AT TIME ZONE 'Europe/Kyiv') >= LEAST(e.registration_closes + interval '1 day',
                        e.draw_date + COALESCE(e.draw_time, TIME '00:00')))
                 ORDER BY d.notice_due,d.participant_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
            ) UPDATE secret_santa_bot_delivery d SET notice_due=now()+interval '5 minutes', notice_attempts=notice_attempts+1
              FROM pending p WHERE p.participant_id=d.participant_id RETURNING p.*,d.chat_id,d.dedicated_bot,d.signup_notified,d.notice_attempts`);
        if (!item) break;
        const format = value => new Intl.DateTimeFormat('uk-UA', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(value));
        const text = [item.title, item.signup_notified ? 'Реєстрацію у грі завершено.' : 'Ви зареєструвалися у грі!',
            'Жеребкування — ' + format(item.draw_date) + (item.draw_time ? ', ' + item.draw_time + ' за Києвом.' : '.'),
            (item.postal ? 'Відправте подарунок Новою поштою до ' : 'Подаруйте подарунок особисто ') + format(item.gift_date) + '.'].join('\n\n');
        let result;
        try {
            result = await (item.dedicated_bot ? sendDedicated : send)('sendMessage', { chat_id: item.chat_id, text });
        } catch { continue; }
        if (result?.ok || result?.error_code === 403) {
            await pool.query(`UPDATE secret_santa_bot_delivery SET signup_notified=true, notice_attempts=0,
                notice_due=CASE WHEN $3::boolean THEN NULL ELSE now() END
                WHERE participant_id=$1 AND chat_id=$2 AND signup_notified=$4 AND notice_attempts=$5`,
                [item.participant_id, item.chat_id, item.signup_notified || result.error_code === 403, item.signup_notified, item.notice_attempts]);
        }
    }
}

async function deliverPending(pool, send, base, sendDedicated = dedicatedRequest) {
    if (!base) return;
    const origin = new URL(base);
    if (origin.protocol !== 'https:') return;
    for (let i = 0; i < 25; i++) {
        const { rows: [item] } = await pool.query(
            `WITH pending AS (
                 SELECT d.participant_id,e.invite_token,e.title,e.gift_date::text,e.budget,e.postal,r.shipping,
                        r.full_name,r.wishes,r.interests,r.avoid_gifts FROM secret_santa_bot_delivery d
                 JOIN secret_santa_events e ON e.id=d.event_id
                 JOIN secret_santa_participants giver ON giver.id=d.participant_id
                 JOIN secret_santa_participants r ON r.id=giver.recipient_id AND r.event_id=e.id
                 WHERE e.drawn_at IS NOT NULL AND d.sent_at IS NULL AND d.failed_at IS NULL AND d.retry_at<=now()
                 ORDER BY d.retry_at,d.participant_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
             ) UPDATE secret_santa_bot_delivery d SET attempts=d.attempts+1, retry_at=now()+interval '10 minutes'
               FROM pending p WHERE d.participant_id=p.participant_id
               RETURNING d.participant_id,d.chat_id,d.dedicated_bot,d.attempts,p.invite_token,p.title,p.gift_date,p.budget,p.postal,p.shipping,p.full_name,p.wishes,p.interests,p.avoid_gifts`);
        if (!item) break;
        const key = randomBytes(32).toString('hex');
        await pool.query('INSERT INTO secret_santa_delivery_keys(key_hash, participant_id) VALUES ($1,$2)', [hash(key), item.participant_id]);
        const url = new URL('/santa', origin);
        url.hash = 'join=' + item.invite_token + '&key=' + key;
        let result;
        try {
            const sender = item.dedicated_bot ? sendDedicated : send;
            result = await sender('sendMessage', { chat_id: item.chat_id, text: [item.title, 'Ви готуєте подарунок для ' + item.full_name,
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
    const me = process.env.SANTA_TELEGRAM_WEBHOOK_SECRET && await dedicatedRequest('getMe').catch(() => null);
    cachedName = me?.ok && me.result?.username === BOT_NAME ? BOT_NAME : null;
    validUntil = Date.now() + (cachedName ? 300000 : 15000);
    return cachedName;
}
async function redirectLegacyStart(message, send) {
    const match = /^\/start santa_([\w-]{32})$/.exec(message?.text || '');
    if (!match) return false;
    if (message.chat?.type !== 'private' || message.from?.id !== message.chat.id) return true;
    const reply = await send('sendMessage', { chat_id: message.chat.id,
        text: 'Код для цієї гри видає Пошта Таємного Санти.',
        reply_markup: { inline_keyboard: [[{ text: 'Відкрити бота гри', url: 'https://t.me/' + BOT_NAME + '?start=santa_' + match[1] }]] } });
    if (!reply?.ok) throw new Error('Santa bot redirect failed');
    return true;
}
async function dedicatedWebhook(req, res) {
    const secret = process.env.SANTA_TELEGRAM_WEBHOOK_SECRET;
    if (!secret || !process.env.SANTA_TELEGRAM_BOT_TOKEN || !require('node:crypto').timingSafeEqual(
        Buffer.from(hash(req.get('X-Telegram-Bot-Api-Secret-Token') || '')), Buffer.from(hash(secret)))) return res.sendStatus(403);
    try {
        await handleStart(require('../db').pool, req.body?.message, dedicatedRequest);
        return res.sendStatus(200);
    } catch {
        return res.sendStatus(503);
    }
}
module.exports = { handleStart, bindCode, deliverRegistrationNotices, deliverPending, botName, redirectLegacyStart, dedicatedWebhook };
