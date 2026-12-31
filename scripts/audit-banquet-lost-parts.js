#!/usr/bin/env node
'use strict';

// Read-only. Finds parties that lost a part when they were saved by the booking form of 0.86.74 or older: a kitchen
// without its menu and guests, a programme turned into a request, a programme that nobody cancelled, a comment, the name
// of a programme that is not in the catalogue.
// The journal keeps a booking as it was before a save, so the report also says where the lost part can be read.
// Prints booking numbers, dates, counts and sums, with --menu also the dishes. Never names or phones. Restores nothing.
// Run: npm run audit:banquet-lost-parts -- [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--business-context=event_genix] [--menu] [--json]

const { argValue } = require('./audit-banquet-activity-consistency');

const BANQUET_SAVES = ['banquet_booking_set_primary_updated', 'banquet_booking_set_package_owner_updated', 'banquet_group_activity_booking_updated'];
const ROOM_SCENARIOS = new Set(['kitchen_only', 'lead_only']);
const COMMENT_TYPES = ['kitchen', 'activity', 'internal'];
const list = value => (Array.isArray(value) ? value : []);
const filled = value => value !== null && value !== undefined && String(value).trim() !== '';

/** One shape for a row of the table and for a booking in the journal. */
function readBooking(source = {}) {
    const extra = source.extraData || source.extra_data || {};
    const saved = extra.bookingPackage || {};
    const workspace = extra.bookingWorkspace || {};
    return {
        programId: source.programId ?? source.program_id ?? null, name: source.programName ?? source.program_name ?? null,
        duration: source.duration ?? null, price: source.price ?? null,
        scenario: workspace.scenario || null, comments: workspace.comments || {},
        menu: list(saved.menuPositions).map(({ title, quantity }) => `${title} × ${quantity}`),
        kitchen: {
            positions: list(saved.menuPositions).length, events: list(saved.serviceEvents).length, tickets: list(saved.ticketLines).length,
            guests: source.banquetGuests ?? source.banquet_guests ?? null, adults: source.banquetAdults ?? source.banquet_adults ?? null,
            tables: source.banquetTables ?? source.banquet_tables ?? null
        }
    };
}
const hasKitchen = ({ kitchen }) => Object.values(kitchen).some(Number);

/** What the journal knows about each booking, in the order of the saves: { journalId, at, booking }. */
function readVersions(journal) {
    const versions = new Map();
    const add = (id, record, booking) => {
        if (!versions.has(id)) versions.set(id, []);
        versions.get(id).push({ journalId: record.id, at: record.at, booking });
    };
    for (const record of journal) {
        const { action, data } = record;
        if (BANQUET_SAVES.includes(action)) {
            if (data.previous) add(data.booking_id, record, readBooking(data.previous));
            add(data.booking_id, record, readBooking(data.updated));
        } else if (action === 'create' || action === 'edit') {
            const from = data.audit?.from;
            if (from) {
                // The save of one booking keeps its old package and sum; the guests are in the version before it.
                const known = versions.get(data.id)?.at(-1)?.booking;
                const before = readBooking({ price: from.price, extraData: { bookingPackage: from.bookingPackage } });
                const { positions, events, tickets } = before.kitchen;
                add(data.id, record, known ? { ...known, price: before.price, menu: before.menu, kitchen: { ...known.kitchen, positions, events, tickets } } : before);
            }
            add(data.id, record, readBooking(data));
        }
    }
    return versions;
}

