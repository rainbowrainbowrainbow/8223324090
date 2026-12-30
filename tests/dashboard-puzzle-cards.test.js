'use strict';

// What a piece of «Пазл» says: the number, its meaning, the rows and the state. Every name is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { evalDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');
const { DASHBOARD_WIDGET_REGISTRY } = require('../services/dashboardSignals');

const CARDS_SOURCE = fs.readFileSync(path.join(__dirname, '../js/dashboard-puzzle-cards.js'), 'utf8');
const DATE = '2026-12-14';
const NOW = '2026-12-14T12:20:00.000Z'; // 14:20 in Kyiv
const plain = value => JSON.parse(JSON.stringify(value));

/** A dashboard window at 14:20 in Kyiv. `answers`: type or address of a source => [status, body]. */
function openWindow({ answers = {}, allowed = () => true, business = 'event_genix', role = 'director' } = {}) {
    const { window: win } = new JSDOM('<!doctype html><body></body>', { url: 'https://crm.test/dashboard', runScripts: 'outside-only' });
    win.eval(`{ const now = Date.parse('${NOW}'); const Real = Date;
        window.clock = { now }; Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(window.clock.now); } static now() { return window.clock.now; } }; }`);
    win.AppState = { currentUser: { id: 7, role } };
    win.TaskLinks = { taskUrl: (id, { businessContext } = {}) => `/tasks?task=${id}${businessContext ? '&businessContext=' + businessContext : ''}` };
    win.CrmBusinessContext = {
        current: () => business, scope: () => ({ mode: 'single', activeContext: business, selectedContexts: [business] }),
        apiUrl: path => `${path}${path.includes('?') ? '&' : '?'}businessContext=${business}`
    };
    win.resolveCapability = (user, capability) => ({ allowed: allowed(capability), source: 'role' });
    win.canViewRevenue = () => allowed('view_revenue');
    win.fetch = async url => {
        const key = Object.keys(answers).find(name => url.includes(name));
        const [status, body] = key ? answers[key] : [200, { success: true, data: {} }];
        if (status === 0) throw new TypeError('Failed to fetch');
        return { ok: status < 400, status, json: async () => body };
    };
    evalDashboardWidgetScripts(win);
    win.eval(CARDS_SOURCE);
    return win;
}
const describe = (type, payload, others, options) => plain(openWindow(options).DashboardWidgets.compact.describe(type, payload, others));
const said = model => [model.value, model.caption, model.tone, model.href];
const lines = model => model.rows.map(row => [row.title, row.note].filter(Boolean).join(' · '));
const spaced = text => text.replace(/\s/g, ' '); // sums are written with a no-break space

const task = (id, title, extra = {}) => ({ id, title, status: 'todo', priority: 'medium', business_context: 'event_genix', effectiveDate: DATE, dueState: 'today', is_overdue: false, ...extra });

test('every live card of the catalogue has its words, and nothing else does', () => {
    const { compact, registry } = openWindow().DashboardWidgets;
    const live = DASHBOARD_WIDGET_REGISTRY.filter(entry => !entry.retired).map(entry => entry.type).sort();
    assert.deepEqual(plain(compact.types()).sort(), live);
    for (const type of live) {
        assert.ok(compact.about(type).length > 10 && compact.about(type).length < 80, type);
        assert.equal(registry.isKnown(type), true, type);
    }
});

test('an empty answer of a source is said in words, without an invented problem', () => {
    const { compact } = openWindow().DashboardWidgets;
    for (const type of ['exceptions', 'alerts', 'event_risk_summary', 'nearest_event', 'day_timeline', 'bookings_today', 'my_focus', 'tasks', 'team_tasks',
        'leads_new', 'funnel', 'attendance_today', 'staff_today', 'team_online', 'hr_overview', 'my_schedule', 'afisha_today']) {
        const model = compact.describe(type, {});
        assert.deepEqual([model.value, model.tone, model.rows.length], ['0', '', 0], type);
        assert.ok(model.empty.length > 5, type);
    }
    assert.equal(compact.describe('weather', {}).value, null, 'no temperature is a failure, not zero degrees');
    assert.equal(compact.describe('currency', {}).value, null);
    assert.equal(compact.describe('finance_today', {}).value, null);
});

