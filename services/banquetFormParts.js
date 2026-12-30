'use strict';

// The server side of js/booking-form-parts.js: what an edit form showed, and the money, the tickets and the place of the
// parts of a party that it did not show.

const { AdmissionTicketError, readAdmissionTicketSnapshot } = require('./admissionTickets');
const { resolveProductEffectivePrice } = require('./productPricing');
const {
    COMMENT_TYPES,
    KITCHEN_COUNTS,
    KITCHEN_FIELDS,
    carriesKitchen,
    clean,
    extraOf,
    hasProgramme,
    hiddenParts,
    mentions,
    packageOf,
    plain,
    pricedParts,
    read,
    rentsRoom,
    snake,
    withoutHiddenParts: withoutHiddenFields,
    workspaceOf
} = require('../js/booking-form-parts');

function money(value) {
    const amount = value === null || value === undefined || value === '' ? NaN : Number(value);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

// The current form says what it showed. A tab that was opened before this rule does not: see shownInOldForm.
function readShownParts(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return {
        programme: value.programme === true,
        kitchen: value.kitchen === true,
        comment: [...COMMENT_TYPES, 'all'].includes(value.comment) ? value.comment : null
    };
}

// The old form always sent the whole booking. Another request says exactly what it wants to change.
const isWholeForm = patch => ['programId', 'programName', 'duration'].every(key => mentions(patch, key));

// The old form left a hidden part empty. While programmes were on its screen, one always had to be chosen; the scenario
// of its workspace names the kitchen.
function shownInOldForm(patch = {}, { whole = isWholeForm(patch), scenario = clean(workspaceOf(patch).scenario) } = {}) {
    if (!whole) return { programme: true, kitchen: true, comment: 'all' };
    const kitchenMentioned = KITCHEN_FIELDS.some(key => mentions(patch, key)) || Object.keys(packageOf(patch)).length > 0;
    return {
        programme: hasProgramme(patch) || rentsRoom(patch),
        kitchen: !kitchenMentioned || carriesKitchen(patch) || scenario === 'kitchen_only' || scenario === 'event_kitchen',
        comment: null,
        oldForm: true
    };
}

// The old form wrote an empty value into every field that it did not have on the screen.
const UNSEEN_IN_OLD_FORM = ['notes', 'groupName', 'paymentMethod'];

function withoutHiddenParts(row, patch, shown) {
    const kept = withoutHiddenFields(row, patch, shown);
    if (!shown.oldForm) return kept;
    for (const key of UNSEEN_IN_OLD_FORM) {
        if ((kept[key] ?? kept[snake(key)] ?? null) !== null) continue;
        delete kept[key];
        delete kept[snake(key)];
    }
    return kept;
}

// The stored money of a booking without its extra host and before its discount.
function storedMoney(row) {
    const saved = packageOf(row);
    const host = money(plain(extraOf(row).extraHost).amount) ?? 0;
    const gross = Math.max(0, money((money(row.original_price ?? row.price) ?? 0) - host));
    const menu = money(read(saved, 'menuChargedSubtotal')) ?? money(read(saved, 'positionsSubtotal')) ?? 0;
    const entry = money(read(saved, 'entrySubtotal')) ?? money(read(saved, 'ticketSubtotal'))
        ?? money(plain(read(saved, 'entryCharge')).subtotal) ?? 0;
    const kitchen = money(menu + entry);
    return { gross, kitchen, programme: money(read(saved, 'programBasePrice')) ?? Math.max(0, money(gross - kitchen)) };
}

// The kitchen was not on the screen: its menu, guests and money are the stored ones. `programme` is the new price of
// the programme, or null when that was hidden too and the whole sum stays.
function keepStoredKitchen(booking, row, programme = null) {
    const { gross, kitchen } = storedMoney(row);
    const { extraHostSubtotal, extra_host_subtotal: legacyHostSubtotal, ...saved } = structuredClone(packageOf(row));
    booking.price = programme === null ? gross : money(programme + kitchen);
    booking.extraData = { ...plain(booking.extraData) };
    delete booking.extraData.booking_package;
    delete booking.extraData.bookingPackage;
    if (Object.keys(saved).length) {
        const recalculated = programme !== null || extraHostSubtotal !== undefined || legacyHostSubtotal !== undefined;
        booking.extraData.bookingPackage = {
            ...saved,
            ...(programme === null ? {} : { programBasePrice: programme }),
            ...(recalculated ? { finalTotal: booking.price } : {})
        };
    }
    for (const key of KITCHEN_COUNTS) booking[key] = row[snake(key)] ?? null;
    return booking;
}

function sameProgramme(row, booking) {
    return clean(row.program_id) === clean(booking.programId)
        && Number(row.kids_count || 0) === Number(booking.kidsCount || 0)
        && Number(row.duration || 0) === Number(booking.duration || 0);
}

// Prices a saved booking when the form showed only a part of it. The agreed money of the other part stays, also when
// the catalogue has changed since. `priceProgramme` and `pricePackage` are the ordinary steps of the caller.
async function priceShownParts(booking, row, patch, shown, { priceProgramme, pricePackage }) {
    const stored = storedMoney(row);
    const priced = pricedParts(row, patch, shown);
    if (priced.base) {
        // With the kitchen off the screen, the price in the form is the price of the programme alone.
        const sent = mentions(patch, 'programBasePrice') ? read(patch, 'programBasePrice')
            : mentions(patch, 'price') ? booking.price : stored.programme;
        booking.programBasePrice = money(sent) ?? stored.programme;
        const snapshot = await priceProgramme();
        const splitUnknown = money(read(packageOf(row), 'programBasePrice')) === null;
        keepStoredKitchen(booking, row, splitUnknown && sameProgramme(row, booking) ? stored.programme : booking.programBasePrice);
        return snapshot || null;
    }
    booking.programBasePrice = stored.programme;
    if (!priced.kitchen) {
        keepStoredKitchen(booking, row);
        return null;
    }
    booking.price = stored.programme;
    await pricePackage();
    return null;
}

// A discount is counted again after every save, so a programme that nobody saw still needs its catalogue category.
async function hiddenProgrammeSnapshot(queryable, row, businessContext) {
    if (!extraOf(row).promotion && !row.discount_code_id) return null;
    const product = await resolveProductEffectivePrice(queryable, row.program_id, { priceDate: row.date, businessContext });
    return product && { productId: product.productId, productCategory: product.category };
}

// Tickets belong to the kitchen and are counted by its guests. A programme in the same booking keeps its own children.
async function quoteShownTickets(booking, row, shown, quote) {
    const hidden = hiddenParts(row, shown);
    if (hidden.kitchen) {
        const moved = day(booking.date) !== day(row.date) || clean(booking.roomResourceId) !== clean(row.room_resource_id);
        if (moved && readAdmissionTicketSnapshot(row)?.kind === 'v3') {
            throw new AdmissionTicketError('У цьому святі є вхідні квитки. Дату й кімнату змініть у картці кухні: там квитки перерахуються.', {
                status: 409, code: 'TICKET_FULL_EDIT_REQUIRED', details: { bookingId: row.id }
            });
        }
        return { applied: false, quote: null, preserveNoTicketPackage: false };
    }
    const children = booking.kidsCount;
    if (hidden.programme && mentions(booking, 'ticketQuantities')) booking.kidsCount = booking.banquetGuests ?? null;
    const resolution = await quote();
    if (hidden.programme || (resolution.preserved && hasProgramme(row))) booking.kidsCount = children;
    return resolution;
}

const day = value => clean(value).slice(0, 10);
const statusOf = booking => clean(booking.status).toLowerCase() || 'confirmed';
const sameRoom = (row, place) => (clean(row.room_resource_id) && clean(place.roomResourceId)
    ? clean(row.room_resource_id) === clean(place.roomResourceId)
    : clean(row.room) === clean(place.room));

// What a booking of a banquet takes from the banquet when nobody edits the booking itself: the day, the common room,
// a missing client and the status. `ambiguous` means a person has to decide first.
function followBanquet(row, { from, to, status = null } = {}) {
    const patch = {};
    if (day(from.date) !== day(to.date)) {
        if (day(row.date) !== day(from.date)) return { ambiguous: 'date' };
        patch.date = day(to.date);
    }
    const roomMoved = clean(from.roomResourceId) !== clean(to.roomResourceId) || clean(from.room) !== clean(to.room);
    if (roomMoved && sameRoom(row, from)) {
        patch.room = to.room;
        patch.roomResourceId = to.roomResourceId || null;
    }
    if (!row.customer_id && to.customerId) patch.customerId = to.customerId;
    const next = status || (statusOf(row) === statusOf(from) ? statusOf(to) : statusOf(row));
    if (next !== statusOf(row)) patch.status = next;
    return { patch };
}

module.exports = {
    carriesKitchen,
    followBanquet,
    hasProgramme,
    hiddenParts,
    hiddenProgrammeSnapshot,
    isWholeForm,
    keepStoredKitchen,
    mentions,
    pricedParts,
    priceShownParts,
    quoteShownTickets,
    readShownParts,
    sameRoom,
    shownInOldForm,
    storedMoney,
    withoutHiddenParts
};
