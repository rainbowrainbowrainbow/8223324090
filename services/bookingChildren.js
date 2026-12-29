'use strict';

/**
 * Whose party a booking is. The answer lives in its own table, next to the booking,
 * so the booking row, its API contract and the protected booking card do not change.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { activeBirthdayChildSql } = require('./customerBirthdaySegments');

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

/** Runs inside the booking transaction. Only children of the booking's own customer are accepted. */
async function saveBookingChildren(client, { bookingId, businessContext, customerId, choice, userId = null }) {
    if (choice === undefined) return;
    let children = [];
    if (choice.childIds.length) {
        const { rows } = await client.query(
            `SELECT cc.id, cc.name, cc.birthday::text AS birthday FROM customer_children cc
             WHERE cc.id = ANY($1::bigint[]) AND cc.customer_id = $2 AND cc.business_context = $3
               AND ${activeBirthdayChildSql('cc')}`,
            [choice.childIds, customerId || null, businessContext]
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
            `INSERT INTO booking_children (business_context, booking_id, child_id, child_name, child_birthday, created_by)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [businessContext, bookingId, child.id, child.name, child.birthday, userId]
        );
    }
    if (choice.notBirthday) {
        await client.query(
            'INSERT INTO booking_children (business_context, booking_id, is_birthday, created_by) VALUES ($1, $2, FALSE, $3)',
            [businessContext, bookingId, userId]
        );
    }
}

/** The saved answer for the booking form, or null when nobody has been asked yet. */
async function loadBookingChildren(query, { bookingId, businessContext }) {
    const { rows } = await query.query(
        `SELECT link.child_id, link.child_name, link.is_birthday
         FROM booking_children link
         JOIN bookings b ON b.id = link.booking_id
         LEFT JOIN customer_children cc ON cc.id = link.child_id
         WHERE link.booking_id = $1 AND link.business_context = $2
           AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
           AND (link.child_id IS NULL OR cc.customer_id = b.customer_id)
         ORDER BY link.id`,
        [bookingId, businessContext]
    );
    if (!rows.length) return null;
    return {
        notBirthday: rows.some(row => !row.is_birthday),
        childIds: rows.map(row => Number(row.child_id)).filter(Boolean),
        names: rows.map(row => row.child_name).filter(Boolean)
    };
}

module.exports = { BookingChildrenError, normalizeBookingChildren, saveBookingChildren, loadBookingChildren };
