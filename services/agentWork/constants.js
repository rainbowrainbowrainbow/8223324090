'use strict';

/** States, limits and words of agent work in one place. Spec: docs/specs/agent-work.md */

const OPEN_STATES = Object.freeze(['queued', 'running', 'needs_input', 'needs_approval', 'waiting_agents', 'ready_for_review', 'failed', 'paused']);
// A report on the desk is not work of the agent any more: pausing or losing the agent leaves it as it is.
const WORKING_STATES = Object.freeze(['queued', 'running', 'needs_input', 'needs_approval', 'waiting_agents', 'paused']);
const CLOSED_STATES = Object.freeze(['accepted', 'stopped']);

const STATE_LABELS = Object.freeze({
    queued: 'У черзі', running: 'Працює', needs_input: 'Чекає відповіді', needs_approval: 'Чекає погодження',
    waiting_agents: 'Чекає іншого агента', ready_for_review: 'Готово до перевірки', failed: 'Потрібна допомога',
    paused: 'На паузі', accepted: 'Прийнято', stopped: 'Спинено'
});

const REASON_LABELS = Object.freeze({
    agent_paused: 'Агента поставлено на паузу.',
    agent_revoked: 'Агента від’єднано. Передайте роботу іншому або зробіть самі.',
    owner_left: 'Власник агента більше не працює. Передайте роботу іншому.',
    owner_inactive: 'Власник агента більше не працює в цій компанії. Передайте роботу іншому.',
    owner_no_section: 'У власника агента більше немає доступу до розділу «Агенти». Передайте роботу іншому.',
    initiator_inactive: 'Людина, яка доручила роботу, більше не працює в цій компанії. Вирішіть, чи вона ще потрібна.',
    initiator_no_section: 'У людини, яка доручила роботу, більше немає доступу до розділу «Агенти». Доручіть її від себе.',
    grant_changed: 'Права агента змінилися. Запустіть роботу ще раз.',
    person_stopped: 'Роботу спинила людина.',
    task_closed: 'Задачу закрито.',
    parent_closed: 'Спільну роботу завершено.',
    replaced: 'Роботу передано іншому агентові.',
    refused: 'Агент спробував зробити недозволене, тому CRM його спинила.',
    gave_up: 'Агент не зміг виконати цю роботу.',
    executor_error: 'Агент не впорався після кількох спроб.',
    timeout: 'Агент працював занадто довго.',
    bad_outcome: 'Агент відповів незрозуміло для CRM.',
    answer_unclear: 'Агент не зрозумів відповідей. Перегляньте їх і вирішіть самі або поясніть у задачі.',
    budget: 'Вичерпано місячний бюджет агента.',
    tree_limit: 'Забагато кроків в одній роботі. Перевірте, чи агенти не ходять по колу.',
    not_connected: 'Підключення цього агента ще не налаштовано.',
    not_in_pilot: 'Агентів увімкнено ще не для всіх, хто причетний до цієї роботи.',
    foreign_business: 'Задача належить іншій компанії.',
    risk: 'Є ознаки небезпеки.',
    approval_rejected: 'У погодженні відмовлено.',
    approval_expired: 'Час на погодження минув.'
});

// Why the CRM has stopped a schedule: a person looks at it and starts it again.
const SCHEDULE_REASONS = Object.freeze({
    person_no_section: 'У людини, для якої працює розклад, більше немає доступу до розділу «Агенти».',
    person_no_right: 'Людина, для якої працює розклад, більше не може створювати задачі.',
    agent_revoked: 'Агента від’єднано. Виберіть іншого.',
    agent_closed: 'Цей агент більше не бере роботу від вас. Виберіть іншого.',
    grant_changed: 'Права агента змінилися. Перегляньте їх і продовжте розклад.'
});
// What came of the last day of a schedule.
const OUTCOME_LABELS = Object.freeze({
    started: 'агент почав роботу', still_open: 'не почав, бо попередня робота ще відкрита', missed: 'пропущено, бо агенти тоді не працювали',
    agent_unavailable: 'не почав, бо агент був на паузі', refused: 'не почав, бо CRM відмовила'
});

