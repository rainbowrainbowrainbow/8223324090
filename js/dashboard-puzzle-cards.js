/**
 * js/dashboard-puzzle-cards.js — what a piece of «Пазл» says: one number with its meaning, the rows behind it and,
 * where it helps, a chart. No DOM: the page (js/dashboard-puzzle.js) decides how much of it fits into a piece.
 * Loaded after js/dashboard-widgets/*, whose sources and words it uses.
 *
 * - `read(type)` tells the state of a card from the shared data layer: loading | denied | unavailable | error | ready.
 * - `describe(type, payload)` turns the answer of a source into words. The number has one fixed meaning, and `href` opens
 *   the list it was counted from; a card without one list has no `href` and shows its own rows instead.
 *
 * Nothing is counted or matched here that the server has not already decided. Spec: docs/specs/dashboard-puzzle.md
 */
(function initDashboardPuzzleCards(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { businessScopeKey, formatCurrency, formatUkrainianCount, getKyivDateKey, hrefWithParams } = DW.util;
    const { kyivNowMinutes, timeToMinutes } = DW.day;
    const ZONE = { timeZone: 'Europe/Kyiv' };

    const list = value => (Array.isArray(value) ? value : []);
    const count = value => Number(value) || 0;
    const word = (value, one, few, many) => formatUkrainianCount(value, [one, few, many]).replace(/^\S+ /, '');
    const counted = (value, one, few, many) => formatUkrainianCount(value, [one, few, many]);
    const nothing = (text, href = '') => ({ value: '0', caption: '', empty: text, rows: [], total: 0, href });

    // --- Time, always the time of Kyiv ---

    const kyivTime = value => new Date(value).toLocaleTimeString('uk-UA', { ...ZONE, hour: '2-digit', minute: '2-digit' });
    const kyivDay = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('uk-UA', { ...ZONE, day: 'numeric', month: 'short' });

    function lasting(minutes) {
        const hours = Math.floor(minutes / 60);
        return [hours ? `${hours} год` : '', minutes % 60 || !hours ? `${minutes % 60} хв` : ''].filter(Boolean).join(' ');
    }

    // --- Links ---

    const overdueTasks = filter => hrefWithParams('/tasks', { dashboardFilter: filter, businessContext: businessScopeKey().activeContext });
    const silentLeads = stage => hrefWithParams(DW.signals.funnelHref(stage, { attention: 'stale_contact_48h' }), { dashboardFilter: 'stale_contact_48h' });

    // A number may be shown to a person who may not open the page behind it: then it is only a number.
    const PAGES_WITH_A_RIGHT = new Set(['/finance', '/reports', '/hr', '/staff', '/afisha', '/sales-funnel', '/tasks']);
    function openable(href) {
        const page = String(href || '').split(/[?#]/)[0];
        return !PAGES_WITH_A_RIGHT.has(page) || DW.access.canUseAction(page, 'page') ? href || '' : '';
    }

    // --- Tasks ---

    function dueNote(task) {
        if (!task.effectiveDate) return 'без строку';
        if (task.dueState === 'overdue') return `з ${kyivDay(task.effectiveDate)}`;
        if (task.dueState !== 'today') return kyivDay(task.effectiveDate);
        return task.effectiveDueAt ? `до ${kyivTime(task.effectiveDueAt)}` : 'сьогодні';
    }

    function taskRow(task, { href, urgent = false, owner = '' }) {
        const late = task.dueState === 'overdue' || task.is_overdue === true;
        return {
            icon: late ? 'alert' : 'task', tone: late ? 'danger' : urgent ? 'warning' : '', href,
            title: String(task.title || 'Задача без назви'), note: [owner, dueNote(task)].filter(Boolean).join(', ')
        };
    }

    const lateText = late => counted(late, 'прострочена', 'прострочені', 'прострочених');

    function myTasks(data) {
        const candidates = DW.tasks.focusCandidates(data);
        const total = count(data.actionableCount ?? data.total ?? candidates.length);
        const late = count(data.overdueCount);
        if (!total) return nothing('Активних задач немає', '/tasks');
        const rows = candidates.map(({ task, href, tone }) => taskRow(task, { href, urgent: tone === 'urgent' }));
        return {
            value: total, caption: late ? lateText(late) : word(total, 'активна задача', 'активні задачі', 'активних задач'), tone: late ? 'danger' : '',
            rows: [...rows.filter(row => row.tone === 'danger'), ...rows.filter(row => row.tone !== 'danger')], total,
            href: late ? overdueTasks('my-overdue') : '/tasks'
        };
    }

    // --- Bookings ---

    function signalRow(item) {
        const { icon, tone } = DW.signals.signalLook(item);
        return { icon, tone, title: item.title || 'Сигнал', note: item.owner || '', href: item.href || item.link || '' };
    }

    function whenStarts(data, event) {
        if (event.running) return 'йде зараз';
        const day = DW.bookings.nearestEventDayText(data, event);
        if (day !== 'сьогодні') return day;
        const left = timeToMinutes(event.time || event.startTime) - kyivNowMinutes();
        return left > 0 ? `через ${lasting(left)}` : 'починається зараз';
    }

    const CLOSED_TASK = new Set(['done', 'completed', 'complete']);

    /** A day of rooms or shifts drawn as lanes over the hours. */
    const lanes = (axis, now, rows) => ({ kind: 'lanes', axis, now, lanes: rows });

    // --- Money: only what the server says, and only with the right to see it. Kopecks are always two digits: 88,40 ₴ ---

    const kopecks = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const money = value => (value === null || value === undefined ? null : `${(Number.isInteger(Number(value)) ? formatCurrency(value) : kopecks.format(value)).replace('-', '−')} ₴`);
    const thousands = value => (value / 1000).toLocaleString('uk-UA', { maximumFractionDigits: 1 });
    /** Why a sum of its own source is absent: a part of the bookings must not pass for all of them, a failure is a failure. */
    const absent = state => (state === 'not_applicable' ? 'недоступно' : 'не вдалося оновити');
    const weekday = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('uk-UA', { ...ZONE, weekday: 'short' });

    const CARDS = {
        exceptions: {
            icon: 'alert', about: 'Конфлікти, підготовка, відгуки й бронювання, які чекають на рішення',
            read(data) {
                const rows = list(data.exceptions).map(signalRow);
                const total = data.count ?? rows.length;
                if (!total) return nothing('Усе спокійно, рішень не треба');
                const partial = data.count === null;
                return { value: total, caption: word(total, 'чекає рішення', 'чекають рішення', 'чекають рішення') + (partial ? ', перевірено не все' : ''), rows, total };
            }
        },
        alerts: {
            icon: 'info', about: 'Прострочене, непідтверджене, мало на складі, ліди без відповіді',
            read(data) {
                const rows = list(data.alerts).map(signalRow);
                const total = data.total ?? rows.length;
                if (!total) return nothing('Термінових сигналів немає');
                return { value: total, caption: word(total, 'терміновий сигнал', 'термінові сигнали', 'термінових сигналів'), rows, total };
            }
        },
        event_risk_summary: {
            icon: 'alert', about: 'Свята без підтвердження, підготовки або виконавця',
            read(data) {
                const risks = list(data.cards).filter(card => count(card.count) > 0);
                const total = risks.reduce((sum, card) => sum + count(card.count), 0);
                if (!total) return nothing('Ризиків немає');
                return {
                    value: total, caption: word(total, 'сигнал про ризик', 'сигнали про ризик', 'сигналів про ризик'), tone: 'warning', total: risks.length,
                    rows: risks.map(card => ({ icon: 'alert', tone: card.kind === 'late_preliminary' ? 'danger' : 'warning', title: card.label || 'Ризик', note: String(card.count), href: card.href }))
                };
            }
        },
        quick_stats: {
            icon: 'calendar', about: 'Бронювання, задачі й ліди одним рядком цифр',
            read(data) {
                const links = data.links || {};
                const row = (icon, title, value, href, tone) => (value === null || value === undefined ? null
                    : { icon, title, note: String(value), href, tone: count(value) > 0 ? tone : '' });
                const rows = [
                    row('calendar', 'Не підтверджено', data.unconfirmedBookings, links.unconfirmedBookings, 'warning'),
                    row('task', 'Задач у роботі', data.activeTasks, links.activeTasks, ''),
                    row('alert', 'Задач прострочено', data.overdueTasks, links.overdueTasks, 'danger'),
                    row('phone', 'Лідів без контакту понад 48 год', data.coldLeads, links.coldLeads, 'warning'),
                    DW.access.canViewRevenue() ? { icon: 'cash', title: 'Вартість підтверджених бронювань', note: money(data.revenueToday) || '—' } : null
                ].filter(Boolean);
                const total = count(data.bookingsToday);
                return { value: total, caption: `${word(total, 'бронювання', 'бронювання', 'бронювань')} сьогодні`, rows, total: rows.length, href: links.bookingsToday || '/' };
            }
        },
        nearest_event: {
            icon: 'cake', about: 'Перше свято попереду й готовність до нього',
            read(data) {
                const event = data.event;
                const days = count(data.meta?.lookaheadDays);
                if (!event) return nothing(days > 1 ? `У найближчі ${days + 1} дні свят немає` : 'Сьогодні й завтра свят немає');
                const preparation = data.preparation;
                const unsure = String(data.confirmation?.status || event.status) === 'preliminary';
                const tasks = list(preparation?.tasks);
                const taskRows = [...tasks.filter(task => !CLOSED_TASK.has(task.status)), ...tasks.filter(task => CLOSED_TASK.has(task.status))].map(task => (
                    CLOSED_TASK.has(task.status) ? { icon: 'check', title: task.title || 'Підготовка', note: 'готово', tone: 'ok' } : taskRow(task, { href: '' })));
                const when = whenStarts(data, event);
                const title = event.program || event.programName || event.programCode || 'Свято';
                const done = count(preparation?.doneCount);
                const total = count(preparation?.totalCount);
                const rows = [
                    unsure ? { icon: 'alert', title: 'Бронювання не підтверджено', note: '', tone: 'warning' } : null,
                    preparation ? null : { icon: 'alert', title: 'Підготовка не завантажилась', note: '', tone: 'warning' },
                    ...taskRows,
                    event.clientName ? { icon: 'cake', title: event.clientName, note: 'свято' } : null,
                    { icon: 'calendar', title: event.room || 'не вказана', note: 'кімната' },
                    { icon: 'user', title: event.responsibleLabel || 'не вказаний', note: 'відповідальний' }
                ].filter(Boolean);
                return {
                    value: event.time || event.startTime || '—', caption: `${title}, ${when}`, brief: when, rows, total: rows.length,
                    href: DW.bookings.eventHref(event), chart: total ? { kind: 'steps', done, total, label: `Підготовка: готово ${done} із ${total}` } : null
                };
            }
        },
        day_timeline: {
            icon: 'clock', about: 'Кімнати й час на сьогодні',
            read(data) {
                const now = data.date === getKyivDateKey() ? kyivNowMinutes() : null;
                const total = count(data.total);
                if (!total) return nothing('Сьогодні подій у кімнатах немає', data.href);
                const stateOf = event => (now === null || event.start > now ? 'next' : event.end <= now ? 'over' : 'now');
                const events = list(data.rooms).flatMap(room => room.events.map(event => ({ ...event, room: room.name, state: stateOf(event), unsure: event.status === 'preliminary' })))
                    .sort((a, b) => (a.state === 'over') - (b.state === 'over') || a.start - b.start);
                const over = events.filter(event => event.state === 'over').length;
                return {
                    value: total, total, href: data.href, brief: word(total, 'подія сьогодні', 'події сьогодні', 'подій сьогодні'),
                    caption: `${word(total, 'подія', 'події', 'подій')} у кімнатах${over ? `, ${over} уже завершено` : ''}`,
                    rows: events.map(event => ({ icon: event.unsure ? 'alert' : event.state === 'over' ? 'check' : 'clock', done: event.state === 'over',
                        tone: event.unsure && event.state !== 'over' ? 'warning' : '', title: `${event.time} ${event.title}`, note: event.room, href: data.href })),
                    chart: lanes(data.axis, now, list(data.rooms).map(room => ({ name: room.name, blocks: room.events.map(event => ({
                        start: event.start, end: event.end, text: event.title, look: event.status === 'preliminary' && stateOf(event) !== 'over' ? 'unsure' : stateOf(event),
                        label: [`${event.time}–${event.endTime} ${event.title}`, event.status === 'preliminary' ? 'не підтверджено' : ''].filter(Boolean).join(', ')
                    })) })))
                };
            }
        },
        bookings_today: {
            icon: 'calendar', about: 'Усі бронювання дня, крім афіші',
            read(data) {
                const bookings = list(data.bookings);
                const total = count(data.count ?? bookings.length);
                if (!total) return nothing('Сьогодні бронювань немає', data.href);
                const now = data.date === getKyivDateKey() ? kyivNowMinutes() : -1;
                const unsure = booking => DW.bookings.bookingStatus(booking.status)[1] === 'warning';
                const begun = booking => timeToMinutes(booking.start_time) < now;
                const waiting = bookings.filter(unsure).length;
                return {
                    value: total, total, href: data.href, tone: waiting ? 'warning' : '',
                    caption: waiting ? `${waiting} не підтверджено` : word(total, 'підтверджене', 'усі підтверджені', 'усі підтверджені'),
                    rows: [...bookings.filter(booking => !begun(booking)), ...bookings.filter(begun)].map(booking => ({
                        icon: unsure(booking) ? 'alert' : 'clock', tone: unsure(booking) ? 'warning' : '', done: begun(booking) && !unsure(booking), href: booking.href,
                        title: `${String(booking.start_time || '').slice(0, 5)} ${booking.program || booking.client_name || 'Бронювання'}`.trim(),
                        note: unsure(booking) ? 'не підтверджено' : booking.room || ''
                    }))
                };
            }
        },
        // The same tasks from another address: offered only to those who may not open `tasks`.
        my_focus: { icon: 'task', about: 'Активні задачі, де виконавець ти', twin: 'tasks', read: myTasks },
        tasks: { icon: 'task', about: 'Активні задачі, де виконавець ти', read: myTasks },
        team_tasks: {
            icon: 'task', about: 'Активні й прострочені задачі команди',
            read(data) {
                const tasks = DW.tasks.sortTeamTasks(list(data.tasks));
                const total = count(data.total ?? tasks.length);
                const late = count(data.stats?.overdue);
                if (!total) return nothing('Активних задач у команди немає', '/tasks');
                return {
                    value: total, total, tone: late ? 'danger' : '', href: late ? overdueTasks('team-overdue') : '/tasks',
                    caption: late ? lateText(late) : word(total, 'активна задача', 'активні задачі', 'активних задач'),
                    rows: tasks.map(task => taskRow(task, {
                        href: global.TaskLinks.taskUrl(task.id, { businessContext: task.business_context }), owner: task.owner_name || task.assigned_to || 'нікому не призначено'
                    }))
                };
            }
        },
        leads_new: {
            icon: 'phone', about: 'Нові заявки й ті, що чекають дзвінка',
            read(data) {
                const total = count(data.total ?? list(data.leads).length);
                const silent = count(data.coldCount);
                if (!total) return nothing('Нових лідів немає', data.href);
                const waits = lead => ['cold', 'stale'].includes(lead.ageBucket);
                const leads = list(data.leads);
                return {
                    value: total, total, tone: silent ? 'warning' : '', href: silent ? silentLeads('new') : data.href || DW.signals.funnelHref('new'),
                    caption: silent ? `${silent} без контакту понад 48 год` : word(total, 'новий лід', 'нові ліди', 'нових лідів'), brief: silent ? `${silent} без контакту` : '',
                    rows: [...leads.filter(waits), ...leads.filter(lead => !waits(lead))].map(lead => ({
                        icon: waits(lead) ? 'alert' : 'phone', tone: waits(lead) ? 'warning' : '', title: lead.name || 'Без імені', note: lead.ageLabel || '', href: lead.href
                    }))
                };
            }
        },
        funnel: {
            icon: 'funnel', about: 'Скільки лідів на кожному етапі',
            read(data) {
                const funnel = data.funnelInsights || data.meta?.funnelInsights || {};
                const total = count(funnel.total);
                const silent = count(funnel.waitingAction);
                if (!total) return nothing('Лідів у роботі немає', DW.signals.funnelHref(null));
                const stages = list(funnel.stages).filter(stage => count(stage.total) > 0).map(stage => ({
                    label: DW.signals.funnelStageLabel(stage), value: count(stage.total), waiting: count(stage.waitingAction), href: DW.signals.funnelHref(stage)
                }));
                return {
                    value: total, href: DW.signals.funnelHref(null), caption: `${word(total, 'лід', 'ліди', 'лідів')} у роботі`, total: stages.length,
                    rows: [
                        ...(silent ? [{ icon: 'alert', tone: 'warning', title: 'Без контакту понад 48 год', note: String(silent), href: silentLeads(null) }] : []),
                        ...stages.map(stage => ({ icon: 'funnel', title: stage.label, note: String(stage.value), href: stage.href }))
                    ],
                    chart: { kind: 'stages', stages, silent, silentHref: silentLeads(null) }
                };
            }
        },
        finance_today: {
            icon: 'cash', about: 'Вартість свят за цінами бронювань, отримані гроші окремо',
            read(data) {
                const { held, ahead, received, sourceStates = {} } = data.day || {};
                const sum = (icon, title, part, source) => ({ icon, title, note: money(part?.total) || absent(sourceStates[source]), tone: part ? 'sum' : sourceStates[source] === 'not_applicable' ? '' : 'warning' });
                const rows = !data.day ? [] : [
                    ...(held ? [] : [sum('check', 'Вже проведено', held, 'held')]),
                    sum('clock', 'Ще попереду', ahead, 'held'),
                    sum('cash', 'Отримано грошей', received, 'received')
                ];
                rows.push({ icon: 'calendar', title: 'Бронювань сьогодні', note: String(data.bookings ?? '—') });
                return {
                    ...(held ? { value: money(held.total), caption: held.count ? `вже проведено, ${counted(held.count, 'свято', 'свята', 'свят')}` : 'вже проведено', brief: 'вже проведено' }
                        : { value: money(data.bookingValue ?? data.revenue), caption: 'за цінами підтверджених бронювань', brief: 'за цінами бронювань' }),
                    href: '/finance', total: rows.length, rows
                };
            }
        },
        director_pnl: {
            icon: 'cash', about: 'Вартість підтверджених бронювань за тиждень і місяць',
            read(data) {
                const { days, sourceStates } = data.daily || {};
                const most = Math.max(...list(days).map(day => day.total));
                const rows = [{ icon: 'calendar', title: 'Цей місяць', note: money(data.month?.bookingValue ?? data.month?.revenue) || '—', tone: 'sum' }];
                if (sourceStates && !days) rows.push({ icon: 'info', title: 'По днях', note: absent(sourceStates.days) });
                return {
                    value: money(data.week?.bookingValue ?? data.week?.revenue), caption: 'цей тиждень, за цінами бронювань', brief: 'цей тиждень', href: '/finance', total: rows.length, rows,
                    chart: !list(days).length ? null : {
                        kind: 'bars', unit: '7 днів, тис. ₴',
                        bars: days.map(({ date, total }, place) => {
                            const today = place === days.length - 1;
                            return { label: weekday(date), part: most > 0 ? total / most : 0, mark: today || (total && total === most) ? thousands(total) : '', text: `${weekday(date)}, ${kyivDay(date)}: ${money(total)}`, today };
                        })
                    }
                };
            }
        },
        reports_today: {
            icon: 'doc', about: 'Фінзвіти команди за сьогодні',
            read(data) {
                const total = data.newCount ?? null;
                return {
                    value: total, caption: word(count(total), 'новий звіт', 'нові звіти', 'нових звітів'), href: '/reports', total: 2,
                    rows: [{ icon: 'cash', title: 'Доходи', note: money(data.income) || '—' }, { icon: 'doc', title: 'Витрати', note: money(data.expense) || '—' }]
                };
            }
        },
        attendance_today: {
            icon: 'check', about: 'Позначки приходу з HR, не онлайн у CRM',
            read(data) {
                const { arrived = 0, due = 0, absent = 0, expected = 0 } = data.counts || {};
                const people = list(data.people);
                if (!people.length) return nothing('На сьогодні змін немає, позначок приходу теж', data.href);
                const look = { absent: ['alert', 'warning'], expected: ['clock', ''], excused: ['vacation', ''] };
                return {
                    value: due ? `${arrived} із ${due}` : String(expected), tone: absent ? 'warning' : '', href: data.href, total: people.length,
                    caption: absent ? `${absent} без позначки` : due ? 'усі позначили прихід' : word(expected, 'зміна попереду', 'зміни попереду', 'змін попереду'),
                    rows: people.map(person => ({
                        icon: (look[person.state] || ['check'])[0], tone: (look[person.state] || ['', 'ok'])[1], title: person.name || 'Без імені',
                        note: person.state === 'absent' ? `зміна з ${person.start || '—'}` : DW.people.attendanceText(person), done: person.state === 'left'
                    }))
                };
            }
        },
        staff_today: {
            icon: 'users', about: 'План із графіка змін', alsoReads: ['attendance_today'],
            read(data, { attendance_today: marks } = {}) {
                const groups = list(data.groups);
                const people = [...groups.flatMap(group => list(group.now)), ...groups.flatMap(group => list(group.later).map(person => ({ ...person, later: true })))];
                const absent = list(data.absent);
                if (!people.length && !absent.length) return nothing('На сьогодні змін немає', data.href);
                const now = count(data.counts?.now);
                const later = count(data.counts?.later);
                // The mark of arrival comes from another journal; the number of the employee joins them, never the name.
                const mark = new Map(list(marks?.people).map(person => [person.staffId, person]));
                const clock = kyivNowMinutes();
                const spans = people.map(person => {
                    const start = timeToMinutes(person.shift_start);
                    const end = timeToMinutes(person.shift_end);
                    return { person, start, end: end <= start ? 24 * 60 : end };
                }).filter(span => span.start !== null);
                const look = person => {
                    const { state, arrived } = mark.get(person.id) || {};
                    if (state === 'absent') return { look: 'unsure', text: 'без позначки приходу' };
                    if (arrived) return { look: 'next', text: `прихід ${arrived}` };
                    return { look: person.later ? 'over' : 'next', text: person.professionLabel || person.position || (person.later ? 'ще попереду' : 'за графіком') };
                };
                return {
                    value: now, caption: `зараз за графіком${later ? `, ${later} пізніше` : ''}`, brief: 'зараз за графіком', href: data.href, total: people.length + absent.length,
                    rows: [
                        ...people.map(person => ({ icon: person.later ? 'clock' : 'user', done: Boolean(person.later), title: person.name || 'Без імені',
                            note: [person.shift_start, person.shift_end].filter(Boolean).join('–'), href: person.scheduleHref })),
                        ...absent.map(person => ({ icon: person.status === 'sick' ? 'medical' : 'vacation', tone: 'warning', title: person.name || 'Без імені', note: person.status === 'sick' ? 'лікарняний' : 'відпустка' }))
                    ],
                    chart: spans.length ? lanes({ start: Math.floor(Math.min(...spans.map(span => span.start)) / 60) * 60, end: Math.ceil(Math.max(...spans.map(span => span.end)) / 60) * 60 }, clock,
                        spans.map(({ person, start, end }) => ({ name: person.name || 'Без імені', blocks: [{
                            start, end, ...look(person), label: `${person.name}: ${person.shift_start}–${person.shift_end}, ${look(person).text}`
                        }] }))) : null
                };
            }
        },
        team_online: {
            icon: 'globe', about: 'Хто щось робив у CRM за 5 хвилин. Це не прихід на роботу',
            read(data) {
                const people = list(data.users || data.online).filter(person => person.isOnline === true || person.status === 'online');
                const total = count(data.meta?.onlineCount ?? people.length);
                if (!total) return nothing('Зараз у CRM нікого');
                return {
                    value: total, caption: 'у CRM за 5 хвилин, це не прихід', brief: 'зараз у CRM', total,
                    rows: people.map(person => ({ icon: 'user', title: person.name || person.username || 'Користувач', note: '' }))
                };
            }
        },
        hr_overview: {
            icon: 'user', about: 'Відпустки, відсутні, дні народження',
            read(data) {
                const leaves = list(data.pendingLeaves);
                const absent = list(data.absent);
                const birthdays = list(data.birthdays);
                const waiting = count(leaves[0]?.total ?? leaves.length);
                const total = waiting + absent.length + birthdays.length;
                if (!total) return nothing('Заявок, відсутніх і днів народження немає', '/hr');
                const day = value => kyivDay(String(value).slice(0, 10));
                const types = { vacation: 'відпустка', sick: 'лікарняний', day_off: 'вихідний', dayoff: 'вихідний', unpaid: 'за свій рахунок' };
                return {
                    ...(waiting ? { value: waiting, caption: word(waiting, 'заявка чекає погодження', 'заявки чекають погодження', 'заявок чекають погодження'), brief: 'чекають погодження', tone: 'warning' }
                        : { value: absent.length, caption: `${word(absent.length, 'відсутній', 'відсутні', 'відсутніх')} сьогодні` }),
                    href: '/hr', total,
                    rows: [
                        ...leaves.map(leave => ({ icon: 'doc', tone: 'warning', title: `${leave.name || 'Без імені'}, ${types[leave.type] || leave.type || 'заявка'}`,
                            note: [leave.date_from, leave.date_to].filter(Boolean).map(day).join(' – ') })),
                        ...absent.map(person => ({ icon: person.status === 'sick' ? 'medical' : 'vacation', title: person.name || 'Без імені', note: types[person.status] || '' })),
                        ...birthdays.map(person => ({ icon: 'cake', title: person.name || 'Без імені', note: person.birth_date ? `день народження ${day(person.birth_date)}` : 'день народження' }))
                    ]
                };
            }
        },
        my_schedule: {
            icon: 'calendar', about: 'Твої зміни на тиждень',
            read(data) {
                const days = list(data.days);
                const hours = mine => {
                    const parts = list(mine?.segments).length ? mine.segments : mine?.start_time ? [{ start: mine.start_time, end: mine.end_time }] : [];
                    return parts.length ? [parts[0].start, parts[parts.length - 1].end].map(value => String(value || '').slice(0, 5)) : null;
                };
                if (!days.some(day => day.mine)) return nothing('Змін на цей тиждень не заплановано', data.href || '/staff');
                const short = value => value.replace(/:00$/, '').replace(/^0(?=\d)/, '');
                const today = days.find(day => day.isToday);
                const next = days.find(day => !day.isPast && !day.isToday && hours(day.mine));
                const todayHours = hours(today?.mine);
                const name = day => (day.isToday ? 'Сьогодні' : `${day.weekday}, ${kyivDay(day.date)}`);
                return {
                    ...(todayHours ? { value: todayHours.join('–'), caption: 'зміна сьогодні' }
                        : { value: 'Вихідний', caption: next ? `далі ${name(next)}, ${hours(next.mine).join('–')}` : 'змін на цьому тижні більше немає', brief: 'сьогодні' }),
                    href: data.href || '/staff', total: days.length,
                    rows: days.map(day => ({ icon: hours(day.mine) ? 'clock' : 'calendar', title: name(day), note: hours(day.mine)?.join('–') || day.mine?.statusLabel?.toLowerCase() || 'вихідний', done: Boolean(day.isPast), href: day.href })),
                    chart: { kind: 'week', days: days.map(day => ({ label: day.weekday, text: hours(day.mine)?.map(short).join('–') || 'вих.', works: Boolean(hours(day.mine)), today: Boolean(day.isToday) })) }
                };
            }
        },
        afisha_today: {
            icon: 'megaphone', about: 'Події для гостей, рахуються окремо від бронювань',
            read(data) {
                const now = data.date === getKyivDateKey() ? kyivNowMinutes() : null;
                const events = list(data.events);
                const free = list(data.slots).filter(slot => slot.state === 'free' && (now === null || slot.end > now)).length;
                if (!events.length && !free) return nothing('Афіші на сьогодні немає', data.href);
                const over = event => now !== null && event.end <= now;
                return {
                    value: events.length, caption: `${word(events.length, 'подія', 'події', 'подій')} для гостей`, href: data.href, total: events.length + (free ? 1 : 0),
                    rows: [
                        ...(free ? [{ icon: 'clock', tone: 'warning', title: 'Привітання без аніматора', note: String(free), href: data.timelineHref }] : []),
                        ...[...events.filter(event => !over(event)), ...events.filter(over)].map(event => ({
                            icon: over(event) ? 'check' : 'megaphone', done: over(event), title: `${event.time} ${event.title}`, note: !over(event) && now !== null && event.start <= now ? 'йде зараз' : `до ${event.endTime}`, href: data.href
                        }))
                    ]
                };
            }
        },
        weather: {
            icon: 'cloud', about: 'Погода в Києві зараз', iconFor: data => DW.ambient.weatherIconName(data.weatherCode),
            read(data) {
                if (data.temperature === null || data.temperature === undefined) return { value: null, rows: [], total: 0 };
                const sky = { sun: 'ясно', cloud: 'хмарно', fog: 'туман', snow: 'сніг', storm: 'гроза', rain: 'дощ' }[DW.ambient.weatherIconName(data.weatherCode)];
                const degrees = Math.round(Number(data.temperature));
                return { value: `${degrees < 0 ? '−' : ''}${Math.abs(degrees)}°`, caption: `${sky}, вітер ${Math.round(count(data.windSpeed))} км/год`, brief: sky, rows: [], total: 0 };
            }
        },
        currency: {
            icon: 'cash', about: 'Курс НБУ на сьогодні',
            read(data) {
                const rate = value => (count(value) > 0 ? `${count(value).toFixed(2)} ₴` : null);
                return { value: rate(data.usd), caption: data.stale ? 'долар, курс не оновився' : 'долар, курс НБУ', brief: 'долар', tone: data.stale ? 'warning' : '',
                    rows: [{ icon: 'cash', title: 'Євро', note: rate(data.eur) || '—' }], total: 1 };
            }
        }
    };

    function describe(type, payload, others) {
        const model = CARDS[type].read(payload || {}, others);
        return {
            caption: '', brief: '', tone: '', empty: '', chart: null, ...model, icon: CARDS[type].iconFor?.(payload || {}) || CARDS[type].icon,
            value: model.value === null || model.value === undefined ? null : String(model.value), href: openable(model.href),
            rows: model.rows.map(row => ({ tone: '', note: '', done: false, ...row, href: openable(row.href) }))
        };
    }

    // These still say something true when one of their sources has failed; every other card must not show a number then.
    const partlyTrue = (type, data) => (type === 'nearest_event' ? Boolean(data.event) && data.meta?.sourceStates?.bookings === 'ready'
        : type === 'exceptions' ? list(data.exceptions).length > 0
            : type === 'funnel' ? data.meta?.sourceStates?.funnel === 'ready'
                : ['alerts', 'finance_today', 'director_pnl', 'reports_today', 'hr_overview'].includes(type));

    const refusals = new Map();

    /** Loads one card and what it draws besides; a refusal is remembered until the next successful answer. */
    async function load(type, options = {}) {
        const [result] = await Promise.all([type, ...(CARDS[type]?.alsoReads || [])].map(async source => {
            const answer = await DW.data.loadWidget(source, options);
            if (answer.denied) refusals.set(source, answer.state);
            else if (answer.success || answer.cached) refusals.delete(source);
            return answer;
        }));
        return result;
    }

    /**
     * What a card can say now. Four different answers when there is no number: no right, this business does not keep such
     * data, the source has failed, still loading. `stale` and `partial` go together with the last known content.
     */
    function read(type) {
        if (!CARDS[type]) return { state: 'unavailable' };
        const { icon } = CARDS[type];
        if (!DW.registry.isAvailable(type) || refusals.get(type) === 'denied') return { state: 'denied', icon };
        if (refusals.has(type)) return { state: 'unavailable', icon };
        const data = DW.data.get(type);
        const meta = DW.data.getMeta(type) || {};
        if (!data) return { state: meta.error ? 'error' : 'loading', icon };
        const sources = DW.data.sourceAvailability(data);
        if (sources.wholeNotInBusiness) return { state: 'unavailable', icon };
        if (data.error || (sources.failed.length && !partlyTrue(type, data))) return { state: 'error', icon };
        const others = Object.fromEntries((CARDS[type].alsoReads || []).map(source => [source, DW.registry.isAvailable(source) ? DW.data.get(source) : null]));
        const model = describe(type, data, others);
        if (model.value === null) return { state: 'error', icon };
        return { state: 'ready', icon: model.icon, model, stale: Boolean(meta.error), partial: sources.failed.length > 0, time: meta.fetchedAt ? kyivTime(meta.fetchedAt) : '' };
    }

    DW.compact = Object.freeze({
        about: type => CARDS[type]?.about || '',
        twinOf: type => CARDS[type]?.twin || '',
        describe, forgetRefusals: () => refusals.clear(), kyivTime, load, read,
        types: () => Object.keys(CARDS)
    });
})(typeof window !== 'undefined' ? window : globalThis);
