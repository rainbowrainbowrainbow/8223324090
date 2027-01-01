'use strict';

/**
 * Where an agency goes for an event, and whether its hosts make it in time. The only reader and writer of
 * booking_visits and of the travel zones. Spec: docs/specs/agency-mode.md.
 * Outside the agency mode every function that a booking write calls returns at once, without a query.
 */
const { resolveCapability } = require('./accountAccessPolicy');
const { getKyivDateStr, isLineConflictBlockingLine, lockBookingConflictResources } = require('./booking');
const { collectedMinorSql } = require('./leadBookingPayment');
const { isAgency } = require('./operatingProfile');
const { DEFAULT_TIMELINE_CONTEXT, normalizeTimelineContext } = require('./timelineContext');
const { settleTravelFee } = require('./travelFee');
const { withoutTravelFee } = require('../js/booking-form-parts');
const { dayStops, roadClashes } = require('./visitRoad');

const ZONES_KEY = 'travel_zones';
const MAX_ZONES = 30;
const MAX_MINUTES = 600;
const MAX_FEE = 1_000_000;
const DEFAULT_SETUP = 30;
const DEFAULT_PACK = 20;
/** A host keeps the address of an own event this many days after it. */
const HOST_ADDRESS_DAYS = 7;
const PLACE_KINDS = Object.freeze({ home: 'Дім', school: 'Садок або школа', cafe: 'Кафе', outdoor: 'Надворі', other: 'Інше місце' });

const can = (user, right) => resolveCapability(user, right, { type: 'action' }).allowed === true;
const seesAddresses = user => can(user, 'bookings.contacts.view');
const seesFee = user => can(user, 'view_revenue');

function refuse(statusCode, code, message, details = null) {
    return Object.assign(new Error(message), { statusCode, status: statusCode, code, publicMessage: message, details });
}

const text = (value, max) => (value === undefined || value === null ? '' : String(value).replace(/\s+/g, ' ').trim().slice(0, max));

function wholeMinutes(value, fallback, label) {
    if (value === undefined || value === null || value === '') return fallback;
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_MINUTES) {
        throw refuse(422, 'VISIT_MINUTES_INVALID', `${label}: вкажіть від 0 до ${MAX_MINUTES} хвилин.`);
    }
    return minutes;
}

function money(value) {
    if (value === undefined || value === null || value === '') return 0;
    const amount = Number(value);
    if (!Number.isInteger(amount) || amount < 0 || amount > MAX_FEE) throw refuse(422, 'VISIT_FEE_INVALID', 'Плата за виїзд: вкажіть цілі гривні, від 0.');
    return amount;
}

/**
 * Takes the address out of a booking request before anything else reads it: a booking, its history, events
 * and chat cards never carry it.
 */
function detachVisit(req, _res, next) {
    if (!isAgency() || !req.body || typeof req.body !== 'object') return next();
    // The request itself and the bookings inside it: main, booking, linked, activities and others.
    for (const part of [req.body, ...Object.values(req.body).flat()]) {
        if (!part || typeof part !== 'object') continue;
        // A saved booking that is sent back (a move on the timeline, an undo) has the fee in its price.
        Object.assign(part, withoutTravelFee(part));
        if (!Object.hasOwn(part, 'visit')) continue;
        if (!req.bookingVisit && part.visit && typeof part.visit === 'object' && !Array.isArray(part.visit)) req.bookingVisit = part.visit;
        delete part.visit;
    }
    return next();
}

async function loadZones(db) {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [ZONES_KEY]);
    try {
        const zones = JSON.parse(rows[0]?.value || '[]');
        return Array.isArray(zones) ? zones : [];
    } catch { return []; }
}

async function saveZones(db, input) {
    if (!Array.isArray(input) || input.length > MAX_ZONES) throw refuse(422, 'ZONES_INVALID', `Можна зберегти до ${MAX_ZONES} зон.`);
    const zones = input.map(zone => {
        const name = text(zone?.name, 80);
        if (!name) throw refuse(422, 'ZONE_NAME_REQUIRED', 'Вкажіть назву кожної зони.');
        return { name, minutes: wholeMinutes(zone.minutes, 0, `Дорога, ${name}`), fee: money(zone.fee) };
    });
    if (new Set(zones.map(zone => zone.name.toLowerCase())).size !== zones.length) {
        throw refuse(422, 'ZONE_NAME_REPEATED', 'Назви зон мають бути різними.');
    }
    await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [ZONES_KEY, JSON.stringify(zones)]);
    return zones;
}

