'use strict';

// Registry ownership remains after expiry/cleanup. Test money must never
// reappear in working reports merely because a short-lived run has ended.
function businessBookingIdSql(expression) {
    if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/i.test(expression)) throw new TypeError('Invalid booking SQL reference');
    return `NOT EXISTS (SELECT 1 FROM trusted_qa_run_entities finance_qa_booking
        JOIN finance_money_qa_runs finance_qa_run ON finance_qa_run.run_id = finance_qa_booking.run_id
        WHERE finance_qa_booking.entity_type = 'booking'
          AND finance_qa_booking.entity_id = ${expression}::text)`;
}

function businessBookingSql(alias = 'bookings') {
    if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new TypeError('Invalid booking SQL alias');
    return businessBookingIdSql(`${alias}.id`);
}

module.exports = { businessBookingIdSql, businessBookingSql };
