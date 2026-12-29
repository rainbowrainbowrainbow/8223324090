'use strict';

/**
 * «Як пройшло свято?»: after an event its animators and the admins and waiters on shift get one card with two buttons
 * and a line of text. Only the team is asked, never a customer. Spec: docs/specs/chat-event-finish.md
 * Who reads the answers: docs/access-decisions/ACCESS-2026-12-29-event-feedback.md. Off until the owner switches the rule on.
 */
const { createLogger } = require('../../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { canOpenEventCard, holds, loadEventPeople } = require('./access');
const { EVENT_TIMES_SQL, dateText, isCancelled, loadEventBooking } = require('./eventData');
const { CLOSED, TEXTS, loadOwnCard, storeCard } = require('./records');

const log = createLogger('ChatEventFeedback');
const FEEDBACK_RULE = 'chat_card_feedback';
const VIEW_RIGHT = 'chat.event_feedback.view';
const KIND = 'event_feedback';
// Who is asked, never who is allowed: the animators come from the event itself.
const ASKED_PROFESSIONS = Object.freeze(['admin', 'waiter']);
const OUTCOMES = Object.freeze(['good', 'problem']);
const MAX_COMMENT = 500;
// Later than this the question is not asked any more; it also bounds how long we wait for somebody to ask.
const FRESH_HOURS = 2;
const ANSWER_DAYS = 7;
const MINUTE_MS = 60_000;

/** The event is over when its last program is. `b` is the main booking. */
const FINISH_SQL = `${EVENT_TIMES_SQL}
    CROSS JOIN LATERAL (SELECT GREATEST(times.ends_at, (SELECT MAX(part.ends_at) FROM (
        SELECT times.ends_at FROM bookings b ${EVENT_TIMES_SQL}
         WHERE b.linked_to = main_id.id AND b.business_context = $1 AND COALESCE(b.status, 'confirmed') <> 'cancelled') part)) AS at
      FROM (SELECT b.id) main_id) finish`;

async function loadFinish(db, bookingId) {
    const { rows } = await db.query(`SELECT finish.at FROM bookings b ${FINISH_SQL} WHERE b.id = $2 AND b.business_context = $1`,
        [DEFAULT_BUSINESS_CONTEXT, bookingId]);
    return rows[0]?.at ? new Date(rows[0].at) : null;
}

async function findTeam(db, booking, channelId, finish) {
    const { scheduledOwnerIds } = require('../shiftTaskOwner');
    const participants = await require('../parkWorkModuleAccess').loadParkWorkParticipants(db, 'chat');
    const people = await loadEventPeople(db, booking);
    const wanted = new Set(people.assigned);
    // A shift that ends together with the event still counts.
    for (const profession of ASKED_PROFESSIONS) {
        for (const id of await scheduledOwnerIds(db, profession, finish.getTime() - MINUTE_MS)) wanted.add(id);
    }
    const { rows } = await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1 AND user_id = ANY($2::int[])', [channelId, [...wanted]]);
    const team = [];
    for (const { user_id: id } of rows) {
        const user = participants.get(Number(id));
        if (user && await canOpenEventCard(db, user, booking, people)) team.push(Number(id));
    }
    return team;
}

/** One question per event that ended after the rule was switched on. Nobody to ask yet: tried again next minute. */
async function askAboutEvents(db, deps = {}) {
    const rule = (await db.query('SELECT updated_at::text AS updated_at FROM rule_definitions WHERE code = $1 AND is_active', [FEEDBACK_RULE])).rows[0];
    const channelId = rule && await require('./cards').findGeneralChannelId(db);
    if (!channelId) return;
    const { rows } = await db.query(
        `SELECT b.id, finish.at FROM bookings b ${FINISH_SQL}
          WHERE b.business_context = $1 AND b.status = 'confirmed' AND b.linked_to IS NULL
            AND b.date >= ((NOW() AT TIME ZONE 'Europe/Kyiv')::date - 1)::text AND b.date < ((NOW() AT TIME ZONE 'Europe/Kyiv')::date + 1)::text
            AND finish.at <= NOW() AND finish.at > NOW() - make_interval(hours => $2) AND finish.at >= $3::timestamp
            AND NOT EXISTS (SELECT 1 FROM chat_record_cards card WHERE card.kind = '${KIND}' AND card.record_id = b.id)
          ORDER BY finish.at, b.id LIMIT 50`, [DEFAULT_BUSINESS_CONTEXT, FRESH_HOURS, rule.updated_at]);
    const sendBotMessage = deps.sendBotMessage || require('../chatService').sendBotMessage;
    const fanOut = deps.fanOut || require('../chatMessageFanout').fanOutChatMessage;
    for (const row of rows) {
        try {
            const booking = await loadEventBooking(db, row.id);
            if (isCancelled(booking) || require('./cards').isQaBooking(booking)) continue;
            const userIds = await findTeam(db, booking, channelId, new Date(row.at));
            if (!userIds.length) continue;
            const message = await sendBotMessage(channelId, TEXTS[KIND], {
                contentType: 'system', metadata: { recordCard: { kind: KIND } }, clientMessageId: `event-feedback:${row.id}`,
                withStored: (client, stored) => storeCard(client, stored.id, { kind: KIND, recordId: row.id, userIds })
            });
            if (!message.duplicate) await fanOut({ via: 'card', channelId, message, senderId: 0, onlyUserIds: userIds });
        } catch (error) {
            log.warn(`Question about event ${row.id} was not sent: ${error.message}`);
        }
    }
}

/** The card of one person: the event and only their own answer. */
async function viewFeedback(db, user, card, events = new Map()) {
    const booking = await loadEventBooking(db, card.record_id);
    if (!booking) return CLOSED;
    if (!events.has(booking.id)) events.set(booking.id, await loadEventPeople(db, booking));
    if (!await canOpenEventCard(db, user, booking, events.get(booking.id))) return CLOSED;
    if (isCancelled(booking)) return { state: 'gone' };
    const finish = await loadFinish(db, booking.id);
    if (!finish || finish > new Date()) return { state: 'early' };
    const { rows: [answer] } = await db.query('SELECT outcome, comment, updated_at FROM event_shift_feedback WHERE booking_id = $1 AND user_id = $2', [booking.id, user.id]);
    return {
        state: 'open', date: dateText(booking.date), time: String(booking.time || '').slice(0, 5), room: booking.room || '',
        answer: answer ? { outcome: answer.outcome, comment: answer.comment, at: answer.updated_at } : null,
        canPress: Date.now() - finish.getTime() < ANSWER_DAYS * 24 * 60 * MINUTE_MS
    };
}

/** Repeating the same answer changes nothing. Without `comment` the stored line stays. */
async function saveFeedback(db, user, messageId, body) {
    const { outcome, comment } = body || {};
    if (!OUTCOMES.includes(outcome) || (comment !== undefined && typeof comment !== 'string')) return { status: 400, error: 'Виберіть відповідь.' };
    const line = comment?.replace(/\s+/g, ' ').trim();
    if (line?.length > MAX_COMMENT) return { status: 400, error: `Не більше ${MAX_COMMENT} символів.` };
    const card = await loadOwnCard(db, user, messageId);
    if (card?.kind !== KIND) return { status: 404 };
    const before = await viewFeedback(db, user, card);
    if (before.state === 'closed') return { status: 404 };
    if (before.canPress) {
        await db.query(
            `INSERT INTO event_shift_feedback AS answer (business_context, booking_id, user_id, outcome, comment) VALUES ($1, $2, $3, $4, COALESCE($5, ''))
             ON CONFLICT (booking_id, user_id) DO UPDATE SET outcome = EXCLUDED.outcome, comment = COALESCE($5, answer.comment), updated_at = NOW()
              WHERE (answer.outcome, answer.comment) IS DISTINCT FROM (EXCLUDED.outcome, COALESCE($5, answer.comment))`,
            [DEFAULT_BUSINESS_CONTEXT, card.record_id, user.id, outcome, line ?? null]);
        // The other phone of the same person.
        require('../websocket').sendToUser(String(user.id), 'chat:card-changed', { channelId: Number(card.channel_id), messageId: Number(card.message_id) });
    }
    const view = { messageId: Number(card.message_id), kind: KIND, ...await viewFeedback(db, user, card) };
    return before.canPress ? { status: 200, card: view } : { status: 409, card: view, error: 'Відповісти вже не можна.' };
}

/**
 * Answers of the team about the events of one booking or one customer, newest event first; nothing without the right.
 * The caller has not checked anything: both the right and the bookings this person may see are decided here.
 */
async function listFeedback(db, user, { bookingId = null, customerId = null }) {
    if (!holds(user, VIEW_RIGHT)) return [];
    const { loadGameZoneResourceIds } = require('../gameZoneAccess');
    const actor = { ...user, gameZoneResourceIds: await loadGameZoneResourceIds(db, user, DEFAULT_BUSINESS_CONTEXT) };
    const params = [DEFAULT_BUSINESS_CONTEXT, bookingId, customerId];
    const scope = require('../bookingVisibility').getVisibleBookingScope(actor, params, 'b');
    const { rows } = await db.query(
        `SELECT b.id, b.date, b.time, answer.outcome, answer.comment, answer.updated_at, COALESCE(NULLIF(u.name, ''), u.username) AS name
           FROM event_shift_feedback answer JOIN bookings b ON b.id = answer.booking_id AND b.business_context = $1
           LEFT JOIN users u ON u.id = answer.user_id
          WHERE ($2::text IS NULL OR b.id = COALESCE((SELECT own.linked_to FROM bookings own WHERE own.id = $2 AND own.business_context = $1), $2))
            AND ($3::int IS NULL OR b.customer_id = $3) ${scope.sql}
          ORDER BY b.date DESC, b.time DESC, b.id, answer.outcome DESC, answer.answered_at LIMIT 200`, params);
    const events = new Map();
    for (const row of rows) {
        if (!events.has(row.id)) events.set(row.id, { bookingId: row.id, date: dateText(row.date), time: String(row.time || '').slice(0, 5), answers: [] });
        events.get(row.id).answers.push({ name: row.name || '', outcome: row.outcome, comment: row.comment, at: row.updated_at });
    }
    return [...events.values()];
}

module.exports = { FEEDBACK_RULE, askAboutEvents, listFeedback, saveFeedback, viewFeedback };
