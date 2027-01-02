'use strict';

/**
 * Which offer is better for one need. Pure: rows in, an explained order out. The rules are from docs/specs/suppliers.md.
 * Every number that a person sees next to an offer is counted here, on the server, in exact kopecks.
 */
const { MAX_PRICE_DAYS, freshPriceDays } = require('./policy');
const money = require('./money');

const DAY_MS = 86_400_000;
const addDays = (day, count) => new Date(Date.parse(day + 'T00:00:00Z') + count * DAY_MS).toISOString().slice(0, 10);

/** Whole packs, not less than the minimum of the supplier. */
function orderQuantity(needed, { packSize, minOrderQuantity }) {
    return Math.ceil(Math.max(needed, minOrderQuantity) / packSize) * packSize;
}

/** However long a supplier promises a price, somebody checks it again within a year. */
const lastTrustedDay = checkedOn => addDays(checkedOn, MAX_PRICE_DAYS);

/** The last day when a price may be used: its own «діє до», otherwise so many days after it was checked. */
function freshUntil(offer) {
    if (!offer.validUntil) return addDays(offer.checkedOn, freshPriceDays(offer.category));
    const limit = lastTrustedDay(offer.checkedOn);
    return offer.validUntil < limit ? offer.validUntil : limit;
}

/** Everything that has to be paid, in kopecks; null when a part of it is not known. */
function fullPrice(offer, quantity) {
    if (offer.currency !== 'UAH' || offer.deliveryPrice === null) return null;
    const goods = money.lineAmount(offer.unitPrice, quantity);
    const parts = {
        goods, delivery: money.kopecks(offer.deliveryPrice), commission: money.percentOf(goods, offer.commissionPercent),
        tax: money.percentOf(goods, offer.taxPercent), extra: money.kopecks(offer.extraAmount)
    };
    return { ...parts, total: Object.values(parts).reduce((sum, part) => sum + part, 0n) };
}

// `hard`: no order until it is fixed. Otherwise a person may still choose the offer and has to write why.
const REASONS = Object.freeze({
    archived: { hard: true, text: 'Картка постачальника в архіві' },
    suspended: { hard: true, text: 'Постачальника призупинено' },
    not_verified: { hard: true, text: 'Постачальника ще не перевірено' },
    stale_price: { hard: true, text: 'Ціна застаріла, запитайте нову' },
    unit: { hard: true, text: 'Ціна за іншу одиницю' },
    currency: { hard: true, text: 'Ціна у валюті без курсу, запитайте ціну в гривнях' },
    delivery_unknown: { hard: true, text: 'Невідома вартість доставки' },
    over_budget: { hard: false, text: 'Дорожче за бюджет' },
    late: { hard: false, text: 'Не встигає до потрібного дня' },
    lead_unknown: { hard: false, text: 'Невідомий строк доставки' },
    not_enough: { hard: false, text: 'У постачальника не вистачає кількості' },
    below_minimum: { hard: false, text: 'Сума менша за мінімальну в постачальника' }
});

function reasonsOf(offer, need, { today, quantity, price, arrivesOn }) {
    const { supplier } = offer;
    const codes = [
        supplier.isActive === false && 'archived',
        supplier.status === 'suspended' && 'suspended',
        supplier.status === 'candidate' && 'not_verified',
        today > freshUntil(offer) && 'stale_price',
        need.unit && offer.unit !== need.unit && 'unit',
        offer.currency !== 'UAH' && 'currency',
        offer.currency === 'UAH' && offer.deliveryPrice === null && 'delivery_unknown',
        price && need.budgetAmount && price.total > money.kopecks(need.budgetAmount) && 'over_budget',
        need.neededOn && arrivesOn && arrivesOn > need.neededOn && 'late',
        need.neededOn && !arrivesOn && 'lead_unknown',
        offer.availableQuantity !== null && offer.availableQuantity < quantity && 'not_enough',
        price && supplier.minOrderAmount && price.goods < money.kopecks(supplier.minOrderAmount) && 'below_minimum'
    ];
    return codes.filter(Boolean).map(code => ({ code, ...REASONS[code] }));
}

/** One offer with its numbers for this need. */
function evaluate(offer, need, today) {
    const quantity = orderQuantity(need.quantity, offer);
    const price = fullPrice(offer, quantity);
    const leadDays = offer.leadTimeDays ?? null;
    const arrivesOn = leadDays === null ? null : addDays(today, leadDays);
    const reasons = reasonsOf(offer, need, { today, quantity, price, arrivesOn });
    return {
        offer, quantity, surplus: quantity - need.quantity, price, leadDays, arrivesOn, freshUntil: freshUntil(offer), reasons,
        availabilityKnown: offer.availableQuantity !== null,
        allowed: !reasons.some(reason => reason.hard), fits: reasons.length === 0
    };
}

const compareBig = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const days = item => item.leadDays ?? Number.MAX_SAFE_INTEGER;

function byPriority(priority) {
    const bySum = (a, b) => compareBig(a.price.total, b.price.total);
    const byDays = (a, b) => days(a) - days(b);
    const rules = [
        ...(priority === 'speed' ? [byDays, bySum] : [bySum, byDays]),
        (a, b) => Number(b.availabilityKnown) - Number(a.availabilityKnown),
        (a, b) => a.surplus - b.surplus,
        (a, b) => (b.offer.supplier.rating ?? 0) - (a.offer.supplier.rating ?? 0),
        (a, b) => a.offer.id - b.offer.id
    ];
    return (a, b) => rules.reduce((found, rule) => found || rule(a, b), 0);
}

/** Fitting offers in order (the first one is the advice) and the rest with the reasons. */
function compareOffers(need, offers, { today, priority = 'price' }) {
    const evaluated = offers.map(offer => evaluate(offer, need, today));
    const fitting = evaluated.filter(item => item.fits).sort(byPriority(priority));
    const hardness = item => (item.allowed ? 0 : 1);
    const rest = evaluated.filter(item => !item.fits)
        .sort((a, b) => hardness(a) - hardness(b) || a.reasons.length - b.reasons.length || (a.price && b.price ? compareBig(a.price.total, b.price.total) : a.price ? -1 : b.price ? 1 : 0)
            || a.offer.id - b.offer.id);
    return { priority, fitting, rest };
}

module.exports = { REASONS, addDays, compareOffers, evaluate, freshUntil, fullPrice, lastTrustedDay, orderQuantity, reasonsOf };
