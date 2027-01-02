'use strict';

/**
 * «CRM»: one personal conversation per person, where the CRM itself writes. Spec: docs/specs/crm-personal-chat.md
 *
 * A message stores { personalCard: { id, kind } } and a neutral text. What the card says is computed for its owner
 * at the moment they ask, so names, times and texts are never in the message, the push or a live event.
 *
 * A new kind of card is one entry in KINDS with { text, view } and, when the CRM sends it on its own,
 * { rule, collect }; a card with a question adds { answer }. The rest (one card per subject, delivery, retry, access) is shared.
 */
const { createLogger } = require('../../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { positiveId } = require('../parkChatAccess');
const { loadParkWorkParticipants } = require('../parkWorkModuleAccess');

const log = createLogger('ChatPersonalCards');

const CHANNEL_TYPE = 'crm';
const LINKED_ENTITY_TYPE = 'crm_personal';
const CHANNEL_NAME = 'CRM';
const CHANNEL_DESCRIPTION = 'Особисті повідомлення від CRM';
const MAX_CARDS_PER_REQUEST = 50;
const DELIVERY_BATCH = 200;
// A card that could not be sent for this long is old news.
const DELIVERY_MAX_AGE_HOURS = 24;

const KINDS = Object.freeze({
    announcement: require('./personalAnnouncement'),
    shift_start: require('./personalShift'),
    deposit: require('./personalDeposit'),
    schedule_wishes: require('./personalWishes'),
    agent_work: require('./personalAgentWork'),
    agent_safety: require('./personalAgentSafety'),
    ...require('./personalPurchase')
});
const PERSONAL_RULE_CODES = Object.freeze(Object.values(KINDS).map(kind => kind.rule).filter(Boolean));

function database() {
    return require('../../db').pool;
}

const FIND_CHANNEL = `SELECT id FROM chat_channels WHERE type = '${CHANNEL_TYPE}' AND linked_entity_type = '${LINKED_ENTITY_TYPE}'
    AND linked_entity_id = $1 AND linked_entity_key = $1::text AND COALESCE(is_archived, false) = false`;

/** The «CRM» conversation of a person, created on first use. The unique (type, key) index keeps it single. */
async function ensurePersonalChannel(db, userId) {
    const id = positiveId(userId);
    if (!id) throw new TypeError('Invalid user ID');
    let channel = (await db.query(FIND_CHANNEL, [id])).rows[0];
    if (!channel) {
        const slug = `crm-personal-${id}`;
        // The plain slug may be taken by an ordinary channel somebody named like this.
        for (const name of [slug, `${slug}-${Date.now().toString(36)}`]) {
            await db.query(`INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_id, linked_entity_key, created_by)
                VALUES ($1, $2, $3, false, '${CHANNEL_TYPE}', '${LINKED_ENTITY_TYPE}', $4::int, $4::int::text, $4::int) ON CONFLICT DO NOTHING`,
            [name, CHANNEL_NAME, CHANNEL_DESCRIPTION, id]);
            channel = (await db.query(FIND_CHANNEL, [id])).rows[0];
            if (channel) break;
        }
        if (!channel) throw new Error('The personal CRM conversation was not created');
    }
    await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [channel.id, id]);
    return Number(channel.id);
}

/** Adds the cards that do not exist yet. Repeating the same subject for the same person changes nothing. */
async function addCards(db, kind, subjectKey, userIds) {
    if (!Object.hasOwn(KINDS, kind)) throw new Error(`Unknown personal card: ${kind}`);
    if (!userIds.length) return [];
    const added = await db.query(
        `INSERT INTO chat_personal_cards (user_id, kind, subject_key) SELECT person, $2, $3 FROM unnest($1::int[]) person
         ON CONFLICT DO NOTHING RETURNING id`, [userIds, kind, String(subjectKey)]);
    return added.rows.map(row => Number(row.id));
}

/** Only ids travel, and only to the owner of the card. */
function announceCard(card, channelId) {
    require('../websocket').sendToUser(String(card.user_id), 'chat:card-changed', { channelId: Number(channelId), personalCardId: Number(card.id) });
}

