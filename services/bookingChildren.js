'use strict';

/**
 * Whose party a booking is. The answer lives in its own table, next to the booking,
 * so the booking row, its API contract and the protected booking card do not change.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { activeBirthdayChildSql } = require('./customerBirthdaySegments');
const { childIdentityName } = require('./customerChildren');
const { findFamily } = require('./customerFamily');

const MAX_CHILDREN = 20;

class BookingChildrenError extends Error {
    constructor(message, status = 400, code = 'BOOKING_CHILDREN_INVALID') {
        super(message);
        this.name = 'BookingChildrenError';
        this.status = status;
        this.code = code;
    }
}

/** undefined = the form said nothing, so a saved answer stays. */
function normalizeBookingChildren(value) {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) throw new BookingChildrenError('Уточніть, чиє це свято.');
    if (value.notBirthday === true) return { notBirthday: true, childIds: [] };
    const ids = Array.isArray(value.childIds) ? value.childIds.map(Number) : [];
    if (ids.length > MAX_CHILDREN || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
        throw new BookingChildrenError('Уточніть, чиє це свято.');
    }
    return { notBirthday: false, childIds: [...new Set(ids)] };
}

/** Runs inside the booking transaction. Only children of the booking's own family are accepted. */
async function saveBookingChildren(client, { bookingId, businessContext, customerId, choice, userId = null }) {
    if (choice === undefined || !customerId) return;
    let children = [];
    if (choice.childIds.length) {
        const { rows } = await client.query(
            `SELECT cc.id, cc.name, cc.birthday::text AS birthday FROM customer_children cc
             WHERE cc.id = ANY($1::bigint[]) AND cc.customer_id = ANY($2::int[]) AND cc.business_context = $3
               AND ${activeBirthdayChildSql('cc')}`,
            [choice.childIds, (await findFamily(client, { businessContext, customerId }))?.customerIds || [], businessContext]
        );
        if (rows.length !== choice.childIds.length) {
            throw new BookingChildrenError('Список дітей на картці змінився. Виберіть клієнта ще раз і вкажіть, чиє свято.',
                409, 'BOOKING_CHILDREN_CHANGED');
        }
        children = rows;
    }
    await client.query('DELETE FROM booking_children WHERE booking_id = $1 AND business_context = $2', [bookingId, businessContext]);
    for (const child of children) {
        await client.query(
            `INSERT INTO booking_children (business_context, booking_id, customer_id, child_id, child_name, child_birthday, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [businessContext, bookingId, customerId, child.id, child.name, child.birthday, userId]
        );
    }
    if (choice.notBirthday) {
        await client.query(
            'INSERT INTO booking_children (business_context, booking_id, customer_id, is_birthday, created_by) VALUES ($1, $2, $3, FALSE, $4)',
            [businessContext, bookingId, customerId, userId]
        );
    }
}

/** Saves the answer for one existing booking. The booking row is only locked, never changed. */
async function answerBookingChildren(client, { bookingId, businessContext, choice, userId = null }) {
    const { rows: [booking] } = await client.query(
        `SELECT id, customer_id FROM bookings WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
           AND customer_id IS NOT NULL FOR KEY SHARE`,
        [String(bookingId || ''), businessContext]
    );
    if (!booking) throw new BookingChildrenError('Бронювання не знайдено.', 404, 'BOOKING_NOT_FOUND');
    await saveBookingChildren(client, { bookingId: booking.id, businessContext, customerId: booking.customer_id, choice, userId });
}

/** The question in the booking form: the family's children and the answer saved for this booking. */
async function loadBookingChildrenQuestion(query, { customerId, bookingId = null, businessContext }) {
    const { rows } = await query.query(
        `SELECT cc.id, cc.name, cc.birthday::text AS birthday FROM customer_children cc
         JOIN customers c ON c.id = cc.customer_id AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = cc.business_context
         WHERE cc.customer_id = $1 AND cc.business_context = $2 AND ${activeBirthdayChildSql('cc')}
           AND NULLIF(BTRIM(cc.name), '') IS NOT NULL
         ORDER BY cc.sort_order, cc.id`, [customerId, businessContext]
    );
    const children = [];
    for (const row of rows) {
        // One child written in two leads is one button.
        const same = children.find(child => childIdentityName(child) === childIdentityName(row) && child.birthday === row.birthday);
        if (same) same.childIds.push(Number(row.id));
        else children.push({ childIds: [Number(row.id)], name: row.name, birthday: row.birthday });
    }
    const own = new Set(children.flatMap(child => child.childIds));
    const { rows: links } = bookingId ? await query.query(
        `SELECT link.child_id, link.is_birthday FROM booking_children link
         JOIN bookings b ON b.id = link.booking_id AND b.customer_id = link.customer_id
          AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
         WHERE link.booking_id = $1 AND link.business_context = $2 AND link.customer_id = $3 ORDER BY link.id`,
        [bookingId, businessContext, customerId]
    ) : { rows: [] };
    return {
        children,
        choice: links.length ? {
            notBirthday: links.some(link => !link.is_birthday), childIds: links.map(link => Number(link.child_id)).filter(id => own.has(id))
        } : null
    };
}

module.exports = { BookingChildrenError, normalizeBookingChildren, saveBookingChildren, answerBookingChildren, loadBookingChildrenQuestion };
