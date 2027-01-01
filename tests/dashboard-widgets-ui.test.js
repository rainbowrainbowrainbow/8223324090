'use strict';

// Widget design language and renderer behaviour (dashboard stream «widgets-ui»):
// D-24 one token layer and shared primitives, D-12 task widgets, D-13 booking links,
// D-25 links/buttons instead of clickable divs, D-27 safe hrefs, D-04 neutral «not in this business»,
// D-08/D-09/D-17/D-07 presentation of the new server fields.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { DASHBOARD_WIDGET_SCRIPTS, evalDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
// day.js / afisha.js belong to other streams.
const RENDERER_FILES = DASHBOARD_WIDGET_SCRIPTS.filter(file => !/\/(day|afisha)\.js$/.test(file));

function createWindow({ canViewRevenue = true } = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="w"></div></body>', {
        url: 'https://crm.test/dashboard',
        runScripts: 'outside-only'
    });
    const win = dom.window;
    win.AppState = { currentUser: { id: 7, role: 'director' } };
    win.getRealUserRole = user => user.role;
    win.getUserRole = () => win.AppState.currentUser.role;
    win.resolveCapability = (_user, action) => ({ allowed: action === 'view_revenue' ? canViewRevenue : true });
    win.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) });
    win.TaskLinks = require('../js/task-links');
    win.openStaffProfile = () => {};
    evalDashboardWidgetScripts(win);
    return win;
}

function render(win, type, data, options = {}) {
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    win.DashboardWidgets.registry.render(type, container, data, options);
    return container;
}

const SAMPLE_DATA = {
    tasks: { tasks: [{ id: 1, title: 'A', status: 'todo' }, { id: 2, title: 'B', status: 'todo' }, { id: 3, title: 'C', status: 'todo' }, { id: 4, title: 'D', status: 'todo' }] },
    my_focus: { tasks: [{ id: 5, title: 'Focus', status: 'todo', focus_rank: 1 }], selectedCount: 1, recommendedCount: 0 },
    team_tasks: { stats: { todo: 2, in_progress: 1, overdue: 1 }, tasks: [{ id: 9, title: 'Team', priority: 'high' }] },
    my_schedule: { days: [{ date: '2026-12-14', weekday: 'Пн', isToday: true, mine: { status: 'working', segments: [{ start: '10:00', end: '14:00', professionLabel: 'Арт-директор', professionKey: 'art_director' }] }, department: [], href: '/staff?date=2026-12-14' }] },
    team_online: { users: [{ id: 3, name: 'Олена', isOnline: true }], meta: { onlineCount: 1, onlineSource: 'presence_interactions' } },
    staff_today: { groups: [{ department: 'animators', label: 'Аніматори', now: [{ id: 1, name: 'Іра', shift_start: '09:00', shift_end: '17:00', professionLabel: 'Аніматор', scheduleHref: '/staff?date=2026-12-14&staff=1' }], later: [] }], counts: { now: 1, later: 0 }, absent: [] },
    attendance_today: { href: '/hr#today', people: [{ staffId: 1, name: 'Іра', state: 'absent', start: '10:00' }], counts: { arrived: 0, absent: 1, due: 1, expected: 0, excused: 0 } },
    hr_overview: { absent: [{ name: 'Петро', status: 'sick' }], pendingLeaves: [{ name: 'Оля', type: 'vacation', date_from: '2026-12-20', date_to: '2026-12-24' }], birthdays: [] },
    nearest_event: { event: { time: '12:00', program: 'Квест', date: '2026-12-14', canonicalHref: '/booking-summary?id=4' }, confirmation: { status: 'confirmed' }, preparation: { tasks: [] } },
    bookings_today: { bookings: [{ id: 4, client_name: 'Марія', start_time: '12:00', status: 'confirmed', href: '/?date=2026-12-14&highlight=4' }], count: 1, date: '2026-12-14' },
    quick_stats: { bookingsToday: 2, activeTasks: 3, overdueTasks: 1, unconfirmedBookings: 0, links: { bookingsToday: '/?date=2026-12-14' } },
    event_risk_summary: { cards: [{ key: 'late', kind: 'late_preliminary', label: 'Пізні', count: 1, href: '/tasks' }] },
    alerts: { alerts: [{ id: 'a', type: 'overdue_task', level: 'warning', title: 'Прострочена', href: '/profile?tab=myday&open=1' }], counts: { overdueTasks: 1 } },
    exceptions: { exceptions: [{ id: 'e', type: 'conflict', level: 'critical', title: 'Конфлікт', href: '/?date=2026-12-14' }], categories: { conflicts: 1 }, count: 1 },
    leads_new: { leads: [{ id: 11, name: 'Лід', sourceChannel: 'telegram', ageBucket: 'cold', ageLabel: '48 год+ без відповіді', href: '/sales-funnel?lead=11' }], total: 1, coldCount: 1 },
    funnel: { funnelInsights: { total: 0, waitingAction: 0, stages: [] } },
    finance_today: { bookingValue: 1000, bookings: 2 },
    reports_today: { income: 1500, expense: 200, newCount: 1 },
    director_pnl: { week: { bookingValue: 1 }, month: { bookingValue: 2 } },
    weather: { temperature: 3, weatherCode: 61, city: 'Київ', windSpeed: 5 },
    currency: { usd: 41.2, eur: 44.9 }
};

