'use strict';

const { normalizeMinorUnits } = require('./money');

const CASH_COUNT_FIELDS = Object.freeze(['cashActualMinor', 'openingCashMinor', 'reason']);
const REASON_MAX_LENGTH = 240;
// A mistyped extra zero is far more likely than a drawer with more than a million UAH.
const MAX_CASH_MINOR = 100000000n;

class ShiftCashError extends Error {
    constructor(code, message, { status = 422, details = {} } = {}) {
        super(message || code);
        this.name = 'ShiftCashError';
        this.code = code;
        this.status = status;
        this.details = details;
    }
}

function cashMinor(value, code) {
    let amount;
    try {
        amount = normalizeMinorUnits(value);
    } catch (_) {
        throw new ShiftCashError(code, 'Cash amount must be a non-negative whole number of kopiykas');
    }
    if (amount > MAX_CASH_MINOR) throw new ShiftCashError(code, 'Cash amount is too large');
    return amount;
}

function snapshotOf(shift) {
    const snapshot = shift?.provider_snapshot;
    return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot : {};
}

/** Change money that was in the drawer before the first sale; null while nobody recorded it. */
function recordedOpeningCashMinor(shift) {
    const amount = snapshotOf(shift).opening_cash?.amount_minor;
    return amount == null ? null : BigInt(amount);
}

function projectCashCount(shift) {
    const count = snapshotOf(shift).cash_count;
    if (!count) return null;
    return {
        openingCashMinor: count.opening_minor,
        expectedMinor: count.expected_minor,
        actualMinor: count.actual_minor,
        differenceMinor: count.difference_minor,
        reason: count.reason || null,
        countedAt: count.counted_at || null
    };
}

/** The close request may carry only the drawer count. No count means an older page: nothing is recorded. */
function parseCloseCashCount(body) {
    if (body == null || (typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0)) return null;
    if (typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !CASH_COUNT_FIELDS.includes(key))
        || body.cashActualMinor == null) {
        throw new ShiftCashError('phase1_close_body_unsupported', 'Phase-1 close accepts only the drawer count');
    }
    return {
        actual: cashMinor(body.cashActualMinor, 'cash_count_invalid'),
        opening: body.openingCashMinor == null ? null : cashMinor(body.openingCashMinor, 'opening_cash_invalid'),
        reason: String(body.reason ?? '').trim().slice(0, REASON_MAX_LENGTH)
    };
}

/**
 * Compares the counted drawer with the shift operations. `checklist.cashExpectedMinor` already
 * includes the recorded opening cash, so an amount corrected in the close form replaces it.
 */
function resolveCloseCashCount({ count, shift, checklist, user, now = new Date() }) {
    const recorded = recordedOpeningCashMinor(shift) ?? 0n;
    const opening = count.opening ?? recorded;
    const expected = BigInt(checklist.cashExpectedMinor) - recorded + opening;
    const difference = count.actual - expected;
    if (difference !== 0n && !count.reason) {
        throw new ShiftCashError('cash_count_reason_required', 'Counted cash differs from the shift operations; a reason is required', {
            details: {
                expectedMinor: expected.toString(),
                actualMinor: count.actual.toString(),
                differenceMinor: difference.toString()
            }
        });
    }
    return {
        opening_minor: opening.toString(),
        expected_minor: expected.toString(),
        actual_minor: count.actual.toString(),
        difference_minor: difference.toString(),
        reason: difference === 0n ? null : count.reason,
        counted_by_user_id: user?.id || null,
        counted_at: now.toISOString()
    };
}

module.exports = {
    ShiftCashError,
    cashMinor,
    parseCloseCashCount,
    projectCashCount,
    recordedOpeningCashMinor,
    resolveCloseCashCount
};
