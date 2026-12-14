'use strict';

const { createHash, randomBytes, randomInt } = require('node:crypto');

const MIN_PARTICIPANTS = 3;
const MAX_PARTICIPANTS = 200;
const KYIV_TODAY = "(CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::date";
const KYIV_NOW = "(CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')";
const EVENT_FIELDS = `id, organizer_id, business_context, title, registration_closes::text,
    draw_date::text, gift_date::text, to_char(draw_time, 'HH24:MI') AS draw_time, postal, group_names, budget, guest_registration, invite_token, drawn_at,
    (${KYIV_TODAY} <= registration_closes AND (draw_time IS NULL OR ${KYIV_NOW} < draw_date + draw_time) AND drawn_at IS NULL) AS registration_open`;

function error(status, message) {
    return Object.assign(new Error(message), { status });
}

function textField(value, max, label, required = true) {
    const cleaned = typeof value === 'string' ? value.trim() : '';
    if ((required && !cleaned) || cleaned.length > max || cleaned.includes('\0')) {
        throw error(400, `Перевірте поле «${label}» (до ${max} символів).`);
    }
    return cleaned;
}

function dateField(value) {
    if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) {
        throw error(400, 'Вкажіть усі три дати.');
    }
    const date = new Date(value);
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
        throw error(400, 'Вкажіть коректну календарну дату.');
    }
    return value;
}

function eventInput(body) {
    const title = textField(body.title, 120, 'Назва');
    const registration = dateField(body.registrationCloses);
    const draw = dateField(body.drawDate);
    const gift = dateField(body.giftDate);
    if (registration > draw || draw > gift) {
        throw error(400, 'Жеребкування має бути від завершення реєстрації до дня обміну включно.');
    }
    const drawTime = registration === draw ? body.drawTime : null;
    if (registration === draw) {
        if (typeof drawTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(drawTime)) {
            throw error(400, 'Для гри в один день виберіть час жеребкування за Києвом.');
        }
        const now = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit',
            day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
        if (draw + ' ' + drawTime <= now) throw error(400, 'Виберіть майбутній час жеребкування за Києвом.');
    }
    const rawBudget = body.budget;
    const budget = rawBudget == null || rawBudget === '' ? null : Number(rawBudget);
    if (budget !== null && (!['number', 'string'].includes(typeof rawBudget) || !Number.isSafeInteger(budget) || budget < 1 || budget > 1000000)) {
        throw error(400, 'Вкажіть бюджет від 1 до 1 000 000 грн.');
    }
    return [title, registration, draw, gift, body.guestRegistration === true, budget, drawTime];
}

function groupNames(value) {
    const input = textField(value, 720, 'Групи', false);
    const groups = input.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    if (groups.length > 12 || groups.some(name => name.length > 50)) {
        throw error(400, 'Вкажіть до 12 груп, по одній у рядку, до 50 символів кожна.');
    }
    if (new Set(groups.map(name => name.toLocaleLowerCase('uk-UA'))).size !== groups.length) {
        throw error(400, 'Назви груп мають бути різними.');
    }
    return groups;
}

function participantGroup(event, value) {
    if (value == null || value === '') return null;
    if (!event.group_names.includes(value)) throw error(400, 'Оберіть чинну групу зі списку.');
    return value;
}

function newInvite() {
    return randomBytes(24).toString('base64url');
}

function requireGuestInvitation(event, invite, participant) {
    if (participant) return;
    if (!event.guest_registration || event.invite_token !== invite) {
        throw error(404, 'Це запрошення більше не діє. Попросіть організатора надіслати нове.');
    }
}

function guestProfile(input) {
    // Older registration forms already gave guests their own return link.
    const contact = input.contact === undefined ? null : textField(input.contact, 160, 'Контакт для конверта');
    if (contact && !/^@[a-z0-9_]{5,32}$/i.test(contact) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(contact)) {
        throw error(400, 'Вкажіть свій @нік у Telegram або повну адресу електронної пошти.');
    }
    return {
        contact,
        interests: textField(input.interests, 400, 'Інтереси', false),
        avoid: textField(input.avoid, 400, 'Що краще оминути', false)
    };
}

function guestKeyHash(value) {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
        throw error(400, 'Невірний ключ конверта.');
    }
    return createHash('sha256').update(value).digest('hex');
}

function circleDraw(ids, pick = randomInt) {
    if (ids.length < MIN_PARTICIPANTS || new Set(ids).size !== ids.length) {
        throw new RangeError('A draw requires at least three distinct participants');
    }
    const order = [...ids];
    for (let index = order.length - 1; index > 0; index -= 1) {
        const other = pick(index + 1);
        [order[index], order[other]] = [order[other], order[index]];
    }
    return order.map((id, index) => [id, order[(index + 1) % order.length]]);
}