test('D-24: renderers carry no inline styles, colour literals or emoji, and data.js has no runtime style patch', () => {
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}]/u;
    for (const file of RENDERER_FILES) {
        const source = read(file);
        assert.doesNotMatch(source, /style=/, `${file} has an inline style`);
        assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, `${file} has a colour literal`);
        assert.doesNotMatch(source, emoji, `${file} has an emoji`);
    }
    assert.doesNotMatch(read('js/dashboard-widgets/data.js'), /querySelectorAll\('\[style\]'\)|element\.style\.|value\.style\./);
    const css = read('css/dashboard-widgets-primitives.css');
    for (const primitive of ['.dw {', '.dw .dw-row {', '.dw .dw-stat {', '.dw .dw-badge {', '.dw .dw-footer {', ':is(.dark-mode, [data-theme="dark"]) .dw {']) {
        assert.ok(css.includes(primitive), `${primitive} primitive is defined`);
    }
});

test('D-24/D-25: every registered widget renders with the shared primitives and without clickable divs', () => {
    const win = createWindow();
    const types = win.DashboardWidgets.registry.types();
    for (const type of Object.keys(SAMPLE_DATA)) assert.ok(types.includes(type), `${type} is registered`);
    for (const type of types) {
        const container = render(win, type, SAMPLE_DATA[type] || {});
        assert.ok(container.classList.contains('dw'), `${type}: the dw token scope is set`);
        assert.equal(container.querySelectorAll('div[onclick], span[onclick], li[onclick]').length, 0, `${type}: no clickable non-controls`);
        assert.equal(container.querySelectorAll('[style]').length, 0, `${type}: no inline styles in output`);
        container.querySelectorAll('a[href]').forEach(link => {
            assert.match(link.getAttribute('href'), /^\/(?![/\\])/, `${type}: relative link ${link.getAttribute('href')}`);
        });
    }
});

test('D-27: alert and exception hrefs are escaped and limited to same-origin relative paths', () => {
    const win = createWindow();
    const { safeHref } = win.DashboardWidgets.util;
    assert.equal(safeHref('/tasks?x=1'), '/tasks?x=1');
    for (const bad of ['javascript:alert(1)', '//evil.test/x', 'https://evil.test', '/\\evil.test', ' ', null, undefined, '/a\nb']) {
        assert.equal(safeHref(bad, '/fallback'), '/fallback', String(bad));
    }
    const alerts = render(win, 'alerts', { alerts: [
        { level: 'critical', title: '<img src=x onerror=alert(1)>', href: 'javascript:alert(1)' },
        { level: 'warning', title: 'Два', link: '//evil.test' },
        { level: 'info', title: 'Три', href: '/tasks?a="b"' }
    ] });
    const hrefs = [...alerts.querySelectorAll('a')].map(a => a.getAttribute('href'));
    assert.deepEqual(hrefs, ['/dashboard', '/dashboard', '/tasks?a="b"']);
    assert.equal(alerts.querySelector('img'), null, 'titles are text');
    const exceptions = render(win, 'exceptions', { exceptions: [{ level: 'critical', title: 'X', href: 'https://evil.test' }] });
    assert.equal(exceptions.querySelector('a').getAttribute('href'), '/');
});

