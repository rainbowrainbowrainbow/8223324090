'use strict';

// Only a fresh catalog calculation can authorize a booking discount.
// A client-supplied price snapshot, category or prior discount is never proof.
function sanitizeOffer(extra, existing, programId) {
    if (!extra || typeof extra !== 'object') return;
    delete extra.partyId;
    if (existing?.extra_data?.partyId) extra.partyId = existing.extra_data.partyId;
    delete extra.promotion;
    delete extra.extraHost;
    // The price is counted again, the fee returns at the end of the save: services/travelFee.js.
    delete extra.travelFee;
    if (existing?.extra_data?.promotion) extra.promotion = existing.extra_data.promotion;
    // The agreed price of a programme is read from the saved snapshot, so a request cannot bring its own.
    // The snapshot leaves together with its programme.
    delete extra.priceSnapshot;
    const saved = existing?.extra_data?.priceSnapshot;
    if (saved && programId && String(saved.productId) === String(programId)) extra.priceSnapshot = structuredClone(saved);
}

function reject(message, statusCode = 422) {
    throw Object.assign(new Error(message), { code: 'promo_unsupported', statusCode, publicMessage: message });
}

async function syncOffer(client, row, user, payload, snapshot, context) {
    const code = payload?.promoCode;
    if (code === undefined && !row?.extra_data?.promotion && !row?.discount_code_id) return;
    if (context !== 'event_genix' || row.linked_to) reject('Знижка доступна лише для основної броні парку.');
    const { syncBookingPromo, cancelBookingPromo, group } = require('./promotions');
    if (row.status === 'cancelled') return cancelBookingPromo(client, { row, businessContext: context });
    const options = { row, user, code, businessContext: context };
    if (payload) {
        if (!snapshot || String(snapshot.productId) !== String(row.program_id) || payload.extraData?.roomReservation
            || row.certificate_id || row.payment_method === 'certificate') {
            reject('Для цього бронювання промокод недоступний. Оберіть програму з каталогу без сертифіката.');
        }
        options.originalPrice = Number(row.price);
        options.eligiblePrice = Math.min(options.originalPrice, Number(payload.programBasePrice));
        options.category = group(snapshot.productCategory) === 'workshop' ? 'workshop' : 'party';
        options.expectedPrice = payload.promoExpectedPrice;
        options.customerId = row.customer_id;
        if (!(options.eligiblePrice > 0) && code !== '') reject('Знижка доступна для платних програм.');
    }
    try {
        const saved = await syncBookingPromo(client, options);
        Object.assign(row, saved);
        if (payload) {
            payload.price = row.price;
            payload.extraData = row.extra_data;
        }
    } catch (error) {
        if (String(error.code).startsWith('promo_')) {
            error.statusCode = error.status;
            error.publicMessage = error.message;
        }
        throw error;
    }
}

module.exports = { syncOffer, sanitizeOffer };
