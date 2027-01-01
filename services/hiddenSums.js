'use strict';

/*
 * A person without `view_revenue` edits a booking whose sums the server has hidden from them, so their request brings no
 * sums, or zeros that the form put into the empty places. This module puts the saved sums back before the request is
 * priced: from there on it is the request that a person who sees the sums would have sent.
 */

const { isDeepStrictEqual } = require('node:util');
const { clean, extraOf, hasProgramme, mentions, money, packageOf, plain, read, snake, storedMoney, withoutTravelFee, workspaceOf } = require('../js/booking-form-parts');
const { resolveCapability } = require('./accountAccessPolicy');
const { isPinataInForm } = require('./pinataMode');
const { resolveProductEffectivePrice } = require('./productPricing');
const { HIDDEN_SUM_TEXT, redactMoneyText, redactRevenueFields, sumsInText } = require('./revenueAccessPolicy');

const DISH_PRICE_FIELDS = ['unitPrice', 'unit_price', 'price', 'subtotal'];
const DISH_PRODUCT_FIELDS = ['productId', 'product_id', 'sourceItemId'];
const PINATA_MARKS = ['pinataMode', 'pinataNumber', 'pinataFiller', 'pinataFillerNumber', 'clientPinataServicePrice', 'clientPinataServiceNote'];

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
    return sent.replaceAll(HIDDEN_SUM_TEXT, (mark, at) => {
        const sum = found[index++];
        // Together with the digits before it such a sum would be read as another one.
        return !sum || (/^[₴$€]/.test(sum) && /\d\s*$/.test(sent.slice(0, at))) ? mark : sum;
    });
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

const commentsOf = row => plain(workspaceOf(row).comments);

/**
 * The saved texts of a booking under the names that a request gives them. The form sends the dishes and the events beside
 * the package. It shows `notes` where a comment is empty and the other way round, and a programme that moves into the main
 * booking brings its comment from one of the `others`. So a comment is looked for first by its own words.
 */
function savedTexts(sent, row, others = []) {
    const extra = extraOf(row);
    const bookingPackage = packageOf(row);
    const own = commentsOf(row);
    const textFor = (text, texts) => texts.find(saved => typeof saved === 'string' && redactMoneyText(saved).trim() === clean(text))
        ?? texts.find(saved => typeof saved === 'string' && sumsInText(saved).length);
    const all = [row, ...others].flatMap(item => [...Object.values(commentsOf(item)), item.notes]);
    const comments = Object.fromEntries(Object.entries(commentsOf(sent)).map(([type, text]) => [type, textFor(text, [own[type], row.notes, ...all])]));
    const beside = { menuPositions: dishesOf(row), serviceEvents: read(bookingPackage, 'serviceEvents') || extra.serviceEvents, bookingPackage };
    const columns = Object.fromEntries(['label', 'groupName', 'programName', 'banquetMenu', 'costume', 'clientPinataServiceNote']
        .map(key => [key, row[snake(key)]]));
    const extraData = { ...beside, ...extra, bookingWorkspace: { ...workspaceOf(row), comments } };
    return { ...columns, ...extraData, ...beside, notes: textFor(sent.notes, [row.notes, ...Object.values(own)]), extraData };
}

/** A part that came back exactly as it was shown is the saved part. */
const unchanged = (sent, saved) => saved !== undefined && isDeepStrictEqual(sent, JSON.parse(JSON.stringify(redactRevenueFields(saved))));

/** The first name of a field that says something: the package reads the dishes of a request in the same way. */
const firstOf = (source, ...keys) => keys.map(key => clean(source?.[key])).find(Boolean) || '';

const dishOf = dish => ({
    id: firstOf(dish, 'id', 'lineId', 'uid'), product: firstOf(dish, ...DISH_PRODUCT_FIELDS),
    title: firstOf(dish, 'title', 'label', 'name', 'productName'), quantity: Number(dish?.quantity ?? dish?.qty ?? 1)
});

/** A dish that came back without its product is still the saved one while its line or its name says so. */
function savedDish(dish, saved) {
    return saved.find(item => item.id && item.id === dish.id && (!dish.product || item.product === dish.product))
        || saved.find(item => (dish.product ? item.product === dish.product : item.title === dish.title));
}

