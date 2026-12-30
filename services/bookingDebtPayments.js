'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { confirmedDepositSql } = require('./depositMoneyState');
const { assertLegacyBookingWritable } = require('./financeMoneyMovements');
const { BOOKING_PAYMENT_TYPE } = require('./financeReceivedMoney');
const { businessBookingSql } = require('./financeQaReadScope');
const { collectedMinorSql, recordedPaymentsSql } = require('./leadBookingPayment');
const { kyivCalendarDate } = require('../utils/financeReporting');
const { uahText } = require('../utils/financeAmounts');

const { uahDecimalToMinorUnits, minorUnitsToUahDecimal } = require('./payments/money');

const PAYMENT_METHODS = Object.freeze(['cash', 'card', 'transfer']);

class BookingPaymentError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
const fail = (status, code, message) => { throw new BookingPaymentError(status, code, message); };

const sameBusinessSql = (column, alias) => `COALESCE(${column}, '${DEFAULT_BUSINESS_CONTEXT}')
    = COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}')`;

// Whole hryvnias already received for booking `b`: recorded payments plus the cash
// register or, without it, confirmed deposits. What paid_amount held before the recorded
// payments is never lost, but it may already include the deposit, so the larger one counts.
const legacyCollectedSql = `GREATEST(
    FLOOR((${collectedMinorSql}) / 100.0),
    ${recordedPaymentsSql} + GREATEST(COALESCE(b.paid_amount, 0) - ${recordedPaymentsSql}, FLOOR(COALESCE(
        (SELECT SUM(p.total_amount_minor - COALESCE((SELECT SUM(r.amount_minor) FROM payment_refunds r
                WHERE r.payment_order_id = p.id AND r.money_refund_status = 'refunded'), 0)) / 100.0
           FROM payment_orders p
          WHERE p.source_type = 'booking' AND p.source_id = b.id AND p.currency = 'UAH'
            AND p.payment_status IN ('confirmed', 'recorded', 'refunded')
            AND ${sameBusinessSql("COALESCE(p.business_context, p.source_snapshot->>'business_context')", 'b')}),
        (SELECT SUM(d.paid_amount) FROM banquet_deposits d
          WHERE d.primary_booking_id = b.id AND ${confirmedDepositSql('d')}
            AND ${sameBusinessSql('d.business_context', 'b')}),
        0)))
)`;

// Use the same one-source-of-truth expression as the lead payment state.
const exactSql = `COALESCE(b.extra_data->'promotion'->>'roundingPolicy'='net-half-up-v1'
    AND b.extra_data->'promotion'->>'source'='code', false)`;
const collectedSql = `CASE WHEN ${exactSql} THEN trunc((${collectedMinorSql})::numeric / 100, 2)
    ELSE (${legacyCollectedSql})::bigint END`;

// A booking marked as paid before payments were recorded stays settled even when its
// paid_amount is missing. With recorded payments the real sums decide.
const debtSourceSql = `
    SELECT b.*, ${exactSql} AS exact_amount, collected.amount AS collected_amount, b.price - collected.amount AS debt_amount
      FROM bookings b
      CROSS JOIN LATERAL (SELECT (${collectedSql}) AS amount) collected
     WHERE ${businessBookingSql('b')} AND b.status = 'confirmed' AND b.linked_to IS NULL AND b.price > 0
       AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
       AND b.date::date <= $2::date
       AND (${exactSql} OR COALESCE(b.payment_status, '') <> 'paid' OR ${recordedPaymentsSql} > 0)
       AND collected.amount < b.price`;

async function readDebtSummary(client, businessContext, today = kyivCalendarDate()) {
    const { rows } = await client.query(
        `SELECT COUNT(*)::int AS count, COALESCE(SUM(debt_amount), 0) AS total_debt FROM (${debtSourceSql}) debts`,
        [businessContext, today]
    );
    return { count: rows[0]?.count || 0, totalDebt: Number(rows[0]?.total_debt || 0) };
}

async function readDebts(client, businessContext, { limit = 100, offset = 0, today = kyivCalendarDate() } = {}) {
    const [summary, page] = await Promise.all([
        readDebtSummary(client, businessContext, today),
        client.query(
            `SELECT debts.id, debts.date, debts.time, debts.label, debts.program_name, debts.price, debts.original_price, debts.discount_amount, debts.exact_amount,
                    debts.payment_status, debts.collected_amount, debts.debt_amount, debts.customer_id,
                    c.name AS customer_name, c.phone AS customer_phone
               FROM (${debtSourceSql}) debts
               LEFT JOIN customers c ON c.id = debts.customer_id
              ORDER BY debts.date DESC, debts.id LIMIT $3 OFFSET $4`,
            [businessContext, today, limit, offset]
        )
    ]);
    return { ...summary, rows: page.rows };
}

