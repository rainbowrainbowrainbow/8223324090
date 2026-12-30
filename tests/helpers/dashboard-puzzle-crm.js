'use strict';

/**
 * One invented day of the CRM for browser checks of «Пазл»: 14 December 2026, 14:20 in Kyiv. No server, no database.
 * The rules are the real ones: starting pages, titles and rights come from the services, sets are checked by the shared
 * model. Only the storage is a list in memory. Every name is made up.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ACTION_PERMISSIONS, PAGE_PERMISSIONS } = require('../../config/permissionRegistry');
const { resolveCapability } = require('../../services/accountAccessPolicy');
const { dashboardWidgetCatalog } = require('../../services/dashboardWidgetCatalog');
const { isKeptIn, isKnownCard, mayOpenCard, startingPages } = require('../../services/dashboardPages');
const { LIMITS, normalizePages } = require('../../js/dashboard-pages-model');
const { cancelledFetchUrl } = require('../browser/page-error-tracker');

const ROOT = path.join(__dirname, '../..');
const ORIGIN = 'https://crm.test';
const NOW = '2026-12-14T12:20:00.000Z';
const DATE = '2026-12-14';
const on = days => new Date(Date.parse(DATE) + days * 86400000).toISOString().slice(0, 10);
const ready = (...sources) => ({ sourceStates: Object.fromEntries(sources.map(source => [source, 'ready'])) });

const task = (id, title, day, extra = {}) => ({
    id, title, status: 'todo', priority: 'medium', business_context: 'event_genix', effectiveDate: on(day),
    dueState: day < 0 ? 'overdue' : day ? 'upcoming' : 'today', is_overdue: day < 0, ...extra
});
const booking = (id, time, duration, room, programName, status = 'confirmed') => ({ id, time, duration, room, programName, label: programName, status });
const shift = (id, name, start, end, professionLabel = 'Аніматор') => ({ id, name, shift_start: start, shift_end: end, professionLabel, scheduleHref: `/staff?scheduleDate=${DATE}&staffId=${id}` });
const mark = (staff_id, staff_name, attendance_state, planned_start, clock_in = null) => ({
    staff_id, staff_name, attendance_state, display_group_label: 'Аніматори', shift: { planned_start, planned_end: '20:00' },
    record: clock_in ? { clock_in: `${DATE}T${clock_in}:00.000Z` } : null
});
const lead = (id, name, ageBucket, ageLabel) => ({ id, name, ageBucket, ageLabel, href: `/sales-funnel?lead=${id}` });

const BOOKINGS = [
    booking('b1', '11:00', 120, 'Космос', 'Піратська вечірка'), booking('b2', '12:00', 90, 'Джунглі', 'Щенячий патруль'),
    booking('b3', '15:00', 120, 'Марс', 'Космічна пригода'), booking('b4', '16:00', 120, 'Космос', 'Лабораторія', 'preliminary'),
    booking('b5', '16:30', 90, 'Джунглі', 'Квест «Скарби»'), booking('b6', '17:30', 120, 'Марс', 'Бульбашкове шоу'), booking('b7', '18:30', 90, 'Зала 2', 'Дискотека')
];
const STAFF = [
    shift(1, 'Марта Лісова', '10:00', '20:00'), shift(2, 'Назар Дубів', '10:00', '20:00'), shift(3, 'Остап Гай', '11:00', '19:00', 'Ведучий'),
    shift(4, 'Соломія Зоря', '12:00', '21:00', 'Адміністратор'), shift(5, 'Юрко Клен', '16:00', '21:00'), shift(6, 'Дана Роса', '16:00', '21:00')
];

/** What every source answers on this day. */
const answers = () => ({
    exceptions: { count: 4, exceptions: [
        { type: 'conflict', level: 'critical', title: 'Два свята в одній кімнаті о 16:00', owner: 'Соломія Зоря', href: `/?date=${DATE}` },
        { type: 'no_animator', level: 'critical', title: '«Лабораторія» без аніматора', owner: 'Остап Гай', href: `/?date=${DATE}` },
        { type: 'prep_overdue', level: 'warning', title: 'Торт на 15:00 не підтверджено', owner: 'Марта Лісова', href: '/tasks?task=2' },
        { type: 'detractor', level: 'warning', title: 'Відгук на 6 балів чекає дзвінка', owner: 'Соломія Зоря', href: '/center' }
    ], meta: ready('bookings', 'tasks', 'reviews') },
    alerts: { total: 3, alerts: [
        { type: 'low_stock', level: 'warning', title: 'Кульки: лишилось 12', href: '/warehouse' }, { type: 'unconfirmed_booking', level: 'warning', title: '«Лабораторія» не підтверджено', href: `/?date=${DATE}` },
        { type: 'cold_leads', level: 'info', title: '2 ліди без відповіді', href: '/sales-funnel' }
    ], meta: ready('tasks', 'bookings', 'stock', 'leads') },
    event_risk_summary: { cards: [{ label: 'Не підтверджено', count: 1, kind: 'late_preliminary', href: `/?date=${DATE}` }, { label: 'Без виконавця', count: 2, href: '/tasks' }], meta: ready('bookings', 'tasks') },
    quick_stats: { bookingsToday: 7, unconfirmedBookings: 1, activeTasks: 7, overdueTasks: 1, coldLeads: 2, revenueToday: 48250, links: { bookingsToday: `/?date=${DATE}`, activeTasks: '/tasks', coldLeads: '/sales-funnel' }, meta: ready('bookings', 'tasks', 'leads') },
    nearest_event: {
        event: { id: 'b3', date: DATE, time: '15:00', program: 'Космічна пригода', clientName: 'Свято Зої', room: 'Марс', responsibleLabel: 'Остап Гай', status: 'confirmed', canonicalHref: `/?date=${DATE}&bookingId=b3` },
        preparation: { doneCount: 3, totalCount: 5, tasks: [task(2, 'Підтвердити торт', -1), task(3, 'Надути кульки', 0, { effectiveDueAt: `${DATE}T12:45:00Z` }), task(4, 'Прикрасити кімнату', 0, { status: 'done' })] },
        confirmation: { status: 'confirmed' }, meta: { dateScope: 'today', lookaheadDays: 3, ...ready('bookings', 'tasks') }
    },
    leads_new: { total: 14, coldCount: 2, href: '/sales-funnel?stage=new', leads: [
        lead(1, 'Дарина К.', 'cold', '3 дні'), lead(2, 'Максим П.', 'cold', '2 дні'), lead(3, 'Олена В.', 'fresh', '5 год'), lead(4, 'Гурток «Зірка»', 'fresh', '3 год'), lead(5, 'Ігор С.', 'fresh', '1 год'), lead(6, 'Таїсія Ж.', 'fresh', '20 хв')
    ], meta: ready('leads') },
    funnel: { funnelInsights: { total: 31, waitingAction: 5, stages: [
        { stage: 'new', total: 14, waitingAction: 2 }, { stage: 'contacted', total: 8, waitingAction: 1 }, { stage: 'proposal', total: 5, waitingAction: 2 }, { stage: 'negotiation', total: 3, waitingAction: 0 }, { stage: 'prepaid', total: 1, waitingAction: 0 }
    ] }, meta: ready('funnel') },
    tasks: { total: 7, overdueCount: 1, tasks: [
        task(2, 'Підтвердити торт', -1), task(5, 'Передзвонити гуртку «Зірка»', 0, { priority: 'high', effectiveDueAt: `${DATE}T13:00:00Z` }), task(6, 'Перевірити реквізит до квесту', 0, { effectiveDueAt: `${DATE}T14:00:00Z` }),
        task(7, 'Оновити афішу на вихідні', 0), task(8, 'Замовити фарби для аквагриму', 1), task(9, 'Графік на січень', 3), task(10, 'Ідеї для зимових свят', 5)
    ], meta: ready('tasks') },
    team_tasks: { total: 21, stats: { overdue: 3 }, tasks: [
        task(11, 'Помити костюми', -2, { owner_name: 'Назар Дубів' }), task(12, 'Полагодити гірлянду', -1), task(13, 'Зібрати скриню скарбів', -1, { owner_name: 'Остап Гай' }), task(14, 'Підготувати Космос до 16:00', 0, { owner_name: 'Марта Лісова' }), task(15, 'Роздрукувати запрошення', 0, { owner_name: 'Соломія Зоря' })
    ], meta: ready('tasks') },
    bookings_today: { date: DATE, href: `/?date=${DATE}`, count: BOOKINGS.length, bookings: BOOKINGS.map(item => ({ id: item.id, start_time: item.time, status: item.status, program: item.programName, room: item.room, href: `/?date=${DATE}&bookingId=${item.id}` })), meta: ready('bookings') },
    finance_today: { date: DATE, bookingValue: 48250, bookings: 7, meta: ready('bookingValue', 'bookings'), day: {
        held: { total: 31400, count: 3 }, ahead: { total: 16850, count: 3 }, received: { total: 27088.4, count: 5 }, sourceStates: { held: 'ready', received: 'ready' }
    } },
    director_pnl: { week: { bookingValue: 214300 }, month: { bookingValue: 612480 }, meta: ready('week', 'month'), daily: {
        days: [21300, 0, 18750, 36200, 74900, 96150, 48250].map((total, day) => ({ date: on(day - 6), total })), sourceStates: { days: 'ready' }
    } },
    reports_today: { newCount: 2, income: 32100, expense: 5400, meta: ready('reports') },
    staff_today: { date: DATE, href: `/staff?scheduleDate=${DATE}`, counts: { now: 4, later: 2 }, groups: [{ now: STAFF.slice(0, 4), later: STAFF.slice(4) }], absent: [{ id: 9, name: 'Леся Мак', status: 'sick' }], meta: ready('schedule') },
    team_online: { users: ['Марта Лісова', 'Остап Гай', 'Соломія Зоря', 'Назар Дубів', 'Вігор Полин'].map((name, id) => ({ id, name, isOnline: true })), meta: { onlineCount: 5, ...ready('presence') } },
    hr_overview: { pendingLeaves: [{ name: 'Юрко Клен', type: 'vacation', date_from: on(12), date_to: on(16), total: 2 }, { name: 'Дана Роса', type: 'day_off', date_from: on(3), date_to: on(3), total: 2 }], absent: [{ name: 'Леся Мак', status: 'sick' }], birthdays: [{ name: 'Назар Дубів', birth_date: '1999-12-17' }], meta: ready('leaves', 'absent', 'birthdays') },
    my_schedule: { href: '/staff', days: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'].map((weekday, day) => ({
        weekday, date: on(day), isToday: day === 0, href: `/staff?scheduleDate=${on(day)}`,
        mine: [1, 4].includes(day) ? null : { status: 'working', start_time: '10:00', end_time: day > 4 ? '21:00' : '18:00', segments: [{ start: '10:00', end: day > 4 ? '21:00' : '18:00' }] }
    })), meta: ready('schedule') },
    weather: { temperature: -2.4, windSpeed: 9, weatherCode: 3 },
    currency: { usd: 43.1, eur: 50.26 }
});