/** Writes the address of the event this booking belongs to. Absent in the request: what was saved stays. */
async function saveVisit(client, bookingId, visit, user, businessContext) {
    const context = normalizeTimelineContext(businessContext);
    if (!visit || !isAgency(context)) return;
    if (!seesAddresses(user)) throw refuse(403, 'VISIT_FORBIDDEN', 'Немає доступу до адрес свят.');
    const [event] = await loadEntries(client, context, { ids: [String(bookingId)] });
    if (!event) throw refuse(404, 'VISIT_BOOKING_NOT_FOUND', 'Бронювання не знайдено.');
    // A part of a banquet without an address of its own shows the address of the whole event, so that one is changed.
    const saved = event.visit;

    const zoneName = text(visit.zoneName, 80);
    const keptZone = saved && zoneName === saved.zoneName;
    const zone = keptZone || !zoneName ? null : (await loadZones(client)).find(item => item.name === zoneName);
    const placeKind = text(visit.placeKind, 20) || 'home';
    if (!Object.hasOwn(PLACE_KINDS, placeKind)) throw refuse(422, 'VISIT_PLACE_INVALID', 'Оберіть, де буде свято.');
    const road = wholeMinutes(visit.roadMinutes, keptZone ? saved.roadMinutes : zone?.minutes ?? 0, 'Дорога');
    // A person who does not see money cannot change it either: the fee comes from the zone or stays.
    const defaultFee = keptZone ? saved.travelFee : zone?.fee ?? 0;
    const fee = seesFee(user) && visit.travelFee !== undefined && visit.travelFee !== null && visit.travelFee !== ''
        ? money(visit.travelFee) : defaultFee;
    await client.query(
        `INSERT INTO booking_visits (booking_id, business_context, place_kind, address, access_note, contact_name, contact_phone,
                                     zone_name, road_minutes, travel_fee, setup_minutes, pack_minutes, updated_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (booking_id) DO UPDATE SET place_kind = EXCLUDED.place_kind, address = EXCLUDED.address,
             access_note = EXCLUDED.access_note, contact_name = EXCLUDED.contact_name, contact_phone = EXCLUDED.contact_phone,
             zone_name = EXCLUDED.zone_name, road_minutes = EXCLUDED.road_minutes, travel_fee = EXCLUDED.travel_fee,
             setup_minutes = EXCLUDED.setup_minutes, pack_minutes = EXCLUDED.pack_minutes,
             updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`,
        [saved?.bookingId || event.rootId, context, placeKind, text(visit.address, 300), text(visit.accessNote, 500), text(visit.contactName, 100),
            text(visit.contactPhone, 40), zoneName, road, fee, wholeMinutes(visit.setupMinutes, DEFAULT_SETUP, 'Підготовка'),
            wholeMinutes(visit.packMinutes, DEFAULT_PACK, 'Збирання'), user?.id || null]);
}

/**
 * Bookings that are not cancelled, each with the address of its event: its own, else that of the banquet or of the
 * party it was created in. `by` is a date, ids, or the parts of the same events.
 */