test('my tasks: the number is the list, and what is late comes first', () => {
    const tasks = [
        task(1, 'Замовити кульки', { effectiveDueAt: '2026-12-14T16:00:00Z' }),
        task(2, 'Перевірити зал', { dueState: 'overdue', is_overdue: true, effectiveDate: '2026-12-12' }),
        task(3, 'Передзвонити', { priority: 'high', effectiveDueAt: '2026-12-14T13:00:00Z' }),
        task(4, 'Ідеї', { effectiveDate: null, dueState: 'unscheduled' })
    ];
    const model = describe('tasks', { tasks, total: 14, overdueCount: 2 });
    assert.deepEqual(said(model), ['14', '2 прострочені', 'danger', '/tasks?dashboardFilter=my-overdue&businessContext=event_genix']);
    assert.deepEqual(lines(model), ['Перевірити зал · з 12 груд.', 'Передзвонити · до 15:00', 'Замовити кульки · до 18:00', 'Ідеї · без строку']);
    assert.equal(model.rows[0].tone, 'danger');
    assert.equal(model.rows[0].href, '/tasks?task=2&businessContext=event_genix');
    assert.deepEqual(said(describe('my_focus', { selectedTasks: [tasks[0]], recommendedTasks: [], actionableCount: 1, overdueCount: 0 })), ['1', 'активна задача', '', '/tasks']);
});

test('team tasks name who is late', () => {
    const model = describe('team_tasks', {
        tasks: [task(5, 'Помити реквізит', { owner_name: 'Ірина' }), task(6, 'Гірлянда', { is_overdue: true, dueState: 'overdue', effectiveDate: '2026-12-13' })],
        total: 21, stats: { overdue: 1 }
    });
    assert.deepEqual(said(model), ['21', '1 прострочена', 'danger', '/tasks?dashboardFilter=team-overdue&businessContext=event_genix']);
    assert.deepEqual(lines(model), ['Гірлянда · нікому не призначено, з 13 груд.', 'Помити реквізит · Ірина, сьогодні']);
});

test('bookings of the day: all but the afisha, the unconfirmed ones named', () => {
    const booking = (id, time, status, program) => ({ id, start_time: time, status, program, room: 'Космос', href: `/?date=${DATE}&bookingId=${id}` });
    const href = `/?date=${DATE}&businessContext=event_genix`;
    const model = describe('bookings_today', { date: DATE, href, count: 3, bookings: [booking(1, '11:00', 'confirmed', 'Піратська вечірка'), booking(2, '16:00', 'preliminary', 'Лабораторія'), booking(3, '17:30', 'confirmed', 'Квест')] });
    assert.deepEqual(said(model), ['3', '1 не підтверджено', 'warning', href]);
    assert.deepEqual(lines(model), ['16:00 Лабораторія · не підтверджено', '17:30 Квест · Космос', '11:00 Піратська вечірка · Космос'], 'what has begun goes down');
    assert.equal(model.rows[2].done, true);
    assert.deepEqual(said(describe('bookings_today', { date: DATE, href, bookings: [booking(1, '16:00', 'confirmed', 'Квест')] })), ['1', 'підтверджене', '', href]);
});

