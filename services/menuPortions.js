'use strict';

/**
 * How a dish may be divided in an order. A dish is sold whole until its product card allows parts of it
 * (docs/specs/menu-portions.md). Sums with kopecks are a separate decision: bookings keep whole hryvnias.
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const PORTION_RULES = Object.freeze({
    1: 'замовляють лише цілими порціями',
    0.5: 'можна замовити цілу порцію або половинку',
    0.25: 'можна замовити з кроком 0,25 порції',
    0.1: 'можна замовити з кроком 0,1'
});
const PORTION_STEPS = Object.freeze([1, 0.5, 0.25, 0.1]);

const hundredths = value => Math.round(Number(value) * 100);
const decimal = value => String(value).replace('.', ',');
const isWhole = value => hundredths(value) % 100 === 0;

/** The step of a product card, or null for a value that no card can hold. */
function normalizePortionStep(value) {
    return PORTION_STEPS.find(step => step === Number(value)) ?? null;
}

// «100 г» or «кг» is a measure, not a portion: 1,25 kg of a cake is 12,5 of it. The unit is a free text, so «за 100 грамів»
// and «грн/100г» are read too. js/programs-page.js keeps the same line for its form; a test compares them.
const MEASURED_UNIT = /^(?:(?:грн|₴)\s*\/\s*|\/\s*|(?:ціна\s+)?за\s+)?(?:\d+(?:[,.]\d+)?\s*)?(?:кг|кіло|кілограм\p{L}*|г|гр|грам\p{L}*|мг|л|літр\p{L}*|мл|мілілітр\p{L}*)\.?$/iu;

/** The chosen step, or the default of a card where nobody has chosen: whole portions, 0.1 for a measured unit. */
function effectivePortionStep(value, servingUnit) {
    return normalizePortionStep(value) || (MEASURED_UNIT.test(String(servingUnit || '').trim()) ? 0.1 : 1);
}

const fitsPortionStep = (quantity, step) => hundredths(quantity) % hundredths(step) === 0;

function portionError(message, code, details) {
    return Object.assign(new Error(message), { publicMessage: message, statusCode: 422, code, details });
}

const dishKey = item => JSON.stringify([item.productId || null, item.productId ? null : item.title, hundredths(item.quantity)]);

/**
 * Refuses parts of dishes that are sold whole. A quantity already saved in this party stays valid:
 * a changed card must not block an unrelated edit of an old booking.
 */
async function assertMenuPortions(queryable, { positions = [], savedPositions = [], businessContext } = {}) {
    const saved = new Set(savedPositions.map(dishKey));
    const divided = positions.filter(item => !isWhole(item.quantity) && !saved.has(dishKey(item)));
    if (!divided.length) return;
    const ids = [...new Set(divided.map(item => item.productId).filter(Boolean))];
    const { rows } = ids.length ? await queryable.query(
        `SELECT id, portion_step, serving_unit FROM products
          WHERE id = ANY($1::text[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [ids, businessContext || DEFAULT_BUSINESS_CONTEXT]
    ) : { rows: [] };
    const steps = new Map(rows.map(row => [String(row.id), effectivePortionStep(row.portion_step, row.serving_unit)]));
    const stepOf = item => steps.get(String(item.productId)) || effectivePortionStep(null, item.servingUnit);
    const wrong = divided.find(item => !fitsPortionStep(item.quantity, stepOf(item)));
    if (!wrong) return;
    const step = stepOf(wrong);
    throw portionError(
        `«${wrong.title}»: ${PORTION_RULES[step]}. Зараз вказано ${decimal(wrong.quantity)}. Змініть кількість або порції в картці продукту.`,
        'MENU_PORTION_NOT_ALLOWED',
        { field: 'menuPositions', productId: wrong.productId || null, quantity: wrong.quantity, portionStep: step }
    );
}

/** Explains a total that the menu brought to kopecks, before the database refuses it. */
function assertWholeMenuTotal(total, positions = []) {
    if (isWhole(total)) return;
    const wrong = positions.find(item => !isWhole(item.subtotal));
    if (!wrong) return;
    const money = value => decimal(isWhole(value) ? Math.round(value) : Number(value).toFixed(2));
    throw portionError(
        `Сума меню виходить з копійками: «${wrong.title}», ${decimal(wrong.quantity)} × ${money(wrong.unitPrice)} ₴ = ${money(wrong.subtotal)} ₴. Змініть кількість або ціну, щоб сума була цілою.`,
        'MENU_TOTAL_HAS_KOPECKS',
        { field: 'menuPositions', productId: wrong.productId || null, subtotal: wrong.subtotal }
    );
}

module.exports = { PORTION_STEPS, normalizePortionStep, effectivePortionStep, fitsPortionStep, assertMenuPortions, assertWholeMenuTotal };
