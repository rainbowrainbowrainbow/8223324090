'use strict';

const { DEFAULT_BUSINESS_CONTEXT, normalizeBusinessContextList } = require('./businessContext');
const { confirmedDepositSql } = require('./depositMoneyState');
const { addUah } = require('../utils/financeAmounts');
const { businessBookingIdSql, businessBookingSql } = require('./financeQaReadScope');

/*
 * Two different questions, two different answers:
 *   held     - what the park delivered: prices of confirmed bookings up to today;
 *   received - money that really came in: payments, confirmed deposits, cash register.
 * A booking price written to finance_transactions is a value, not a receipt.
 */

// finance_transactions.type of a payment recorded against a booking debt.
// Reports that sum 'income' and 'expense' never see it, so nothing doubles.
const BOOKING_PAYMENT_TYPE = 'payment';

const KYIV_TODAY_SQL = "(NOW() AT TIME ZONE 'Europe/Kyiv')::date";

const contextSql = (column, ref) => `COALESCE(${column}, '${DEFAULT_BUSINESS_CONTEXT}') = ANY(${ref}::text[])`;
const kyivDateSql = expression => `(${expression} AT TIME ZONE 'Europe/Kyiv')::date`;

// The row that the booking sync writes. Editing it by hand, its category included,
// does not turn a price into a payment.
const bookingValueRowSql = ft => `(${ft}.booking_id IS NOT NULL
    AND ${ft}.account_id IS NULL AND ${ft}.certificate_id IS NULL AND ${ft}.staff_id IS NULL
    AND COALESCE(${ft}.source, 'manual') IN ('manual', 'booking', 'booking_sync'))`;

/** Businesses of one request: a single context name or an analytics scope. */
function contextsOf(scope) {
    if (!scope || typeof scope !== 'object') return normalizeBusinessContextList([scope], [DEFAULT_BUSINESS_CONTEXT]);
    const selected = normalizeBusinessContextList(
        scope.selectedContexts?.length ? scope.selectedContexts : [scope.activeContext || DEFAULT_BUSINESS_CONTEXT],
        [DEFAULT_BUSINESS_CONTEXT]
    );
    return scope.mode && scope.mode !== 'single' ? selected : selected.slice(0, 1);
}

/**
 * Every movement of received money, one row each, in kopecks:
 * (kind, day, method, amount_minor, happened_at). `ref` is the text[] of businesses.
 */
function receivedMovementsSql(ref) {
    const realOrderSql = `p.currency = 'UAH' AND p.confirmed_at IS NOT NULL
        AND p.payment_status IN ('confirmed', 'recorded', 'refunded')
        AND ${contextSql("COALESCE(p.business_context, p.source_snapshot->>'business_context')", ref)}
        AND (p.source_type <> 'booking' OR ${businessBookingIdSql('p.source_id')})
        AND NOT EXISTS (SELECT 1 FROM fiscal_registers fr WHERE fr.id = p.fiscal_register_id
            AND COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') = 'true')`;
    return `
        SELECT CASE WHEN ft.type = '${BOOKING_PAYMENT_TYPE}' THEN 'booking_payment' ELSE 'income' END AS kind,
            ft.date::date AS day, ft.payment_method AS method,
            ft.amount::numeric * 100 AS amount_minor, ft.created_at::timestamptz AS happened_at
        FROM finance_transactions ft
        WHERE ft.type IN ('income', '${BOOKING_PAYMENT_TYPE}') AND ${contextSql('ft.business_context', ref)}
          AND (ft.type = '${BOOKING_PAYMENT_TYPE}' OR NOT ${bookingValueRowSql('ft')})
          AND (ft.booking_id IS NULL OR ${businessBookingIdSql('ft.booking_id')})
        UNION ALL
        SELECT 'deposit', COALESCE(
                CASE WHEN d.meta->'accountantConfirmation'->>'receivedDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
                     THEN (d.meta->'accountantConfirmation'->>'receivedDate')::date END,
                ${kyivDateSql('COALESCE(d.verified_at, d.updated_at)')}),
            d.payment_method, d.paid_amount::numeric * 100, COALESCE(d.verified_at, d.updated_at)
        FROM banquet_deposits d
        WHERE ${confirmedDepositSql('d')} AND ${contextSql('d.business_context', ref)}
          AND (d.primary_booking_id IS NULL OR ${businessBookingIdSql('d.primary_booking_id')})
          AND NOT EXISTS (SELECT 1 FROM payment_orders p
              WHERE p.source_type = 'booking' AND p.source_id = d.primary_booking_id::text AND ${realOrderSql})
        UNION ALL
        SELECT 'register', ${kyivDateSql('p.confirmed_at')},
            CASE p.payment_method WHEN 'card_terminal' THEN 'card' ELSE p.payment_method END,
            p.total_amount_minor::numeric, p.confirmed_at
        FROM payment_orders p WHERE ${realOrderSql}
        UNION ALL
        SELECT 'refund', ${kyivDateSql('COALESCE(r.completed_at, r.requested_at)')},
            CASE r.refund_method WHEN 'card_terminal' THEN 'card' ELSE r.refund_method END,
            -r.amount_minor::numeric, COALESCE(r.completed_at, r.requested_at)
        FROM payment_refunds r JOIN payment_orders p ON p.id = r.payment_order_id
        WHERE r.money_refund_status = 'refunded' AND ${realOrderSql}`;
}