test('the nearest celebration says when it starts and what is not ready', () => {
    const event = { id: 'b1', date: DATE, time: '15:30', program: 'Космічна пригода', clientName: 'Свято Зої', room: 'Марс', responsibleLabel: 'Остап', status: 'preliminary', canonicalHref: `/?date=${DATE}&bookingId=b1` };
    const preparation = { doneCount: 1, totalCount: 2, tasks: [task(1, 'Торт', { status: 'done' }), task(2, 'Кульки', { dueState: 'overdue', is_overdue: true, effectiveDate: '2026-12-13' })] };
    const model = describe('nearest_event', { event, preparation, confirmation: { status: 'preliminary' }, meta: { dateScope: 'today', lookaheadDays: 3 } });
    assert.deepEqual(said(model), ['15:30', 'Космічна пригода, через 1 год 10 хв', '', event.canonicalHref]);
    assert.deepEqual(lines(model), ['Бронювання не підтверджено', 'Кульки · з 13 груд.', 'Торт · готово', 'Свято Зої · свято', 'Марс · кімната', 'Остап · відповідальний']);
    assert.deepEqual(model.chart, { kind: 'steps', done: 1, total: 2, label: 'Підготовка: готово 1 із 2' });
    const lost = describe('nearest_event', { event: { ...event, status: 'confirmed', running: true }, preparation: null, meta: { dateScope: 'today' } });
    assert.equal(lost.caption, 'Космічна пригода, йде зараз');
    assert.equal(lines(lost)[0], 'Підготовка не завантажилась');
    assert.equal(describe('nearest_event', { event: null, meta: { lookaheadDays: 3 } }).empty, 'У найближчі 4 дні свят немає');
});

test('the day shows rooms over the hours of Kyiv', () => {
    const at = (start, minutes, status = 'confirmed') => ({ start: start * 60, end: start * 60 + minutes, time: `${start}:00`, endTime: `${start + minutes / 60}:00`, title: 'Свято ' + start, status });
    const model = describe('day_timeline', {
        date: DATE, href: `/?date=${DATE}`, total: 4, axis: { start: 540, end: 1260 },
        rooms: [{ name: 'Марс', events: [at(10, 60), at(14, 60)] }, { name: 'Космос', events: [at(16, 120, 'preliminary'), at(19, 60)] }]
    });
    assert.deepEqual([model.value, model.caption], ['4', 'події у кімнатах, 1 уже завершено']);
    assert.deepEqual([model.chart.kind, model.chart.now, model.chart.lanes.map(lane => lane.blocks.map(block => block.look).join(' '))], ['lanes', 14 * 60 + 20, ['over now', 'unsure next']]);
    assert.equal(model.chart.lanes[1].blocks[0].label, '16:00–18:00 Свято 16, не підтверджено');
    assert.deepEqual(lines(model), ['14:00 Свято 14 · Марс', '16:00 Свято 16 · Космос', '19:00 Свято 19 · Космос', '10:00 Свято 10 · Марс']);
});

test('leads: silence is counted and opens the same filtered list', () => {
    const lead = (id, name, ageBucket) => ({ id, name, ageBucket, ageLabel: ageBucket === 'cold' ? '3 дні' : '2 год', href: '/sales-funnel?lead=' + id });
    const model = describe('leads_new', { total: 9, coldCount: 2, href: '/sales-funnel?stage=new', leads: [lead(1, 'Дарина', 'fresh'), lead(2, 'Максим', 'cold')] });
    assert.deepEqual([model.value, model.caption, model.tone, model.brief], ['9', '2 без контакту понад 48 год', 'warning', '2 без контакту']);
    const target = new URL(model.href, 'https://crm.test').searchParams;
    assert.deepEqual([target.get('attention'), target.get('dashboardFilter'), target.get('businessContext')], ['stale_contact_48h', 'stale_contact_48h', 'event_genix']);
    assert.deepEqual(lines(model), ['Максим · 3 дні', 'Дарина · 2 год']);

    const funnel = describe('funnel', { funnelInsights: { total: 12, waitingAction: 3, stages: [{ stage: 'new', total: 9, waitingAction: 2 }, { stage: 'contacted', total: 3, waitingAction: 1 }, { stage: 'proposal', total: 0 }] } });
    assert.deepEqual([funnel.value, funnel.caption, funnel.chart.stages.map(stage => [stage.value, stage.waiting])], ['12', 'лідів у роботі', [[9, 2], [3, 1]]]);
    assert.match(funnel.chart.silentHref, /dashboardFilter=stale_contact_48h/);
});