// The journal of the director, by the kind of a line. A code without words is shown as it is: nothing is hidden.
const JOURNAL_LABELS = Object.freeze({
    settings: { off: 'Агентів вимкнено', pilot: 'Агентів увімкнено для вибраних людей', on: 'Агентів увімкнено для всіх', off_halted: 'Агентів вимкнено', pilot_halted: 'Усіх агентів спинено', on_halted: 'Усіх агентів спинено' },
    agent: { created: 'Агента створено', changed: 'Налаштування агента змінено', owner_changed: 'Агента передано іншій людині', rights_narrowed: 'Права агента зменшено', active: 'Агента запущено', paused: 'Агента поставлено на паузу', revoked: 'Агента від’єднано' },
    schedule: { created: 'Розклад створено', changed: 'Розклад змінено', paused: 'Розклад поставлено на паузу', resumed: 'Розклад продовжено', removed: 'Розклад прибрано' },
    delegation: { assigned: 'Роботу доручено', scheduled: 'Роботу почато за розкладом', passed_on: 'Частину роботи передано іншому агентові' },
    decision: { answered: 'Агентові відповіли', accepted: 'Результат прийнято', returned: 'Результат повернуто', stopped: 'Роботу спинено', retried: 'Роботу запущено ще раз' },
    approval: { approved: 'Погоджено', rejected: 'У погодженні відмовлено' },
    run: { late_result: 'Запізнілий результат не прийнято' }
});
// Why the CRM has refused an action; the reasons that also stop a work are in REASON_LABELS.
const DENIAL_LABELS = Object.freeze({
    unknown_action: 'Такої дії для агентів немає.', person_only: 'Це робить лише людина.', not_granted: 'Агентові цього не дозволено.',
    owner_no_right: 'Власник агента не має такого права.', initiator_no_right: 'Людина, яка доручила роботу, не має такого права.',
    owner_no_access: 'Цей запис закритий для власника агента.', initiator_no_access: 'Цей запис закритий для людини, яка доручила роботу.',
    record_not_found: 'Такого запису немає.', foreign_record: 'Це дані іншої компанії.', private_words: 'Це слова із закритого чату.',
    stale_run: 'Цей запуск уже завершено.', work_stopped: 'Роботу вже спинено.', agents_off: 'Агентів вимкнено.', agents_halted: 'Усіх агентів спинено.',
    approval_busy: 'Про це вже чекає інше погодження.', approval_closed: 'Це погодження вже закрито.', approval_mismatch: 'Умови змінилися після погодження.', approval_not_found: 'Такого погодження немає.',
    approval_pending: 'Погодження ще немає.', approval_revoked: 'Погодження вже не діє.', approval_used: 'Погодження вже використано.', bad_approval: 'Запит на погодження неповний.', bad_decision: 'Невідоме рішення.',
    due_in_past: 'Цей день уже минув.', due_is_fixed: 'Цей строк змінює лише людина.', due_limit: 'Строк пізніший, ніж дозволила людина.', due_too_early: 'Строк раніший, ніж поставила людина.',
    agent_not_found: 'Такий агент не бере цієї роботи.', cycle: 'Агенти передають роботу одне одному по колу.', too_deep: 'Роботу передали забагато разів.', too_many_steps: 'В одній роботі забагато кроків.',
    task_without_owner: 'У задачі немає відповідального.', source_gone: 'Повідомлення вже недоступне.',
    key_required: 'Агент не назвав крок.', key_reused: 'Цей крок уже виконано з іншими даними.', bad_params: 'Агент дав неправильні дані.', crm_error: 'Збій у CRM.',
    // Suppliers and purchases (services/suppliers).
    stale_basis: 'Склад змінився, поки агент рахував.', stock_not_found: 'Такого товару на складі немає.', location_not_found: 'Такого місця на складі немає.', invalid_field: 'Агент дав неправильні дані.',
    need_not_found: 'Такої потреби немає.', need_closed: 'Цю потребу вже закрито.', need_changed: 'Потребу тим часом змінили.', need_has_purchase: 'За цією потребою вже є закупівля.', need_ordered: 'За цією потребою вже є закупівля.',
    draft_exists: 'Чернетку закупівлі вже підготовлено.', offer_changed: 'Ціну постачальника тим часом змінили.', purchase_not_ready: 'Цю пропозицію зараз не можна замовити.', purchase_not_found: 'Такої закупівлі немає.',
    order_by_person: 'Замовляє лише людина.', purchase_changed: 'Закупівлю тим часом змінили.', purchase_not_own: 'Цю закупівлю підготувала інша людина або робота.', purchase_needs_person: 'Цю закупівлю має пояснити людина.', already_rejected: 'Такі умови вже відхилили.',
    purchase_cancelled: 'Закупівлю скасовано.', purchase_ordered: 'Це вже замовлено.', approval_not_needed: 'Цій закупівлі погодження не потрібне.'
});

