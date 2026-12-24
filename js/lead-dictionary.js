/**
 * lead-dictionary.js — one dictionary of names for leads (L-13, L-14).
 *
 * Stored values (DB keys) never change here: this file maps them to the
 * Ukrainian labels people see. Sales funnel, the lead workspace, customers
 * (lead stage) and the dashboard funnel all read labels from it, so a stage,
 * status, lead type or source is called the same everywhere.
 *
 * Works in the browser (window.LeadDictionary) and in Node (require), so
 * server summaries and tests use the same labels.
 * Source labels mirror services/sourceCatalog.js; a test keeps them equal.
 */
(function (root, factory) {
    const dictionary = factory();
    if (typeof module === 'object' && module.exports) module.exports = dictionary;
    if (root) root.LeadDictionary = dictionary;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    const freezeAll = list => Object.freeze(list.map(item => Object.freeze({ ...item })));

    // Pipeline stage = where the lead is in the sales process (`leads.pipeline_stage`).
    // `tone` picks the theme class of the coloured stage dot (lead-stage-dot--<tone>).
    const STAGES = freezeAll([
        { key: 'new', label: 'Новий лід', tone: 'new', hint: 'Заявка щойно прийшла, ніхто ще не відповів.' },
        { key: 'contacted', label: 'Контакт', tone: 'contacted', hint: 'Звʼязалися з клієнтом, уточнюємо дату, формат і бюджет.' },
        { key: 'info_sent', label: 'Надання інфо', tone: 'info', hint: 'Надіслали ціни, програму чи умови й чекаємо відповідь.' },
        { key: 'deal', label: 'Угода', tone: 'deal', hint: 'Узгоджуємо дату, пакет і суму до бронювання.' },
        { key: 'deposit_received', label: 'Завдаток', tone: 'deposit', hint: 'Завдаток отримано, лід звʼязаний з бронюванням.' },
        { key: 'waiting', label: 'В очікуванні', tone: 'waiting', hint: 'Чекаємо рішення або оплату від клієнта. Призначте нагадування.' },
        { key: 'completed', label: 'Проведено', tone: 'completed', hint: 'Свято відбулося, лишилися фінальні правки.' },
        { key: 'closed', label: 'Закрито', tone: 'closed', hint: 'Кейс завершено, усе зафіксовано.' },
        { key: 'lost', label: 'Провалено', tone: 'lost', hint: 'Продаж не відбувся, причину вказано.' }
    ]);

    // Legacy `leads.status`, derived from the stage on the server. Labels follow the stage names.
    const STATUSES = freezeAll([
        { key: 'new', label: 'Новий лід', tone: 'new' },
        { key: 'contact', label: 'Контакт', tone: 'contacted' },
        { key: 'proposal', label: 'Угода', tone: 'deal' },
        { key: 'booked', label: 'Заброньовано', tone: 'deposit' },
        { key: 'completed', label: 'Проведено', tone: 'completed' },
        { key: 'lost', label: 'Провалено', tone: 'lost' }
    ]);

    // Lead type = what kind of request this is (`leads.lead_type`). `cls` is the existing badge class.
    const LEAD_TYPES = freezeAll([
        { key: 'quality', label: 'Якісний', cls: 'type-quality' },
        { key: 'spam', label: 'Спам', cls: 'type-spam' },
        { key: 'collaboration', label: 'Співпраця', cls: 'type-collab' },
        { key: 'informational', label: 'Інформаційний', cls: 'type-info' },
        { key: 'low_quality', label: 'Неякісний', cls: 'type-low' }
    ]);

    // EG-L10: a new lead nobody has rated yet (`leads.lead_type_unrated`). It is not a stored lead_type:
    // until somebody rates it, the lead still counts as an open sales lead.
    const LEAD_UNRATED = Object.freeze({ key: 'unrated', label: 'Не оцінено', cls: 'type-unrated' });

    // Contact source labels; must equal services/sourceCatalog.js (tests/lead-dictionary.test.js).
    const SOURCES = freezeAll([
        { key: 'instagram', label: 'Instagram' },
        { key: 'telegram', label: 'Telegram' },
        { key: 'facebook', label: 'Facebook' },
        { key: 'viber', label: 'Viber' },
        { key: 'tiktok', label: 'TikTok' },
        { key: 'google', label: 'Google' },
        { key: 'site', label: 'Сайт' },
        { key: 'phone', label: 'Дзвінок' },
        { key: 'walk-in', label: 'Прийшли особисто' },
        { key: 'recommendation', label: 'За рекомендацією' },
        { key: 'repeat', label: 'Повторне звернення' },
        { key: 'maysternya_site', label: 'Сайт Майстерні' },
        { key: 'maysternya_bot', label: 'Бот Майстерні' },
        { key: 'other', label: 'Інше' },
        { key: 'turbo', label: 'Turbo' },
        { key: 'bnderoga', label: 'Бендерога' },
        { key: 'manual', label: 'Ручне внесення' },
        { key: 'lead', label: 'З ліда' },
        { key: 'booking', label: 'З бронювання' },
        { key: 'landing', label: 'Форма на сайті' },
        { key: 'universal', label: 'Інтеграція' },
        { key: 'import', label: 'Імпорт' },
        { key: 'unknown', label: 'Не вказано' }
    ]);

    const FALLBACK = Object.freeze({
        stage: 'Інший етап',
        status: 'Інший стан',
        leadType: 'Інший тип',
        source: 'Інше'
    });

    function indexByKey(list) {
        return Object.freeze(Object.fromEntries(list.map(item => [item.key, item])));
    }

    const STAGE_BY_KEY = indexByKey(STAGES);
    const STATUS_BY_KEY = indexByKey(STATUSES);
    const LEAD_TYPE_BY_KEY = indexByKey(LEAD_TYPES);
    const SOURCE_BY_KEY = indexByKey(SOURCES);

    function keyOf(value) {
        return value === undefined || value === null ? '' : String(value).trim();
    }

    function has(index, key) {
        return Object.prototype.hasOwnProperty.call(index, key);
    }

    function stage(key) {
        const value = keyOf(key);
        return has(STAGE_BY_KEY, value) ? STAGE_BY_KEY[value] : null;
    }

    function stageLabel(key, fallback = FALLBACK.stage) {
        return stage(key)?.label || fallback;
    }

    function stageTone(key) {
        return stage(key)?.tone || 'unknown';
    }

    function statusLabel(key, fallback = FALLBACK.status) {
        const value = keyOf(key);
        return has(STATUS_BY_KEY, value) ? STATUS_BY_KEY[value].label : fallback;
    }

    function leadType(key) {
        const value = keyOf(key);
        return has(LEAD_TYPE_BY_KEY, value) ? LEAD_TYPE_BY_KEY[value] : null;
    }

    function leadTypeLabel(key, fallback = FALLBACK.leadType) {
        return leadType(key)?.label || fallback;
    }

    function sourceLabel(key, fallback = FALLBACK.source) {
        const value = keyOf(key);
        if (!value) return SOURCE_BY_KEY.unknown.label;
        const lower = value.toLowerCase();
        if (has(SOURCE_BY_KEY, lower)) return SOURCE_BY_KEY[lower].label;
        return fallback;
    }

    function labelMap(list) {
        return Object.freeze(Object.fromEntries(list.map(item => [item.key, item.label])));
    }

    function escapeAttr(value) {
        return String(value).replace(/[^a-z0-9_-]/gi, '');
    }

    // Coloured stage dot; colours come from theme classes in css/pages-leads.css.
    function stageDotHtml(key) {
        return `<span class="lead-stage-dot lead-stage-dot--${escapeAttr(stageTone(key))}" aria-hidden="true"></span>`;
    }

    // A visible label must be Ukrainian words, not a stored key like `info_sent` or `status=lost`.
    function isTechnicalLabel(text) {
        const value = String(text ?? '');
        return /[a-z]+_[a-z]+|[a-z_]+\s*=|pipeline|status|lead_type/i.test(value);
    }

    return Object.freeze({
        STAGES,
        STATUSES,
        LEAD_TYPES,
        LEAD_UNRATED,
        SOURCES,
        FALLBACK,
        STAGE_KEYS: Object.freeze(STAGES.map(item => item.key)),
        STAGE_LABELS: labelMap(STAGES),
        STATUS_LABELS: labelMap(STATUSES),
        LEAD_TYPE_LABELS: labelMap(LEAD_TYPES),
        SOURCE_LABELS: labelMap(SOURCES),
        stage,
        stageLabel,
        stageTone,
        statusLabel,
        leadType,
        leadTypeLabel,
        sourceLabel,
        stageDotHtml,
        isTechnicalLabel
    });
});
