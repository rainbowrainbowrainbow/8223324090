'use strict';

// The single place that decides which pay data about staff leaves the server.
// Staff, shift and attendance routers run every JSON answer through it, so a new
// field copied from a pay record stays hidden without a change in each handler.
// Calculation and storage never use this module.
const { resolveCapability } = require('./accountAccessPolicy');

const STAFF_PAY_CAPABILITY = 'hr.payroll.view';
const STAFF_PAY_FIELDS = new Set([
    'rate', 'hourly_rate', 'hourlyRate', 'rate_unit', 'rateUnit',
    'explicitRate', 'explicit_rate', 'explicit_hourly_rate', 'storedExplicitRate', 'ignoredExplicitRate',
    'fallbackRate', 'fallback_hourly_rate', 'effectiveRate',
    'profession_rates', 'professionRates', 'profession_rate_summary', 'professionRateSummary',
    'salary', 'base_salary', 'baseSalary', 'total_salary', 'totalSalary', 'estimated_salary', 'estimatedSalary',
    'compensation_snapshot', 'compensationSnapshot', 'compensation_allocations', 'compensationAllocations',
    'conditions', 'outstanding_payroll_installment_amount', 'totalFOP', 'zrs', 'zrsAmount'
]);
const NO_EXTRA_FIELDS = new Set();

function canViewStaffPay(user) {
    return resolveCapability(user, STAFF_PAY_CAPABILITY, { type: 'action' }).allowed;
}

function stripStaffPayFields(value, extraFields = NO_EXTRA_FIELDS) {
    if (Array.isArray(value)) return value.map(item => stripStaffPayFields(item, extraFields));
    if (!value || typeof value !== 'object' || value instanceof Date) return value;
    return Object.fromEntries(Object.entries(value)
        .filter(([key]) => !STAFF_PAY_FIELDS.has(key) && !extraFields.has(key))
        .map(([key, nested]) => [key, stripStaffPayFields(nested, extraFields)]));
}

function shapeStaffPayFields(value, user, extraFields) {
    return canViewStaffPay(user) ? value : stripStaffPayFields(value, extraFields);
}

// Express middleware for a router whose answers describe staff, shifts or attendance.
function installStaffPayFieldAccess(req, res, next) {
    if (!canViewStaffPay(req.user)) {
        const sendJson = res.json.bind(res);
        res.json = payload => sendJson(stripStaffPayFields(payload));
    }
    next();
}

module.exports = {
    STAFF_PAY_FIELDS, canViewStaffPay, stripStaffPayFields, shapeStaffPayFields, installStaffPayFieldAccess
};