test('D-12: «Мої задачі» shows three focus rows from both task payloads; team tasks sort critical/urgent before high', () => {
    const win = createWindow();
    for (const type of ['tasks', 'my_focus']) {
        const container = render(win, type, SAMPLE_DATA.tasks);
        assert.equal(container.querySelectorAll('[data-focus-task]').length, 3, type);
        assert.match(container.textContent, /Ще 1 →/, type);
        container.querySelectorAll('[data-focus-task] a.focus-task-detail-link').forEach(link => assert.match(link.getAttribute('href'), /^\/profile\?tab=myday&open=\d/));
    }
    const { sortTeamTasks } = win.DashboardWidgets.tasks;
    const sorted = sortTeamTasks([
        { id: 1, priority: 'normal' }, { id: 2, priority: 'high' }, { id: 3, priority: 'urgent' },
        { id: 4, priority: 'critical' }, { id: 5, priority: 'low', is_overdue: true }
    ]).map(task => task.id);
    assert.deepEqual(sorted, [5, 3, 4, 2, 1]);
    const team = render(win, 'team_tasks', { stats: {}, tasks: [{ id: 1, title: 'Звичайна', priority: 'normal' }, { id: 2, title: 'Критична', priority: 'critical' }] });
    assert.deepEqual([...team.querySelectorAll('.dw-row__title')].map(node => node.textContent), ['Критична', 'Звичайна']);
    assert.match(team.textContent, /Терміново/);
    assert.match(read('routes/dashboard.js'), /WHEN 'critical' THEN 0 WHEN 'urgent' THEN 0 WHEN 'high' THEN 1/);
});

test('D-13: every booking row links to the timeline; missing status is named, extra rows collapse into «Ще N»', () => {
    const win = createWindow();
    const bookings = Array.from({ length: 8 }, (_, index) => ({
        id: index + 1, client_name: `Клієнт ${index + 1}`, start_time: `1${index}:00`, status: index === 0 ? null : 'confirmed',
        href: index === 1 ? 'javascript:void(0)' : `/?date=2026-12-14&highlight=${index + 1}`
    }));
    const container = render(win, 'bookings_today', { bookings, count: 8, date: '2026-12-14', href: '/?date=2026-12-14&businessContext=park' });
    const links = [...container.querySelectorAll('.dw-list a.dw-row')];
    assert.equal(links.length, 6);
    assert.equal(links[0].getAttribute('href'), '/?date=2026-12-14&highlight=1');
    assert.equal(links[1].getAttribute('href'), '/?date=2026-12-14&businessContext=park', 'unsafe href falls back to the day');
    assert.match(links[0].textContent, /Без статусу/);
    assert.match(container.querySelector('.dw-footer a').textContent, /Ще 2 →/);
    assert.doesNotMatch(read('js/dashboard-widgets/bookings.js'), /showBookingDetails/, 'no dashboard copy of booking details');
});

test('D-25: team presence rows are buttons; states are polite status messages', () => {
    const win = createWindow();
    const online = render(win, 'team_online', SAMPLE_DATA.team_online);
    const button = online.querySelector('button.dw-row');
    assert.ok(button, 'profile opens from a button');
    assert.match(button.getAttribute('aria-label'), /Олена/);
    assert.match(online.textContent, /онлайн зараз/);
    assert.match(online.querySelector('[title]').getAttribute('title'), /5 хвилин/);
    const state = win.document.createElement('div');
    state.innerHTML = win.DashboardWidgets.data.stateMarkup('alerts', 'error', {});
    assert.equal(state.querySelector('.widget-state').getAttribute('role'), 'status');
});