test('online, the plan and the mark of arrival are three different numbers', () => {
    const online = describe('team_online', { users: [{ name: 'Марта', isOnline: true }, { name: 'Остап', isOnline: false }], meta: { onlineCount: 17 } });
    assert.deepEqual([online.value, online.caption, lines(online)], ['17', 'у CRM за 5 хвилин, це не прихід', ['Марта']]);

    const shift = (id, name, start, end) => ({ id, name, shift_start: start, shift_end: end, professionLabel: 'Аніматор', scheduleHref: `/staff?scheduleDate=${DATE}&staffId=${id}` });
    const plan = { date: DATE, href: `/staff?scheduleDate=${DATE}`, counts: { now: 2, later: 1 }, absent: [{ id: 9, name: 'Леся', status: 'sick' }], groups: [{ now: [shift(1, 'Марта', '10:00', '20:00'), shift(2, 'Назар', '12:00', '20:00')], later: [shift(3, 'Марта', '16:00', '01:00')] }] };
    const marks = { people: [{ staffId: 1, name: 'Марта', state: 'present', arrived: '09:48' }, { staffId: 2, name: 'Назар', state: 'absent' }] };
    const staff = describe('staff_today', plan, { attendance_today: marks });
    assert.deepEqual([staff.value, staff.caption, staff.total], ['2', 'зараз за графіком, 1 пізніше', 4]);
    assert.deepEqual(lines(staff), ['Марта · 10:00–20:00', 'Назар · 12:00–20:00', 'Марта · 16:00–01:00', 'Леся · лікарняний']);
    assert.deepEqual(staff.chart.lanes.map(lane => lane.blocks[0].text), ['прихід 09:48', 'без позначки приходу', 'Аніматор'], 'two people with one name are not mixed up');
    assert.deepEqual([staff.chart.axis.start, staff.chart.axis.end], [600, 1440], 'a night shift ends with the day');
    assert.deepEqual(describe('staff_today', plan).chart.lanes[0].blocks[0].text, 'Аніматор', 'without the right to the journal no mark is mentioned');

    const attendance = describe('attendance_today', { href: '/hr#today', counts: { arrived: 1, due: 2, absent: 1, expected: 1 }, people: [
        { staffId: 2, name: 'Назар', state: 'absent', start: '12:00', end: '20:00' }, { staffId: 1, name: 'Марта', state: 'present', arrived: '09:48', start: '10:00', end: '20:00' }] });
    assert.deepEqual([attendance.value, attendance.caption, attendance.tone, lines(attendance)[0]], ['1 із 2', '1 без позначки', 'warning', 'Назар · зміна з 12:00']);
});