function paymentMinor(value) {
    if (!['number','string'].includes(typeof value) || !/^\d{1,10}(?:[.,]\d{1,2})?$/.test(String(value).trim())) {
        fail(400, 'BOOKING_PAYMENT_AMOUNT_INVALID', 'Введіть гривні з точністю до копійок.');
    }
    const minor = uahDecimalToMinorUnits(String(value).replace(',', '.'));
    if (minor > 214748364700n) fail(400, 'BOOKING_PAYMENT_AMOUNT_INVALID', 'Сума завелика.');
    return minor;
}

function normalizePayment(input = {}, today = kyivCalendarDate(), exact = false) {
    const amount = exact ? Number(paymentMinor(input.amount)) / 100 : Number(input.amount);
    if (exact && (amount <= 0 || (input.currency !== undefined && input.currency !== 'UAH'))) {
        fail(400, 'BOOKING_PAYMENT_AMOUNT_INVALID', 'Потрібна додатна сума у гривнях.');
    }
    if (!exact && (!Number.isSafeInteger(amount) || amount <= 0)) {
        fail(400, 'BOOKING_PAYMENT_AMOUNT_INVALID', 'Вкажіть суму оплати цілими гривнями, більшу за нуль.');
    }
    if (!PAYMENT_METHODS.includes(input.paymentMethod)) {
        fail(400, 'BOOKING_PAYMENT_METHOD_REQUIRED', 'Виберіть спосіб оплати: готівка, картка або переказ.');
    }
    const date = String(input.date || '');
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
        fail(400, 'BOOKING_PAYMENT_DATE_INVALID', 'Вкажіть дату, коли отримали гроші.');
    }
    if (date > today) fail(400, 'BOOKING_PAYMENT_DATE_FUTURE', 'Дата оплати не може бути в майбутньому.');
    return { amount, paymentMethod: input.paymentMethod, date };
}

