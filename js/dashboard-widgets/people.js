/**
 * js/dashboard-widgets/people.js — people and time widget renderers: «Мій тиждень» (my_schedule, D-08),
 * «Команда онлайн» (team_online, D-02/D-03), «Хто на зміні» (staff_today, D-09), «HR дайджест» (hr_overview).
 * Department and role labels come from the server (`professionLabel`, `departmentLabel`, `label`).
 */
(function initDashboardPeopleWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, icon } = DW.util;
    const ui = DW.ui;
    const STAFF_GROUP_ROW_LIMIT = 5;
    const SCHEDULE_STATUS_LABELS = Object.freeze({ working: 'На зміні', dayoff: 'Вихідний', day_off: 'Вихідний', vacation: 'Відпустка', sick: 'Лікарняний', remote: 'Віддалено' });

    function segmentText(segment = {}) {
        const time = [segment.start, segment.end].filter(Boolean).join('–');
        const label = segment.professionLabel || segment.professionTitle || '';
        return [time, label].filter(Boolean).join(' · ');
    }

    function shiftText(shift) {
        if (!shift) return '';
        const segments = Array.isArray(shift.segments) ? shift.segments : [];
        if (segments.length) return segments.map(segmentText).filter(Boolean).join(', ');
        const start = String(shift.start_time || '').slice(0, 5);
        const end = String(shift.end_time || '').slice(0, 5);
        return start && end ? `${start}–${end}` : '';
    }

    function dayNumber(date) {
        const match = String(date || '').match(/^\d{4}-(\d{2})-(\d{2})/);
        return match ? `${Number(match[2])}.${match[1]}` : '';
    }

    // D-08: my week Mon–Sun (Kyiv) with my shifts and who of my department works that day.
    function renderSchedule(container, data) {
        const days = Array.isArray(data.days) ? data.days : [];
        if (!days.length) {
            renderLegacyShifts(container, data);
            return;
        }
        const rows = days.map(day => {
            const mine = day.mine || null;
            const status = mine ? (mine.statusLabel || SCHEDULE_STATUS_LABELS[mine.status] || mine.status || '') : '';
            const working = mine && (mine.status === 'working' || shiftText(mine));
            const title = working ? (shiftText(mine) || status || 'Зміна') : (status || 'Немає зміни');
            const colleagues = (Array.isArray(day.department) ? day.department : [])
                .filter(person => person.status === 'working' || person.start);
            const meta = [];
            if (working && status && status !== title) meta.push(status);
            if (colleagues.length) meta.push(`Відділ: ${colleagues.length} на зміні`);
            return ui.row({
                href: day.href || data.href || '/staff',
                fallbackHref: '/staff',
                className: `dw-day${day.isToday ? ' is-today' : ''}${day.isPast ? ' is-past' : ''}`,
                leadingHtml: `<span class="dw-day__date"><span class="dw-day__weekday">${escapeHtml(day.weekday || '')}</span><span class="dw-day__num">${escapeHtml(dayNumber(day.date))}</span></span>`,
                title,
                muted: !working,
                meta,
                attrs: { 'aria-current': day.isToday ? 'date' : null },
                label: `${day.weekday || ''} ${dayNumber(day.date)}: ${title}${colleagues.length ? `, відділ: ${colleagues.length} на зміні` : ''}`
            });
        });
        const department = data.department?.label ? `<div class="dw-summary"><span>Мій відділ: <strong>${escapeHtml(data.department.label)}</strong></span></div>` : '';
        container.innerHTML = department + ui.list(rows, { label: 'Мій тиждень' }) + ui.footer({ href: data.href || '/staff', label: 'Графік →' });
    }

    // Older servers send only `shifts` (my next rows).
    function renderLegacyShifts(container, data) {
        const shifts = Array.isArray(data.shifts) ? data.shifts : [];
        if (!shifts.length) {
            container.innerHTML = ui.empty('Змін на цей тиждень не заплановано.', { icon: 'calendar' });
            return;
        }
        const rows = shifts.map(shift => {
            const date = new Date(shift.date).toLocaleDateString('uk-UA', { weekday: 'short', day: 'numeric', month: 'short' });
            const status = SCHEDULE_STATUS_LABELS[shift.status] || shift.status || '';
            return ui.row({ icon: 'calendar', title: date, meta: [status, shiftText(shift)], muted: shift.status !== 'working' });
        });
        container.innerHTML = ui.list(rows, { label: 'Мій графік' }) + ui.footer({ href: '/staff', label: 'Графік →' });
    }

    function formatTeamLastSeen(value, isOnline) {
        if (isOnline) return 'онлайн зараз';
        if (!value) return 'активність невідома';
        const seen = new Date(value);
        if (Number.isNaN(seen.getTime())) return 'активність невідома';
        const now = new Date();
        const diffMs = now.getTime() - seen.getTime();
        if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
            const minutes = Math.max(1, Math.floor(diffMs / 60000));
            return `був ${minutes} хв тому`;
        }
        // Kyiv days and hours, whatever the clock zone of this computer is.
        const timeZone = 'Europe/Kyiv';
        const kyivDay = date => date.toLocaleDateString('en-CA', { timeZone });
        const time = seen.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone });
        const yesterday = new Date(`${kyivDay(now)}T12:00:00Z`);
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        if (kyivDay(seen) === kyivDay(now)) return `сьогодні о ${time}`;
        if (kyivDay(seen) === yesterday.toISOString().slice(0, 10)) return `вчора о ${time}`;
        return `${seen.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', timeZone })} о ${time}`;
    }

    function renderTeamOnline(container, data, options = {}) {
        const actions = options.actions || 'DashboardPage';
        const users = Array.isArray(data.users) ? data.users : (Array.isArray(data.online) ? data.online : []);
        const historyEnabled = DW.data.isTeamOnlineHistoryEnabled();
        const meta = data.meta || {};
        // D-02: online = a real action in the CRM during the last 5 minutes (no live connection).
        const sourceHint = meta.onlineSource === 'presence_interactions' ? 'Онлайн — була дія в CRM за останні 5 хвилин.' : '';
        const summary = `
            <div class="dw-summary">
                <span${sourceHint ? ` title="${escapeHtml(sourceHint)}"` : ''}>Онлайн: <strong>${Number(meta.onlineCount || 0)}</strong>${historyEnabled ? ` · історія: ${Number(meta.returned || 0)}` : ''}</span>
                <label class="dw-toggle" title="Показати останню активність людей, які не онлайн зараз">
                    <input type="checkbox" ${historyEnabled ? 'checked' : ''} onchange="${actions}.setTeamOnlineHistory(this.checked)">
                    <span>історія</span>
                </label>
            </div>
        `;
        if (users.length === 0) {
            container.innerHTML = summary + ui.empty('Увімкни «історію», щоб побачити останню активність.', { icon: 'users', title: 'Зараз нікого онлайн.' });
            return;
        }

        const rows = users.map(m => {
            const name = m.name || m.username || 'Користувач';
            const isOnline = m.isOnline === true || m.is_online === true || m.status === 'online';
            const lastSeen = m.lastSeenAt || m.lastSeen || m.last_seen || null;
            const statusText = formatTeamLastSeen(lastSeen, isOnline);
            const profileArg = Number(m.id || m.user_id || m.userId || 0);
            const content = {
                avatar: ui.initials(name),
                titleHtml: `<span class="dw-row__title">${escapeHtml(name)}</span>`,
                metaHtml: `<span class="dw-row__meta">${escapeHtml(statusText)}</span>`,
                besideHtml: global.ChatWrite?.slotHtml({ userId: profileArg, name }),
                asideHtml: `<span class="dw-dot${isOnline ? ' is-online' : ''}" role="img" aria-label="${isOnline ? 'онлайн зараз' : 'офлайн'}"></span>`
            };
            return profileArg > 0 && typeof global.openStaffProfile === 'function'
                ? ui.row({ ...content, onclick: `openStaffProfile(${profileArg})`, label: `Профіль: ${name}, ${statusText}` })
                : ui.row(content);
        });
        container.innerHTML = summary + ui.list(rows, { label: 'Команда онлайн' });
    }

    function personRow(person, state) {
        const time = [person.shift_start, person.shift_end].filter(Boolean).join('–');
        const later = state === 'later';
        return ui.row({
            href: person.scheduleHref || null,
            fallbackHref: '/staff',
            avatar: ui.initials(person.name),
            title: person.name || 'Без імені',
            besideHtml: global.ChatWrite?.slotHtml({ staffId: person.id || person.staffId, name: person.name }),
            muted: later,
            meta: [person.professionLabel || person.position, later && person.shift_start ? `з ${person.shift_start}` : time],
            asideHtml: person.is_online ? '<span class="dw-dot is-online" role="img" aria-label="онлайн зараз"></span>' : ''
        });
    }

    // D-09: on shift now and later today, grouped by department (staff.department).
    function renderStaffToday(container, data) {
        const groups = Array.isArray(data.groups) ? data.groups : null;
        const absent = Array.isArray(data.absent) ? data.absent : [];
        const counts = data.counts || {};
        const nowCount = Number(counts.now ?? data.onShift?.length ?? 0);
        const laterCount = Number(counts.later ?? data.laterToday?.length ?? 0);
        if (!nowCount && !laterCount && !absent.length) {
            container.innerHTML = ui.empty('Сьогодні в графіку нікого немає.', { icon: 'calendar' }) + ui.footer({ href: data.href || '/staff', label: 'Графік →' });
            return;
        }
        const summary = `<div class="dw-summary">
                <span>За графіком зараз: <strong>${nowCount}</strong></span>
                <span>Пізніше сьогодні: <strong>${laterCount}</strong></span>
                ${absent.length ? `<span>Відсутні: <strong>${absent.length}</strong></span>` : ''}
            </div>`;
        const sourceGroups = groups || legacyStaffGroups(data.onShift || []);
        let hidden = 0;
        const groupHtml = sourceGroups.map(group => {
            const people = [...(group.now || []).map(person => [person, 'now']), ...(group.later || []).map(person => [person, 'later'])];
            const shown = people.slice(0, STAFF_GROUP_ROW_LIMIT);
            hidden += people.length - shown.length;
            const label = group.label || group.department || 'Інше';
            return `<section class="dw-group"><h4 class="dw-group__title"><span>${escapeHtml(label)}</span><span>${(group.now || []).length} зараз</span></h4>${ui.list(shown.map(([person, state]) => personRow(person, state)), { label })}</section>`;
        }).join('');
        const absentHtml = absent.length ? `<section class="dw-group"><h4 class="dw-group__title"><span>Відсутні</span><span>${absent.length}</span></h4>${ui.list(absent.map(person => ui.row({
            icon: person.status === 'sick' ? 'medical' : 'vacation',
            tone: 'warning',
            title: person.name || 'Без імені',
            meta: [ABSENCE_LABELS[person.status] || person.status]
        })), { label: 'Відсутні' })}</section>` : '';
        container.innerHTML = summary + groupHtml + absentHtml + ui.footer({ moreCount: hidden, href: data.href || '/staff', label: 'Графік →' });
    }

    const ABSENCE_LABELS = Object.freeze({ sick: 'Лікарняний', vacation: 'Відпустка', day_off: 'Вихідний', dayoff: 'Вихідний' });

    // Older servers send a flat `onShift` list.
    function legacyStaffGroups(onShift) {
        const groups = new Map();
        onShift.forEach(person => {
            const key = person.department || '';
            if (!groups.has(key)) groups.set(key, { department: key, label: person.departmentLabel || key || 'Інше', now: [], later: [] });
            groups.get(key).now.push(person);
        });
        return [...groups.values()];
    }

    // «Прихід на роботу»: who has marked the arrival. The source is the HR journal, GET /api/hr/today, read as is.
    // Being online in the CRM and being in the plan of shifts are other questions with their own cards; nothing is
    // matched by a name. The states come from the server (js/hr-attendance-rule.js).
    const ARRIVED_STATES = Object.freeze(['on_shift', 'unclosed', 'left', 'after_shift']);
    const ATTENDANCE_ORDER = Object.freeze(['absent', 'on_shift', 'after_shift', 'unclosed', 'left', 'expected', 'excused']);
    const ATTENDANCE_ROW_LIMIT = 8;

    function kyivTime(value) {
        const instant = value ? new Date(value) : null;
        return instant && !Number.isNaN(instant.getTime())
            ? instant.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' }) : '';
    }

    /** The answer also holds personal details for the HR page: only what the card shows is kept. */
    function buildAttendancePayload(json = {}) {
        const people = (Array.isArray(json.data) ? json.data : []).filter(item => ATTENDANCE_ORDER.includes(item?.attendance_state)).map(item => ({
            staffId: Number(item.staff_id),
            name: String(item.staff_name || ''),
            group: String(item.display_group_label || ''),
            state: item.attendance_state,
            start: String(item.shift?.planned_start || item.record?.planned_start || '').slice(0, 5),
            end: String(item.shift?.planned_end || item.record?.planned_end || '').slice(0, 5),
            arrived: kyivTime(item.record?.clock_in),
            left: kyivTime(item.record?.clock_out),
            lateMinutes: Number(item.record?.late_minutes) || 0
        })).sort((a, b) => ATTENDANCE_ORDER.indexOf(a.state) - ATTENDANCE_ORDER.indexOf(b.state)
            || a.start.localeCompare(b.start) || a.name.localeCompare(b.name, 'uk'));
        const count = states => people.filter(person => states.includes(person.state)).length;
        const arrived = count(ARRIVED_STATES);
        const absent = count(['absent']);
        return {
            date: json.date || null,
            href: '/hr#today',
            people,
            // `due`: those who should be here by now. A shift that has not begun is not a missing mark.
            counts: { arrived, absent, due: arrived + absent, expected: count(['expected']), excused: count(['excused']) },
            meta: {
                source: '/api/hr/today', timeZone: 'Europe/Kyiv',
                // Without the plan nobody can tell who is missing, so the card says that it failed.
                sourceStates: { marks: 'ready', plan: json.scheduleAvailable === false ? 'error' : 'ready' }
            }
        };
    }

    function attendanceText(person) {
        if (person.state === 'absent') return `без позначки, зміна з ${person.start || 'невідомого часу'}`;
        if (person.state === 'expected') return `зміна з ${person.start || 'невідомого часу'}`;
        if (person.state === 'excused') return 'відсутність погоджено';
        const late = person.lateMinutes > 0 ? `, запізнення ${person.lateMinutes} хв` : '';
        return person.left ? `${person.arrived}–${person.left}${late}` : `прихід ${person.arrived}${late}`;
    }

    function renderAttendance(container, data) {
        const { arrived = 0, absent = 0, due = 0, expected = 0 } = data.counts || {};
        const people = Array.isArray(data.people) ? data.people : [];
        const footer = moreCount => ui.footer({ moreCount, href: data.href || '/hr#today', label: 'HR: сьогодні →' });
        if (!people.length) {
            container.innerHTML = ui.empty('На сьогодні змін немає, позначок приходу теж.', { icon: 'calendar' }) + footer(0);
            return;
        }
        const rows = people.slice(0, ATTENDANCE_ROW_LIMIT).map(person => ui.row({
            avatar: ui.initials(person.name),
            title: person.name || 'Без імені',
            muted: ['expected', 'excused', 'left'].includes(person.state),
            tone: person.state === 'absent' ? 'warning' : undefined,
            meta: [person.group, attendanceText(person)]
        }));
        container.innerHTML = `<div class="dw-summary">
                <span>Позначили прихід: <strong>${arrived} із ${due}</strong></span>
                ${absent ? `<span>Без позначки: <strong>${absent}</strong></span>` : ''}
                ${expected ? `<span>Зміна попереду: <strong>${expected}</strong></span>` : ''}
            </div>${ui.list(rows, { label: 'Прихід на роботу' })}${footer(people.length - rows.length)}`;
    }

    const LEAVE_TYPE_LABELS = Object.freeze({ vacation: 'відпустка', sick: 'лікарняний', day_off: 'вихідний', dayoff: 'вихідний', unpaid: 'за свій рахунок' });

    function shortDate(value) {
        const match = String(value || '').match(/^\d{4}-(\d{2})-(\d{2})/);
        return match ? `${match[2]}.${match[1]}` : '';
    }

    // A section whose source is not kept in this business (state not_in_business, e.g. staff_not_migrated)
    // gets a calm note instead of an error or a silent gap (D-04).
    function hrSectionNotInBusiness(data, source) {
        const meta = data?.meta || {};
        return meta.sourceStates?.[source] === 'not_in_business'
            || (meta.warnings || []).some(warning => warning?.source === source && /_not_migrated$/.test(String(warning?.code || '')));
    }

    function hrUnavailableSection(title) {
        return `<section class="dw-group dw-group--unavailable" data-hr-section-state="not_in_business"><h4 class="dw-group__title"><span>${escapeHtml(title)}</span></h4><p class="dw-group__note">Недоступно в цьому бізнесі</p></section>`;
    }

    function renderHrOverview(container, data) {
        const sections = [];
        const absent = Array.isArray(data.absent) ? data.absent : [];
        const leaves = Array.isArray(data.pendingLeaves) ? data.pendingLeaves : [];
        const birthdays = Array.isArray(data.birthdays) ? data.birthdays : [];
        if (absent.length) {
            sections.push(`<section class="dw-group"><h4 class="dw-group__title"><span>Відсутні сьогодні</span><span>${absent.length}</span></h4>${ui.list(absent.map(person => ui.row({
                icon: person.status === 'sick' ? 'medical' : 'vacation', tone: 'warning',
                title: person.name || 'Без імені', meta: [ABSENCE_LABELS[person.status] || person.status]
            })), { label: 'Відсутні сьогодні' })}</section>`);
        }
        if (hrSectionNotInBusiness(data, 'pendingLeaves')) {
            sections.push(hrUnavailableSection('Заявки на затвердження'));
        } else if (leaves.length) {
            sections.push(`<section class="dw-group"><h4 class="dw-group__title"><span>Заявки на затвердження</span><span>${leaves.length}</span></h4>${ui.list(leaves.map(leave => ui.row({
                icon: 'doc', tone: 'info',
                title: leave.name || 'Без імені',
                meta: [LEAVE_TYPE_LABELS[leave.type] || leave.type, [shortDate(leave.date_from), shortDate(leave.date_to)].filter(Boolean).join(' → ')]
            })), { label: 'Заявки на затвердження' })}</section>`);
        }
        if (hrSectionNotInBusiness(data, 'birthdays')) {
            sections.push(hrUnavailableSection('Дні народження цього тижня'));
        } else if (birthdays.length) {
            sections.push(`<section class="dw-group"><h4 class="dw-group__title"><span>Дні народження цього тижня</span><span>${birthdays.length}</span></h4>${ui.list(birthdays.map(person => ui.row({
                icon: 'cake', tone: 'ok',
                title: person.name || 'Без імені',
                aside: person.birth_date ? new Date(person.birth_date).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short' }) : ''
            })), { label: 'Дні народження' })}</section>`);
        }
        container.innerHTML = (sections.join('') || ui.empty('Немає доступних заявок та кадрових подій.'))
            + ui.footer({ href: '/hr', label: 'HR →' });
    }

    DW.registry.register('my_schedule', renderSchedule, { family: 'people', title: 'Мій тиждень' });
    DW.registry.register('team_online', renderTeamOnline, { family: 'people', title: 'Команда онлайн' });
    DW.registry.register('staff_today', renderStaffToday, { family: 'people', title: 'Хто на зміні' });
    DW.registry.register('attendance_today', renderAttendance, {
        family: 'people', title: 'Прихід на роботу',
        source: { path: () => '/api/hr/today', parse: buildAttendancePayload, business: 'event_genix' }
    });
    DW.registry.register('hr_overview', renderHrOverview, { family: 'people', title: 'HR дайджест' });

    DW.people = Object.freeze({
        formatTeamLastSeen,
        renderSchedule,
        renderTeamOnline,
        renderStaffToday,
        buildAttendancePayload,
        attendanceText,
        renderAttendance,
        renderHrOverview
    });
})(typeof window !== 'undefined' ? window : globalThis);