test('my week, HR, afisha, weather and the rate', () => {
    const day = (weekday, date, mine, extra = {}) => ({ weekday, date, mine, href: `/staff?scheduleDate=${date}`, ...extra });
    const work = (start, end) => ({ status: 'working', start_time: start, end_time: end, segments: [{ start, end }] });
    const week = describe('my_schedule', { href: '/staff', days: [day('Пн', DATE, null, { isToday: true }), day('Вт', '2026-12-15', work('10:00', '18:30')), day('Ср', '2026-12-16', { status: 'vacation', statusLabel: 'Відпустка' })] });
    assert.deepEqual([week.value, week.caption], ['Вихідний', 'далі Вт, 15 груд., 10:00–18:30']);
    assert.deepEqual(week.chart.days.map(item => item.text), ['вих.', '10–18:30', 'вих.']);
    assert.deepEqual(lines(week), ['Сьогодні · вихідний', 'Вт, 15 груд. · 10:00–18:30', 'Ср, 16 груд. · відпустка']);

    const hr = describe('hr_overview', { pendingLeaves: [{ name: 'Юрко', type: 'vacation', date_from: '2026-12-20', date_to: '2026-12-24', total: 8 }], absent: [{ name: 'Леся', status: 'sick' }], birthdays: [{ name: 'Дана', birth_date: '1999-12-16' }] });
    assert.deepEqual([hr.value, hr.caption, hr.total], ['8', 'заявок чекають погодження', 10]);
    assert.deepEqual(lines(hr), ['Юрко, відпустка · 20 груд. – 24 груд.', 'Леся · лікарняний', 'Дана · день народження 16 груд.']);
    assert.doesNotMatch(JSON.stringify(hr), /1999/, 'the year of birth is not repeated');

    const afisha = describe('afisha_today', { date: DATE, href: '/afisha', timelineHref: `/?date=${DATE}`, slots: [{ state: 'free', start: 900, end: 930 }, { state: 'free', start: 600, end: 630 }],
        events: [{ title: 'Мильне шоу', time: '12:00', endTime: '13:00', start: 720, end: 780 }, { title: 'Дискотека', time: '14:00', endTime: '15:00', start: 840, end: 900 }] });
    assert.deepEqual([afisha.value, lines(afisha)], ['2', ['Привітання без аніматора · 1', '14:00 Дискотека · йде зараз', '12:00 Мильне шоу · до 13:00']]);

    assert.deepEqual([describe('weather', { temperature: -4.6, windSpeed: 11.2, weatherCode: 71 })].map(item => [item.value, item.caption, item.icon])[0], ['−5°', 'сніг, вітер 11 км/год', 'snow']);
    const rate = describe('currency', { usd: 43.1, eur: 50.257, stale: true });
    assert.deepEqual([rate.value, rate.caption, rate.tone, lines(rate)], ['43.10 ₴', 'долар, курс не оновився', 'warning', ['Євро · 50.26 ₴']]);
});

test('attention and risks keep the total also when the list is short', () => {
    const item = (title, severity) => ({ title, severity, href: '/tasks', owner: 'Ірина' });
    const model = describe('exceptions', { count: 14, exceptions: [item('Два свята в одній кімнаті', 'critical'), item('Немає аніматора', 'warning')] });
    assert.deepEqual([model.value, model.caption, model.total, model.rows.length], ['14', 'чекають рішення', 14, 2]);
    assert.equal(describe('exceptions', { count: null, exceptions: [item('Немає аніматора', 'warning')] }).caption, 'чекає рішення, перевірено не все');
    const risks = describe('event_risk_summary', { cards: [{ label: 'Не підтверджено', count: 2, href: '/tasks', kind: 'late_preliminary' }, { label: 'Без виконавця', count: 0 }] });
    assert.deepEqual([risks.value, risks.caption, lines(risks), risks.rows[0].tone], ['2', 'сигнали про ризик', ['Не підтверджено · 2'], 'danger']);
});

