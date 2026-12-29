'use strict';

/**
 * Personal card «Клієнт заплатив завдаток» for the manager of the event. Payments are only read here: the card is
 * made from a deposit that is already confirmed and committed, whichever screen confirmed it.
 * There is no sum, no payment method and no client in the card, for anybody.
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { confirmedDepositSql } = require('../depositMoneyState');
const { canReadParkChatBooking } = require('../parkChatAccess');
const { isCancelled, isQaBooking, isOver, loadEventBooking } = require('./eventData');
const { bookingUrl, eventFields } = require('./eventBrief');

const RULE = 'chat_personal_deposit';
const LOOKBACK_HOURS = 24;

/** The order in which somebody answers for the event: manager of its lead, author of the booking, who reported the money. */
async function candidatesFor(client, deposit) {
    const { rows } = await client.query(
        `SELECT lead.assigned_to AS manager, author.id AS author
           FROM bookings b LEFT JOIN users author ON author.username = b.created_by
           LEFT JOIN LATERAL (SELECT l.assigned_to FROM leads l WHERE (l.id = $2 OR l.booking_id = b.id) AND l.assigned_to IS NOT NULL
               AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = '${DEFAULT_BUSINESS_CONTEXT}'
               ORDER BY (l.booking_id = b.id) DESC NULLS LAST, l.id DESC LIMIT 1) lead ON true
          WHERE b.id = $1`, [deposit.primary_booking_id, deposit.lead_id]);
    return [rows[0]?.manager, rows[0]?.author, deposit.manager_reported_by].map(Number).filter(id => id > 0);
}

async function collect(client, { participants, rule, add }) {
    const fresh = await client.query(
        `SELECT d.id, d.primary_booking_id, d.lead_id, d.manager_reported_by FROM banquet_deposits d
          WHERE ${confirmedDepositSql('d')} AND d.business_context = $1 AND d.primary_booking_id IS NOT NULL
            AND d.verified_at > GREATEST($2::timestamptz, NOW() - make_interval(hours => ${LOOKBACK_HOURS}))
            AND NOT EXISTS (SELECT 1 FROM chat_personal_cards card WHERE card.kind = 'deposit' AND card.subject_key = d.id::text)
          ORDER BY d.verified_at, d.id LIMIT 100`, [DEFAULT_BUSINESS_CONTEXT, rule.updated_at]);
    for (const deposit of fresh.rows) {
        const booking = await loadEventBooking(client, deposit.primary_booking_id);
        if (isCancelled(booking) || isQaBooking(booking) || isOver(booking)) continue;
        for (const id of await candidatesFor(client, deposit)) {
            const user = participants.get(id);
            if (!user || !await canReadParkChatBooking(client, user, booking.id)) continue;
            await add(deposit.id, [id]);
            break;
        }
    }
}

async function view(db, user, card) {
    const { rows: [deposit] } = await db.query(
        `SELECT d.primary_booking_id, ${confirmedDepositSql('d')} AS confirmed FROM banquet_deposits d WHERE d.id = $1 AND d.business_context = $2`,
        [Number(card.subject_key), DEFAULT_BUSINESS_CONTEXT]);
    const booking = deposit?.primary_booking_id ? await loadEventBooking(db, deposit.primary_booking_id) : null;
    if (!booking || !await canReadParkChatBooking(db, user, booking.id)) return { state: 'closed' };
    if (isCancelled(booking)) return { state: 'cancelled' };
    return {
        state: deposit.confirmed ? 'open' : 'withdrawn',
        event: await eventFields(db, user, booking), url: bookingUrl(booking)
    };
}

module.exports = { text: 'Клієнт заплатив завдаток', rule: RULE, collect, view };