/** The saved dish keeps its price, a new one takes the price of the catalogue; without one the typed price counts. */
async function dishesWithSums(sent, savedDishes, catalogPrice) {
    const saved = savedDishes.map(row => ({ ...dishOf(row), row }));
    const dishes = [];
    for (const raw of sent) {
        const dish = dishOf(raw);
        let same = savedDish(dish, saved);
        const offered = !same && dish.product ? await catalogPrice(dish.product) : null;
        if (!same && dish.product && offered === null) same = savedDish({ ...dish, product: '' }, saved);
        const price = same ? money(read(same.row, 'unitPrice') ?? same.row.price) ?? 0 : offered;
        if (!isObject(raw) || price === null) {
            dishes.push(raw);
            continue;
        }
        const kept = Object.fromEntries(Object.entries(raw).filter(([key]) => ![...DISH_PRICE_FIELDS, ...DISH_PRODUCT_FIELDS].includes(key)));
        const product = same ? same.product : dish.product;
        if (product) kept.productId = product;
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
    delete kept.program_base_price;
    if (!sameProgramme && mentions(sent, 'programBasePrice')) kept.programBasePrice = 0;
    for (const [key, value] of Object.entries(saved)) {
        if (/^ticket/i.test(key) || /^menu_?positions$/i.test(key)) continue;
        if (!(key in shown)) {
            if (sameProgramme || !/^program_?base_?price$/i.test(key)) setField(kept, key, value);
        } else if (key in sent && unchanged(sent[key], value)) kept[key] = value;
    }
    return kept;
}

/**
 * Another programme of the catalogue has a price of its own, and a programme may be taken off. Any other programme of a
 * request has no price that the server knows: the booking stays with the programme that it has.
 */
async function keepProgramme(queryable, next, row, { businessContext, priceDate }) {
    const before = clean(row.program_id);
    const after = mentions(next, 'programId') ? firstOf(next, 'programId', 'program_id') : before;
    const offered = after && after !== before ? await resolveProductEffectivePrice(queryable, after, { businessContext, priceDate }) : null;
    const code = firstOf(next, 'programCode', 'program_code');
    const removed = Boolean(!after && before && code) && !hasProgramme({ programCode: code });
    const same = !removed && money(offered?.price) === null;
    const programId = same ? row.program_id : after || null;
    if (mentions(next, 'programId')) setField(next, 'programId', programId);
    if (removed) for (const key of ['price', 'programBasePrice']) if (mentions(next, key)) setField(next, key, 0);
    await keepPinataMarks(queryable, next, same ? row : null, programId, businessContext);
    return same;
}

/** Only a pinata can be the client's own, with a price by hand, or be left out for nothing. */
async function keepPinataMarks(queryable, next, row, programId, businessContext) {
    const { rows: [product] } = programId ? await queryable.query(
        "SELECT id, category, code, label, name FROM products WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2",
        [programId, businessContext || 'event_genix']
    ) : { rows: [] };
    if (product && isPinataInForm(product)) return;
    for (const mark of PINATA_MARKS) if (mentions(next, mark)) setField(next, mark, row?.[snake(mark)] ?? (mark === 'pinataMode' ? 'none' : null));
    if (clean(next.category).toLowerCase() === 'pinata') next.category = (row || product)?.category || 'custom';
}

/**
 * The minimum of a menu is a sum too: the saved menu keeps the one that it was booked with. A menu that is counted in
 * another way from now on gets its minimum from the rules of the server.
 */
function keepMenuWorkflow(next, holders, saved) {
    const sent = [next, ...holders].map(holder => plain(read(holder, 'menuWorkflow'))).filter(item => Object.keys(item).length);
    const mode = clean(sent.find(item => clean(item.mode))?.mode) || clean(saved.mode);
    const same = mode === clean(saved.mode);
    const asked = () => Object.fromEntries(['mode', 'status'].filter(key => clean(sent[0]?.[key])).map(key => [key, sent[0][key]]));
    for (const holder of holders) {
        if (saved.mode) setField(holder, 'menuWorkflow', saved);
        else if (mentions(holder, 'menuWorkflow') && read(holder, 'menuWorkflow')) setField(holder, 'menuWorkflow', asked());
    }
    if (saved.mode && !same) setField(next, 'menuWorkflow', { ...asked(), mode });
    else if (read(next, 'menuWorkflow')) setField(next, 'menuWorkflow', saved.mode ? saved : asked());
}

/**
 * Returns the request with the sums of the `saved` booking, without its travel fee: that one is never counted from a request.
 *
 * `others`: the other programmes of the banquet.
 * `copy`: the request makes a new booking out of `saved`. It takes the prices of its dishes and of its rented room, as the
 * form of a person who sees them does, while a programme of a new booking is priced by the catalogue.
 */
async function keepHiddenSums(queryable, patch, saved, { user, businessContext, copy = false, others } = {}) {
    if (!isObject(patch) || !saved || seesSums(user)) return patch;
    const row = withoutTravelFee(saved);
    const savedExtra = extraOf(row);
    const savedPackage = packageOf(row);
    const next = restoreTexts(patch, savedTexts(patch, row, others));
    const priceDate = next.date || row.date;
    const sameProgramme = copy || await keepProgramme(queryable, next, row, { businessContext, priceDate });
    const catalogPrice = catalogPrices(queryable, { businessContext, priceDate });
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
            if (mentions(next, 'programBasePrice')) setField(next, 'programBasePrice', next.price);
        }
        await restoreDishes(extra, savedDishes, catalogPrice);
    }
    const packages = [];
    for (const holder of [next, extraOf(next)]) {
        for (const key of ['bookingPackage', 'booking_package']) {
            if (!isObject(holder[key])) continue;
            holder[key] = copy ? { ...holder[key] } : restorePackage(holder[key], savedPackage, { sameProgramme });
            await restoreDishes(holder[key], savedDishes, catalogPrice);
            packages.push(holder[key]);
        }
    }
    await restoreDishes(next, savedDishes, catalogPrice);
    keepMenuWorkflow(next, packages, copy ? {} : plain(read(savedPackage, 'menuWorkflow')));
    if (copy) return next;

    if (mentions(next, 'clientPinataServicePrice') && clean(row.pinata_mode) === 'client' && row.client_pinata_service_price !== null) {
        setField(next, 'clientPinataServicePrice', money(row.client_pinata_service_price));
    }
    if (sameProgramme) {
        const hasPackage = Object.keys(savedPackage).length > 0;
        const pricesProgramme = mentions(next, 'programBasePrice') || (mentions(next, 'price') && hasPackage);
        if (mentions(next, 'price')) next.price = row.price;
        if (pricesProgramme) setField(next, 'programBasePrice', storedMoney(row).programme);
    }
    return next;
}

