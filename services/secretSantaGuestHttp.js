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
        `SELECT id, recipient_id, full_name, wishes, interests, avoid_gifts, delivery_contact, (guest_key_hash=$2) AS primary_form, (guest_key_hash=$2 OR id IN (SELECT participant_id FROM secret_santa_bot_forms WHERE key_hash=$2)) AS owns_form, EXISTS (SELECT 1 FROM secret_santa_bot_delivery d WHERE d.participant_id=secret_santa_participants.id) AS linked FROM secret_santa_participants
          WHERE event_id=$1 AND (guest_key_hash=$2 OR id IN (SELECT participant_id FROM secret_santa_bot_forms WHERE key_hash=$2) OR id=(
              SELECT participant_id FROM secret_santa_delivery_keys WHERE key_hash=$2
          ))`,
        [event.id, guestKeyHash(key)]
    );
    return participant;
}

guest.use(noStore);
guest.use(secretSantaGuestLimiter);
guest.use('/manage', require('./secretSantaPublicOrganizer'));
guest.post('/state', handler(async req => {
    const input = req.body || {};
    const event = await guestEvent(pool, input);
    const participant = input.key ? await guestParticipant(pool, event, input.key) : null;
    requireGuestInvitation(event, input.invite, participant);
    const editable = participant?.owns_form && event.registration_open && event.guest_registration;
    const bot = (!participant || editable) && event.registration_open && event.guest_registration
        ? await require('./secretSantaTelegram').botName() : null;
    return { ...publicDetails(event), registered: !!participant, linked: !!participant?.linked,
        staffSignup: event.business_context !== 'santa_public',
        eventRef: event.id, editable: !!editable,
        profile: participant?.owns_form ? { name: participant.full_name, contact: participant.delivery_contact, wishes: participant.wishes, interests: participant.interests, avoid: participant.avoid_gifts } : null,
        botInvite: bot ? event.invite_token : null,
        bot: /^[A-Za-z0-9_]{5,32}$/.test(bot || '') ? bot : null };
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
    if (!contact && !input.telegramCode) throw error(400, 'Вкажіть контакт або вставте код Telegram.');
    const { rows: [created] } = await client.query(
        'INSERT INTO secret_santa_participants (event_id,full_name,wishes,guest_key_hash,delivery_contact,interests,avoid_gifts) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [event.id, name, wishes, guestKeyHash(input.key), contact, interests, avoid]
    );
    if (input.telegramCode) await require('./secretSantaTelegram').bindCode(client, event.id, created.id, input.telegramCode);
    return { registered: true };
})));
guest.post('/profile', handler(req => transaction(pool, async client => {
    const input = req.body || {};
    const event = await guestEvent(client, input, true);
    const person = await guestParticipant(client, event, input.key);
    if (!person?.owns_form) throw error(404, 'Анкету не знайдено.');
    if (!event.registration_open || !event.guest_registration) throw error(409, 'Редагування анкети завершено.');
    const { contact, interests, avoid } = guestProfile(input);
    if (!contact && !input.telegramCode && !person.linked) throw error(400, 'Вкажіть контакт або вставте код Telegram.');
    if (input.telegramCode) {
        await client.query('DELETE FROM secret_santa_bot_delivery WHERE participant_id=$1', [person.id]);
        await require('./secretSantaTelegram').bindCode(client, event.id, person.id, input.telegramCode);
        if (!person.primary_form && input.replacementFormKey) {
            await client.query('INSERT INTO secret_santa_bot_forms(key_hash,participant_id) VALUES($1,$2)',
                [guestKeyHash(input.replacementFormKey), person.id]);
        }
    }
    await client.query(
        'UPDATE secret_santa_participants SET full_name=$2, wishes=$3, interests=$4, avoid_gifts=$5, delivery_contact=$6 WHERE id=$1',
        [person.id, textField(input.name, 120, 'Ім’я'), textField(input.wishes, 1000, 'Побажання', false), interests, avoid,
            contact ?? person.delivery_contact]);
    return { registered: true, replacedForm: Boolean(input.telegramCode && !person.primary_form && input.replacementFormKey) };
})));
guest.post('/reveal', handler(req => transaction(pool, async client => {
    const input = req.body || {};
    const event = await guestEvent(client, input);
    return reveal(client, event, await guestParticipant(client, event, input.key));
})));

module.exports = guest;
