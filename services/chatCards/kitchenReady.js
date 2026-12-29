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

const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** What exactly was prepared: the day, the dishes and their quantities, in any order. */
const dishesOf = (booking, items) => digest([String(booking.date).slice(0, 10),
    items.map(({ title, quantity, servingUnit }) => JSON.stringify([title, quantity, servingUnit || ''])).sort()]);

/** Names a serving for a page. Other dishes make another key, so nobody confirms what they have not seen. */
const servingKey = (bookingId, time, dishes) => digest(['serving', bookingId, time, dishes]).slice(0, 24);

function describeServings(bookings) {
    const byId = new Map(bookings.map(booking => [booking.id, booking]));
    return projectKitchenQueue(bookings).map(serving => {
        const dishes = dishesOf(byId.get(serving.bookingId), serving.items);
        return { ...serving, dishes, key: servingKey(serving.bookingId, serving.time, dishes) };
    });
}

/**
 * Servings with their «Готово». A mark counts only for the very dishes it was given for: this is compared on every
 * read, so any way of changing a booking takes it off. Better one more press than a «Готово» nobody meant.
 */
async function loadServings(db, bookings) {
    const servings = describeServings(bookings);
    if (!servings.length) return [];
    const { rows } = await db.query(
        'SELECT booking_id, serving_time, dishes, ready_at FROM kitchen_ready_marks WHERE booking_id = ANY($1::text[]) AND ready_at IS NOT NULL',
        [bookings.map(booking => booking.id)]);
    const marks = new Map(rows.map(row => [servingKey(row.booking_id, row.serving_time, row.dishes), row.ready_at]));
    return servings.map(serving => ({ ...serving, readyAt: marks.get(serving.key) || null }));
}

/** The servings of one event for a person who may see the menu; others get none. */
async function listServings(db, user, booking) {
    if (!holds(user, GROUP_RIGHTS.menu)) return [];
    const servings = await loadServings(db, [booking]);
    const canPress = canMarkReady(user) && booking.status === 'confirmed' && String(booking.date).slice(0, 10) === kyivClock().today;
    return servings.map(({ key, time, items, readyAt }) => ({ key, time, items, readyAt, canPress }));
}

/**
 * Sets or takes back «Готово». `bookings` are the events this person may act on; the key must belong to one of them.
 * Two phones pressing at once store one mark and publish one event.
 */
async function setServingReady(db, { user, bookings, key, ready }) {
    if (!canMarkReady(user)) return { status: 403, error: 'Позначити «Готово» може лише кухня.' };
    const serving = describeServings(bookings).find(item => item.key === key);
    if (!serving || typeof ready !== 'boolean') return { status: 404, error: 'Видачу не знайдено. Оновіть чергу.' };
    const { bookingId, time, dishes } = serving;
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
                `INSERT INTO kitchen_ready_marks AS mark (booking_id, serving_time, dishes, ready_at, ready_by_user_id) VALUES ($1, $2, $4, NOW(), $3)
                 ON CONFLICT (booking_id, serving_time) DO UPDATE SET dishes = $4, ready_at = NOW(), ready_by_user_id = $3, updated_at = NOW()
                 WHERE mark.ready_at IS NULL OR mark.dishes <> $4 RETURNING id`, [bookingId, time, user.id, dishes])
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

/** The event is cancelled: if it ever comes back the same day, the kitchen says «Готово» again. */
const withdrawReadyMarks = (client, bookingId) => client.query(
    'UPDATE kitchen_ready_marks SET ready_at = NULL, updated_at = NOW() WHERE booking_id = $1 AND ready_at IS NOT NULL', [bookingId]);

/**
 * A manager moved a serving in the queue. `before` are the servings of the event with their marks, `after` is the event
 * with the new time. «Готово» moves along; two servings that become one stay ready only when both were.
 */
async function moveReadyMark(client, before, after, from, to) {
    const at = time => before.find(serving => serving.time === time);
    const keeps = Boolean(at(from)?.readyAt) && (!at(to) || Boolean(at(to).readyAt));
    const forget = time => client.query('DELETE FROM kitchen_ready_marks WHERE booking_id = $1 AND serving_time = $2', [after.id, time]);
    if (!keeps) return forget(from);
    await forget(to);
    await client.query(
        'UPDATE kitchen_ready_marks SET serving_time = $3, dishes = $4, updated_at = NOW() WHERE booking_id = $1 AND serving_time = $2',
        [after.id, from, to, describeServings([after]).find(serving => serving.time === to).dishes]);
    return client.query(
        `UPDATE chat_event_cards card SET serving_time = $3 WHERE booking_id = $1 AND kind = 'kitchen_ready' AND serving_time = $2 AND closed_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM chat_event_cards other WHERE other.booking_id = $1 AND other.kind = 'kitchen_ready'
                AND other.serving_time = $3 AND other.closed_at IS NULL)`, [after.id, from, to]);
}

module.exports = { canMarkReady, listServings, loadServings, moveReadyMark, servingKey, setServingReady, withdrawReadyMarks };
