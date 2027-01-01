'use strict';

/**
 * The travel fee in the sum of a party, only in the agency mode: docs/specs/agency-mode.md.
 *
 * One rule: `bookings.price` holds the fee exactly when `extra_data.travelFee` is there. Everything that counts a
 * price counts it without the fee and drops the mark (js/booking-form-parts.js withoutTravelFee, sanitizeOffer). The
 * end of the transaction puts the fee back. So no form or request can lose it, double it or discount it.
 *
 * The amount is the one saved with the address (booking_visits), not the one of the zone today.
 */
const { travelFee, withoutTravelFee } = require('../js/booking-form-parts');
const { syncBookingFinanceInTransaction } = require('./bookingFinanceSync');
const { sameText } = require('./visitRoad');

const plus = (value, amount) => Math.round(((Number(value) || 0) + amount) * 100) / 100;
const addTo = (part, key, amount) => (part && typeof part === 'object' && Number.isFinite(Number(part[key])) && part[key] !== null
    ? { ...part, [key]: plus(part[key], amount) } : part);

/** The opposite of withoutTravelFee, for a saved row and for a booking of a request. */
function withTravelFee(booking, amount) {
    const net = withoutTravelFee(booking);
    if (!amount) return net;
    const key = Object.hasOwn(net, 'extraData') ? 'extraData' : 'extra_data';
    const extra = { ...net[key], travelFee: { amount } };
    if (extra.bookingPackage) extra.bookingPackage = addTo(extra.bookingPackage, 'finalTotal', amount);
    if (extra.priceSnapshot) extra.priceSnapshot = addTo(extra.priceSnapshot, 'finalPrice', amount);
    return { ...net, price: plus(net.price, amount), [key]: extra };
}

/**
 * `financeLater`: ids of the bookings whose finance row the caller synchronizes after this, with the booking as it was
 * before the whole change. Only that comparison shows whether the accountant has corrected the amount by hand.
 */
async function setTravelFee(client, row, amount, { user, businessContext, financeLater = [] }) {
    if (amount === travelFee(row)) return null;
    const next = withTravelFee(row, amount);
    const { rows: [saved] } = await client.query(
        `UPDATE bookings SET price = $1, extra_data = $2::jsonb, updated_at = NOW()
          WHERE id = $3 AND business_context = $4
          RETURNING *, to_char(date_trunc('milliseconds', updated_at), 'YYYY-MM-DD HH24:MI:SS.MS') AS updated_at_version_token`,
        [next.price, JSON.stringify(next.extra_data), row.id, businessContext]);
    if (financeLater.includes(saved.id)) return saved;
    // A certificate is how the booking is paid, as in the creation of a booking.
    const paidBy = saved.payment_method || (saved.certificate_id ? 'certificate' : null);
    await syncBookingFinanceInTransaction(client, { ...saved, payment_method: paidBy }, {
        businessContext, createdBy: user?.username, previousBooking: row, label: 'Travel fee finance synchronization'
    });
    return saved;
}

/**
 * `parts`: the bookings of the changed parties, each with the address of its party (services/bookingVisits.js). A party
 * pays once: the booking that holds the address carries the fee, or the first one left when that one was cancelled.
 * Two bookings that were made apart and became one party at one address pay once too, the larger of their fees.
 * A cancelled booking keeps its sum as it was. Returns the changed rows.
 */
async function settleTravelFee(client, parts, options) {
    const roots = parts.filter(part => part.id === part.rootId && part.status !== 'cancelled');
    if (!roots.length) return [];
    const trips = new Map();
    const repeated = [];
    for (const visit of new Map(roots.filter(part => part.visit?.travelFee).map(part => [part.visit.bookingId, part.visit])).values()) {
        const members = roots.filter(part => part.visit?.bookingId === visit.bookingId);
        const carrier = members.find(part => part.id === visit.bookingId) || members[0];
        const party = carrier.groupId || carrier.partyId;
        const key = party && visit.address ? `${party} ${sameText(visit.address)}` : visit.bookingId;
        const trip = { id: carrier.id, amount: visit.travelFee, visitId: visit.bookingId };
        const other = trips.get(key);
        if (other) repeated.push((other.amount >= trip.amount ? trip : other).visitId);
        if (!other || other.amount < trip.amount) trips.set(key, trip);
    }
    if (repeated.length) await client.query('UPDATE booking_visits SET travel_fee = 0 WHERE booking_id = ANY($1::text[])', [repeated]);
    const fees = new Map([...trips.values()].map(({ id, amount }) => [id, amount]));
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = ANY($1::text[]) AND business_context = $2 ORDER BY id FOR UPDATE',
        [roots.map(part => part.id), options.businessContext]);
    const changed = [];
    for (const row of rows) changed.push(await setTravelFee(client, row, fees.get(row.id) || 0, options));
    return changed.filter(Boolean);
}

module.exports = { setTravelFee, settleTravelFee, withTravelFee };
