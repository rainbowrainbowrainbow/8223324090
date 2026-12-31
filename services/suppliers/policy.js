'use strict';

/**
 * The rules of the suppliers section that the owner may want to change, in one place.
 * Spec: docs/specs/suppliers.md
 */

// Who buys, who sees what it costs and who approves a purchase and vouches for a supplier. Granted by the registry, never by a role list.
const MANAGE_RIGHT = 'warehouse.procurement.manage';
const MONEY_RIGHT = 'warehouse.procurement.prices';
const APPROVE_RIGHT = 'warehouse.procurement.approve';

const CATEGORIES = Object.freeze({
    general: 'Загальні',
    consumable: 'Витратні матеріали',
    pinata: 'Піньяти',
    decor: 'Декор',
    prizes: 'Призи',
    craft: 'Майстер-класи',
    props: 'Реквізит',
    printing: 'Друк',
    food: 'Їжа',
    office: 'Канцелярія',
    tech: 'Техніка',
    repair: 'Ремонт',
    transport: 'Доставка й транспорт'
});

const VERIFICATION = Object.freeze({
    candidate: 'Не перевірено',
    verified: 'Перевірений',
    suspended: 'Призупинений'
});

// A price without «діє до» counts as fresh for this many days after it was checked.
const FRESH_PRICE_DAYS = Object.freeze({ default: 30, food: 7 });
// «Діє до» cannot be further than this from the day of the check.
const MAX_PRICE_DAYS = 365;

function freshPriceDays(category) {
    return FRESH_PRICE_DAYS[category] || FRESH_PRICE_DAYS.default;
}

// How long an approval of an order may be used. A price that ends earlier ends the approval too.
const APPROVAL_HOURS = 72;

// Which department a purchase belongs to in the list of purchases.
const DEPARTMENTS = Object.freeze({
    craft: 'animators', props: 'animators', prizes: 'animators', decor: 'animators', pinata: 'animators', consumable: 'cleaning', office: 'admin', food: 'cafe', tech: 'tech'
});
const departmentOf = category => DEPARTMENTS[category] || 'admin';

module.exports = { APPROVAL_HOURS, APPROVE_RIGHT, CATEGORIES, FRESH_PRICE_DAYS, MANAGE_RIGHT, MAX_PRICE_DAYS, MONEY_RIGHT, VERIFICATION, departmentOf, freshPriceDays };