async function loadEntries(db, context, by, { cancelled = false } = {}) {
    const where = by.date ? ['b.date = $2', [by.date]] : by.ids ? ['b.id = ANY($2::text[])', [by.ids]]
        : ["(r.id = ANY($2::text[]) OR g.group_id = ANY($3::text[]) OR r.extra_data->>'partyId' = ANY($4::text[]))", [by.roots, by.groups, by.parties]];
    const { rows } = await db.query(
        `SELECT b.id, r.id AS root_id, b.date, b.time, b.duration, b.line_id, b.kids_count, g.group_id, r.extra_data->>'partyId' AS party_id,
                LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) AS status, COALESCE(NULLIF(b.program_name, ''), b.label) AS title
           FROM bookings b
           JOIN bookings r ON r.id = COALESCE(NULLIF(b.linked_to, ''), b.id)
           LEFT JOIN banquet_group_bookings g ON g.booking_id = r.id
          WHERE b.business_context = $1 ${cancelled ? '' : "AND LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) <> 'cancelled' "}AND ${where[0]}
          ORDER BY b.time, b.id`, [context, ...where[1]]);
    if (!rows.length) return [];
    const all = key => [...new Set(rows.map(row => row[key]).filter(Boolean))];
    const { rows: visits } = await db.query(
        `SELECT v.*, g.group_id, r.extra_data->>'partyId' AS party_id
           FROM booking_visits v
           JOIN bookings r ON r.id = v.booking_id
           LEFT JOIN banquet_group_bookings g ON g.booking_id = v.booking_id
          WHERE v.business_context = $1
            AND (v.booking_id = ANY($2::text[]) OR g.group_id = ANY($3::text[]) OR r.extra_data->>'partyId' = ANY($4::text[]))
          ORDER BY (v.address <> '') DESC, v.created_at, v.booking_id`, [context, all('root_id'), all('group_id'), all('party_id')]);
    return rows.map(row => {
        const shared = visits.filter(visit => visit.booking_id === row.root_id
            || (row.group_id && visit.group_id === row.group_id) || (row.party_id && visit.party_id === row.party_id));
        const own = shared.find(visit => visit.booking_id === row.root_id);
        return {
            id: row.id, rootId: row.root_id, groupId: row.group_id, partyId: row.party_id, date: String(row.date).slice(0, 10),
            time: String(row.time).slice(0, 5), duration: Number(row.duration) || 0, lineId: String(row.line_id || ''), status: row.status,
            title: row.title || 'Свято', kidsCount: row.kids_count, visit: visitOf(own?.address ? own : shared[0])
        };
    });
}

function visitOf(row) {
    return row ? {
        bookingId: row.booking_id, placeKind: row.place_kind, address: row.address, accessNote: row.access_note,
        contactName: row.contact_name, contactPhone: row.contact_phone, zoneName: row.zone_name, roadMinutes: row.road_minutes,
        travelFee: Number(row.travel_fee), setupMinutes: row.setup_minutes, packMinutes: row.pack_minutes
    } : null;
}

async function hostName(db, lineId) {
    if (!/^\d+$/.test(lineId)) return 'Ведучий';
    const { rows } = await db.query('SELECT name FROM staff WHERE id = $1', [lineId]);
    return rows[0]?.name || 'Ведучий';
}

/**
 * The last step of every transaction that creates or changes a booking: a confirmed event has an address, and
 * its hosts make it from the previous event and to the next one. Reads what the transaction has written, so it
 * does not matter which form or request changed it.
 */
async function assertVisits(client, bookingIds, businessContext = DEFAULT_TIMELINE_CONTEXT) {
    const context = normalizeTimelineContext(businessContext);
    if (!isAgency(context)) return;
    const ids = [...new Set([bookingIds].flat().filter(Boolean).map(String))];
    if (!ids.length) return;
    const touched = await loadEntries(client, context, { ids });
    const all = key => [...new Set(touched.map(item => item[key]).filter(Boolean))];
    // An address belongs to the whole event, so all its parts are checked.
    const changed = touched.length
        ? await loadEntries(client, context, { roots: all('rootId'), groups: all('groupId'), parties: all('partyId') }) : [];
    if (changed.some(item => item.status === 'confirmed' && !item.visit?.address)) {
        throw refuse(422, 'VISIT_ADDRESS_REQUIRED', 'Вкажіть адресу свята. Без адреси можна зберегти лише попереднє бронювання.');
    }
    const hosted = changed.filter(item => isLineConflictBlockingLine(item.lineId));
    // The same locks as the time conflict of a host: two people cannot both pass this check.
    await lockBookingConflictResources(client, hosted.map(item => ({ date: item.date, lineId: item.lineId })), context);
    const changedIds = new Set(hosted.map(item => item.id));
    for (const date of [...new Set(hosted.map(item => item.date))].sort()) {
        const day = await loadEntries(client, context, { date });
        for (const lineId of new Set(hosted.filter(item => item.date === date).map(item => item.lineId))) {
            const clash = roadClashes(day.filter(item => item.lineId === lineId))
                .find(({ from, to }) => [...from.entries, ...to.entries].some(item => changedIds.has(item.id)));
            if (!clash) continue;
            const [from, to] = [clash.from.entries.at(-1), clash.to.entries[0]];
            const message = `${await hostName(client, lineId)} не встигає: після «${from.title}» о ${from.time} потрібно `
                + `${clash.from.pack} хв зібратися, ${clash.to.road} хв дороги і ${clash.to.setup} хв підготуватися до «${to.title}» о ${to.time}. `
                + `Бракує ${clash.missing} хв.`;
            throw refuse(409, 'VISIT_ROAD_CONFLICT', message, { date, lineId, missingMinutes: clash.missing, bookingIds: [from.id, to.id] });
        }
    }
}

