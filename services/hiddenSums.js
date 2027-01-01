'use strict';

/*
 * A person without `view_revenue` edits a booking whose sums the server has hidden from them, so their request brings no
 * sums, or zeros that the form put into the empty places. This module puts the saved sums back before the request is
 * priced: from there on it is the request that a person who sees the sums would have sent.
 */

const { isDeepStrictEqual } = require('node:util');
const { clean, extraOf, mentions, money, packageOf, plain, read, snake, storedMoney } = require('../js/booking-form-parts');
const { resolveCapability } = require('./accountAccessPolicy');
const { resolveProductEffectivePrice } = require('./productPricing');
const { HIDDEN_SUM_TEXT, redactMoneyText, redactRevenueFields, sumsInText } = require('./revenueAccessPolicy');

const DISH_PRICE_FIELDS = ['unitPrice', 'unit_price', 'price', 'subtotal'];

// Without a user it is the server that saves.
const seesSums = user => !user || resolveCapability(user, 'view_revenue', { type: 'action' }).allowed;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

/** How much of the text around two places is the same. */
function sharedContext([beforeA, afterA], [beforeB, afterB]) {
    let score = 0;
    while (score < beforeA.length && beforeA.at(-1 - score) === beforeB.at(-1 - score)) score += 1;
    let after = 0;
    while (after < afterA.length && afterA[after] === afterB[after]) after += 1;
    return score + after;
}

/** A comment came back with «[сума прихована]» in the place of a sum: the saved sum returns to its place. */
function textWithSums(sent, saved) {
    if (!sent.includes(HIDDEN_SUM_TEXT) || typeof saved !== 'string') return sent;
    const sums = sumsInText(saved);
    const places = text => text.split(HIDDEN_SUM_TEXT).slice(0, -1)
        .map((_, index, parts) => [parts[index], text.split(HIDDEN_SUM_TEXT)[index + 1]]);
    const before = places(redactMoneyText(saved));
    const after = places(sent);
    let next = 0;
    const found = after.map((place, index) => {
        if (before.length === after.length) return sums[index];
        // A sum was deleted together with its words: the rest keep their order, each next to its own words.
        let best = -1;
        for (let at = next; at < before.length; at += 1) {
            if (best < 0 || sharedContext(place, before[at]) > sharedContext(place, before[best])) best = at;
        }
        next = best < 0 ? before.length : best + 1;
        return sums[best];
    });
    let index = 0;
    return sent.replaceAll(HIDDEN_SUM_TEXT, mark => found[index++] ?? mark);
}

function restoreTexts(sent, saved) {
    if (typeof sent === 'string') return textWithSums(sent, saved);
    if (Array.isArray(sent)) {
        const rows = Array.isArray(saved) ? saved : [];
        return sent.map((item, index) => restoreTexts(item, rows.find(row => item?.id && row?.id === item.id) ?? rows[index]));
    }
    if (!isObject(sent)) return sent;
    return Object.fromEntries(Object.entries(sent).map(([key, value]) => [key, restoreTexts(value, saved?.[key] ?? saved?.[snake(key)])]));
}

/** A part that came back exactly as it was shown is the saved part. */
const unchanged = (sent, saved) => saved !== undefined && isDeepStrictEqual(sent, JSON.parse(JSON.stringify(redactRevenueFields(saved))));

const dishOf = dish => ({
    id: clean(dish?.id), product: clean(dish?.productId ?? dish?.product_id ?? dish?.sourceItemId),
    title: clean(dish?.title ?? dish?.label ?? dish?.name ?? dish?.productName), quantity: Number(dish?.quantity ?? dish?.qty ?? 1)
});

