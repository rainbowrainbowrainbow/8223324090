'use strict';

const CONFIRMED = 'Підтверджено';
const CANCELLED = 'Скасовано / повернено';
const PROBLEMS = Object.freeze(['Оплату не знайдено', 'Сума не збігається']);
const LEGACY_VERIFIED = Object.freeze(['accountant_verified', 'corrected']);

/**
 * One rule for "is this deposit really collected". The accountant's decision
 * wins; the older status is read only when there is no accounting status.
 * Rows once saved as `corrected` with a problem decision are therefore problems.
 */
function depositMoneyState({ status, accountingStatus } = {}) {
    if (!status && !accountingStatus) return 'missing';
    if (status === 'cancelled' || accountingStatus === CANCELLED) return 'cancelled';
    if (accountingStatus) {
        if (accountingStatus === CONFIRMED) return 'verified';
        return PROBLEMS.includes(accountingStatus) ? 'problem' : 'pending';
    }
    return LEGACY_VERIFIED.includes(status) ? 'verified' : 'pending';
}

// SQL twin of the rule. Only the amount the accountant entered is money.
function confirmedDepositSql(alias = 'd') {
    return `${alias}.accounting_status = '${CONFIRMED}' AND ${alias}.status <> 'cancelled' AND ${alias}.paid_amount > 0`;
}

module.exports = { depositMoneyState, confirmedDepositSql };