const journal = () => ({ success: true, date: DATE, scheduleAvailable: true, data: [
    mark(1, 'Марта Лісова', 'on_shift', '10:00', '07:52'), mark(2, 'Назар Дубів', 'absent', '10:00'), mark(3, 'Остап Гай', 'on_shift', '11:00', '08:55'),
    mark(4, 'Соломія Зоря', 'on_shift', '12:00', '09:58'), mark(5, 'Юрко Клен', 'expected', '16:00'), mark(6, 'Дана Роса', 'expected', '16:00')
] });
const afisha = () => [
    { id: 1, title: 'Мильне шоу', time: '12:00', duration: 60 }, { id: 2, title: 'Дискотека з аніматорами', time: '14:00', duration: 60 }, { id: 3, title: 'Лялькова вистава', time: '17:00', duration: 45 },
    { id: 4, type: 'birthday', title: 'Вітання', time: '17:50', duration: 15, line_ids: [] }
];

/**
 * The CRM of one person. `fail` holds what has broken: a card, `journal`, `pages` or `save` => status (0: no answer).
 * `sets` are the saved versions, the newest first; two pages of one CRM are two devices of the person.
 */
function createCrm({ role = 'director', business = 'event_genix', view = 'pages' } = {}) {
    const user = { id: 7, username: 'fixture', name: 'Вігор Полин', role, business_contexts: ['event_genix', 'dar'], default_business_context: business };
    const crm = { user, view, sets: [], fail: {}, answers: answers(), asked: [] };
    const template = () => startingPages(user, business);

    crm.save = (pages, device = 'desktop') => crm.sets.unshift({ revision: (crm.sets[0]?.revision || 0) + 1, savedAt: NOW, device, pages });

    const pagesApi = {
        'GET /api/dashboard/pages': () => [200, {
            success: true, view: crm.view, source: crm.sets.length ? 'saved' : 'template', revision: 0, savedAt: null, device: null, pages: template(), ...crm.sets[0], template: template(), limits: LIMITS,
            cards: dashboardWidgetCatalog(user).registry.filter(entry => !entry.retired).map(({ type, title }) => ({ type, title, available: mayOpenCard(user, type), kept: isKeptIn(user, business, type) }))
        }],
        'PUT /api/dashboard/pages'({ baseRevision, pages: sent, device }) {
            const { pages, problems } = normalizePages(sent, { isKnownCard });
            if (problems.length) return [400, { success: false, problems, error: 'Набір сторінок не збережено.' }];
            if (baseRevision !== (crm.sets[0]?.revision || 0)) return [409, { success: false, conflict: true, current: crm.sets[0] }];
            crm.save(pages, device);
            return [200, { success: true, ...crm.sets[0] }];
        },
        'GET /api/dashboard/pages/versions': () => [200, { success: true, versions: crm.sets }],
        'PUT /api/dashboard/pages/view'(body) {
            crm.view = body.view;
            return [200, { success: true, view: body.view }];
        }
    };

    crm.answer = (method, url, body) => {
        const address = url.pathname;
        crm.asked.push(`${method} ${address}`);
        const own = pagesApi[`${method} ${address}`];
        if (own) {
            const broken = crm.fail[method === 'PUT' ? 'save' : 'pages'];
            return broken !== undefined ? [broken, { success: false, error: 'Сервер не відповідає.' }] : own(body);
        }
        const [, card] = address.match(/^\/api\/dashboard\/widgets\/(\w+)$/) || [];
        const source = card || { '/api/hr/today': 'attendance_today', [`/api/bookings/${DATE}`]: 'day_timeline', [`/api/afisha/${DATE}`]: 'afisha_today' }[address];
        if (source) {
            if (crm.fail[source] !== undefined) return [crm.fail[source], { success: false, code: crm.fail[source] === 403 ? 'CAPABILITY_REQUIRED' : undefined }];
            if (!mayOpenCard(user, source)) return [403, { success: false, code: 'CAPABILITY_REQUIRED' }];
            return [200, card ? { success: true, data: crm.answers[card] || {} } : source === 'attendance_today' ? journal() : source === 'day_timeline' ? BOOKINGS : afisha()];
        }
        const registry = dashboardWidgetCatalog(user).registry;
        if (address === '/api/dashboard/config') {
            return [200, { success: true, config: { widgets: ['quick_stats', 'weather'], layout: {} }, widgetCatalog: { registry, defaults: ['quick_stats'] }, widgetAccess: registry.filter(entry => mayOpenCard(user, entry.type)).map(entry => entry.type) }];
        }
        return [200, { success: true, user, users: [], stats: {}, data: {} }];
    };
    return crm;
}