/** The saved dish keeps its price, a new one takes the price of the catalogue; without one the typed price counts. */
async function dishesWithSums(sent, savedDishes, catalogPrice) {
    const saved = savedDishes.map(row => ({ ...dishOf(row), row }));
    const dishes = [];
    for (const raw of sent) {
        const dish = dishOf(raw);
        const same = saved.find(item => item.id && item.id === dish.id && item.product === dish.product)
            || saved.find(item => (dish.product ? item.product === dish.product : !item.product && item.title === dish.title));
        const price = same ? money(read(same.row, 'unitPrice') ?? same.row.price) ?? 0 : dish.product ? await catalogPrice(dish.product) : null;
        if (!isObject(raw) || price === null) {
            dishes.push(raw);
            continue;
        }
        const kept = Object.fromEntries(Object.entries(raw).filter(([key]) => !DISH_PRICE_FIELDS.includes(key)));
        const subtotal = same && same.quantity === dish.quantity ? money(same.row.subtotal) : null;
        dishes.push({ ...kept, unitPrice: price, ...(subtotal === null ? {} : { subtotal }) });
    }
    return dishes;
}

function catalogPrices(queryable, { businessContext, priceDate }) {
    return async productId => {
        const product = await resolveProductEffectivePrice(queryable, productId, { businessContext, priceDate });
        return money(product?.price) || null;
    };
}

const dishesOf = row => read(packageOf(row), 'menuPositions') || extraOf(row).menuPositions || [];

async function restoreDishes(holder, savedDishes, catalogPrice) {
    for (const key of ['menuPositions', 'menu_positions']) {
        if (Array.isArray(holder[key])) holder[key] = await dishesWithSums(holder[key], savedDishes, catalogPrice);
    }
}

/** Tickets are left out: only the server writes them, and a request that brings them is refused. */
function restorePackage(sent, saved, { sameProgramme }) {
    const kept = { ...sent };
    const shown = redactRevenueFields(saved);
    for (const [key, value] of Object.entries(saved)) {
        if (/^ticket/i.test(key) || /^menu_?positions$/i.test(key)) continue;
        if (!(key in shown)) {
            if (sameProgramme || !/^program_?base_?price$/i.test(key)) kept[key] = value;
        } else if (key in sent && unchanged(sent[key], value)) kept[key] = value;
    }
    return kept;
}

function isSameProgramme(row, patch) {
    return ['programId', 'programCode'].every(key => !mentions(patch, key)
        || clean(read(patch, key)).toUpperCase() === clean(row[snake(key)]).toUpperCase());
}

/**
 * Returns the request with the sums of the saved booking `row`.
 *
 * `copy`: the request makes a new booking out of `row`. It takes the prices of its dishes and of its rented room, as the
 * form of a person who sees them does, while a programme of a new booking is priced by the catalogue.
 */
async function keepHiddenSums(queryable, patch, row, { user, businessContext, copy = false } = {}) {
    if (!isObject(patch) || !row || seesSums(user)) return patch;
    const savedExtra = extraOf(row);
    const savedPackage = packageOf(row);
    const columns = Object.fromEntries(['notes', 'label', 'groupName', 'programName', 'banquetMenu', 'costume', 'clientPinataServiceNote']
        .map(key => [key, row[snake(key)]]));
    const next = restoreTexts(patch, { ...columns, ...savedExtra, extraData: savedExtra, bookingPackage: savedPackage });
    const sameProgramme = isSameProgramme(row, next);
    const catalogPrice = catalogPrices(queryable, { businessContext, priceDate: next.date || row.date });
    const savedDishes = dishesOf(row);

    if (mentions(next, 'extraData')) {
        const extra = { ...extraOf(next) };
        delete next.extra_data;
        next.extraData = extra;
        for (const key of Object.keys(extra)) {
            if (!copy && unchanged(extra[key], savedExtra[key])) extra[key] = savedExtra[key];
        }
        const rental = plain(savedExtra.roomReservation);
        if (isObject(extra.roomReservation) && rental.kind === 'rental' && extra.roomReservation.kind === 'rental') {
            const { zeroConfirmed, zeroReason } = rental;
            extra.roomReservation = { ...extra.roomReservation, price: money(rental.price ?? row.price) ?? 0, zeroConfirmed, zeroReason };
            next.price = extra.roomReservation.price;
            if (mentions(next, 'programBasePrice')) setMoney(next, 'programBasePrice', next.price);
        }
        await restoreDishes(extra, savedDishes, catalogPrice);
    }
    for (const holder of [next, extraOf(next)]) {
        for (const key of ['bookingPackage', 'booking_package']) {
            if (!isObject(holder[key])) continue;
            holder[key] = copy ? { ...holder[key] } : restorePackage(holder[key], savedPackage, { sameProgramme });
            await restoreDishes(holder[key], savedDishes, catalogPrice);
        }
    }
    await restoreDishes(next, savedDishes, catalogPrice);
    if (copy) return next;

    if (mentions(next, 'clientPinataServicePrice') && clean(row.pinata_mode) === 'client' && row.client_pinata_service_price !== null) {
        setMoney(next, 'clientPinataServicePrice', money(row.client_pinata_service_price));
    }
    if (sameProgramme) {
        const hasPackage = Object.keys(savedPackage).length > 0;
        const pricesProgramme = mentions(next, 'programBasePrice') || (mentions(next, 'price') && hasPackage);
        if (mentions(next, 'price')) next.price = row.price;
        if (pricesProgramme) setMoney(next, 'programBasePrice', storedMoney(row).programme);
    }
    return next;
}