function setField(target, key, value) {
    delete target[snake(key)];
    target[key] = value;
}

async function savedBooking(queryable, id, businessContext) {
    const { rows: [row] } = await queryable.query("SELECT * FROM bookings WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2",
        [clean(id), businessContext || 'event_genix']);
    return row ? withoutTravelFee(row) : null;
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
 */
async function keepRepeatedSums(queryable, template, saved, { user, businessContext } = {}) {
    if (seesSums(user)) return template;
    const { sumsFromBookingId, ...next } = template;
    // A saved template has the names of the request.
    let row = saved && { ...Object.fromEntries(PINATA_MARKS.map(mark => [snake(mark), saved[mark]])),
        program_id: saved.productId, program_name: saved.productName, label: saved.productLabel, category: saved.category, price: saved.price,
        costume: saved.costume, group_name: saved.groupName, notes: saved.notes, extra_data: saved.extraData };
    if (!row && clean(sumsFromBookingId)) row = await savedBooking(queryable, sumsFromBookingId, businessContext);
    const product = await resolveProductEffectivePrice(queryable, next.productId, { businessContext, priceDate: next.startDate || saved?.startDate });
    const price = money(product?.price);
    // Without a programme of the catalogue the template stays with the one that it has.
    if (saved && price === null) next.productId = saved.productId;
    const same = row && clean(row.program_id) === clean(next.productId);
    await keepPinataMarks(queryable, next, same ? row : null, clean(next.productId), businessContext);
    if (row) {
        const texts = savedTexts(next, row);
        Object.assign(next, restoreTexts(next, { ...texts, productName: texts.programName, productLabel: texts.label }));
    }
    if (same) {
        next.price = row.price;
        if (clean(next.pinataMode) === 'client' && clean(row.pinata_mode) === 'client') next.clientPinataServicePrice = row.client_pinata_service_price;
        return next;
    }
    if (price === null) next.price = null;
    else next.price = product.isPerChild && Number(next.kidsCount) > 0 ? money(price * Number(next.kidsCount)) : price;
    return next;
}

/** The dishes that were really eaten, with the prices of the saved menu. */
async function keepHiddenDishPrices(queryable, dishes, row, { user, businessContext } = {}) {
    if (!Array.isArray(dishes) || seesSums(user)) return dishes;
    return dishesWithSums(restoreTexts(dishes, dishesOf(row)), dishesOf(row), catalogPrices(queryable, { businessContext, priceDate: row.date }));
}

module.exports = { keepCopiedSums, keepHiddenDishPrices, keepHiddenSums, keepRepeatedSums, seesSums };
