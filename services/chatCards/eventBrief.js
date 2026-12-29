'use strict';

/** One line about an event for a personal card: only date, time, place and program, each by the right to see it. */
const { allowedFields } = require('./access');
const { loadEventTexts } = require('./eventData');

const BRIEF_FIELDS = Object.freeze(['date', 'time', 'room', 'program']);

const bookingUrl = booking => `/?${new URLSearchParams({ date: String(booking.date).slice(0, 10), open: 'booking-details', booking: booking.id })}`;

async function eventFields(db, user, booking) {
    const texts = await loadEventTexts(db, booking);
    return Object.fromEntries(allowedFields(user).filter(field => BRIEF_FIELDS.includes(field.key) && texts[field.key])
        .map(field => [field.key, texts[field.key]]));
}

module.exports = { bookingUrl, eventFields };