const hryvnias = minor => Math.round(Number(minor || 0)) / 100;

/** Received money of a period, by day and by payment method. */
async function readReceivedMoney(client, { from, to, scope }) {
    const { rows } = await client.query(`
        SELECT day::text AS date, kind, method, SUM(amount_minor) AS amount_minor, COUNT(*)::int AS count
        FROM (${receivedMovementsSql('$3')}) received
        WHERE day >= $1::date AND day <= $2::date
        GROUP BY day, kind, method ORDER BY day
    `, [from, to, contextsOf(scope)]);
    const sumBy = key => {
        const sums = new Map();
        for (const row of rows) {
            const name = row[key] ?? null;
            const entry = sums.get(name) || { minor: 0, count: 0 };
            entry.minor += Number(row.amount_minor || 0);
            if (row.kind !== 'refund') entry.count += row.count;
            sums.set(name, entry);
        }
        return [...sums].map(([name, entry]) => ({ [key]: name, total: hryvnias(entry.minor), count: entry.count }));
    };
    const byDay = sumBy('date');
    return {
        total: hryvnias(rows.reduce((sum, row) => sum + Number(row.amount_minor || 0), 0)),
        count: byDay.reduce((sum, row) => sum + row.count, 0),
        daily: byDay.map(row => ({ date: row.date, total: row.total })),
        methods: sumBy('method').sort((a, b) => b.total - a.total)
    };
}

/** Delivered bookings of a period; bookings after today are only planned. */
async function readHeldBookings(client, { from, to, scope }) {
    const { rows } = await client.query(`
        SELECT b.date::date::text AS date, b.date::date > ${KYIV_TODAY_SQL} AS planned,
            COALESCE(SUM(b.price), 0) AS total, COUNT(*)::int AS count
        FROM bookings b
        WHERE ${businessBookingSql('b')} AND ${contextSql('b.business_context', '$3')}
          AND b.date::date >= $1::date AND b.date::date <= $2::date
          AND b.linked_to IS NULL AND b.status = 'confirmed'
        GROUP BY 1, 2 ORDER BY 1
    `, [from, to, contextsOf(scope)]);
    const result = { total: 0, count: 0, plannedTotal: 0, plannedCount: 0, daily: [] };
    for (const row of rows) {
        const total = Number(row.total);
        if (row.planned) {
            result.plannedTotal = addUah(result.plannedTotal, total);
            result.plannedCount += row.count;
        } else {
            result.total = addUah(result.total, total);
            result.count += row.count;
            result.daily.push({ date: row.date, total });
        }
    }
    return result;
}

/**
 * Today's delivered bookings by the Kyiv clock: `finished` plus `ahead` is today's part of
 * readHeldBookings. Without a duration an event takes two hours, as in services/scheduler.js;
 * without a readable time it stays ahead until the day is over.
 */
async function readHeldToday(client, { scope }) {
    const { rows: [today] } = await client.query(`
        SELECT COALESCE(SUM(price) FILTER (WHERE finished), 0) AS finished_total,
            COUNT(*) FILTER (WHERE finished)::int AS finished_count,
            COALESCE(SUM(price) FILTER (WHERE NOT finished), 0) AS ahead_total,
            COUNT(*) FILTER (WHERE NOT finished)::int AS ahead_count
        FROM (SELECT b.price, CASE WHEN b.time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]'
                THEN b.date::date + LEFT(b.time, 5)::time + make_interval(mins => COALESCE(b.duration, 120))
                    <= NOW() AT TIME ZONE 'Europe/Kyiv' ELSE FALSE END AS finished
            FROM bookings b
            WHERE ${businessBookingSql('b')} AND ${contextSql('b.business_context', '$1')}
              AND b.date::date = ${KYIV_TODAY_SQL}
              AND b.linked_to IS NULL AND b.status = 'confirmed') held
    `, [contextsOf(scope)]);
    return {
        finishedTotal: Number(today.finished_total),
        finishedCount: today.finished_count,
        aheadTotal: Number(today.ahead_total),
        aheadCount: today.ahead_count
    };
}

