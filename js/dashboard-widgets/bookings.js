/**
 * js/dashboard-widgets/bookings.js — booking widget renderers: «Найближча подія» (nearest_event) and
 * «Бронювання сьогодні» (bookings_today). They never render booking details: links go to the timeline
 * (`/?date=…`) or the event's canonical href (docs/TIMELINE_PROTECTED_SURFACE.md). Every booking row is a
 * link (D-13); hrefs pass the relative-URL guard (D-27).
 */
(function initDashboardBookingWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, icon, safeHref } = DW.util;
    const ui = DW.ui;
    const BOOKING_ROW_LIMIT = 6;
    const AFISHA_ROW_LIMIT = 3;

    function normalizeEventTime(value) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        const match = raw.match(/(\d{1,2}):(\d{2})/);
        if (!match) return raw.slice(0, 16);
        return `${match[1].padStart(2, '0')}:${match[2]}`;
    }

    function eventHref(event = {}) {
        const date = String(event.date || '').trim();
        const fallback = date ? `/?date=${encodeURIComponent(date)}` : '/';
        return safeHref(String(event.canonicalHref || '').trim(), fallback);
    }

    function nearestEventDayText(nearest = {}, event = {}) {
        const scope = event.dateScope || nearest?.meta?.dateScope || '';
        if (scope === 'tomorrow') return 'завтра';
        if (scope === 'today' || !scope || !event.date) return 'сьогодні';
        try {
            return new Date(`${event.date}T12:00:00`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
        } catch {
            return event.date;
        }
    }

    function bookingIsBanquet(booking = {}) {
        const category = String(booking.category || '').toLowerCase();
        return category === 'banquet'
            || Boolean(booking.banquetGuests || booking.banquet_guests)
            || Boolean(booking.banquetAdults || booking.banquet_adults)
            || Boolean(booking.banquetTables || booking.banquet_tables)
            || Boolean(booking.banquetMenu || booking.banquet_menu);
    }

    function bookingTimeText(booking = {}) {
        const time = booking.start_time ? String(booking.start_time).substring(0, 5) : '';
        return bookingIsBanquet(booking) && time ? `Прихід гостей: ${time}` : time;
    }

    function nearestEventStatusClass(status) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'confirmed') return 'confirmed';
        if (value === 'preliminary') return 'preliminary';
        if (value === 'completed') return 'completed';
        return 'unknown';
    }

    function nearestEventStatusLabel(status, fallback) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'confirmed') return 'Підтверджено';
        if (value === 'preliminary') return 'Попередньо';
        if (value === 'completed') return 'Завершено';
        return fallback || (status ? String(status) : 'Статус не вказаний');
    }

    function nearestEventTaskStatusLabel(status) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'todo') return 'До виконання';
        if (value === 'in_progress') return 'В роботі';
        if (value === 'done' || value === 'completed' || value === 'complete') return 'Виконано';
        if (value === 'waiting') return 'Очікує';
        return status ? String(status) : 'Статус не вказаний';
    }

    function renderNearestEvent(container, data) {
        const { taskDueLabel, taskSubstitution } = DW.tasks;
        const event = data?.event || null;
        if (!event) {
            const days = Number(data?.meta?.lookaheadDays || 0);
            const period = days > 1 ? `У найближчі ${days + 1} дні` : 'Сьогодні й завтра';
            container.innerHTML = `
                <div class="nearest-event-empty">
                    <div class="nearest-event-empty-icon" aria-hidden="true">${icon('leaf', { size: 24 })}</div>
                    <div>
                        <strong>${escapeHtml(period)} немає майбутніх подій у видимому розкладі.</strong>
                        <span>Якщо подія має бути тут, перевірте дату, час або доступ до бронювання.</span>
                    </div>
                </div>
                ${renderNearestAfisha(data)}
            `;
            return;
        }

        const confirmation = data?.confirmation || {};
        const preparation = data?.preparation || {};
        const tasks = Array.isArray(preparation.tasks) ? preparation.tasks : [];
        const time = event.time || event.startTime || '—';
        const title = event.program || event.programName || event.programCode || 'Програма не вказана';
        const client = event.clientName ? `<span>${escapeHtml(event.clientName)}</span>` : '';
        const room = event.room || 'Кімната не вказана';
        const responsible = event.responsibleLabel || 'Відповідальний не вказаний';
        const statusLabel = nearestEventStatusLabel(confirmation.status || event.status, confirmation.label);
        const statusClass = nearestEventStatusClass(confirmation.status || event.status);
        const dayText = nearestEventDayText(data, event);
        const dateText = event.date && event.dateScope === 'tomorrow' ? ` · ${escapeHtml(event.date)}` : '';
        const visiblePrepTasks = tasks.slice(0, 2);
        const hiddenPrepTasks = Math.max(0, tasks.length - visiblePrepTasks.length);
        const taskRows = visiblePrepTasks.map(task => {
            const status = nearestEventTaskStatusLabel(task.status);
            const deadline = taskDueLabel(task);
            const owner = task.ownerLabel ? ` · ${escapeHtml(task.ownerLabel)}` : '';
            return `
                <div class="nearest-event-task">
                    <div class="nearest-event-task-main">
                        <strong>${escapeHtml(task.title || 'Підготовча задача')}</strong>
                        <span>${escapeHtml(status)}${deadline ? ` · ${escapeHtml(deadline)}` : ''}${owner}</span>
                        ${taskSubstitution(task)}
                    </div>
                </div>
            `;
        }).join('');
        const overflowRow = hiddenPrepTasks
            ? `<a class="nearest-event-task-more" href="${escapeHtml(eventHref(event))}">Ще ${hiddenPrepTasks} у деталях події →</a>`
            : '';
        const preparationUnavailable = data?.meta?.sourceStates?.preparation === 'error' || (data.preparation === null && data?.meta?.partial);
        const taskSummary = preparationUnavailable
            ? 'Не вдалося завантажити підготовчі задачі.'
            : Number(preparation.totalCount || tasks.length) > 0
            ? `${preparation.openCount || 0} відкрито · ${preparation.doneCount || 0} виконано${preparation.overdueCount ? ` · ${preparation.overdueCount} протерм.` : ''}`
            : 'Підготовчі задачі не знайдені у надійному зв’язку з бронюванням.';
        const honestEmptyNote = preparationUnavailable
            ? '<p class="nearest-event-honest-note">Стан підготовки невідомий. Повторіть оновлення.</p>'
            : Number(preparation.totalCount || tasks.length) > 0
            ? ''
            : '<p class="nearest-event-honest-note">Це не означає, що все готово — у CRM просто немає прив’язаних задач підготовки.</p>';
        const footerHref = eventHref(event);
        // D-07: an event that already started is shown as running, not hidden.
        const runningBadge = event.running ? ui.badge('Йде зараз', 'ok') : '';

        container.innerHTML = `
            <div class="nearest-event-widget">
                <div class="nearest-event-hero">
                    <div class="nearest-event-time">${escapeHtml(time)}</div>
                    <div class="nearest-event-title-block">
                        <div class="nearest-event-kicker">${event.running ? 'Подія йде' : 'Найближча подія'} ${escapeHtml(dayText)}${dateText} ${runningBadge}</div>
                        <h3>${escapeHtml(title)}</h3>
                        <div class="nearest-event-client">${client}</div>
                    </div>
                    <a class="nearest-event-open" href="${escapeHtml(footerHref)}" aria-label="Відкрити огляд події">Відкрити</a>
                </div>
                <div class="nearest-event-facts">
                    <div><span>Кімната</span><strong>${escapeHtml(room)}</strong></div>
                    <div><span>Відповідальний</span><strong>${escapeHtml(responsible)}</strong></div>
                </div>
                <div class="nearest-event-readiness">
                    <section>
                        <div class="nearest-event-section-title">Підтвердження бронювання</div>
                        <span class="nearest-event-status ${escapeHtml(statusClass)}">${escapeHtml(statusLabel)}</span>
                    </section>
                    <section>
                        <div class="nearest-event-section-title">Підготовка</div>
                        <strong>${escapeHtml(taskSummary)}</strong>
                        ${honestEmptyNote}
                        ${taskRows || overflowRow ? `<div class="nearest-event-task-list">${taskRows}${overflowRow}</div>` : ''}
                    </section>
                </div>
                ${renderNearestAfisha(data)}
            </div>
        `;
    }

    // D-07/D-39: today's park afisha next to the nearest booking (read-only, links to the afisha).
    function renderNearestAfisha(data = {}) {
        const events = Array.isArray(data?.afisha?.events) ? data.afisha.events : [];
        if (!events.length) return '';
        const rows = events.slice(0, AFISHA_ROW_LIMIT).map(item => ui.row({
            href: item.href || '/afisha',
            fallbackHref: '/afisha',
            icon: item.running ? 'play' : 'megaphone',
            tone: item.running ? 'ok' : '',
            title: item.title || 'Подія афіші',
            aside: normalizeEventTime(item.time),
            meta: [item.running ? 'йде зараз' : '']
        }));
        const more = Math.max(0, events.length - rows.length);
        return `<section class="dw-group nearest-event-afisha"><h4 class="dw-group__title"><span>Афіша парку</span></h4>${ui.list(rows, { label: 'Афіша парку' })}${more ? ui.footer({ moreCount: more, href: '/afisha' }) : ''}</section>`;
    }

    function bookingStatus(status) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'confirmed') return ['Підтв.', 'ok'];
        if (value === 'preliminary') return ['Попер.', 'warning'];
        if (value === 'completed') return ['Заверш.', ''];
        return ['Без статусу', 'warning'];
    }

    function bookingDayHref(data = {}) {
        const date = String(data.date || '').trim();
        return safeHref(data.href, date ? `/?date=${encodeURIComponent(date)}` : '/');
    }

    // D-13: each booking opens on the timeline for its date (highlighted), never in a dashboard copy.
    function renderBookings(container, data) {
        const bookings = Array.isArray(data.bookings) ? data.bookings : [];
        const dayHref = bookingDayHref(data);
        if (!bookings.length) {
            container.innerHTML = ui.empty('Немає бронювань на сьогодні.', { icon: 'calendar' }) + ui.footer({ href: dayHref, label: 'Таймлайн →' });
            return;
        }
        const rows = bookings.slice(0, BOOKING_ROW_LIMIT).map(b => {
            const [statusLabel, statusTone] = bookingStatus(b.status);
            const people = Number(b.children_count || 0);
            const meta = [b.program || '', b.room || '', people ? `${people} діт.` : ''].filter(Boolean).map(item => `<span>${escapeHtml(item)}</span>`).join('');
            const name = b.client_name || 'Бронювання';
            return ui.row({
                href: b.href || dayHref,
                fallbackHref: dayHref,
                leadingHtml: `<span class="dw-row__aside">${escapeHtml(bookingTimeText(b) || '—')}</span>`,
                titleHtml: `<span class="dw-row__title">${escapeHtml(name)}</span>`,
                metaHtml: `<span class="dw-row__meta">${meta}</span>`,
                asideHtml: ui.badge(statusLabel, statusTone),
                label: `${bookingTimeText(b)} ${name}, ${statusLabel}. Відкрити на таймлайні`
            });
        });
        const total = Number(data.count ?? bookings.length);
        container.innerHTML = ui.list(rows, { label: 'Бронювання сьогодні' })
            + ui.footer({ moreCount: Math.max(0, total - rows.length), href: dayHref, label: 'Таймлайн →' });
    }

    DW.registry.register('nearest_event', renderNearestEvent, { family: 'bookings', title: 'Найближча подія' });
    DW.registry.register('bookings_today', renderBookings, { family: 'bookings', title: 'Бронювання сьогодні' });

    DW.bookings = Object.freeze({
        normalizeEventTime,
        eventHref,
        nearestEventDayText,
        nearestEventStatusLabel,
        nearestEventStatusClass,
        bookingIsBanquet,
        bookingTimeText,
        bookingStatus,
        renderNearestEvent,
        renderNearestAfisha,
        renderBookings
    });
})(typeof window !== 'undefined' ? window : globalThis);
