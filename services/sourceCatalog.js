'use strict';

/**
 * One catalog of contact sources («Джерело звернення») shared by leads,
 * customers and bookings (X-09).
 *
 * - `key` is the stored value. Existing keys are kept as they are stored today
 *   (including `walk-in`), so no data rewrite is needed.
 * - `businesses: null` means every business; otherwise the list of business
 *   contexts where the source may be chosen.
 * - `selectable: false` marks sources that are only shown for existing records
 *   or written by the system (webhooks, conversions), never offered in forms.
 */

const { normalizeBusinessContext, DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const SOURCE_CATALOG = Object.freeze([
    { key: 'instagram', label: 'Instagram', aliases: ['insta', 'ig', 'інстаграм'] },
    { key: 'telegram', label: 'Telegram', aliases: ['tg', 'телеграм'] },
    { key: 'facebook', label: 'Facebook', aliases: ['fb', 'фейсбук'] },
    { key: 'viber', label: 'Viber', aliases: ['вайбер'] },
    { key: 'tiktok', label: 'TikTok', aliases: ['tik tok', 'тік ток', 'тікток'] },
    { key: 'google', label: 'Google', aliases: ['гугл'] },
    { key: 'site', label: 'Сайт', aliases: ['website', 'web', 'сайт'] },
    { key: 'phone', label: 'Дзвінок', aliases: ['call', 'телефон', 'дзвінок'] },
    { key: 'walk-in', label: 'Прийшли особисто', aliases: ['walk_in', 'walkin', 'прийшли', 'прийшли особисто'] },
    { key: 'recommendation', label: 'За рекомендацією', aliases: ['recommend', 'referral', 'рекомендація', 'за рекомендацією', 'рекомендовано'] },
    { key: 'repeat', label: 'Повторне звернення', aliases: ['returning', 'повторний', 'повторний клієнт', 'повторне звернення', 'повторне', 'постійний'] },
    { key: 'maysternya_site', label: 'Сайт Майстерні', aliases: ['maysternya site', 'сайт майстерні', 'майстерня сайт'], businesses: ['maysternya_doli'] },
    { key: 'maysternya_bot', label: 'Бот Майстерні', aliases: ['maysternya bot', 'бот майстерні', 'майстерня бот', 'бот-хуки майстерні'], businesses: ['maysternya_doli'] },
    { key: 'other', label: 'Інше', aliases: ['інше', 'інший', 'інше джерело'] },
    // Shown for existing records only.
    { key: 'turbo', label: 'Turbo', aliases: ['турбо'], selectable: false },
    { key: 'bnderoga', label: 'Бендерога', aliases: ['bnd', 'бендерога'], selectable: false },
    { key: 'manual', label: 'Ручне внесення', aliases: ['operator', 'ручний', 'ручне внесення', 'вручну'], selectable: false },
    { key: 'lead', label: 'З ліда', aliases: ['лід', 'з ліда'], selectable: false },
    { key: 'booking', label: 'З бронювання', aliases: ['бронювання', 'з бронювання'], selectable: false },
    { key: 'landing', label: 'Форма на сайті', aliases: [], selectable: false },
    { key: 'universal', label: 'Інтеграція', aliases: [], selectable: false },
    // C-03: customers created by the vCard import.
    { key: 'import', label: 'Імпорт', aliases: ['імпорт', 'vcard', 'vcf'], selectable: false }
].map(entry => Object.freeze({
    businesses: null,
    selectable: true,
    ...entry,
    aliases: Object.freeze([...(entry.aliases || [])])
})));

const UNKNOWN_SOURCE = Object.freeze({ key: 'unknown', label: 'Не вказано' });
const UNKNOWN_ALIASES = Object.freeze(['', 'unknown', 'null', 'undefined', 'не вказано', 'невідомо', 'невідоме джерело', '— не вказано —']);

const ENTRY_BY_KEY = new Map(SOURCE_CATALOG.map(entry => [entry.key, entry]));
const KEY_BY_ALIAS = new Map();
for (const entry of SOURCE_CATALOG) {
    KEY_BY_ALIAS.set(entry.key, entry.key);
    for (const alias of entry.aliases) KEY_BY_ALIAS.set(alias, entry.key);
}

function lookupKey(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim().toLowerCase();
}

/**
 * Resolves raw input to a catalog key.
 * @returns {string|null} catalog key, 'unknown' for empty, or null if unrecognized.
 */
function resolveSourceKey(value) {
    const key = lookupKey(value);
    if (UNKNOWN_ALIASES.includes(key)) return UNKNOWN_SOURCE.key;
    return KEY_BY_ALIAS.get(key) || null;
}

function sourceEntry(key) {
    if (key === UNKNOWN_SOURCE.key) return UNKNOWN_SOURCE;
    return ENTRY_BY_KEY.get(key) || null;
}

function sourceLabel(value) {
    const key = resolveSourceKey(value);
    if (key) return sourceEntry(key).label;
    return ENTRY_BY_KEY.get('other').label;
}

function isSourceAvailableForBusiness(entry, businessContext) {
    if (!entry || !entry.businesses) return true;
    const context = normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT;
    return entry.businesses.includes(context);
}

/**
 * Sources a person may choose for a business, in display order.
 */
function listSelectableSources(businessContext) {
    return SOURCE_CATALOG
        .filter(entry => entry.selectable && isSourceAvailableForBusiness(entry, businessContext))
        .map(({ key, label }) => ({ key, label }));
}

/**
 * Public read model for the catalog endpoint.
 */
/**
 * Options for a source filter: «Не вказано» plus every source a record of
 * this business can carry, including system-only ones.
 */
function listFilterSources(businessContext) {
    return [
        { key: UNKNOWN_SOURCE.key, label: UNKNOWN_SOURCE.label },
        ...SOURCE_CATALOG
            .filter(entry => isSourceAvailableForBusiness(entry, businessContext))
            .map(({ key, label }) => ({ key, label }))
    ];
}

function sourceCatalogForBusiness(businessContext) {
    return {
        options: listSelectableSources(businessContext),
        filterOptions: listFilterSources(businessContext),
        labels: Object.fromEntries([
            [UNKNOWN_SOURCE.key, UNKNOWN_SOURCE.label],
            ...SOURCE_CATALOG.map(entry => [entry.key, entry.label])
        ])
    };
}

/**
 * Validates a source chosen in a form.
 * - empty → { ok: true, key: null }
 * - unknown text → { ok: false, code: 'source_unknown' }
 * - not offered for this business → { ok: false, code: 'source_not_allowed' }
 *   unless it equals `currentKey` (an existing record keeps its source).
 */
function validateSourceInput(value, { businessContext, currentKey = null } = {}) {
    const key = resolveSourceKey(value);
    if (key === UNKNOWN_SOURCE.key) return { ok: true, key: null };
    if (!key) return { ok: false, code: 'source_unknown', error: 'Оберіть джерело зі списку' };
    if (currentKey && resolveSourceKey(currentKey) === key) return { ok: true, key };
    const entry = sourceEntry(key);
    if (!entry.selectable || !isSourceAvailableForBusiness(entry, businessContext)) {
        return { ok: false, code: 'source_not_allowed', error: 'Це джерело недоступне для цього бізнесу' };
    }
    return { ok: true, key };
}

module.exports = {
    SOURCE_CATALOG,
    UNKNOWN_SOURCE,
    UNKNOWN_ALIASES,
    isSourceAvailableForBusiness,
    listFilterSources,
    listSelectableSources,
    resolveSourceKey,
    sourceCatalogForBusiness,
    sourceEntry,
    sourceLabel,
    validateSourceInput
};