/**
 * What a booking write does last, before its commit: keeps the address from the request, checks the roads and puts the
 * travel fee into the sum. `rows` are the saved bookings that the caller goes on with: they get the new sum too.
 */
async function settleVisits(client, { bookingIds, visit = null, rows, user, businessContext }) {
    if (!isAgency(businessContext)) return;
    await saveVisit(client, [bookingIds].flat()[0], visit, user, businessContext);
    await assertVisits(client, bookingIds, businessContext);
    await settleFees(client, bookingIds, { rows, user, businessContext });
}

/**
 * The fee of the parties of these bookings. Also after a cancellation: then it moves to a part that is left.
 * A save that counts the price again calls this with the `visit` before its finance step (`financeLater`, see
 * services/travelFee.js) and settleVisits at the end.
 */
async function settleFees(client, bookingIds, { visit = null, rows = [], financeLater, user, businessContext }) {
    const context = normalizeTimelineContext(businessContext);
    if (!isAgency(context)) return;
    await saveVisit(client, [bookingIds].flat()[0], visit, user, context);
    const ids = [...new Set([bookingIds].flat().filter(Boolean).map(String))];
    const touched = await loadEntries(client, context, { ids }, { cancelled: true });
    const all = key => [...new Set(touched.map(item => item[key]).filter(Boolean))];
    const parts = await loadEntries(client, context, { roots: all('rootId'), groups: all('groupId'), parties: all('partyId') });
    for (const changed of await settleTravelFee(client, parts, { financeLater, user, businessContext: context })) {
        for (const row of rows) if (row?.id === changed.id) Object.assign(row, changed);
    }
}

/**
 * Before a part leaves its banquet: both sides keep the address, whichever of them held it. The fee stays one: with the
 * booking that had it in its sum. Only when that booking is cancelled already, the fee goes to the part that is left;
 * settleFees puts it there after the part has left. The same when the booking is about to be `deleted` for good: then
 * `groupId` is empty and the other parts are those of its party. Returns the part that took the address over.
 */
async function shareVisitBeforeLeaving(client, groupId, bookingId, businessContext, { deleted = false } = {}) {
    const context = normalizeTimelineContext(businessContext);
    if (!isAgency(context)) return null;
    const [own] = groupId ? [] : await loadEntries(client, context, { ids: [bookingId] }, { cancelled: true });
    const members = await loadEntries(client, context, {
        roots: [], groups: [groupId || own?.groupId].filter(Boolean), parties: [own?.partyId].filter(Boolean)
    }, { cancelled: true });
    const leaving = members.find(item => item.id === bookingId);
    const orphan = members.find(item => item.rootId !== bookingId && item.status !== 'cancelled' && item.visit?.bookingId === bookingId);
    const copies = [[deleted ? null : leaving, leaving?.visit?.bookingId], [orphan, bookingId]].filter(([to, from]) => to && from && to.rootId !== from);
    const columns = ['business_context', 'place_kind', 'address', 'access_note', 'contact_name', 'contact_phone', 'zone_name',
        'road_minutes', 'setup_minutes', 'pack_minutes', 'updated_by_user_id'];
    for (const [to, from] of copies) {
        const fee = to === orphan && (deleted || leaving?.status === 'cancelled') ? 'travel_fee' : '0';
        await client.query(
            `INSERT INTO booking_visits (booking_id, travel_fee, ${columns.join(', ')}) SELECT $1, ${fee}, ${columns.join(', ')} FROM booking_visits WHERE booking_id = $2
             ON CONFLICT (booking_id) DO UPDATE SET travel_fee = EXCLUDED.travel_fee, ${columns.map(name => `${name} = EXCLUDED.${name}`).join(', ')}`, [to.rootId, from]);
    }
    return orphan?.rootId || null;
}