async function postCard(db, card, { text, key, withStored }, deps = {}) {
    const sendBotMessage = deps.sendBotMessage || require('../chatService').sendBotMessage;
    const fanOut = deps.fanOut || require('../chatMessageFanout').fanOutChatMessage;
    const channelId = await ensurePersonalChannel(db, card.user_id);
    const message = await sendBotMessage(channelId, text, {
        sender: 'system', contentType: 'system', metadata: { personalCard: { id: Number(card.id), kind: card.kind } }, clientMessageId: key, withStored
    });
    // Nobody is the sender: this person must get the push, whichever account the message is written with.
    if (message && !message.duplicate) await fanOut({ via: 'card', channelId, message, senderId: 0, onlyUserIds: [Number(card.user_id)] });
    return channelId;
}

/** Sends the cards that have no message yet. People who have left the company are skipped at this very moment. */
async function deliverWaiting(db, deps = {}) {
    const waiting = await db.query(
        `SELECT * FROM chat_personal_cards WHERE delivered_at IS NULL AND created_at > NOW() - make_interval(hours => $1)
          ORDER BY created_at, id LIMIT ${DELIVERY_BATCH}`, [DELIVERY_MAX_AGE_HOURS]);
    if (!waiting.rows.length) return 0;
    const participants = await loadParkWorkParticipants(db, 'chat', [...new Set(waiting.rows.map(card => Number(card.user_id)))]);
    const rules = await loadActiveRules(db);
    let sent = 0;
    for (const card of waiting.rows) {
        const kind = KINDS[card.kind];
        if (!kind || !participants.has(Number(card.user_id)) || (kind.rule && !rules.has(kind.rule))) continue;
        try {
            if (kind.isCurrent && !await kind.isCurrent(db, card)) continue;
            await postCard(db, card, {
                text: kind.text, key: `personal-card:${card.id}`,
                withStored: (client, row) => client.query(
                    'UPDATE chat_personal_cards SET message_id = $2, delivered_at = NOW() WHERE id = $1', [card.id, row.id])
            }, deps);
            sent++;
        } catch (error) {
            log.warn(`Personal card ${card.id} was not sent: ${error.message}`);
        }
    }
    return sent;
}

/**
 * Asks the people who have not pressed «Ознайомився» once more. Two presses at the same time reach nobody twice:
 * the row is taken by the first of them.
 */
async function remindUnacknowledged(db, { kind, subjectKey, gapMinutes, participants }, deps = {}) {
    const taken = await db.query(
        `UPDATE chat_personal_cards SET reminded_at = NOW(), reminder_count = reminder_count + 1
          WHERE kind = $1 AND subject_key = $2 AND delivered_at IS NOT NULL AND acknowledged_at IS NULL AND user_id = ANY($3::int[])
            AND GREATEST(delivered_at, reminded_at) < NOW() - make_interval(mins => $4) RETURNING *`,
        [kind, String(subjectKey), [...participants.keys()], gapMinutes]);
    let sent = 0;
    for (const card of taken.rows) {
        try {
            await postCard(db, card, { text: KINDS[kind].reminderText, key: `personal-card:${card.id}:reminder:${card.reminder_count}` }, deps);
            sent++;
        } catch (error) {
            log.warn(`Reminder of personal card ${card.id} was not sent: ${error.message}`);
        }
    }
    return sent;
}

async function loadOwnCards(db, user, rawIds) {
    const ids = [...new Set(rawIds.map(positiveId).filter(Boolean))].slice(0, MAX_CARDS_PER_REQUEST);
    if (!ids.length) return [];
    return (await db.query('SELECT * FROM chat_personal_cards WHERE id = ANY($1::bigint[]) AND user_id = $2 AND delivered_at IS NOT NULL ORDER BY id',
        [ids, positiveId(user.id)])).rows;
}

async function viewCard(db, user, card) {
    const kind = KINDS[card.kind];
    const view = kind ? await kind.view(db, user, card) : { state: 'closed' };
    return { id: Number(card.id), kind: card.kind, ...view };
}

/** Cards of the person who asks. Somebody else's id is simply absent from the answer. */
async function viewCards(db, user, rawIds) {
    const views = [];
    for (const card of await loadOwnCards(db, user, rawIds)) views.push(await viewCard(db, user, card));
    return views;
}