function setMoney(target, key, value) {
    delete target[snake(key)];
    target[key] = value;
}

async function savedBooking(queryable, id, businessContext) {
    const { rows: [row] } = await queryable.query("SELECT * FROM bookings WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2",
        [clean(id), businessContext || 'event_genix']);
    return row || null;
}

/** A new booking that the form made out of a saved one, `sumsFromBookingId`. Other new bookings are left as they are. */
async function keepCopiedSums(queryable, booking, { user, businessContext } = {}) {
    if (!isObject(booking) || !('sumsFromBookingId' in booking)) return booking;
    const { sumsFromBookingId, ...created } = booking;
    if (!clean(sumsFromBookingId) || seesSums(user)) return created;
    const row = await savedBooking(queryable, sumsFromBookingId, businessContext);
    return keepHiddenSums(queryable, created, row, { user, businessContext, copy: true });
}

/**
 * The price of a repeated booking: the one of the booking it repeats or of the saved template, otherwise of the catalogue.
 * `saved` has the sums under the names of the request.
 */
async function keepRepeatedSums(queryable, template, saved, { user, businessContext } = {}) {
    if (seesSums(user)) return template;
    const { sumsFromBookingId, ...next } = template;
    let source = saved;
    if (!source && clean(sumsFromBookingId)) {
        const row = await savedBooking(queryable, sumsFromBookingId, businessContext);
        source = row && { productId: row.program_id, price: row.price, pinataMode: row.pinata_mode,
            clientPinataServicePrice: row.client_pinata_service_price, notes: row.notes, extraData: extraOf(row) };
    }
    if (source && clean(source.productId) === clean(next.productId)) {
        for (const key of ['notes', 'extraData']) if (next[key]) next[key] = restoreTexts(next[key], source[key]);
        next.price = source.price;
        if (clean(next.pinataMode) === 'client' && clean(source.pinataMode) === 'client') next.clientPinataServicePrice = source.clientPinataServicePrice;
        return next;
    }
    const product = await resolveProductEffectivePrice(queryable, next.productId, { businessContext, priceDate: next.startDate });
    const price = money(product?.price);
    if (price) next.price = product.isPerChild && Number(next.kidsCount) > 0 ? money(price * Number(next.kidsCount)) : price;
    return next;
}

/** The dishes that were really eaten, with the prices of the saved menu. */
async function keepHiddenDishPrices(queryable, dishes, row, { user, businessContext } = {}) {
    if (!Array.isArray(dishes) || seesSums(user)) return dishes;
    return dishesWithSums(restoreTexts(dishes, dishesOf(row)), dishesOf(row), catalogPrices(queryable, { businessContext, priceDate: row.date }));
}

module.exports = { keepCopiedSums, keepHiddenDishPrices, keepHiddenSums, keepRepeatedSums, seesSums };
