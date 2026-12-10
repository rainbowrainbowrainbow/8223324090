'use strict';

const express = require('express');
const { randomBytes } = require('node:crypto');
const { pool } = require('../db');
const { requireWritableBusinessScope, resolveBusinessScope } = require('../services/businessContext');
const { authenticateToken } = require('../middleware/auth');
const { normalizeUserId, taskRouteCapabilityDecision } = require('../services/taskPolicy');
const { listTaskOwnerCandidates, getAssignableTaskOwner } = require('../services/taskExecution');
const {
    EVENT_FIELDS, KYIV_TODAY, error, eventInput, groupNames, participantGroup, guestKeyHash, newInvite,
    reserveSlot, reveal, textField, transaction
} = require('../services/secretSanta');

const { handler, noStore, publicDetails, organizerDetails } = require('../services/secretSantaHttp');

const crm = express.Router();

function eventId(value) {
    if (!/^\d{1,10}$/.test(String(value)) || Number(value) < 1 || Number(value) > 2147483647) {
        throw error(404, 'Гру не знайдено.');
    }
    return Number(value);
}

async function ownedEvent(client, req) {
    const { rows: [event] } = await client.query(
        `SELECT ${EVENT_FIELDS} FROM secret_santa_events
          WHERE id = $1 AND organizer_id = $2 AND business_context = $3 FOR UPDATE`,
        [eventId(req.params.id), normalizeUserId(req.user), req.santaContext]
    );
    if (!event) throw error(404, 'Гру не знайдено.');
    if (event.drawn_at) throw error(409, 'Жеребкування вже завершено.');
    return event;
}

crm.use(noStore, authenticateToken, (req, res, next) => {
    const scope = resolveBusinessScope(req);
    if (!requireWritableBusinessScope(req, res, scope)) return;
    req.santaContext = scope.activeContext;
    next();
});

crm.get('/', handler(async req => {
    const { rows } = await pool.query(
        `SELECT e.id, e.title, e.organizer_id = $1 AS organizing,
                p.id IS NOT NULL AS participating, e.draw_date::text, e.drawn_at
           FROM secret_santa_events e
           LEFT JOIN secret_santa_participants p ON p.event_id = e.id AND p.user_id = $1
          WHERE e.business_context = $2 AND (e.organizer_id = $1 OR p.id IS NOT NULL)
          ORDER BY e.draw_date DESC, e.id DESC`,
        [normalizeUserId(req.user), req.santaContext]
    );
    return { events: rows, canOrganize: taskRouteCapabilityDecision(req.user, 'create').allowed };
}));

function canOrganize(req, res, next) {
    if (!taskRouteCapabilityDecision(req.user, 'create').allowed) {
        return res.status(403).json({ error: 'Для організації гри потрібне право створювати задачі.' });
    }
    next();
}

crm.post('/', canOrganize, handler(async (req, res) => {
    const [title, registration, draw, gift, external, budget, drawTime] = eventInput(req.body || {});
    const { rows: [created] } = await pool.query(
        `INSERT INTO secret_santa_events (organizer_id, business_context, title, registration_closes, draw_date, gift_date,
                                          guest_registration, invite_token, budget, draw_time, postal, group_names)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12 WHERE $4::date >= ${KYIV_TODAY}
         RETURNING id`,
        [normalizeUserId(req.user), req.santaContext, title, registration, draw, gift, external, newInvite(), budget, drawTime, req.body.postal === true, groupNames(req.body.groupNames)]
    );
    if (!created) throw error(400, 'Кінцева дата реєстрації вже минула.');
    res.status(201);
    return created;
}));