test('money only with its right, and only what the source says', () => {
    const finance = describe('finance_today', { bookingValue: 48250.5, bookings: 6 });
    assert.match(finance.value, /^48\s250/);
    assert.deepEqual([finance.caption, finance.href, lines(finance)], ['за цінами підтверджених бронювань', '/finance', ['Бронювань сьогодні · 6']]);
    assert.doesNotMatch(JSON.stringify(describe('finance_today', { bookingValue: 100, expenses: 7777, bookings: 1 })), /7777|прибут|зароб/i);
    assert.equal(describe('finance_today', { bookingValue: 100 }, {}, { allowed: key => key !== '/finance' }).href, '', 'a number may be seen without the page behind it');

    // Held, ahead and received are three sums of their own; a missing one says why and is never zero.
    const ready = { held: 'ready', received: 'ready' };
    const today = (day, extra = {}) => describe('finance_today', { bookingValue: 48250, bookings: 6, day, ...extra });
    const parts = { held: { total: 31400, count: 3 }, ahead: { total: 16850, count: 3 }, received: { total: 27088.4, count: 5 }, sourceStates: ready };
    const whole = today(parts);
    assert.deepEqual([spaced(whole.value), whole.caption, lines(whole).map(spaced)], ['31 400 ₴', 'вже проведено, 3 свята', ['Ще попереду · 16 850 ₴', 'Отримано грошей · 27 088,40 ₴', 'Бронювань сьогодні · 6']]);
    const morning = today({ ...parts, held: { total: 0, count: 0 }, received: { total: -1200, count: 0 } });
    assert.deepEqual([spaced(morning.value), morning.caption, spaced(lines(morning)[1])], ['0 ₴', 'вже проведено', 'Отримано грошей · −1 200 ₴'], 'refunds may outweigh payments');
    const failed = today({ held: null, ahead: null, received: null, sourceStates: { held: 'error', received: 'error' } });
    assert.deepEqual([spaced(failed.value), failed.caption, lines(failed).slice(0, 3), failed.rows[0].tone], ['48 250 ₴', 'за цінами підтверджених бронювань',
        ['Вже проведено · не вдалося оновити', 'Ще попереду · не вдалося оновити', 'Отримано грошей · не вдалося оновити'], 'warning']);
    const limited = today({ held: null, ahead: null, received: null, sourceStates: { held: 'not_applicable', received: 'not_applicable' } });
    assert.deepEqual(lines(limited).slice(0, 3), ['Вже проведено · недоступно', 'Ще попереду · недоступно', 'Отримано грошей · недоступно']);

    const totals = [21300, 0, 18750, 36200, 74900, 96150, 48250];
    const days = totals.map((total, day) => ({ date: `2026-12-${10 + day}`, total }));
    const week = describe('director_pnl', { week: { bookingValue: 214300 }, month: { bookingValue: 612480 }, daily: { days, sourceStates: { days: 'ready' } } });
    assert.deepEqual([week.chart.kind, week.chart.bars.map(bar => bar.mark), week.chart.bars[6].today], ['bars', ['', '', '', '', '', '96,2', '48,3'], true], 'the highest day and today are named');
    assert.match(spaced(week.chart.bars[5].text), /^\S+, 15 груд\.: 96 150 ₴$/);
    assert.equal(week.chart.bars[5].part, 1);
    const quiet = describe('director_pnl', { week: { bookingValue: 0 }, daily: { days: days.map(day => ({ ...day, total: 0 })), sourceStates: { days: 'ready' } } });
    assert.deepEqual([spaced(quiet.value), quiet.chart.bars.map(bar => bar.part), quiet.chart.bars.map(bar => bar.mark).join('')], ['0 ₴', Array(7).fill(0), '0']);
    const without = describe('director_pnl', { week: { bookingValue: 5 }, daily: { days: null, sourceStates: { days: 'error' } } });
    assert.deepEqual([without.chart, lines(without)[1]], [null, 'По днях · не вдалося оновити']);

    const stats = { bookingsToday: 5, unconfirmedBookings: 0, activeTasks: 3, overdueTasks: 1, coldLeads: 0, revenueToday: 98765, links: { bookingsToday: '/' } };
    assert.match(JSON.stringify(describe('quick_stats', stats)), /98\s765/);
    assert.doesNotMatch(JSON.stringify(describe('quick_stats', stats, {}, { allowed: key => key !== 'view_revenue', role: 'hr' })), /98\s*765|Вартість/);
});

