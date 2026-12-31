'use strict';

/** Event fields for the card, read from the stored booking. Nothing here writes or decides access. */
const { menuPositions } = require('../kitchenQueue');
const { uahText } = require('../../utils/financeAmounts');
const { FIELDS } = require('./access');

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

function parseExtra(value) {
    if (typeof value !== 'string') return value && typeof value === 'object' ? value : {};
    try { return JSON.parse(value) || {}; } catch { return {}; }
}

function isQaBooking(row) {
    const extra = parseExtra(row?.extra_data);
    return Boolean(extra.disposableQa || extra.disposable_qa);
}

function text(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** The part of a booking row a change card compares. Contacts and names of children are never included. */
function trackedSnapshot(row) {
    const extra = parseExtra(row.extra_data);
    return {
        date: text(row.date).slice(0, 10),
        time: text(row.time).slice(0, 5),
        duration: Number(row.duration) || 0,
        room: text(row.room),
        program: text(row.program_name || row.label),
        lineId: text(row.line_id),
        lineName: text(extra.timelineIdentity?.lineName),
        second: text(row.second_animator),
        extraHost: text(extra.extraHost?.name),
        kids: Number(row.kids_count) || 0,
        menu: menuPositions(extra).map(({ item }) => [text(item.title), item.quantity > 0 && `× ${String(item.quantity).replace('.', ',')}`]
            .filter(Boolean).join(' ')).join(', ') || text(row.banquet_menu),
        sum: Number(row.price) || 0
    };
}

function timeRange(time, duration) {
    const match = /^(\d{2}):(\d{2})$/.exec(time);
    if (!match || !duration) return time;
    const end = (Number(match[1]) * 60 + Number(match[2]) + duration) % 1440;
    return `${time}–${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

function dateText(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
    return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]}` : '';
}

/** Names for staff ids and timeline lines used by the snapshots. */
async function loadHostNames(db, snapshots) {
    const ids = [...new Set(snapshots.flatMap(item => [item.lineId, item.second]).filter(id => /^\d{1,9}$/.test(id)))];
    const names = new Map();
    if (ids.length) {
        const staff = await db.query('SELECT id, name FROM staff WHERE id = ANY($1::int[])', [ids.map(Number)]);
        for (const row of staff.rows) names.set(String(row.id), text(row.name));
    }
    const lines = snapshots.filter(item => item.lineId && !item.lineName && !names.has(item.lineId));
    for (const item of lines) {
        const line = await db.query(
            `SELECT name FROM lines_by_date WHERE line_id = $1 AND date = $2
                AND COALESCE(business_context, 'event_genix') = 'event_genix' LIMIT 1`, [item.lineId, item.date]);
        if (line.rows[0]) names.set(item.lineId, text(line.rows[0].name));
    }
    return names;
}

function hostList(snapshot, names) {
    // An id nobody can name is not shown: a number says nothing to a waiter.
    const second = names.get(snapshot.second) || (/^\d+$/.test(snapshot.second) ? '' : snapshot.second);
    return [names.get(snapshot.lineId) || snapshot.lineName, second, snapshot.extraHost].filter(Boolean);
}

/** Texts people read, one per tracked field. */
function trackedTexts(snapshot, names) {
    return {
        date: dateText(snapshot.date),
        time: timeRange(snapshot.time, snapshot.duration),
        room: snapshot.room,
        program: snapshot.program,
        host: [...new Set(hostList(snapshot, names))].join(', '),
        kids: snapshot.kids ? String(snapshot.kids) : '',
        menu: snapshot.menu,
        sum: snapshot.sum ? `${uahText(snapshot.sum, { grouped: true }).replace(/\s/g, ' ')} ₴` : ''
    };
}

async function describeChange(db, before, after) {
    const names = await loadHostNames(db, [before, after]);
    const left = trackedTexts(before, names);
    const right = trackedTexts(after, names);
    return Object.fromEntries(FIELDS.filter(field => field.tracked && left[field.key] !== right[field.key])
        .map(field => [field.key, { before: left[field.key], after: right[field.key] }]));
}

/** Real start and end of the booking `b`, NULL when its date or time is not written properly. */
const EVENT_TIMES_SQL = `CROSS JOIN LATERAL (SELECT start.at AS starts_at,
        start.at + make_interval(mins => GREATEST(COALESCE(b.duration, 0), 60)) AS ends_at
    FROM (SELECT CASE WHEN b.date ~ '^\\d{4}-\\d{2}-\\d{2}' AND b.time ~ '^([01]\\d|2[0-3]):[0-5]\\d'
        THEN (LEFT(b.date, 10) || ' ' || LEFT(b.time, 5))::timestamp AT TIME ZONE 'Europe/Kyiv' END AS at) start) times`;

const isOver = booking => Boolean(booking?.ends_at && new Date(booking.ends_at) < new Date());

async function loadEventBooking(db, bookingId) {
    const result = await db.query(
        `SELECT b.*, times.starts_at, times.ends_at FROM bookings b ${EVENT_TIMES_SQL}
          WHERE b.id = $1 AND b.business_context = 'event_genix'`, [bookingId]);
    return result.rows[0] || null;
}

const isCancelled = booking => !booking || booking.status === 'cancelled';

/** Every field of a live event, before the per-viewer cut. */
async function loadEventTexts(db, booking) {
    const linked = await db.query(
        `SELECT * FROM bookings WHERE linked_to = $1 AND business_context = 'event_genix'
            AND COALESCE(status, 'confirmed') <> 'cancelled' ORDER BY time, id`, [booking.id]);
    const main = trackedSnapshot(booking);
    const others = linked.rows.map(trackedSnapshot);
    const names = await loadHostNames(db, [main, ...others]);
    const texts = trackedTexts(main, names);
    texts.host = [...new Set([main, ...others].flatMap(item => hostList(item, names)))].join(', ');
    const customer = booking.customer_id ? (await db.query(
        `SELECT c.name, c.phone, COALESCE(
                (SELECT string_agg(child.name, ', ' ORDER BY child.sort_order, child.id) FROM customer_children child
                  WHERE child.booking_id = $2 AND child.customer_id = c.id AND NULLIF(btrim(child.name), '') IS NOT NULL),
                NULLIF(btrim(c.child_name), '')) AS child
           FROM customers c WHERE c.id = $1 AND COALESCE(c.business_context, 'event_genix') = 'event_genix'`,
        [booking.customer_id, booking.id])).rows[0] : null;
    const extra = parseExtra(booking.extra_data);
    texts.child = text(extra.celebrant?.name) || text(customer?.child);
    texts.customer = text(customer?.name);
    texts.phone = text(customer?.phone);
    return texts;
}

module.exports = { EVENT_TIMES_SQL, dateText, isOver, describeChange, isCancelled, isQaBooking, loadEventBooking, loadEventTexts, parseExtra, trackedSnapshot };