crm.post('/self-join', handler(req => transaction(pool, async client => {
    const input = req.body || {};
    const { rows: [event] } = await client.query(
        'SELECT ' + EVENT_FIELDS + ' FROM secret_santa_events WHERE invite_token=$1 AND business_context=$2 FOR UPDATE',
        [input.invite, req.santaContext]);
    if (!event || !event.guest_registration) throw error(404, 'Перевірте запрошення та обраний простір CRM.');
    const userId = normalizeUserId(req.user);
    const existing = await client.query('SELECT id FROM secret_santa_participants WHERE event_id=$1 AND user_id=$2', [event.id, userId]);
    if (existing.rowCount) return { id: event.id };
    await reserveSlot(client, event);
    await client.query(
        'INSERT INTO secret_santa_participants(event_id,user_id,full_name,wishes,interests,avoid_gifts,shipping,group_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [event.id, userId, textField(input.name, 120, 'Ім’я'), textField(input.wishes, 1000, 'Побажання', false),
            textField(input.interests, 400, 'Інтереси', false), textField(input.avoid, 400, 'Що краще оминути', false), await require('../services/santaPostal').shipping(event, input), participantGroup(event, input.group)]);
    return { id: event.id };
})));

crm.post('/:id/participants/:participant/handed-over', canOrganize, handler(req => transaction(pool, async client => {
    const { rows: [event] } = await client.query(
        'SELECT id,drawn_at FROM secret_santa_events WHERE id=$1 AND organizer_id=$2 AND business_context=$3 FOR UPDATE',
        [eventId(req.params.id), normalizeUserId(req.user), req.santaContext]);
    if (!event) throw error(404, 'Гру не знайдено.');
    return require('../services/secretSantaHttp').markHandedOver(client, event, eventId(req.params.participant));
})));
crm.post('/:id/participants/:participant/retry', canOrganize, handler(async req => {
    const result = await pool.query(
        `UPDATE secret_santa_bot_delivery d SET failed_at=NULL, attempts=0, retry_at=now()
         FROM secret_santa_events e WHERE e.id=d.event_id AND e.id=$1 AND d.participant_id=$2
         AND e.organizer_id=$3 AND e.business_context=$4 AND e.drawn_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM secret_santa_participants p WHERE p.id=d.participant_id AND p.handed_over_at IS NOT NULL) AND d.failed_at IS NOT NULL AND d.sent_at IS NULL`,
        [eventId(req.params.id), eventId(req.params.participant), normalizeUserId(req.user), req.santaContext]);
    if (!result.rowCount) throw error(409, 'Цей конверт не очікує повторної відправки.');
    return { queued: true };
}));

crm.get('/:id', handler(async req => {
    const { rows: [event] } = await pool.query(
        `SELECT ${EVENT_FIELDS} FROM secret_santa_events WHERE id = $1 AND business_context = $2`,
        [eventId(req.params.id), req.santaContext]
    );
    if (!event) throw error(404, 'Гру не знайдено.');
    const organizing = Number(event.organizer_id) === Number(normalizeUserId(req.user));
    const { rows: [mine] } = await pool.query(
        'SELECT full_name, wishes FROM secret_santa_participants WHERE event_id = $1 AND user_id = $2', [event.id, normalizeUserId(req.user)]
    );
    if (!organizing && !mine) throw error(404, 'Гру не знайдено.');
    if (!organizing) return { ...publicDetails(event), id: event.id, mine, organizing };
    return organizerDetails(pool, event, mine);
}));

crm.put('/:id', canOrganize, handler(req => transaction(pool, async client => {
    const input = eventInput(req.body || {});
    const event = await ownedEvent(client, req);
    await client.query(
        `UPDATE secret_santa_events SET title=$2, registration_closes=$3, draw_date=$4, gift_date=$5, guest_registration=$6, budget=$7, draw_time=$8, group_names=$9
          WHERE id=$1`, [event.id, ...input, req.body.groupNames === undefined ? event.group_names : groupNames(req.body.groupNames)]
    );
    return { id: event.id };
})));

crm.post('/:id/rotate-invite', canOrganize, handler(req => transaction(pool, async client => {
    const event = await ownedEvent(client, req);
    if (!event.registration_open || !event.guest_registration) throw error(409, 'Гостьову реєстрацію закрито.');
    if (event.invite_token !== req.body?.previousInvite) return { invite: event.invite_token };
    const invite = newInvite();
    await client.query('INSERT INTO secret_santa_retired_invites (token, event_id) VALUES ($1,$2)',
        [event.invite_token, event.id]);
    await client.query('UPDATE secret_santa_events SET invite_token=$2 WHERE id=$1', [event.id, invite]);
    return { invite };
})));

