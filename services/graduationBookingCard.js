'use strict';

// An agreed graduation keeps the terms written in it: price, length, guests, kitchen text and segments.
// The same rules serve the booking card (routes/bookings.js) and the banquet group (services/banquetGroups.js).

const { isDeepStrictEqual } = require('node:util');
const { validateDate, validateTime } = require('./booking');

const TIMED_LISTS = ['serviceTiming', 'graduationTimelineItems', 'graduationSegments', 'graduationPackageSegments'];
const TIME_FIELDS = ['eventStartTime', 'eventEndTime', 'startTime', 'endTime'];
const CARD_FIELDS = ['date', 'time', 'kidsCount', 'notes', 'room', 'roomResourceId', 'customerId'];

const clean = value => String(value ?? '').trim();
const day = value => clean(value).slice(0, 10);
const statusOf = row => clean(row?.status).toLowerCase() || 'confirmed';
const clock = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

// A graduation from the catalog has a program and is priced like any other program.
// An agreed one has none: its price came from a quote or was agreed with the client.
function isAgreedGraduation(row = {}) {
    return clean(row?.category).toLowerCase() === 'graduation' && !clean(row.program_id ?? row.programId);
}

function graduationExtra(row = {}) {
    const raw = row.extra_data ?? row.extraData;
    if (!raw) return {};
    if (typeof raw === 'object') return structuredClone(raw);
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

// The slot moved: the segments move with it, their length and order stay.
// Returns false when a segment would leave the day.
function moveGraduationExtra(row, extra, { date, time, room, roomResourceId } = {}) {
    if (date !== undefined && Object.hasOwn(extra, 'eventDate')) extra.eventDate = date;
    if (time !== undefined && clean(time) !== clean(row.time)) {
        const delta = clock(time) - clock(row.time);
        for (const item of [extra, ...TIMED_LISTS.flatMap(key => Array.isArray(extra[key]) ? extra[key] : [])]) {
            for (const key of TIME_FIELDS) {
                const value = item?.[key];
                if (!value || !/^\d{2}:\d{2}/.test(value)) continue;
                const minutes = clock(value) + delta;
                if (minutes < 0 || minutes > 1440) return false;
                item[key] = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}${value.slice(5)}`;
            }
        }
    }
    if (roomResourceId !== undefined) {
        for (const segment of TIMED_LISTS.flatMap(key => Array.isArray(extra[key]) ? extra[key] : [])) {
            if (!segment || (segment.bookingId && segment.bookingId !== row.id)) continue;
            const resource = segment.roomResourceId || segment.room_resource_id;
            if (!resource || resource !== row.room_resource_id) continue;
            if (segment.roomResourceId) segment.roomResourceId = roomResourceId;
            if (segment.room_resource_id) segment.room_resource_id = roomResourceId;
            if (segment.room === row.room) segment.room = room;
        }
    }
    return true;
}

// Only fields from the graduation card are accepted. Existing PUT guards, locks,
// customer scope, version check, history and conflict policy still apply.
function graduationCardInput(old, patch, { canUseCustomers = () => false } = {}) {
    const invalid = error => ({ error, status: 400 });
    if (old.category !== 'graduation' || old.status === 'cancelled') {
        return { status: 409, error: 'Стан випускного змінився. Оновіть бронювання.' };
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length
        || Object.keys(patch).some(key => !CARD_FIELDS.includes(key))) return invalid('Перевірте зміни випускного');
    const has = key => Object.hasOwn(patch, key);
    if (has('customerId')) {
        if (!canUseCustomers()) return { status: 403, error: 'Немає доступу до клієнтів' };
        if (!Number.isSafeInteger(patch.customerId) || patch.customerId < 1) return invalid('Виберіть чинного клієнта');
    }
    if (has('kidsCount') && (!Number.isSafeInteger(patch.kidsCount) || patch.kidsCount < 1)) return invalid('Перевірте кількість дітей');
    if (has('notes') && (typeof patch.notes !== 'string' || patch.notes.length > 2000)) return invalid('Перевірте примітку');
    if ((has('room') || has('roomResourceId')) && (![patch.room, patch.roomResourceId].every(v => typeof v === 'string' && v.trim()))) {
        return invalid('Виберіть кімнату з переліку');
    }
    if (has('date') && (typeof patch.date !== 'string' || !validateDate(patch.date))) return invalid('Перевірте дату');
    if (has('time') && (typeof patch.time !== 'string' || !validateTime(patch.time))) return invalid('Перевірте час');
    const extra = graduationExtra(old);
    if (has('kidsCount')) extra.kidsCount = patch.kidsCount;
    if (has('notes')) writeGraduationNote(old, extra, patch.notes);
    if (!moveGraduationExtra(old, extra, patch)) return invalid('Сегмент виходить за межі дня');
    return { data: {
        date: old.date, time: old.time, notes: old.notes, groupName: old.group_name, costume: old.costume,
        paymentMethod: old.payment_method, ...patch, extraData: extra
    } };
}

function writeGraduationNote(row, extra, notes) {
    const workspace = extra.bookingWorkspace || extra.booking_workspace;
    if (!workspace?.comments) return;
    const kitchen = workspace.kitchen || ['kitchen_only', 'event_kitchen'].includes(workspace.scenario);
    const key = kitchen ? 'kitchen' : workspace.hasEvent !== false && (row.program_id || row.program_name) ? 'activity' : 'internal';
    workspace.comments[key] = notes || null;
}

const sameRoom = (row, place) => clean(row.room_resource_id) && clean(place.roomResourceId)
    ? clean(row.room_resource_id) === clean(place.roomResourceId)
    : clean(row.room) === clean(place.room);

// What an agreed graduation takes from its banquet: the day, the common room, a missing client and the status.
// Nothing else in it changes. `ambiguous` means a person has to decide first.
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

// The row with a patch in it, in the shape of a mapped booking. Null when a segment would leave the day.
function patchedGraduation(row, booking, patch) {
    const extraData = graduationExtra(row);
    if (Object.hasOwn(patch, 'kidsCount')) extraData.kidsCount = patch.kidsCount;
    if (Object.hasOwn(patch, 'notes')) writeGraduationNote(row, extraData, patch.notes);
    if (!moveGraduationExtra(row, extraData, patch)) return null;
    return { ...booking, ...patch, extraData };
}

const SHARED_FIELDS = new Set(['date', 'room', 'roomResourceId', 'room_resource_id', 'customerId', 'customer_id', 'customer',
    'status', 'notes', 'groupName', 'group_name', 'deposit', 'banquetDeposit', 'bookingDeposit', 'depositData']);
const TECHNICAL_FIELDS = new Set(['id', 'bookingId', 'booking_id', 'createdBy', 'created_by', 'createdAt', 'created_at', 'updatedAt',
    'updated_at', 'updatedAtVersion', 'businessContext', 'business_context', 'linkedTo', 'linked_to', 'skipNotification']);
const empty = value => value === undefined || value === null || value === '';

// The banquet form sends a whole booking. For an agreed graduation only the shared fields may differ
// from what is saved: `refused` lists every other field that the form would have rewritten.
function splitBanquetPatch(booking, patch = {}) {
    const shared = {};
    const refused = [];
    for (const [key, value] of Object.entries(patch)) {
        if (TECHNICAL_FIELDS.has(key)) continue;
        if (SHARED_FIELDS.has(key)) {
            shared[key] = value;
            continue;
        }
        const saved = booking[key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())];
        const same = (empty(value) && empty(saved)) || isDeepStrictEqual(value, saved)
            || (!empty(value) && !empty(saved) && typeof value !== 'object' && String(value) === String(saved));
        if (!same) refused.push(key);
    }
    return { shared, refused };
}

module.exports = {
    followBanquet,
    graduationCardInput,
    graduationExtra,
    isAgreedGraduation,
    moveGraduationExtra,
    patchedGraduation,
    splitBanquetPatch
};