/** «Ознайомився». A repeated press keeps the first time. */
async function acknowledge(db, user, cardId) {
    const [card] = await loadOwnCards(db, user, [cardId]);
    if (!card || !KINDS[card.kind]?.acknowledges) return { status: 404 };
    const before = await viewCard(db, user, card);
    if (!before.canAcknowledge) return { status: before.acknowledgedAt ? 200 : 409, card: before };
    const { rows: [saved] } = await db.query(
        'UPDATE chat_personal_cards SET acknowledged_at = COALESCE(acknowledged_at, NOW()) WHERE id = $1 AND user_id = $2 RETURNING *', [card.id, user.id]);
    announceCard(saved, (await db.query(FIND_CHANNEL, [card.user_id])).rows[0]?.id);
    return { status: 200, card: await viewCard(db, user, saved) };
}

/** The answer to the question of a card. The kind checks and keeps it; the rest is the same for all. */
async function answerCard(db, user, cardId, body) {
    const [card] = await loadOwnCards(db, user, [cardId]);
    const answer = card && KINDS[card.kind]?.answer;
    if (!answer) return { status: 404 };
    const result = await answer(db, user, card, body);
    if (result.status === 200) announceCard(card, (await db.query(FIND_CHANNEL, [card.user_id])).rows[0]?.id);
    return { ...result, card: await viewCard(db, user, card) };
}

/** The thing behind the cards has changed: open pages of their owners ask again. */
async function announceSubject(db, kind, subjectKey) {
    const { rows } = await db.query(
        `SELECT card.id, card.user_id, message.channel_id FROM chat_personal_cards card JOIN chat_messages message ON message.id = card.message_id
          WHERE card.kind = $1 AND card.subject_key = $2`, [kind, String(subjectKey)]);
    for (const row of rows) announceCard(row, row.channel_id);
}

async function loadActiveRules(db) {
    const { rows } = await db.query('SELECT code, updated_at FROM rule_definitions WHERE code = ANY($1) AND is_active', [PERSONAL_RULE_CODES]);
    return new Map(rows.map(row => [row.code, row]));
}

/** One run at a time in every process: a second one would only repeat the same questions. `only` = some of the kinds, all by default. */
async function collectCards(db, only = null, { now } = {}) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('chat-personal-cards', 0))");
        const rules = await loadActiveRules(client);
        const kinds = Object.entries(KINDS).filter(([name, kind]) => kind.collect && (!only || [].concat(only).includes(name)) && (!kind.rule || rules.has(kind.rule)));
        const participants = kinds.length ? await loadParkWorkParticipants(client, 'chat') : new Map();
        for (const [name, kind] of kinds) {
            // One broken kind must not stop the others.
            await client.query('SAVEPOINT kind');
            try {
                await kind.collect(client, {
                    participants, now, rule: kind.rule ? rules.get(kind.rule) : null,
                    add: (subjectKey, userIds) => addCards(client, name, subjectKey, userIds)
                });
                await client.query('RELEASE SAVEPOINT kind');
            } catch (error) {
                await client.query('ROLLBACK TO SAVEPOINT kind');
                log.error(`Personal cards «${name}» were not collected: ${error.message}`);
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function checkPersonalCards(deps = {}) {
    const db = deps.pool || database();
    await collectCards(db, null, { now: deps.now });
    await deliverWaiting(db, deps);
}

/** «CRM» in the list before the first card: for those who publish and those with an announcement to read. */
async function ensureChannelForAnnouncements(db, user) {
    const announcements = require('../teamAnnouncements');
    if ((await db.query(`${FIND_CHANNEL} AND EXISTS (SELECT 1 FROM chat_channel_members m WHERE m.channel_id = chat_channels.id AND m.user_id = $1)`,
        [positiveId(user.id)])).rows.length) return;
    const needed = require('./access').holds(user, announcements.PUBLISH_ACTION)
        || (await announcements.listAnnouncements(db, { user, businessScope: DEFAULT_BUSINESS_CONTEXT, limit: 1 })).total > 0;
    if (needed) await ensurePersonalChannel(db, user.id);
}

module.exports = {
    CHANNEL_NAME, CHANNEL_TYPE, KINDS, LINKED_ENTITY_TYPE, PERSONAL_RULE_CODES, acknowledge, addCards, announceSubject, answerCard, checkPersonalCards, collectCards,
    deliverWaiting, ensureChannelForAnnouncements, ensurePersonalChannel, remindUnacknowledged, viewCards
};