crm.post('/:id/participants/:participant/envelope', canOrganize, handler(req => transaction(pool, async client => {
    const key = randomBytes(32).toString('hex');
    const issued = await client.query(
        `INSERT INTO secret_santa_delivery_keys (key_hash, participant_id)
         SELECT $1, p.id FROM secret_santa_participants p
         JOIN secret_santa_events e ON e.id=p.event_id
         WHERE e.id=$2 AND p.id=$3 AND e.organizer_id=$4 AND e.business_context=$5
           AND e.drawn_at IS NOT NULL AND p.recipient_id IS NOT NULL AND p.guest_key_hash IS NOT NULL`,
        [guestKeyHash(key), eventId(req.params.id), eventId(req.params.participant), normalizeUserId(req.user), req.santaContext]
    );
    if (!issued.rowCount) throw error(404, 'Конверт гостя недоступний.');
    return { key };
})));

function ownerOptions(client, req) {
    return { pool: client, actor: req.user, businessContext: req.santaContext };
}

crm.get('/:id/candidates', canOrganize, handler(req => transaction(pool, async client => {
    await ownedEvent(client, req);
    const candidates = await listTaskOwnerCandidates({ ...ownerOptions(client, req), search: String(req.query.q || '') });
    return candidates.map(({ id, label }) => ({ id, name: label }));
})));

crm.post('/:id/participants', canOrganize, handler(req => transaction(pool, async client => {
    const event = await ownedEvent(client, req);
    if (event.postal) throw error(409, 'Для поштової гри учасник заповнює адресу в анкеті.');
    const userId = eventId(req.body?.userId);
    const user = await getAssignableTaskOwner(userId, ownerOptions(client, req));
    const { rows: [existing] } = await client.query(
        'SELECT id FROM secret_santa_participants WHERE event_id=$1 AND user_id=$2', [event.id, userId]
    );
    if (existing) return existing;
    await reserveSlot(client, event);
    const wishes = textField(req.body?.wishes, 1000, 'Побажання', false);
    const { rows: [participant] } = await client.query(
        'INSERT INTO secret_santa_participants (event_id,user_id,full_name,wishes) VALUES ($1,$2,$3,$4) RETURNING id',
        [event.id, user.id, user.label, wishes]
    );
    return participant;
})));

crm.delete('/:id/participants/:participant', canOrganize, handler(req => transaction(pool, async client => {
    const event = await ownedEvent(client, req);
    await client.query('DELETE FROM secret_santa_participants WHERE event_id=$1 AND id=$2',
        [event.id, eventId(req.params.participant)]);
    return { ok: true };
})));

crm.put('/:id/wishes', handler(req => transaction(pool, async client => {
    const { rows: [event] } = await client.query(
        `SELECT ${EVENT_FIELDS} FROM secret_santa_events WHERE id=$1 AND business_context=$2 FOR UPDATE`,
        [eventId(req.params.id), req.santaContext]
    );
    if (!event || !event.registration_open) throw error(409, 'Реєстрацію закрито.');
    const wishes = textField(req.body?.wishes, 1000, 'Побажання', false);
    const result = await client.query('UPDATE secret_santa_participants SET wishes=$3 WHERE event_id=$1 AND user_id=$2',
        [event.id, normalizeUserId(req.user), wishes]);
    if (!result.rowCount) throw error(404, 'Участь у грі не знайдено.');
    return { ok: true };
})));

crm.post('/:id/reveal', handler(req => transaction(pool, async client => {
    const { rows: [event] } = await client.query(
        `SELECT ${EVENT_FIELDS} FROM secret_santa_events WHERE id=$1 AND business_context=$2`,
        [eventId(req.params.id), req.santaContext]
    );
    if (!event) throw error(404, 'Конверт не знайдено.');
    const { rows: [participant] } = await client.query(
        'SELECT id, recipient_id FROM secret_santa_participants WHERE event_id=$1 AND user_id=$2', [event.id, normalizeUserId(req.user)]
    );
    return reveal(client, event, participant);
})));

module.exports = crm;