const forReader = (visit, { fee }) => {
    if (!visit) return null;
    const { travelFee, bookingId, ...rest } = visit;
    return fee ? { ...rest, travelFee } : rest;
};

function stopForReader(stop, options) {
    return {
        start: stop.start, end: stop.end, arriveAt: stop.arriveAt ?? null, leaveAt: stop.leaveAt ?? null, readyAt: stop.readyAt ?? null,
        road: stop.road ?? null, setup: stop.setup ?? null, pack: stop.pack ?? null, missing: stop.missing || 0,
        visit: forReader(stop.visit, options),
        programs: stop.entries.map(({ id, rootId, lineId, time, duration, title, kidsCount, status }) => ({ id, rootId, lineId, time, duration, title, kidsCount, status }))
    };
}

/** The roads of a day by host, for the timeline of a manager. */
async function dayVisits(db, user, date) {
    const entries = await loadEntries(db, DEFAULT_TIMELINE_CONTEXT, { date });
    const options = { fee: seesFee(user) };
    const lines = {};
    for (const lineId of new Set(entries.map(item => item.lineId).filter(isLineConflictBlockingLine))) {
        lines[lineId] = dayStops(entries.filter(item => item.lineId === lineId)).map(stop => stopForReader(stop, options));
    }
    return lines;
}

/** The address of one event, for the booking form. */
async function bookingVisit(db, user, bookingId) {
    const [found] = await loadEntries(db, DEFAULT_TIMELINE_CONTEXT, { ids: [String(bookingId)] });
    return found ? { visit: forReader(found.visit, { fee: seesFee(user) }) } : null;
}

/** How much more than its sum the party of this booking has paid, in hryvnias. Only says it: nothing is returned or written. */
async function partyOverpaid(db, bookingId) {
    const context = DEFAULT_TIMELINE_CONTEXT;
    const [own] = await loadEntries(db, context, { ids: [String(bookingId)] });
    if (!own) return 0;
    const parts = await loadEntries(db, context, { roots: [own.rootId], groups: [own.groupId].filter(Boolean), parties: [own.partyId].filter(Boolean) });
    const { rows: [sums] } = await db.query(
        `SELECT COALESCE(SUM(${collectedMinorSql} - ROUND(COALESCE(b.price, 0)::numeric * 100)), 0) AS balance
           FROM bookings b WHERE b.business_context = $1 AND b.id = ANY($2::text[])`,
        [context, [...new Set(parts.map(part => part.rootId))]]);
    return Math.max(0, Number(sums.balance)) / 100;
}

const dayBefore = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** The own day of a host. Who the host is follows the staff card linked to the account, never a name. */
async function ownRoute(db, user, date) {
    const { rows: cards } = await db.query(
        'SELECT staff_id FROM employee_profiles WHERE user_id = $1 AND COALESCE(is_active, TRUE) AND staff_id IS NOT NULL', [user.id]);
    const lines = new Set(cards.map(card => String(card.staff_id)));
    if (!lines.size) return { stops: [], linked: false };
    const closed = date < dayBefore(getKyivDateStr(), HOST_ADDRESS_DAYS);
    const entries = (await loadEntries(db, DEFAULT_TIMELINE_CONTEXT, { date })).filter(item => lines.has(item.lineId));
    const stops = closed ? [] : dayStops(entries).map(stop => stopForReader(stop, { fee: false }));
    return { stops, linked: true, closed };
}

module.exports = {
    DEFAULT_PACK, DEFAULT_SETUP, HOST_ADDRESS_DAYS, PLACE_KINDS, ZONES_KEY,
    assertVisits, bookingVisit, dayVisits, detachVisit, loadZones, ownRoute, partyOverpaid, saveZones, seesFee, settleFees, settleVisits, shareVisitBeforeLeaving
};