const FILES = { '/dashboard': 'dashboard.html', '/tasks': 'tasks.html', '/': 'index.html' };

/** Opens the dashboard of this CRM in a browser context of Playwright; `errors` collects everything the page throws. */
async function openDashboard(context, crm, { address = '/dashboard', theme = 'light' } = {}) {
    const { user } = crm;
    const rights = Object.fromEntries([...ACTION_PERMISSIONS, ...PAGE_PERMISSIONS].map(entry => entry.key || entry.id || entry.href).filter(Boolean).map(key => [key, resolveCapability(user, key).allowed === true]));
    const page = await context.newPage();
    const errors = [];
    // A request that a reload has cancelled is an error of the page in Safari.
    page.on('pageerror', error => { if (!cancelledFetchUrl(error)?.startsWith(`${ORIGIN}/api/`)) errors.push(error.message); });
    // Chromium tells an error of the window (a size changed inside its own observer) to the page only.
    page.on('console', message => { if (message.text().startsWith('window error: ')) errors.push(message.text()); });
    // Only the date stands still: page.clock would turn frames into timers, and a check that waits for a frame would not wait for the drawing.
    await page.addInitScript(now => {
        const own = window.Date;
        window.Date = new Proxy(own, {
            construct: (_, values, target) => Reflect.construct(own, values.length ? values : [now], target),
            get: (_, name) => (name === 'now' ? () => now : own[name])
        });
    }, Date.parse(NOW));
    await page.addInitScript(({ account, allowed, dark }) => {
        window.addEventListener('error', event => { if (event.message) console.log(`window error: ${event.message}`); });
        localStorage.setItem('pzp_token', 'synthetic');
        localStorage.setItem('pzp_current_user', JSON.stringify(account));
        localStorage.setItem('pzp_dark_mode', String(dark));
        document.addEventListener('DOMContentLoaded', () => {
            window.apiVerifyToken = async () => ({ ...account, businessContext: account.default_business_context });
            window.hydrateBusinessOperatingProfile = window.hydrateActionPermissions = async () => ({});
            window.enforceCurrentPageAccess = () => true;
            window.resolveCapability = (_, key) => ({ allowed: allowed[key] === true, source: 'role' });
        });
    }, { account: user, allowed: rights, dark: theme === 'dark' });
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== ORIGIN) return route.abort();
        if (url.pathname.startsWith('/api/')) {
            const [status, json] = crm.answer(request.method(), url, request.postDataJSON());
            return status ? route.fulfill({ status, json }) : route.abort();
        }
        const file = path.join(ROOT, FILES[url.pathname] || url.pathname);
        return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' });
    });
    await page.goto(ORIGIN + address, { waitUntil: 'domcontentloaded' });
    return { page, errors };
}

module.exports = { DATE, NOW, ORIGIN, createCrm, openDashboard };
