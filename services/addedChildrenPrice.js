'use strict';

// «Діти, яких додали пізніше»: what a child added to a booked programme pays, per business. `agreed` is the price of
// the booking, `current` the price of the catalogue on the day of the change. It never touches children who are
// already in a booking, and tickets always keep the tariff of the booking.

const { normalizeBusinessContext } = require('./businessContext');

const MODES = ['agreed', 'current'];
const DEFAULT_MODE = 'agreed';
const settingsKey = context => `added_children_price:${normalizeBusinessContext(context)}`;

async function loadAddedChildrenPrice(db, context) {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [settingsKey(context)]);
    return MODES.includes(rows[0]?.value) ? rows[0].value : DEFAULT_MODE;
}

async function saveAddedChildrenPrice(db, context, mode) {
    await db.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        [settingsKey(context), mode]
    );
    return mode;
}

module.exports = { MODES, loadAddedChildrenPrice, saveAddedChildrenPrice, settingsKey };
