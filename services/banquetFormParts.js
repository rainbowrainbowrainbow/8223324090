'use strict';

// A party can hold programmes and a kitchen, in one booking or in several bookings of a banquet, while the booking
// form shows only some of it: «Свята» shows the programmes, «Кімнати» shows the kitchen when that module is on.
// A save never changes a part that the person did not see.

const { isCustomProgramCategory } = require('../js/timeline-interaction-model');
const { AdmissionTicketError, readAdmissionTicketSnapshot } = require('./admissionTickets');
const { resolveProductEffectivePrice } = require('./productPricing');

const BANQUET_SERVICE_LINE_ID = 'banquet-service';
const CODES_WITHOUT_PROGRAMME = new Set(['KITCHEN', 'LEAD', 'CLOSED', 'LESSON', 'ROOM_RESERVE', 'ROOM_RENTAL']);
const PROGRAMME_CATEGORIES = new Set([
    'activity', 'animation', 'show', 'quest', 'masterclass', 'workshop', 'pinata', 'photo', 'graduation'
]);

// Everything that is not listed here is shared: the day, the time, the room, the client, the status, the name.
const PROGRAMME_FIELDS = [
    'lineId', 'lineName', 'resourceId', 'resourceType', 'programId', 'programCode', 'programName', 'label', 'category',
    'duration', 'hosts', 'secondAnimator', 'secondAnimatorLineId', 'secondAnimatorLineName', 'pinataMode', 'pinataNumber',
    'pinataFillerNumber', 'pinataFiller', 'clientPinataServicePrice', 'clientPinataServiceNote', 'costume', 'extraHost'
];
const PROGRAMME_EXTRA = ['pinataCatalogQuote', 'tshirt_sizes', 'timelineIdentity', 'multiActivity', 'multi_activity'];
const KITCHEN_COUNTS = ['banquetGuests', 'banquetAdults', 'banquetTables', 'banquetMenu'];
const KITCHEN_LISTS = ['menuPositions', 'serviceEvents', 'ticketQuantities', 'ticketLines'];
const KITCHEN_FIELDS = [
    ...KITCHEN_COUNTS, ...KITCHEN_LISTS, 'ticketQuote', 'convertLegacy', 'menuWorkflow', 'bookingPackage',
    'deposit', 'banquetDeposit'
];
const KITCHEN_EXTRA = ['bookingPackage', 'booking_package', 'menuPositions', 'serviceEvents'];
const COMMENT_TYPES = ['kitchen', 'activity', 'internal'];

const snake = key => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const clean = value => String(value ?? '').trim();
const mentions = (value, key) => Object.prototype.hasOwnProperty.call(value, key) || Object.prototype.hasOwnProperty.call(value, snake(key));
const read = (value, key) => value[key] ?? value[snake(key)];

function plain(value) {
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            return {};
        }
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const extraOf = booking => plain(booking?.extraData ?? booking?.extra_data);
const packageOf = booking => {
    const extra = extraOf(booking);
    return plain(booking?.bookingPackage ?? booking?.booking_package ?? extra.bookingPackage ?? extra.booking_package);
};
const workspaceOf = booking => {
    const extra = extraOf(booking);
    return plain(extra.bookingWorkspace ?? extra.booking_workspace);
};

function money(value) {
    const amount = value === null || value === undefined || value === '' ? NaN : Number(value);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

function hasProgramme(booking = {}) {
    if (clean(read(booking, 'programId'))) return true;
    const code = clean(read(booking, 'programCode')).toUpperCase();
    if (CODES_WITHOUT_PROGRAMME.has(code) || clean(read(booking, 'lineId')) === BANQUET_SERVICE_LINE_ID) return false;
    const category = clean(booking.category).toLowerCase();
    return Boolean(code) || PROGRAMME_CATEGORIES.has(category) || isCustomProgramCategory(category);
}

function carriesKitchen(booking = {}) {
    const extra = extraOf(booking);
    const saved = packageOf(booking);
    return KITCHEN_COUNTS.some(key => clean(read(booking, key)) !== '')
        || [booking, saved, extra].some(source => KITCHEN_LISTS.some(key => read(source, key)?.length > 0))
        || [booking, saved].some(source => ['menuWorkflow', 'entryCharge'].some(key => Object.keys(plain(read(source, key))).length > 0))
        || read(booking, 'convertLegacy') === true;
}

// The current form says what it showed. A tab that was opened before this rule does not: see shownInOldForm.
function readShownParts(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return {
        programme: value.programs === true,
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
        programme: !mentions(patch, 'programId') || hasProgramme(patch) || Boolean(extraOf(patch).roomReservation),
        kitchen: !kitchenMentioned || carriesKitchen(patch) || scenario === 'kitchen_only' || scenario === 'event_kitchen',
        comment: null
    };
}

// What a stored booking holds although the person did not see it.
function hiddenParts(row, shown) {
    return {
        programme: !shown.programme && hasProgramme(row),
        kitchen: !shown.kitchen && carriesKitchen(row)
    };
}

// The form shows one comment of three. An empty one replaces the saved text only when the person saw it.
function keepComments(row, patch, shown, extra) {
    const incoming = workspaceOf(patch);
    if (!Object.keys(incoming).length) return;
    const stored = workspaceOf(row);
    const hidden = hiddenParts(row, shown);
    const comments = { ...plain(incoming.comments) };
    for (const type of COMMENT_TYPES) {
        const saved = clean(plain(stored.comments)[type]);
        if (saved && !clean(comments[type]) && shown.comment !== type && shown.comment !== 'all') comments[type] = saved;
    }
    delete extra.booking_workspace;
    delete extra.bookingWorkspace;
    if (!hidden.programme && !hidden.kitchen) extra.bookingWorkspace = { ...incoming, comments };
    else if (Object.keys(stored).length || Object.values(comments).some(Boolean)) extra.bookingWorkspace = { ...stored, comments };
}

// Which prices were on the screen: `base` is the price of the programme or of the rented room, `kitchen` of the menu
// and the tickets.
function pricedParts(row, patch, shown) {
    const hidden = hiddenParts(row, shown);
    const programme = hasProgramme(row) ? !hidden.programme : shown.programme && hasProgramme(patch);
    return {
        programme,
        base: programme || (!hasProgramme(row) && Boolean(extraOf(patch).roomReservation)),
        kitchen: !hidden.kitchen && (carriesKitchen(row) || carriesKitchen(patch))
    };
}

// The patch of a form without the parts that were not on the screen: the stored values stay.
function withoutHiddenParts(row, patch, shown) {
    const kept = { ...patch };
    const hidden = hiddenParts(row, shown);
    const priced = pricedParts(row, patch, shown);
    const drop = keys => keys.forEach(key => {
        delete kept[key];
        delete kept[snake(key)];
    });
    // One column holds the children of a programme and of a kitchen, and one holds the price of both.
    if (hidden.programme || (hidden.kitchen && !priced.programme)) drop(['kidsCount']);
    if (hidden.programme || (hidden.kitchen && !priced.base)) drop(['price', 'programBasePrice']);
    if (hidden.programme) drop(PROGRAMME_FIELDS);
    if (hidden.kitchen) drop(KITCHEN_FIELDS);

    if (mentions(patch, 'extraData')) {
        const extra = { ...extraOf(patch) };
        if (hidden.programme) PROGRAMME_EXTRA.forEach(key => delete extra[key]);
        if (hidden.kitchen) KITCHEN_EXTRA.forEach(key => delete extra[key]);
        keepComments(row, patch, shown, extra);
        delete kept.extra_data;
        kept.extraData = extra;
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
