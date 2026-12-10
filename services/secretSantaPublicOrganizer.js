'use strict';

const express = require('express');
const { randomBytes } = require('node:crypto');
const { pool } = require('../db');
const { handler, organizerDetails } = require('./secretSantaHttp');
const { EVENT_FIELDS, KYIV_TODAY, error, eventInput, groupNames, guestKeyHash, newInvite, transaction } = require('./secretSanta');
const router = express.Router();

const createLimiter = require('../middleware/rateLimit').createWriteRateLimiter('santa-public-create', {
    methods: ['POST'], windowMs: 3600000, max: 10
});

router.post('/', createLimiter, handler(async (req, res) => {
    const key = req.get('X-Santa-Owner') || '';
    if (!/^[a-f0-9]{64}$/.test(key)) throw error(400, 'Оновіть сторінку й повторіть створення гри.');
    const fields = eventInput(req.body || {});
    const { rows: [game] } = await pool.query(
        `INSERT INTO secret_santa_events(title,registration_closes,draw_date,gift_date,guest_registration,budget,draw_time,
            business_context,invite_token,public_owner_hash,postal,group_names)
         SELECT $1,$2,$3,$4,$5,$6,$7,'santa_public',$8,$9,$10,$11 WHERE $2::date >= ${KYIV_TODAY}
         ON CONFLICT (public_owner_hash) WHERE public_owner_hash IS NOT NULL
         DO UPDATE SET public_owner_hash=EXCLUDED.public_owner_hash RETURNING id`,
        [...fields, newInvite(), guestKeyHash(key), req.body.postal === true, groupNames(req.body.groupNames)]);
    if (!game) throw error(400, 'Кінцева дата реєстрації вже минула.');
    res.status(201);
    return { id: game.id };
}));

function managed(action, beforeDraw = false) {
    return handler(req => transaction(pool, async client => {
        const key = req.get('X-Santa-Owner') || '';
        if (!/^[a-f0-9]{64}$/.test(key) || !/^[1-9]\d{0,8}$/.test(req.params.id)) throw error(404, 'Перевірте приватне посилання організатора.');
        const { rows: [event] } = await client.query(
            `SELECT ${EVENT_FIELDS} FROM secret_santa_events WHERE id=$1 AND public_owner_hash=$2
             AND organizer_id IS NULL AND business_context='santa_public' FOR UPDATE`, [req.params.id, guestKeyHash(key)]);
        if (!event) throw error(404, 'Перевірте приватне посилання організатора.');
        if (beforeDraw && event.drawn_at) throw error(409, 'Жеребкування вже завершено.');
        return action(client, event, req);
    }));
}

router.get('/:id', managed((client, event) => organizerDetails(client, event)));
router.put('/:id', managed(async (client, event, req) => {
    await client.query(`UPDATE secret_santa_events SET title=$2,registration_closes=$3,draw_date=$4,gift_date=$5,
        guest_registration=$6,budget=$7,draw_time=$8,group_names=$9 WHERE id=$1`, [event.id, ...eventInput(req.body || {}), req.body.groupNames === undefined ? event.group_names : groupNames(req.body.groupNames)]);
    return { id: event.id };
}, true));
router.post('/:id/rotate-owner', managed(async (client, event, req) => {
    const key = req.body?.nextKey;
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw error(400, 'Оновіть сторінку та повторіть заміну.');
    await client.query('UPDATE secret_santa_events SET public_owner_hash=$2 WHERE id=$1', [event.id, guestKeyHash(key)]);
    return { rotated: true };
}));
router.post('/:id/participants/:participant/handed-over', managed((client,event,req) =>
    require('./secretSantaHttp').markHandedOver(client,event,req.params.participant)));
router.post('/:id/rotate-invite', managed(async (client, event, req) => {
    if (!event.registration_open || !event.guest_registration) throw error(409, 'Реєстрацію закрито.');
    if (req.body?.previousInvite !== event.invite_token) return { invite: event.invite_token };
    const invite = newInvite();
    await client.query('INSERT INTO secret_santa_retired_invites(token,event_id) VALUES($1,$2)', [event.invite_token,event.id]);
    await client.query('UPDATE secret_santa_events SET invite_token=$2 WHERE id=$1', [event.id,invite]);
    return { invite };
}, true));
router.delete('/:id/participants/:participant', managed(async (client,event,req) => {
    await client.query('DELETE FROM secret_santa_participants WHERE event_id=$1 AND id=$2',[event.id,req.params.participant]);
    return { ok: true };
}, true));
router.post('/:id/participants/:participant/envelope', managed(async (client,event,req) => {
    if (!event.drawn_at) throw error(409, 'Конверти ще не готові.');
    const key = randomBytes(32).toString('hex');
    const result = await client.query(`INSERT INTO secret_santa_delivery_keys(key_hash,participant_id)
        SELECT $1,id FROM secret_santa_participants WHERE event_id=$2 AND id=$3 AND recipient_id IS NOT NULL`,
        [guestKeyHash(key),event.id,req.params.participant]);
    if (!result.rowCount) throw error(404, 'Конверт не знайдено.');
    return { key };
}));
router.post('/:id/participants/:participant/retry', managed(async (client,event,req) => {
    const result = await client.query(`UPDATE secret_santa_bot_delivery SET failed_at=NULL,attempts=0,retry_at=now()
        WHERE event_id=$1 AND participant_id=$2 AND NOT EXISTS (SELECT 1 FROM secret_santa_participants WHERE id=$2 AND handed_over_at IS NOT NULL) AND failed_at IS NOT NULL AND sent_at IS NULL`, [event.id,req.params.participant]);
    if (!result.rowCount) throw error(409, 'Цей конверт не очікує повторної відправки.');
    return { queued: true };
}));
module.exports = router;
