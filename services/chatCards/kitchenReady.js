'use strict';

/**
 * «Готово» of the kitchen: one state per event and serving time, shown in the serving queue and in the chat.
 * The kitchen never gets a booking id: a serving is named by a key that only the server can turn back.
 */
const crypto = require('node:crypto');
const { projectKitchenQueue } = require('../kitchenQueue');
const { kyivClock } = require('../dashboardPeople');
const { insertHistory } = require('../historyLog');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { GROUP_RIGHTS, holds } = require('./access');

const canMarkReady = user => holds(user, 'kitchen.queue.mark_ready');

function servingKey(bookingId, time) {
    return crypto.createHash('sha256').update(`serving:${bookingId}:${time}`).digest('hex').slice(0, 24);
}

async function loadReadyMarks(db, bookingIds) {
    const { rows } = await db.query(
        'SELECT booking_id, serving_time, ready_at FROM kitchen_ready_marks WHERE booking_id = ANY($1::text[]) AND ready_at IS NOT NULL', [bookingIds]);
    return new Map(rows.map(row => [servingKey(row.booking_id, row.serving_time), row.ready_at]));
}

/** The servings of one event for a person who may see the menu; others get none. */
async function listServings(db, user, booking) {
    if (!holds(user, GROUP_RIGHTS.menu)) return [];
    const servings = projectKitchenQueue([booking]);
    if (!servings.length) return [];
    const marks = await loadReadyMarks(db, [booking.id]);
    const canPress = canMarkReady(user) && booking.status === 'confirmed' && String(booking.date).slice(0, 10) === kyivClock().today;
    return servings.map(({ time, items }) => {
        const key = servingKey(booking.id, time);
        return { key, time, items, readyAt: marks.get(key) || null, canPress };
    });
}

/**
 * Sets or takes back «Готово». `bookings` are the events this person may act on; the key must belong to one of them.
 * Two phones pressing at once store one mark and publish one event.
 */
async function setServingReady(db, { user, bookings, key, ready }) {
    if (!canMarkReady(user)) return { status: 403, error: 'Позначити «Готово» може лише кухня.' };
    const serving = projectKitchenQueue(bookings).find(item => servingKey(item.bookingId, item.time) === key);
    if (!serving || typeof ready !== 'boolean') return { status: 404, error: 'Видачу не знайдено. Оновіть чергу.' };
    const { bookingId, time } = serving;
    const booking = bookings.find(row => row.id === bookingId);
    if (String(booking.date).slice(0, 10) !== kyivClock().today) {
        return { status: 409, error: '«Готово» можна натиснути лише в день свята.' };
    }
    const client = await db.connect();
    let changed = false;
    try {
        await client.query('BEGIN');
        const saved = ready
            ? await client.query(
                `INSERT INTO kitchen_ready_marks AS mark (booking_id, serving_time, ready_at, ready_by_user_id) VALUES ($1, $2, NOW(), $3)
                 ON CONFLICT (booking_id, serving_time) DO UPDATE SET ready_at = NOW(), ready_by_user_id = $3, updated_at = NOW()
                 WHERE mark.ready_at IS NULL RETURNING id`, [bookingId, time, user.id])
            : await client.query(
                `UPDATE kitchen_ready_marks SET ready_at = NULL, updated_at = NOW()
                  WHERE booking_id = $1 AND serving_time = $2 AND ready_at IS NOT NULL RETURNING 1`, [bookingId, time]);
        changed = saved.rows.length > 0;
        if (changed) {
            await insertHistory(client, {
                businessContext: DEFAULT_BUSINESS_CONTEXT, action: ready ? 'kitchen_serving_ready' : 'kitchen_serving_ready_cancelled',
                username: user.username, data: { bookingId, servingTime: time }
            });
            const cards = require('./cards');
            if (ready && !cards.isQaBooking(booking) && await cards.isRuleActive(client, cards.KINDS.kitchen_ready.rule)) {
                await require('../eventBus').publishInTransaction(client, 'booking.kitchen_ready', {
                    booking_id: bookingId, business_context: DEFAULT_BUSINESS_CONTEXT, mark_id: Number(saved.rows[0].id)
                }, 'booking', bookingId, `booking_kitchen_ready_${key}_${crypto.randomUUID()}`);
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    if (changed) require('./cards').announceBookingSoon(bookingId);
    return { status: 200, ready };
}

/** A manager moved the serving: the mark and its card follow it. */
async function moveReadyMark(client, bookingId, from, to) {
    // The row itself moves when the new time is free; otherwise the two marks become one.
    await client.query(
        `UPDATE kitchen_ready_marks SET serving_time = $3, updated_at = NOW() WHERE booking_id = $1 AND serving_time = $2
            AND NOT EXISTS (SELECT 1 FROM kitchen_ready_marks taken WHERE taken.booking_id = $1 AND taken.serving_time = $3)`, [bookingId, from, to]);
    await client.query(
        `INSERT INTO kitchen_ready_marks AS mark (booking_id, serving_time, ready_at, ready_by_user_id)
         SELECT booking_id, $3, ready_at, ready_by_user_id FROM kitchen_ready_marks WHERE booking_id = $1 AND serving_time = $2
         ON CONFLICT (booking_id, serving_time) DO UPDATE SET ready_at = COALESCE(mark.ready_at, EXCLUDED.ready_at), updated_at = NOW()`,
        [bookingId, from, to]);
    await client.query('DELETE FROM kitchen_ready_marks WHERE booking_id = $1 AND serving_time = $2', [bookingId, from]);
    await client.query(
        `UPDATE chat_event_cards card SET serving_time = $3 WHERE booking_id = $1 AND kind = 'kitchen_ready' AND serving_time = $2 AND closed_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM chat_event_cards other WHERE other.booking_id = $1 AND other.kind = 'kitchen_ready'
                AND other.serving_time = $3 AND other.closed_at IS NULL)`, [bookingId, from, to]);
}

module.exports = { canMarkReady, listServings, loadReadyMarks, moveReadyMark, servingKey, setServingReady };
