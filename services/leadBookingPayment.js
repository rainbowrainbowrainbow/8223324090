'use strict';

const { confirmedDepositSql } = require('./depositMoneyState');
const { BOOKING_PAYMENT_TYPE } = require('./financeReceivedMoney');

// Hryvnias recorded by hand as payments of booking `b`. paid_amount already includes them.
const recordedPaymentsSql = `COALESCE((SELECT SUM(ft.amount) FROM finance_transactions ft
      WHERE ft.booking_id = b.id AND ft.type = '${BOOKING_PAYMENT_TYPE}'
        AND COALESCE(ft.business_context, 'event_genix') = COALESCE(b.business_context, 'event_genix')), 0)`;

// Read exactly one accounting source, in kopecks. An enrolled manual booking
// remains on the signed ledger even when a refund brings its balance to zero.
// Recorded payments are added to the other source: they never replace a deposit.
const collectedSql = depositSql => `COALESCE(
    (SELECT COALESCE(SUM(leg.amount_minor), 0)
       FROM finance_manual_booking_scopes s
       LEFT JOIN finance_manual_operations op
         ON op.business_context = s.business_context AND op.booking_id = s.booking_id
       LEFT JOIN finance_manual_legs leg
         ON leg.operation_id = op.id AND leg.business_context = op.business_context
      WHERE s.booking_id = b.id AND s.business_context = COALESCE(b.business_context, 'event_genix')
      GROUP BY s.booking_id),
    ${recordedPaymentsSql} * 100 + COALESCE(
    (SELECT SUM(CASE WHEN p.payment_status = 'refunded' THEN 0
                ELSE p.total_amount_minor - COALESCE((
                    SELECT SUM(r.amount_minor) FROM payment_refunds r
                     WHERE r.payment_order_id = p.id AND r.money_refund_status = 'refunded'
                ), 0) END)
       FROM payment_orders p
      WHERE p.source_type = 'booking' AND p.source_id = b.id AND p.currency = 'UAH'
        AND COALESCE(p.business_context, p.source_snapshot->>'business_context', 'event_genix')
            = COALESCE(b.business_context, 'event_genix')
        AND p.payment_status IN ('confirmed', 'recorded', 'refunded')),
    CASE WHEN b.payment_status IN ('partial', 'paid', 'refunded')
              AND (${recordedPaymentsSql} = 0 OR b.paid_amount > ${recordedPaymentsSql})
         THEN CASE WHEN b.payment_status = 'refunded' THEN 0
                   ELSE (b.paid_amount - ${recordedPaymentsSql})::numeric * 100 END END,
    ${depositSql},
    0))`;
const collectedMinorSql = collectedSql(`(SELECT d.paid_amount::numeric * 100
       FROM banquet_deposits d
      WHERE d.primary_booking_id = b.id AND d.business_context = COALESCE(b.business_context, 'event_genix')
        AND ${confirmedDepositSql('d')}
      ORDER BY d.updated_at DESC, d.id DESC LIMIT 1)`);
// The same money without a deposit: a deposit is whole hryvnias and never settles the terms of a booking.
const paymentsMinorSql = collectedSql('NULL');

function bookingPaymentState(row) {
    const balance = Number(row.collected_minor);
    if (!(balance > 0)) return 'unpaid';
    const total = Math.round(Number(row.price) * 100);
    if (!(total > 0)) return 'received';
    return balance >= total ? 'paid' : 'partial';
}

module.exports = { collectedMinorSql, paymentsMinorSql, recordedPaymentsSql, bookingPaymentState };