async function transaction(pool, action) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await action(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function reserveSlot(client, event) {
    if (!event.registration_open) throw error(409, 'Реєстрацію закрито.');
    const { rows: [count] } = await client.query(
        'SELECT count(*)::int AS total FROM secret_santa_participants WHERE event_id = $1', [event.id]
    );
    if (count.total >= MAX_PARTICIPANTS) throw error(409, 'Досягнуто ліміту учасників.');
}

function envelopeDetails(recipient, event) {
    const date = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    return [
        ['Побажання до подарунка', recipient.wishes],
        ['Інтереси', recipient.interests],
        ['Краще оминути', recipient.avoid_gifts],
        ['Бюджет на подарунок', event.budget && event.budget + ' грн'],
        ['Отримувач Нової пошти', event.postal && recipient.shipping?.name],
        ['Телефон отримувача', event.postal && recipient.shipping?.phone],
        ['Пункт Нової пошти', event.postal && recipient.shipping?.point],
        [event.postal ? 'Відправити Новою поштою до' : 'День обміну', event.gift_date && date.format(new Date(event.gift_date))]
    ].filter(([, value]) => value);
}

async function reveal(client, event, participant) {
    if (!participant) throw error(404, 'Конверт не знайдено.');
    if (!event.drawn_at || !participant.recipient_id) return { drawn: false };
    await client.query(
        'UPDATE secret_santa_participants SET revealed_at = now() WHERE id = $1 AND revealed_at IS NULL', [participant.id]
    );
    const { rows: [recipient] } = await client.query(
        'SELECT full_name, wishes, interests, avoid_gifts, shipping FROM secret_santa_participants WHERE event_id = $1 AND id = $2',
        [event.id, participant.recipient_id]
    );
    return { drawn: true, recipient, giftDate: event.gift_date, gameTitle: event.title, details: envelopeDetails(recipient, event) };
}

async function drawNextEvent(pool, createTask) {
    return transaction(pool, async client => {
        const { rows: [event] } = await client.query(
            `SELECT e.id, e.gift_date::text, e.business_context, e.postal
               FROM secret_santa_events e
              WHERE e.drawn_at IS NULL AND e.draw_date + COALESCE(e.draw_time, TIME '00:00') <= ${KYIV_NOW}
                AND (SELECT count(*) FROM secret_santa_participants p WHERE p.event_id = e.id) >= $1
              ORDER BY e.draw_date, e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED`,
            [MIN_PARTICIPANTS]
        );
        if (!event) return false;
        const { rows: participants } = await client.query(
            `SELECT p.id, p.user_id, u.username, u.is_active
               FROM secret_santa_participants p LEFT JOIN users u ON u.id = p.user_id
              WHERE p.event_id = $1 ORDER BY p.id`, [event.id]
        );
        if (participants.length < MIN_PARTICIPANTS) return false;
        for (const [id, recipient] of circleDraw(participants.map(row => row.id))) {
            await client.query('UPDATE secret_santa_participants SET recipient_id = $2 WHERE id = $1', [id, recipient]);
        }
        for (const participant of participants) {
            if (!participant.user_id || participant.is_active === false) continue;
            await createTask({
                businessContext: event.business_context,
                title: event.postal ? 'Відправити подарунок Новою поштою' : 'Підготувати подарунок для Таємного Санти',
                description: `Відкрийте свій конверт у CRM: /secret-santa.html?event=${event.id}`,
                date: event.gift_date,
                priority: 'normal',
                assigned_to: participant.username,
                owner: participant.username,
                owner_user_id: participant.user_id,
                created_by: 'secret-santa-scheduler',
                task_type: 'human',
                task_mode: 'work',
                task_kind: 'action',
                visibility: 'private',
                workflow_state: 'todo',
                category: 'admin',
                source_type: 'secret_santa',
                source_id: `${event.id}:${participant.id}`,
                source_module: 'secret_santa',
                duplicateMode: 'skip'
            }, { pool: client, skipNotifications: true, skipHermesOutbox: true });
        }
        await client.query('UPDATE secret_santa_events SET drawn_at = now() WHERE id = $1', [event.id]);
        return true;
    });
}

function santaPublicOrigin(env = process.env) {
    const base = env.PUBLIC_BASE_URL || env.CRM_PUBLIC_URL || env.APP_URL ||
        (env.RAILWAY_PUBLIC_DOMAIN && 'https://' + env.RAILWAY_PUBLIC_DOMAIN);
    if (!base || !URL.canParse(base)) return null;
    const url = new URL(base);
    if (url.hostname === '8223324090-production.up.railway.app' || url.hostname === 'eventgenix.app') {
        return 'https://eventgenix.app';
    }
    return url.protocol === 'https:' ? url.origin : null;
}

async function checkSecretSantaDraws() {
    const { pool } = require('../db');
    const { createTask } = require('./taskEngine');
    for (let count = 0; count < 10; count += 1) {
        if (!await drawNextEvent(pool, createTask)) break;
    }
    const base = santaPublicOrigin();
    await require('./secretSantaTelegram').deliverRegistrationNotices(pool, require('./telegram').telegramRequest);
    await require('./secretSantaTelegram').deliverPending(pool, require('./telegram').telegramRequest, base);
}

module.exports = {
    EVENT_FIELDS, KYIV_TODAY, MIN_PARTICIPANTS, checkSecretSantaDraws, circleDraw, drawNextEvent,
    envelopeDetails, error, eventInput, groupNames, participantGroup, guestKeyHash, guestProfile, newInvite, requireGuestInvitation, reserveSlot, reveal, santaPublicOrigin, textField, transaction
};