/**
 * Income that belongs to no booking (for example a kiosk). `byRecognitionDate` puts it in the
 * period it was earned in, for reports that place their expenses by the same date.
 */
async function readOtherIncome(client, { from, to, scope, byRecognitionDate = false }) {
    const daySql = byRecognitionDate ? 'COALESCE(ft.recognition_date, ft.date::date)' : 'ft.date::date';
    const { rows } = await client.query(`
        SELECT (${daySql})::text AS date, COALESCE(SUM(ft.amount), 0)::bigint AS total, COUNT(*)::int AS count
        FROM finance_transactions ft
        WHERE ft.type = 'income' AND ft.booking_id IS NULL AND ft.certificate_id IS NULL
          AND ${contextSql('ft.business_context', '$3')}
          AND ${daySql} >= $1::date AND ${daySql} <= $2::date
        GROUP BY 1 ORDER BY 1
    `, [from, to, contextsOf(scope)]);
    return {
        total: rows.reduce((sum, row) => sum + Number(row.total), 0),
        count: rows.reduce((sum, row) => sum + row.count, 0),
        daily: rows.map(row => ({ date: row.date, total: Number(row.total) }))
    };
}

/** Held, received and other income of one period, with one merged list of days. */
async function readMoneySummary(client, period) {
    const [held, received, other] = await Promise.all([
        readHeldBookings(client, period), readReceivedMoney(client, period), readOtherIncome(client, period)
    ]);
    const days = new Map();
    const day = date => {
        if (!days.has(date)) days.set(date, { date, held: 0, received: 0 });
        return days.get(date);
    };
    for (const row of held.daily) day(row.date).held = addUah(day(row.date).held, row.total);
    for (const row of other.daily) day(row.date).held = addUah(day(row.date).held, row.total);
    for (const row of received.daily) day(row.date).received = addUah(day(row.date).received, row.total);
    return {
        held: addUah(held.total, other.total),
        heldCount: held.count + other.count,
        bookingsHeld: held.total,
        bookingsHeldCount: held.count,
        otherIncome: other.total,
        planned: held.plannedTotal,
        plannedCount: held.plannedCount,
        received: received.total,
        receivedCount: received.count,
        receivedMethods: received.methods,
        daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
    };
}

/** Days of a chart: delivered value (`income` keeps the old field name), received money and expenses. */
function mergeDailyMoney(summaryDaily, expenseRows) {
    const days = new Map(summaryDaily.map(row => [row.date, { ...row, income: row.held, expense: 0 }]));
    for (const row of expenseRows) {
        const day = days.get(row.date) || { date: row.date, held: 0, received: 0, income: 0, expense: 0 };
        day.expense += Number(row.expense || 0);
        days.set(row.date, day);
    }
    return [...days.values()].filter(day => day.held || day.received || day.expense)
        .sort((a, b) => a.date.localeCompare(b.date));
}

/** Cash really taken since the shift was opened, in hryvnias. Backdated records are not in this drawer. */
async function readShiftCash(client, { openedAt, scope }) {
    const duringShiftSql = (happenedAt, day) => `${happenedAt} >= shift.opened_at
                AND ${day} BETWEEN ${kyivDateSql('shift.opened_at')} AND ${KYIV_TODAY_SQL}`;
    const { rows } = await client.query(`
        WITH shift AS (SELECT $1::timestamptz AS opened_at)
        SELECT
            (SELECT COALESCE(SUM(received.amount_minor), 0)
               FROM (${receivedMovementsSql('$2')}) received, shift
              WHERE received.method = 'cash' AND ${duringShiftSql('received.happened_at', 'received.day')}) AS income_minor,
            (SELECT COALESCE(SUM(ft.amount), 0)::numeric * 100
               FROM finance_transactions ft, shift
              WHERE ft.type = 'expense' AND ft.payment_method = 'cash' AND ${contextSql('ft.business_context', '$2')}
                AND ${duringShiftSql('ft.created_at::timestamptz', 'ft.date::date')}) AS expense_minor
    `, [openedAt, contextsOf(scope)]);
    return { income: hryvnias(rows[0].income_minor), expense: hryvnias(rows[0].expense_minor) };
}

module.exports = {
    BOOKING_PAYMENT_TYPE, bookingValueRowSql, contextsOf, receivedMovementsSql,
    readHeldBookings, readHeldToday, readReceivedMoney, readOtherIncome, readMoneySummary, mergeDailyMoney, readShiftCash
};