test('no right, another business, a failure, waiting and old data are different states', async () => {
    const card = async (answer, options = {}, type = 'leads_new') => {
        const win = openWindow({ answers: { [`/widgets/${type}`]: answer }, ...options });
        await win.DashboardWidgets.compact.load(type);
        return { win, state: plain(win.DashboardWidgets.compact.read(type)) };
    };
    const good = [200, { success: true, data: { total: 1, leads: [], coldCount: 0, href: '/sales-funnel' } }];
    const ready = await card(good);
    assert.deepEqual([ready.state.state, ready.state.model.value, ready.state.stale, ready.state.partial, ready.state.time], ['ready', '1', false, false, '14:20']);
    assert.equal((await card([403, { code: 'CAPABILITY_REQUIRED' }])).state.state, 'denied');
    assert.equal((await card([403, { code: 'staff_not_migrated' }])).state.state, 'unavailable');
    assert.equal((await card([503, {}])).state.state, 'error');
    assert.equal((await card([0])).state.state, 'error');
    const quiet = openWindow();
    assert.equal(quiet.DashboardWidgets.compact.read('leads_new').state, 'loading');
    quiet.DashboardWidgets.registry.setWidgetAccess(['tasks']);
    assert.equal(quiet.DashboardWidgets.compact.read('leads_new').state, 'denied', 'the server has not given this card: nothing is asked');

    // The next request fails: the last number stays, marked as old.
    ready.win.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await ready.win.DashboardWidgets.compact.load('leads_new', { force: true });
    const old = ready.win.DashboardWidgets.compact.read('leads_new');
    assert.deepEqual([old.state, old.model.value, old.stale, old.time], ['ready', '1', true, '14:20']);
});

test('a number is not shown when its own source has failed', async () => {
    const read = async (type, data) => {
        const win = openWindow({ answers: { [`/widgets/${type}`]: [200, { success: true, data }] } });
        await win.DashboardWidgets.compact.load(type);
        return win.DashboardWidgets.compact.read(type);
    };
    const states = (...names) => ({ sourceStates: Object.fromEntries(names.map(name => name.split(':'))) });
    assert.equal((await read('leads_new', { total: 0, leads: [], meta: states('leads:error') })).state, 'error', 'zero leads would be a lie');
    assert.equal((await read('exceptions', { count: null, exceptions: [], meta: states('bookings:ready', 'tasks:error') })).state, 'error', '«усе спокійно» needs every source');
    const partly = await read('exceptions', { count: null, exceptions: [{ title: 'Немає аніматора' }], meta: states('bookings:ready', 'tasks:error') });
    assert.deepEqual([partly.state, partly.partial, partly.model.caption], ['ready', true, 'чекає рішення, перевірено не все']);
    assert.equal((await read('finance_today', { bookingValue: null, meta: states('bookingValue:error', 'bookings:ready') })).state, 'error');
    assert.equal((await read('hr_overview', { absent: [], pendingLeaves: [], birthdays: [], meta: { ...states('absent:not_in_business', 'birthdays:not_in_business'), availability: 'not_in_business' } })).state, 'unavailable');
});

test('an address of one business is not asked while another one is open', async () => {
    for (const [business, times] of [['event_genix', 1], ['dar', 0]]) {
        const win = openWindow({ business });
        const { compact } = win.DashboardWidgets;
        const [answer, asked] = [win.fetch, []];
        win.fetch = (url, ...rest) => { asked.push(url); return answer(url, ...rest); };
        await compact.load('staff_today');
        assert.equal(asked.filter(url => url.includes('/api/hr/today')).length, times, business);
        assert.equal(asked.some(url => url.includes('/widgets/staff_today')), true);
        if (times) continue;
        await compact.load('attendance_today');
        assert.equal(compact.read('attendance_today').state, 'unavailable');
        assert.equal(asked.length, 1);
    }
});

test('a refusal is forgotten when the right is back', async () => {
    const win = openWindow({ answers: { '/widgets/team_online': [403, { code: 'CAPABILITY_REQUIRED' }] } });
    const { compact } = win.DashboardWidgets;
    await compact.load('team_online');
    assert.equal(compact.read('team_online').state, 'denied');
    win.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { users: [], meta: { onlineCount: 0 } } }) });
    await compact.load('team_online', { force: true });
    assert.equal(compact.read('team_online').model.empty, 'Зараз у CRM нікого');
});

test('time is the time of Kyiv on a device abroad', () => {
    const { compact } = openWindow().DashboardWidgets;
    assert.equal(compact.kyivTime('2026-12-14T22:30:00Z'), '00:30');
    assert.equal(compact.kyivTime('2026-07-14T21:30:00Z'), '00:30');
});