test('D-04: «not in this business» is a neutral state without retry; partial absence keeps the data', () => {
    const win = createWindow();
    const container = win.document.createElement('div');
    win.DashboardWidgets.data.renderData('hr_overview', { absent: [], meta: { availability: 'not_in_business', sourceStates: { staff: 'not_in_business' } } }, container, {});
    assert.ok(container.querySelector('.widget-state-unavailable'));
    assert.match(container.textContent, /Недоступно в цьому бізнесі/);
    assert.equal(container.querySelector('.widget-retry-btn'), null);

    const partial = win.document.createElement('div');
    win.DashboardWidgets.data.renderData('quick_stats', { bookingsToday: 4, activeTasks: 1, meta: { availability: 'partial_not_in_business', sourceStates: { bookings: 'ready', lowStock: 'not_in_business' } } }, partial, {});
    assert.ok(partial.querySelector('.widget-state-unavailable'));
    assert.equal(partial.querySelector('.widget-retry-btn'), null);
    assert.match(partial.textContent, /Бронювань/);

    const failed = win.document.createElement('div');
    win.DashboardWidgets.data.renderData('hr_overview', { meta: { sourceStates: { staff: 'error' } } }, failed, {});
    assert.ok(failed.querySelector('.widget-retry-btn'), 'a real failure keeps its retry');

    const denied = win.document.createElement('div');
    denied.innerHTML = win.DashboardWidgets.data.stateMarkup('hr_overview', 'denied', {});
    assert.equal(denied.querySelector('.widget-retry-btn'), null, 'retry cannot fix missing rights');
});

test('D-04: hr_overview marks staff_not_migrated sections calmly, never «Не вдалося оновити»', () => {
    const win = createWindow();
    // The real server payload for a business without migrated staff data (tests/dashboard-signals.test.js).
    const payload = {
        absent: [{ name: 'Олена', status: 'sick' }], pendingLeaves: [], birthdays: [],
        meta: {
            sourceStates: { absent: 'ready', pendingLeaves: 'not_in_business', birthdays: 'not_in_business' },
            availability: 'partial_not_in_business', partial: false, unavailableSources: ['pendingLeaves', 'birthdays'],
            warnings: [
                { source: 'pendingLeaves', code: 'staff_not_migrated', message: 'x' },
                { source: 'birthdays', code: 'staff_not_migrated', message: 'x' }
            ]
        }
    };
    const container = win.document.createElement('div');
    win.DashboardWidgets.data.renderData('hr_overview', payload, container, {});
    const sections = [...container.querySelectorAll('[data-hr-section-state="not_in_business"]')];
    assert.deepEqual(sections.map(section => section.querySelector('.dw-group__title').textContent), ['Заявки на затвердження', 'Дні народження цього тижня']);
    for (const section of sections) assert.match(section.textContent, /Недоступно в цьому бізнесі/);
    assert.match(container.textContent, /Олена/, 'the migrated section still shows its data');
    assert.doesNotMatch(container.textContent, /Не вдалося оновити|Частина джерел недоступна/);
    assert.equal(container.querySelector('.widget-state-error'), null);
    assert.equal(container.querySelector('.widget-retry-btn'), null);
    assert.equal(container.querySelectorAll('.widget-state').length, 0, 'sections say it; no extra banner');

    // An older payload that reports the same source as 'unavailable' with the not-migrated code stays calm too.
    const legacy = win.document.createElement('div');
    win.DashboardWidgets.data.renderData('hr_overview', {
        ...payload,
        meta: { ...payload.meta, sourceStates: { absent: 'ready', pendingLeaves: 'unavailable', birthdays: 'unavailable' }, availability: undefined }
    }, legacy, {});
    assert.equal(legacy.querySelector('.widget-state-error'), null);
    assert.equal(legacy.querySelectorAll('[data-hr-section-state="not_in_business"]').length, 2);
});

test('D-17: new leads show age bucket and source, never a phone number', () => {
    const win = createWindow();
    const container = render(win, 'leads_new', {
        leads: [{ id: 11, name: 'Ганна', phone: '+380501112233', sourceChannel: 'instagram', ageBucket: 'stale', ageLabel: 'застарілі', href: '/sales-funnel?lead=11' }],
        total: 5, coldCount: 2, staleCount: 1, href: '/sales-funnel?view=kanban&pipeline_stage=new'
    });
    assert.doesNotMatch(container.textContent, /380/);
    assert.match(container.textContent, /застарілі/);
    assert.match(container.textContent, /Instagram/);
    assert.match(container.textContent, /Без відповіді 48 год\+ 2/);
    assert.equal(container.querySelector('.dw-list a').getAttribute('href'), '/sales-funnel?lead=11');
    assert.match(container.querySelector('.dw-footer a').textContent, /Усі на етапі «Нові» · 5/);
});