function findLostParts({ bookings, journal }) {
    const versions = readVersions(journal);
    const byId = new Map(bookings.map(row => [row.id, row]));
    // A save that lists the bookings it kept was made by the corrected code, which cancels only what a person removed.
    const cancelledBy = new Map();
    for (const { id, at, action, data } of journal) {
        if (action !== 'banquet_booking_set_updated') continue;
        for (const bookingId of list(data.cancelled_activity_booking_ids)) cancelledBy.set(bookingId, data.kept_booking_ids ? null : { id, at, groupId: data.group_id });
    }
    const found = [];
    // The last version that still had the part, and the save after it that dropped the part.
    const lastWith = (id, has) => {
        const all = versions.get(id) || [];
        const index = all.findLastIndex(({ booking }) => has(booking));
        return index < 0 ? null : { kept: all[index], dropped: all[index + 1] || null };
    };
    const report = (row, lost, { kept, dropped }, details) => found.push({ lost, bookingId: row.id, groupId: row.group_id || null, date: row.date, time: row.time,
        journalId: kept.journalId, savedAt: dropped?.at || null, ...details });

    for (const row of bookings) {
        const now = readBooking(row);
        if (row.status === 'cancelled') {
            // A cancelled programme leaves its banquet, so the banquet is known from the save.
            const save = cancelledBy.get(row.id);
            const group = save ? bookings.filter(other => other.group_id === save.groupId && other.status !== 'cancelled') : [];
            if (!group.length) continue;
            const main = journal.find(({ action, at, data }) => action === 'banquet_booking_set_primary_updated' && data.group_id === save.groupId && at === save.at)?.data;
            const [before, after] = [readBooking(main?.previous), readBooking(main?.updated)];
            const sameProgramme = Boolean(row.program_id) && group.some(other => other.program_id === row.program_id);
            // «Кімнати» shows no programmes. «Свята» cannot show one without a number of the catalogue or a second one with
            // the same number. Any other programme was removed there by a person, or became the main booking.
            const fromRooms = ROOM_SCENARIOS.has(after.scenario) || Boolean(before.programId && !after.programId);
            const becameMain = after.programId === row.program_id && before.programId !== after.programId;
            const unseen = !row.program_id || (fromRooms ? !sameProgramme : sameProgramme && !becameMain);
            if (unseen) {
                found.push({ lost: 'cancelled_programme', bookingId: row.id, groupId: save.groupId, date: row.date, time: row.time, journalId: save.id,
                    savedAt: save.at, sumBefore: Number(row.price) || 0 });
            }
            continue;
        }
        const kitchen = !hasKitchen(now) && lastWith(row.id, hasKitchen);
        if (kitchen) {
            const { menu, price, kitchen: counts } = kitchen.kept.booking;
            report(row, 'kitchen', kitchen, { ...counts, menu, sumBefore: Number(price) || 0, sumNow: Number(row.price) || 0 });
        }
        const programme = !now.programId && row.category === 'custom' && lastWith(row.id, booking => booking.programId);
        if (programme) {
            report(row, 'programme', programme, { programId: programme.kept.booking.programId, minutesBefore: programme.kept.booking.duration, minutesNow: row.duration });
        }
        // The old form wrote the name of the catalogue, «Інше», over a name that a person had typed.
        const named = row.is_custom && now.name === row.catalogue_name
            && lastWith(row.id, booking => booking.programId === now.programId && filled(booking.name) && booking.name !== now.name);
        if (named) report(row, 'name', named, {});
        for (const type of COMMENT_TYPES) {
            const comment = !filled(now.comments[type]) && lastWith(row.id, booking => filled(booking.comments[type]));
            if (comment) report(row, 'comment', comment, { type });
        }
    }
    const order = ['kitchen', 'programme', 'cancelled_programme', 'name', 'comment'];
    found.sort((a, b) => order.indexOf(a.lost) - order.indexOf(b.lost) || `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    return { readOnly: true, bookings: byId.size, parties: new Set(bookings.map(row => row.group_id).filter(Boolean)).size, found };
}

async function loadParties(db, { businessContext, from, to = null }) {
    const { rows: bookings } = await db.query(
        `SELECT b.id, b.date, b.time, b.status, b.category, b.program_id, b.program_name, b.duration, b.price, b.banquet_guests, b.banquet_adults,
                b.banquet_tables, b.extra_data, m.group_id, p.is_custom, p.name AS catalogue_name
           FROM bookings b
           LEFT JOIN products p ON p.id = b.program_id
           LEFT JOIN banquet_group_bookings m ON m.booking_id = b.id
          WHERE COALESCE(b.business_context, 'event_genix') = $1 AND b.date >= $2 AND ($3::text IS NULL OR b.date <= $3) AND b.linked_to IS NULL
          ORDER BY b.date, b.time, b.id`, [businessContext, from, to]);
    const { rows: journal } = await db.query(
        `SELECT id, action, data, to_char(created_at AT TIME ZONE current_setting('TimeZone') AT TIME ZONE 'Europe/Kyiv', 'DD.MM.YYYY HH24:MI:SS') AS at
           FROM history
          WHERE business_context = $1
            AND ((action IN ('create', 'edit') AND data->>'id' = ANY($2))
              OR (action = ANY($3) AND data->>'booking_id' = ANY($2))
              OR (action = 'banquet_booking_set_updated' AND data->>'primary_booking_id' = ANY($2)))
          ORDER BY id`, [businessContext, bookings.map(row => row.id), BANQUET_SAVES]);
    return { bookings, journal };
}

function describe(item) {
    const counts = [[item.positions, 'позицій меню'], [item.events, 'подій'], [item.tickets, 'видів квитків'], [item.guests, 'гостей'], [item.adults, 'дорослих'],
        [item.tables, 'столів']].filter(([count]) => Number(count)).map(([count, name]) => `${name} ${count}`).join(', ');
    return {
        kitchen: () => `було: ${counts}; сума ${item.sumBefore} → ${item.sumNow}`,
        programme: () => `була програма ${item.programId}, ${item.minutesBefore} хв; тепер без програми, ${item.minutesNow} хв`,
        cancelled_programme: () => `програма ${item.sumBefore} грн скасована під час збереження свята; сам запис цілий`,
        name: () => 'була назва, яку ввела людина; тепер назва з каталогу',
        comment: () => `зник коментар (${{ kitchen: 'кухня', activity: 'програма', internal: 'внутрішній' }[item.type]})`
    }[item.lost]();
}

function printReport(report, { businessContext, from, to, menu }) {
    const titles = { kitchen: 'СТЕРТО МЕНЮ Й ГОСТЕЙ', programme: 'ПРОГРАМА СТАЛА ЗАЯВКОЮ', cancelled_programme: 'СКАСОВАНО ПРОГРАМУ', name: 'ЗНИКЛА НАЗВА СВОЄЇ ПРОГРАМИ',
        comment: 'ЗНИК КОМЕНТАР (перевірити, чи не прибрали навмисно)' };
    console.log(`Свята від ${from}${to ? ` до ${to}` : ''}, ${businessContext}. Лише читання, нічого не змінено.`);
    console.log(`Переглянуто бронювань: ${report.bookings}, банкетів: ${report.parties}.`);
    for (const [lost, title] of Object.entries(titles)) {
        const items = report.found.filter(item => item.lost === lost);
        console.log(`\n${title}: ${items.length}`);
        for (const item of items) {
            console.log(`  ${item.date} ${item.time || ''}  ${item.bookingId}  ${describe(item)}`);
            console.log(`    збережено ${item.savedAt || 'невідомо коли'}; як було: журнал, запис ${item.journalId}`);
            if (menu && item.menu?.length) console.log(`    меню: ${item.menu.join('; ')}`);
        }
    }
}

async function main(argv = process.argv.slice(2)) {
    const options = {
        businessContext: argValue(argv, '--business-context', 'event_genix'),
        from: argValue(argv, '--from', new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })),
        to: argValue(argv, '--to', null),
        menu: argv.includes('--menu')
    };
    for (const day of [options.from, options.to]) if (day !== null && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('--from and --to must be YYYY-MM-DD');
    const { pool } = require('../db');
    const client = await pool.connect();
    try {
        await client.query('BEGIN TRANSACTION READ ONLY');
        const report = findLostParts(await loadParties(client, options));
        if (argv.includes('--json')) console.log(JSON.stringify({ ...options, ...report }, null, 2));
        else printReport(report, options);
        return report;
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
        await pool.end().catch(() => {});
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error(`Audit of lost banquet parts failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { findLostParts, loadParties, main };
