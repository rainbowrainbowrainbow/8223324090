/**
 * js/dashboard-widgets/bookings.js — booking widget renderers: «Найближча подія» (nearest_event) and
 * «Бронювання сьогодні» (bookings_today). They never render booking details: links go to the timeline
 * (`/?date=…`) or the event's canonical href (docs/TIMELINE_PROTECTED_SURFACE.md).
 */
(function initDashboardBookingWidgets(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml } = DW.util;

    function normalizeEventTime(value) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        const match = raw.match(/(\d{1,2}):(\d{2})/);
        if (!match) return raw.slice(0, 16);
        return `${match[1].padStart(2, '0')}:${match[2]}`;
    }

    function eventHref(event = {}) {
        const href = String(event.canonicalHref || '').trim();
        if (href) return href;
        const date = String(event.date || '').trim();
        return date ? `/?date=${encodeURIComponent(date)}` : '/';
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
            container.innerHTML = `
                <div class="nearest-event-empty">
                    <div class="nearest-event-empty-icon" aria-hidden="true">🌿</div>
                    <div>
                        <strong>Сьогодні й завтра немає майбутніх подій у видимому розкладі.</strong>
                        <span>Якщо подія має бути тут, перевірте дату, час або доступ до бронювання.</span>
                    </div>
                </div>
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
            ? `<a class="nearest-event-task-more" href="${escapeHtml(event.canonicalHref || `/?date=${encodeURIComponent(event.date || '')}`)}">Ще ${hiddenPrepTasks} у деталях події →</a>`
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
        const footerHref = event.canonicalHref || `/?date=${encodeURIComponent(event.date || '')}`;

        container.innerHTML = `
            <div class="nearest-event-widget">
                <div class="nearest-event-hero">
                    <div class="nearest-event-time">${escapeHtml(time)}</div>
                    <div class="nearest-event-title-block">
                        <div class="nearest-event-kicker">Найближча подія ${escapeHtml(dayText)}${dateText}</div>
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
            </div>
        `;
    }

    function renderBookings(container, data) {
        if (!data.bookings || data.bookings.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає бронювань на сьогодні</div>';
            return;
        }

        const items = data.bookings.slice(0, 6).map(b => {
            const time = bookingTimeText(b);
            const statusCls = b.status || 'preliminary';
            const statusLabel = b.status === 'confirmed' ? 'Підтв.' : 'Попер.';
            return `<div class="widget-booking-item">
                <div class="widget-booking-time">${escapeHtml(time)}</div>
                <div class="widget-booking-info">
                    <div class="widget-booking-name">${escapeHtml(b.client_name || '')}</div>
                    <div class="widget-booking-program">${escapeHtml(b.program || '')} · ${b.children_count || 0} діт.</div>
                </div>
                <span class="widget-booking-status ${statusCls}">${statusLabel}</span>
            </div>`;
        }).join('');

        container.innerHTML = items;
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
        renderNearestEvent,
        renderBookings
    });
})(typeof window !== 'undefined' ? window : globalThis);
