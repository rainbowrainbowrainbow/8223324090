/**
 * Which parts of a party an edit may change.
 *
 * A party can hold programmes and a kitchen, in one booking or in several bookings of a banquet, while the booking form
 * shows only some of it: «Свята» shows the programmes, «Кімнати» shows the kitchen when that module is on. The form
 * says what it showed (`shown`) and leaves the rest out; the server filters every request by the same rules. So a save
 * never changes a part that the person did not see.
 *
 * Reads a booking of the browser (camelCase) and a row of the database (snake_case).
 */
(function bookingFormPartsModule(root, factory) {
    const node = typeof module === 'object' && module.exports;
    const api = factory(node ? require('./timeline-interaction-model') : root.TimelineInteractionModel);
    if (node) module.exports = api;
    else root.BookingFormParts = api;
})(typeof window !== 'undefined' ? window : globalThis, function bookingFormPartsFactory(timelineModel) {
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
        ...KITCHEN_COUNTS, ...KITCHEN_LISTS, 'ticketQuote', 'convertLegacy', 'menuWorkflow', 'bookingPackage'
    ];
    const KITCHEN_EXTRA = ['bookingPackage', 'booking_package', 'menuPositions', 'serviceEvents'];
    const COMMENT_TYPES = ['kitchen', 'activity', 'internal'];

    const snake = key => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
    const clean = value => String(value ?? '').trim();
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
    const mentions = (value, key) => own(value, key) || own(value, snake(key));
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

    // The saved money of the menu and the tickets.
    function storedKitchenTotal(booking) {
        const saved = packageOf(booking);
        const menu = money(read(saved, 'menuChargedSubtotal')) ?? money(read(saved, 'positionsSubtotal')) ?? 0;
        const entry = money(read(saved, 'entrySubtotal')) ?? money(read(saved, 'ticketSubtotal'))
            ?? money(plain(read(saved, 'entryCharge')).subtotal) ?? 0;
        return money(menu + entry);
    }

    function isProgrammeCategory(value) {
        const category = clean(value).toLowerCase();
        return PROGRAMME_CATEGORIES.has(category) || timelineModel.isCustomProgramCategory(category);
    }

    function hasProgramme(booking = {}) {
        if (clean(read(booking, 'programId'))) return true;
        const code = clean(read(booking, 'programCode')).toUpperCase();
        if (CODES_WITHOUT_PROGRAMME.has(code) || clean(read(booking, 'lineId')) === BANQUET_SERVICE_LINE_ID) return false;
        return Boolean(code) || isProgrammeCategory(booking.category);
    }

    function carriesKitchen(booking = {}) {
        const extra = extraOf(booking);
        const saved = packageOf(booking);
        return KITCHEN_COUNTS.some(key => clean(read(booking, key)) !== '')
            || [booking, saved, extra].some(source => KITCHEN_LISTS.some(key => read(source, key)?.length > 0))
            || [booking, saved].some(source => ['menuWorkflow', 'entryCharge'].some(key => Object.keys(plain(read(source, key))).length > 0))
            || read(booking, 'convertLegacy') === true;
    }

    const rentsRoom = booking => Boolean(extraOf(booking).roomReservation);

    // What a saved booking holds although the person did not see it.
    function hiddenParts(saved, shown) {
        return {
            programme: !shown.programme && hasProgramme(saved),
            kitchen: !shown.kitchen && carriesKitchen(saved)
        };
    }

    // Which prices were on the screen: `base` is the price of the programme or of the rented room, `kitchen` of the menu
    // and the tickets.
    function pricedParts(saved, patch, shown) {
        const hidden = hiddenParts(saved, shown);
        const programme = hasProgramme(saved) ? !hidden.programme : shown.programme && hasProgramme(patch);
        return {
            programme,
            base: programme || (!hasProgramme(saved) && rentsRoom(patch)),
            kitchen: !hidden.kitchen && (carriesKitchen(saved) || carriesKitchen(patch))
        };
    }

    // The form shows one comment of three. An empty one replaces the saved text only when the person saw it.
    function keptComments(saved, patch, shown) {
        const comments = { ...plain(workspaceOf(patch).comments) };
        for (const type of COMMENT_TYPES) {
            const text = clean(plain(workspaceOf(saved).comments)[type]);
            if (text && !clean(comments[type]) && shown.comment !== type && shown.comment !== 'all') comments[type] = text;
        }
        return comments;
    }

    // `mode`, `scenario` and `kitchen` describe the kitchen of a booking, the rest of the workspace its programme.
    function keptWorkspace(saved, patch, shown, { hidden, priced }) {
        const stored = workspaceOf(saved);
        const { mode, scenario, kitchen, ...programme } = workspaceOf(patch);
        const comments = keptComments(saved, patch, shown);
        if (!hidden.programme && !hidden.kitchen) return { ...workspaceOf(patch), comments };
        if (hidden.programme || !priced.base) {
            const kept = { ...stored, ...(shown.kitchen && kitchen ? { kitchen } : {}) };
            return Object.keys(kept).length || Object.values(comments).some(Boolean) ? { ...kept, comments } : null;
        }
        return {
            ...programme,
            mode: stored.mode ?? mode,
            scenario: hasProgramme(patch) ? 'event_kitchen' : stored.scenario ?? scenario,
            ...(stored.kitchen ? { kitchen: stored.kitchen } : {}),
            comments
        };
    }

    // The fields of a form without the parts that were not on the screen: there the saved values stay.
    function withoutHiddenParts(saved, patch, shown) {
        const kept = { ...patch };
        const hidden = hiddenParts(saved, shown);
        const priced = pricedParts(saved, patch, shown);
        // Without a programme on the screen the form still names the booking, «Кухня» or «Заявка», and prices it.
        const nameless = hidden.programme || (hidden.kitchen && !priced.base);
        const drop = keys => keys.forEach(key => {
            delete kept[key];
            delete kept[snake(key)];
        });
        if (nameless) drop([...PROGRAMME_FIELDS, 'price', 'programBasePrice']);
        // One column holds the children of a programme and of a kitchen.
        if (hidden.programme || (hidden.kitchen && !priced.programme)) drop(['kidsCount']);
        if (!shown.kitchen) drop(KITCHEN_FIELDS);

        if (mentions(patch, 'extraData')) {
            const extra = { ...extraOf(patch) };
            if (nameless) PROGRAMME_EXTRA.forEach(key => delete extra[key]);
            if (hidden.kitchen) KITCHEN_EXTRA.forEach(key => delete extra[key]);
            if (Object.keys(workspaceOf(patch)).length) {
                delete extra.booking_workspace;
                delete extra.bookingWorkspace;
                const workspace = keptWorkspace(saved, patch, shown, { hidden, priced });
                if (workspace) extra.bookingWorkspace = workspace;
            }
            delete kept.extra_data;
            kept.extraData = extra;
        }
        return kept;
    }

    return {
        COMMENT_TYPES,
        KITCHEN_COUNTS,
        KITCHEN_FIELDS,
        carriesKitchen,
        clean,
        extraOf,
        hasProgramme,
        hiddenParts,
        isProgrammeCategory,
        mentions,
        money,
        packageOf,
        plain,
        pricedParts,
        read,
        rentsRoom,
        snake,
        storedKitchenTotal,
        withoutHiddenParts,
        workspaceOf
    };
});
