'use strict';

/**
 * One source for what the CRM calls a person's position and department.
 *
 * The position comes from the profession on the staff card (`staff.role_type` →
 * `hr_professions.title`), with the same title corrections as the profession
 * list itself. The old free text `staff.position` is only used when the card has
 * no known profession.
 *
 * Captions only: access is decided by roles and permissions, never by a position.
 */

const { PROFESSION_OVERRIDES } = require('./professions');

// Mirrors js/auth.js DEPARTMENT_NAMES (tests/staff-position.test.js keeps them equal).
const DEPARTMENT_LABELS = Object.freeze({
    animators: 'Аніматори',
    trampoline: 'Батутисти',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    kitchen: 'Кухня',
    tech: 'Технічний відділ',
    cleaning: 'Прибирання',
    security: 'Охорона',
    creative: 'Творчий відділ',
    finance: 'Фінанси',
    marketing: 'Маркетинг',
    management: 'Керівництво'
});

// Used when hr_professions has no title for a key. Mirrors js/auth.js ROLE_NAMES.
const PROFESSION_LABELS = Object.freeze({
    creator: 'Творець', director: 'Директор', vice_director: 'Заступник директора',
    senior_manager: 'Старший менеджер', manager: 'Менеджер',
    accountant: 'Бухгалтер', art_director: 'Арт-директор', marketer: 'Маркетолог',
    it_specialist: 'IT-спеціаліст', hr: 'HR', hr_manager: 'HR', admin: 'Адміністратор',
    senior_instructor: 'Адміністратор ігрових зон', instructor: 'Інструктор батутів',
    trampoline_instructor: 'Інструктор батутів',
    head_chef: 'Кухар', head_cook: 'Кухар', cook: 'Кухар', pizzaiolo: 'Кухар піци',
    head_pastry: 'Шеф-кондитер', pastry_chef: 'Шеф-кондитер', confectioner: 'Кондитер',
    animator: 'Аніматор', host: 'Ведуча', reception: 'Рецепція',
    barista: 'Бариста', bartender: 'Бариста', security: 'Охорона',
    wardrobe: 'Гардеробник', cleaning: 'Прибиральник', cleaner: 'Прибиральник',
    maintenance: 'Технічний директор', technician: 'Технічний директор',
    dishwasher: 'Посудомийник', waiter: 'Офіціант', intern: 'Стажер'
});

// HR and the schedule show these spellings as PROFESSION_LABELS.pizzaiolo.
const PIZZAIOLO_TITLES = Object.freeze(['піцайоло', 'піцейола', 'pizzaiolo']);

function departmentLabel(value) {
    const raw = String(value || '').trim();
    const key = raw.toLowerCase();
    return Object.hasOwn(DEPARTMENT_LABELS, key) ? DEPARTMENT_LABELS[key] : raw || null;
}

const literal = value => `'${String(value).replace(/'/g, "''")}'`;

/** SQL expression with the position caption of the staff row `alias`, or NULL. */
function staffPositionSql(alias) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(String(alias))) throw new Error('staffPositionSql: invalid alias');
    const key = `lower(btrim(${alias}.role_type))`;
    const overrides = Object.entries(PROFESSION_OVERRIDES)
        .map(([profession, { title }]) => `WHEN ${literal(profession)} THEN ${literal(title)}`).join(' ');
    const fallbacks = Object.entries(PROFESSION_LABELS)
        .map(([profession, title]) => `WHEN ${literal(profession)} THEN ${literal(title)}`).join(' ');
    return `COALESCE(
            CASE ${key} ${overrides} END,
            (SELECT CASE WHEN hp.key = 'pizzaiolo' AND lower(btrim(hp.title)) IN (${PIZZAIOLO_TITLES.map(literal).join(', ')})
                         THEN ${literal(PROFESSION_LABELS.pizzaiolo)} ELSE NULLIF(btrim(hp.title), '') END
               FROM hr_professions hp WHERE hp.key = ${key}),
            CASE ${key} ${fallbacks} END,
            NULLIF(btrim(${alias}.position), ''))`;
}

module.exports = { DEPARTMENT_LABELS, PROFESSION_LABELS, departmentLabel, staffPositionSql };