test('D-08: «Мій тиждень» draws seven days with Ukrainian role labels and a schedule link per day', () => {
    const win = createWindow();
    const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'].map((weekday, index) => ({
        date: `2026-12-${String(14 + index).padStart(2, '0')}`, weekday, isToday: index === 2, isPast: index < 2,
        mine: index === 2 ? { status: 'working', segments: [{ start: '10:00', end: '14:00', professionKey: 'art_director', professionLabel: 'Арт-директор' }] } : null,
        department: index === 2 ? [{ name: 'Колега', status: 'working', start: '09:00' }] : [],
        href: `/staff?date=2026-12-${14 + index}`
    }));
    const container = render(win, 'my_schedule', { days, department: { label: 'Аніматори' }, href: '/staff' });
    const rows = container.querySelectorAll('.dw-day');
    assert.equal(rows.length, 7);
    assert.equal(rows[2].getAttribute('aria-current'), 'date');
    assert.match(rows[2].textContent, /10:00–14:00 · Арт-директор/);
    assert.doesNotMatch(container.textContent, /art_director/);
    assert.match(rows[2].textContent, /Відділ: 1 на зміні/);
    assert.equal(rows[0].getAttribute('href'), '/staff?date=2026-12-14');
    assert.match(container.textContent, /Мій відділ: Аніматори/);
});

test('D-09: «Хто на зміні» groups now and later today by department', () => {
    const win = createWindow();
    const container = render(win, 'staff_today', {
        groups: [{ department: 'cafe', label: 'Кафе', now: [{ id: 1, name: 'Іван', shift_start: '08:00', shift_end: '16:00', professionLabel: 'Бариста', is_online: true }], later: [{ id: 2, name: 'Оксана', shift_start: '15:00', shift_end: '22:00' }] }],
        counts: { now: 1, later: 1 }, absent: [{ name: 'Петро', status: 'vacation' }], href: '/staff?date=2026-12-14'
    });
    assert.match(container.textContent, /За графіком зараз: 1/);
    assert.match(container.textContent, /Пізніше сьогодні: 1/);
    assert.match(container.textContent, /Кафе/);
    assert.match(container.textContent, /з 15:00/);
    assert.match(container.textContent, /Відпустка/);
    assert.ok(container.querySelector('.dw-row.is-muted'), 'later shifts are muted');
    assert.ok(container.querySelector('.dw-dot.is-online'));
});

test('D-07: the nearest event shows a running badge and today\'s afisha; funnel reads the top-level payload', () => {
    const win = createWindow();
    const nearest = render(win, 'nearest_event', {
        event: { time: '11:30', program: 'Пірати', date: '2026-12-14', running: true, canonicalHref: '/booking-summary?id=4' },
        confirmation: { status: 'confirmed' }, preparation: { tasks: [] },
        afisha: { date: '2026-12-14', events: [{ time: '13:00', title: 'Шоу бульбашок', href: '/afisha?date=2026-12-14' }] }
    });
    assert.match(nearest.textContent, /Йде зараз/);
    assert.match(nearest.textContent, /Шоу бульбашок/);
    const funnel = render(win, 'funnel', { funnelInsights: { total: 4, waitingAction: 2, stages: [{ stage: 'new', total: 4, waitingAction: 2 }] } });
    assert.match(funnel.textContent, /активних/);
    assert.match(funnel.textContent, /4/);
});

test('money widgets render nothing without the real view_revenue capability', () => {
    const win = createWindow({ canViewRevenue: false });
    for (const type of ['finance_today', 'reports_today', 'director_pnl']) {
        assert.equal(render(win, type, SAMPLE_DATA[type]).innerHTML, '', type);
    }
});
