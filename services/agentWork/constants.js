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

const ROLES = Object.freeze({
    procurement: {
        label: 'Закупівлі', purpose: 'Перевіряє запас і готує закупівлю.',
        plan: 'Звірю залишок на складі та відкриті закупівлі, порахую, скільки бракує, і підготую чернетку на перевірку. Нічого не замовляю й не оплачую.',
        criterion: 'Є розрахунок потреби з джерелами і пропозиція, яку можна перевірити.',
        actions: ['tasks.read', 'chat.read_source', 'stock.snapshot', 'procurement.open_items', 'suppliers.match', 'suppliers.alternatives', 'procurement.prepare_draft', 'agents.delegate', 'tasks.create_for_person', 'tasks.move_due']
    },
    stock: {
        label: 'Склад', purpose: 'Звіряє залишки й очікувані надходження.',
        plan: 'Перевірю обліковий залишок і те, що вже їде до нас. Залишок не змінюю.',
        criterion: 'Є залишок і очікуване надходження з часом і джерелом.',
        actions: ['tasks.read', 'chat.read_source', 'stock.snapshot', 'procurement.open_items', 'tasks.create_for_person']
    },
    maintenance: {
        label: 'Експлуатація', purpose: 'Оформлює поломки й стежить, щоб їх узяли в роботу.',
        plan: 'Перевірю, чи немає вже такої заявки, уточню місце, передам ремонт відповідальній людині. Порад щодо самостійного ремонту не даю.',
        criterion: 'Ремонт має відповідальну людину, місце й строк.',
        actions: ['tasks.read', 'chat.read_source', 'repairs.find_open', 'repairs.people', 'repairs.create', 'tasks.create_for_person', 'tasks.move_due']
    },
    general: {
        label: 'Помічник', purpose: 'Готує короткий підсумок задачі.',
        plan: 'Прочитаю задачу, поставлю запитання, якщо чогось бракує, і складу підсумок.',
        criterion: 'Є підсумок і перелік того, чого бракує.',
        actions: ['tasks.read', 'chat.read_source', 'tasks.create_for_person', 'agents.delegate']
    }
});

const EXECUTORS = Object.freeze({
    script: { label: 'Тестовий виконавець', connected: true, note: 'Діє за готовим сценарієм, без штучного інтелекту й без оплати.' },
    mcp_events: { label: 'Особистий агент', connected: false, note: 'Потрібне налаштування: фоновий запуск особистого агента ще не підключено.' },
    api: { label: 'Виконавець через API', connected: false, note: 'Потрібне налаштування: платний виконавець вмикається лише після окремої згоди.' }
});

const AVATARS = Object.freeze(['spark', 'cart', 'boxes', 'wrench', 'note', 'leaf', 'star', 'compass']);

const reasonText = code => (code ? REASON_LABELS[code] || 'Агент не зміг продовжити.' : null);

module.exports = { AGENT_FAILURES, AVATARS, CLOSED_STATES, EXECUTORS, LIMITS, OPEN_STATES, REASON_LABELS, ROLES, STATE_LABELS, TEXT, WORKING_STATES, reasonText };