// What an agent may answer itself when it cannot go on.
const AGENT_FAILURES = Object.freeze(['answer_unclear', 'gave_up']);

const LIMITS = Object.freeze({
    depth: 4,               // how deep agents may pass the work on
    childrenPerTree: 12,
    runsPerTree: 60,
    actionsPerRun: 40,
    questionsPerRound: 5,
    attempts: 3,
    runSeconds: 60,
    leaseSeconds: 150,
    retrySeconds: Object.freeze([10, 60]),
    lookAgainSeconds: 20,
    parallelRuns: 3         // of one server process
});

const TEXT = Object.freeze({ goal: 600, criterion: 600, title: 200, question: 500, answer: 2000, summary: 1500, line: 400, comment: 2000, lines: 30 });

// `needs`: without this action the role is of no use, so an agent of others is not offered to a person who has no right to it.
const ROLES = Object.freeze({
    procurement: {
        label: 'Закупівлі', avatar: 'cart', needs: 'procurement.open_items', purpose: 'Перевіряє запас, готує закупівлю й подає її на погодження.',
        plan: 'Звірю залишок на складі та відкриті закупівлі, порахую, скільки бракує, підготую чернетку й надішлю її на погодження. Нічого не замовляю й не оплачую.',
        criterion: 'Є розрахунок потреби з джерелами. Якщо бракує, закупівля чекає погодження.',
        actions: ['tasks.read', 'chat.read_source', 'stock.snapshot', 'procurement.open_items', 'suppliers.match', 'suppliers.alternatives', 'procurement.prepare_draft', 'procurement.request_approval', 'agents.delegate', 'tasks.create_for_person', 'tasks.move_due']
    },
    stock: {
        label: 'Склад', avatar: 'boxes', needs: 'stock.snapshot', purpose: 'Звіряє залишки й очікувані надходження.',
        plan: 'Перевірю обліковий залишок і те, що вже їде до нас. Залишок не змінюю.',
        criterion: 'Є залишок і очікуване надходження з часом і джерелом.',
        actions: ['tasks.read', 'chat.read_source', 'stock.snapshot', 'procurement.open_items', 'tasks.create_for_person']
    },
    maintenance: {
        label: 'Експлуатація', avatar: 'wrench', needs: 'repairs.create', purpose: 'Оформлює поломки й стежить, щоб їх узяли в роботу.',
        plan: 'Перевірю, чи немає вже такої заявки, уточню місце, передам ремонт відповідальній людині. Порад щодо самостійного ремонту не даю.',
        criterion: 'Ремонт має відповідальну людину, місце й строк.',
        actions: ['tasks.read', 'chat.read_source', 'repairs.find_open', 'repairs.people', 'repairs.create', 'tasks.create_for_person', 'tasks.move_due']
    },
    general: {
        label: 'Помічник', avatar: 'note', needs: 'tasks.read', purpose: 'Готує короткий підсумок задачі.',
        plan: 'Прочитаю задачу, поставлю запитання, якщо чогось бракує, і складу підсумок.',
        criterion: 'Є підсумок і перелік того, чого бракує.',
        actions: ['tasks.read', 'chat.read_source', 'tasks.create_for_person', 'agents.delegate']
    }
});

const EXECUTORS = Object.freeze({
    script: { label: 'Готовий сценарій', connected: true, ai: false, note: 'ШІ ще не під’єднано: агент діє за готовим сценарієм, безкоштовно.' },
    mcp_events: { label: 'Особистий агент', connected: false, ai: true, note: 'Потрібне налаштування: фоновий запуск особистого агента ще не підключено.' },
    api: { label: 'Виконавець через API', connected: false, ai: true, note: 'Потрібне налаштування: платний виконавець вмикається лише після окремої згоди.' }
});

const AVATARS = Object.freeze(['spark', 'cart', 'boxes', 'wrench', 'note', 'leaf', 'star', 'compass']);

const reasonText = code => (code ? REASON_LABELS[code] || 'Агент не зміг продовжити.' : null);

module.exports = { AGENT_FAILURES, AVATARS, CLOSED_STATES, DENIAL_LABELS, EXECUTORS, JOURNAL_LABELS, LIMITS, OPEN_STATES, OUTCOME_LABELS, REASON_LABELS, ROLES, SCHEDULE_REASONS, STATE_LABELS, TEXT, WORKING_STATES, reasonText };