/** Records money received for a booking debt. Call inside a transaction. */
async function recordBookingPayment(client, { businessContext, bookingId, input, createdBy, today = kyivCalendarDate() }) {
    await assertLegacyBookingWritable(client, businessContext, bookingId);
    const locked = await client.query(
        `SELECT b.id FROM bookings b WHERE ${businessBookingSql('b')} AND b.id = $1
            AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2 FOR UPDATE`,
        [bookingId, businessContext]
    );
    if (!locked.rowCount) fail(404, 'BOOKING_NOT_FOUND', 'Бронювання не знайдено');
    // Read after the lock, so a payment saved a moment ago is already counted.
    const { rows } = await client.query(
        `SELECT b.price, b.status, b.linked_to, b.label, b.program_name, b.payment_status,
                ${recordedPaymentsSql} > 0 AS has_recorded_payments, ${exactSql} AS exact_amount, (${collectedSql}) AS collected_amount
           FROM bookings b WHERE b.id = $1`,
        [bookingId]
    );
    const booking = rows[0];
    if (booking.status !== 'confirmed' || booking.linked_to) {
        fail(409, 'BOOKING_NOT_PAYABLE', 'Оплату можна записати лише для підтвердженого основного бронювання.');
    }
    const exact = booking.exact_amount === true;
    const payment = normalizePayment(input, today, exact);
    const paidMinor = uahDecimalToMinorUnits(String(booking.collected_amount ?? 0));
    const priceMinor = uahDecimalToMinorUnits(String(booking.price ?? 0));
    const amountMinor = uahDecimalToMinorUnits(String(payment.amount));
    const settledEarlier = !exact && booking.payment_status === 'paid' && !booking.has_recorded_payments;
    const debtMinor = settledEarlier || paidMinor >= priceMinor ? 0n : priceMinor - paidMinor;
    const requestId = input.requestId;
    let command;
    if (exact) {
        if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId)) {
            fail(400, 'BOOKING_REQUEST_ID_REQUIRED', 'Потрібен ідентифікатор запиту. Оновіть сторінку.');
        }
        command = { ...payment, expectedMinor: String(paymentMinor(input.expectedDebt)), actor: createdBy ?? null };
        // Read after the booking lock. An interrupted response can be replayed after COMMIT.
        const { rows: [receipt] } = await client.query(
            `SELECT r.command=$4::jsonb AS same, r.result, ft.id IS NOT NULL AS active
               FROM finance_booking_payment_receipts r LEFT JOIN finance_transactions ft
                 ON ft.id=r.transaction_id AND ft.booking_id=r.booking_id AND ft.type='payment'
                 AND ft.business_context=r.business_context
              WHERE r.business_context=$1 AND r.booking_id=$2 AND r.request_id=$3`,
            [businessContext, bookingId, requestId, command]);
        if (receipt) {
            if (!receipt.same || !receipt.active) fail(409, 'BOOKING_PAYMENT_CONFLICT', 'Запит змінено або запис оплати скасовано.');
            return receipt.result;
        }
    }
    if (exact ? command.expectedMinor !== String(debtMinor) : Number(input.expectedDebt) !== Number(debtMinor)/100) {
        fail(409, 'BOOKING_DEBT_CHANGED', 'Борг за цим бронюванням змінився. Оновіть список і перевірте суму.');
    }
    if (amountMinor > debtMinor) {
        fail(400, 'BOOKING_PAYMENT_TOO_LARGE', `Сума більша за борг. Залишок до оплати: ${uahText(Number(debtMinor) / 100)} ₴.`);
    }
    const paidAmount = Number(paidMinor + amountMinor) / 100;
    const paymentStatus = paidMinor + amountMinor >= priceMinor ? 'paid' : 'partial';
    const title = booking.label || booking.program_name;
    const inserted = await client.query(
        `INSERT INTO finance_transactions
            (business_context, type, category_id, amount, description, date, payment_method, booking_id, created_by)
         VALUES ($1, '${BOOKING_PAYMENT_TYPE}', NULL, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [businessContext, payment.amount, `Оплата бронювання ${bookingId}${title ? ` (${title})` : ''}`,
            payment.date, payment.paymentMethod, bookingId, createdBy || null]
    );
    // Only this payment goes into paid_amount. A deposit lives in its own row: copied here, it
    // would stay "received" after the accountant takes the confirmation back.
    if (exact) {
        // A register refund can leave the cached balance above verified receipts.
        // Cap that cache before applying the new movement. Never copy a deposit into it.
        await client.query(`UPDATE bookings SET paid_amount = LEAST(COALESCE(paid_amount, 0), $4::numeric)
            + $1::numeric, payment_status = $2 WHERE id = $3`,
            [payment.amount, paymentStatus, bookingId, minorUnitsToUahDecimal(paidMinor)]);
    } else {
        await client.query('UPDATE bookings SET paid_amount = COALESCE(paid_amount, 0) + $1::int, payment_status = $2 WHERE id = $3',
            [payment.amount, paymentStatus, bookingId]);
    }
    const result = { transactionId: inserted.rows[0].id, amount: payment.amount, paidAmount, paymentStatus,
        debtAmount: Number(debtMinor - amountMinor) / 100 };
    if (exact) await client.query(
        `INSERT INTO finance_booking_payment_receipts
            (business_context,booking_id,request_id,transaction_id,command,result) VALUES ($1,$2,$3,$4,$5,$6)`,
        [businessContext, bookingId, requestId, result.transactionId, command, result]);
    return result;
}

/** Takes a deleted payment back out of the booking. Call in the transaction that deletes the row. */
async function reverseBookingPayment(client, transaction) {
    if (transaction.type !== BOOKING_PAYMENT_TYPE || !transaction.booking_id) return;
    await client.query(
        'UPDATE bookings SET paid_amount = GREATEST(COALESCE(paid_amount, 0) - $2::numeric, 0) WHERE id = $1',
        [transaction.booking_id, transaction.amount]
    );
    // A second statement, so the status is read from the sums that are left.
    await client.query(
        `UPDATE bookings b
            SET payment_status = CASE WHEN ${exactSql} THEN
                CASE WHEN (${collectedSql}) >= b.price THEN 'paid' WHEN (${collectedSql}) > 0 THEN 'partial' ELSE 'pending' END
                WHEN COALESCE(b.paid_amount, 0) = 0 THEN 'pending'
                WHEN (${collectedSql}) >= COALESCE(b.price, 0) THEN 'paid' ELSE 'partial' END
          WHERE b.id = $1`,
        [transaction.booking_id]
    );
}

module.exports = {
    PAYMENT_METHODS, BookingPaymentError, normalizePayment, exactSql, collectedSql,
    readDebts, readDebtSummary, recordBookingPayment, reverseBookingPayment
};
