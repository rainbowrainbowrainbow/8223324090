'use strict';

const express = require('express');
const { pool } = require('../db');
const { secretSantaGuestLimiter } = require('../middleware/rateLimit');
const { EVENT_FIELDS, error, guestKeyHash, guestProfile, requireGuestInvitation, reserveSlot, reveal, textField, transaction } = require('./secretSanta');
const { handler, noStore, publicDetails } = require('./secretSantaHttp');

const guest = express.Router();

async function guestEvent(client, input, lock = false) {
    if (typeof input.invite !== 'string' || !/^[\w-]{32}$/.test(input.invite)) {
        throw error(404, 'Перевірте посилання на гру.');
    }
    const { rows: [event] } = await client.query(
        `SELECT ${EVENT_FIELDS} FROM secret_santa_events WHERE (invite_token = $1 OR id = (
            SELECT event_id FROM secret_santa_retired_invites WHERE token = $1
        )) ${lock ? 'FOR UPDATE' : ''}`,
        [input.invite]
    );
    if (!event) throw error(404, 'Гру не знайдено.');
    return event;
}

async function guestParticipant(client, event, key) {
    const { rows: [participant] } = await client.query(
        `SELECT id, recipient_id FROM secret_santa_participants
          WHERE event_id=$1 AND (guest_key_hash=$2 OR id=(
              SELECT participant_id FROM secret_santa_delivery_keys WHERE key_hash=$2
          ))`,
        [event.id, guestKeyHash(key)]
    );
    return participant;
}

guest.use(noStore);
guest.use(secretSantaGuestLimiter);
guest.post('/state', handler(async req => {
    const input = req.body || {};
    const event = await guestEvent(pool, input);
    const participant = input.key ? await guestParticipant(pool, event, input.key) : null;
    requireGuestInvitation(event, input.invite, participant);
    return { ...publicDetails(event), registered: !!participant };
}));
guest.post('/join', handler(req => transaction(pool, async client => {
    const input = req.body || {};
    const event = await guestEvent(client, input, true);
    const participant = await guestParticipant(client, event, input.key);
    requireGuestInvitation(event, input.invite, participant);
    if (participant) return { registered: true };
    await reserveSlot(client, event);
    const name = textField(input.name, 120, 'Як вас підписати?');
    const wishes = textField(input.wishes, 1000, 'Побажання', false);
    const { contact, interests, avoid } = guestProfile(input);
    await client.query(
        'INSERT INTO secret_santa_participants (event_id,full_name,wishes,guest_key_hash,delivery_contact,interests,avoid_gifts) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [event.id, name, wishes, guestKeyHash(input.key), contact, interests, avoid]
    );
    return { registered: true };
})));
guest.post('/reveal', handler(req => transaction(pool, async client => {
    const input = req.body || {};
    const event = await guestEvent(client, input);
    return reveal(client, event, await guestParticipant(client, event, input.key));
})));

module.exports = guest;
