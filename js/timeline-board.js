/**
 * Park timeline, «Свята» and «Кімнати»: page heading, toolbar,
 * day scale and legend.
 *
 * Presentation only. The canonical controls keep their ids, places and handlers;
 * the buttons built here click them and mirror their state. The phone only
 * shares the day summary. The week grid and education keep their own layouts.
 */
(() => {
    'use strict';

    const DESKTOP = '(min-width: 1025px)';
    const NAME_COLUMN_WIDTH = 146;
    const REFIT_DELAY_MS = 150;
    const ANIMATOR_ROW_MIN = 74;
    const ANIMATOR_ROW_MAX = 92;
    const ROWS_BOTTOM_GAP = 24;
    const HOUR_LABEL_CLEARANCE = 42;
    const LEGEND_CATEGORIES = ['quest', 'animation', 'show', 'photo', 'masterclass', 'pinata', 'custom'];
    let summary = { status: 'loading', bookings: null };
    let head = null;
    let tools = null;
    let syncQueued = false;
    let namesRequestedFor = null;

    const body = () => document.body;
    const byId = id => document.getElementById(id);
    const viewer = () => typeof isViewer === 'function' && isViewer();

    function plural(count, one, few, many) {
        const lastTwo = count % 100;
        const last = count % 10;
        if (lastTwo >= 11 && lastTwo <= 14) return many;
        if (last === 1) return one;
        return last >= 2 && last <= 4 ? few : many;
    }

    function isBoard() {
        const classes = body().classList;
        return isParkTimeline() && !classes.contains('timeline-phone-layout') && window.matchMedia(DESKTOP).matches;
    }

    function isParkTimeline() {
        const classes = body().classList;
        return classes.contains('timeline-dashboard-page')
            && classes.contains('timeline-mode-park')
            && (classes.contains('timeline-view-animators') || classes.contains('timeline-view-rooms'));
    }

    function isDay() {
        return isBoard() && daySelected();
    }

    function daySelected() {
        return Boolean(document.querySelector('#periodSelector .period-btn[data-period="1"]')?.classList.contains('active'));
    }

    function showsDaySummary() {
        return isParkTimeline() && daySelected() && build() && Boolean(isBoard() || tools.actions);
    }

    const isRooms = () => body().classList.contains('timeline-view-rooms');
    const scaleKey = () => (typeof timelineStorageKey === 'function' ? timelineStorageKey('board_scale') : 'pzp_board_scale');
    const savedScale = () => (localStorage.getItem(scaleKey()) === 'large' ? 'large' : 'fit');

    // A redraw replaces every card, and a dialog returns the focus to the card that opened it.
    // The card itself holds the focus while its details are still loading.
    function cardsHoldFocus() {
        if (document.querySelector('.modal:not(.hidden)')) return true;
        const panel = byId('bookingPanel');
        const panelOpen = Boolean(panel) && !panel.classList.contains('hidden');
        return !panelOpen && Boolean(document.activeElement?.closest('#timelineLines [role="button"]'));
    }

    // Redraws the day only when the width of an hour really changed.
    function refit() {
        if (!isDay() || typeof applyTimelineResponsiveDensity !== 'function') return;
        const changed = applyTimelineResponsiveDensity();
        if (changed && byId('timelineLines')?.childElementCount && typeof renderTimeline === 'function') {
            Promise.resolve(renderTimeline()).catch(error => console.warn('[TimelineBoard] Redraw failed:', error.message));
        }
    }

    function setScale(scale) {
        if (scale === savedScale()) return;
        localStorage.setItem(scaleKey(), scale);
        if (typeof markTimelineNavigationScrollReset === 'function') markTimelineNavigationScrollReset('zoom-change');
        refit();
        queueSync();
    }

    function button(className, label, attrs = {}) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = className;
        el.textContent = label;
        Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
        return el;
    }

    // A segmented control: an item presses its canonical button (a selector) or runs its own action.
    function segmented(label, className, sources) {
        const group = document.createElement('div');
        group.className = `tboard-segmented ${className}`;
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label);
        sources.forEach(([text, source, action]) => {
            const item = button('tboard-segment', text, { 'aria-pressed': 'false' });
            item.dataset.source = source;
            item.addEventListener('click', action || (() => document.querySelector(source)?.click()));
            group.appendChild(item);
        });
        return group;
    }

    function build() {
        const panel = document.querySelector('.schedule-command-center');
        if (!panel || head) return Boolean(head);

        head = document.createElement('div');
        head.className = 'tboard-head';
        head.innerHTML = '<h2 class="tboard-title">Таймлайн свят</h2><p class="tboard-counts" role="status"></p>';

        const print = button('tboard-btn tboard-print', 'Друк', { title: 'Друк / Зберегти як PDF' });
        print.addEventListener('click', () => byId('exportPdfBtn')?.click());

        const create = button('tboard-btn tboard-btn--primary', '+ Нова бронь', { id: 'timelineCreateBookingBtn' });
        create.addEventListener('click', () => {
            if (typeof openTimelineCreateBookingFromToolbar === 'function') void openTimelineCreateBookingFromToolbar();
        });

        const lineBreak = document.createElement('span');
        lineBreak.className = 'tboard-break';
        lineBreak.setAttribute('aria-hidden', 'true');

        const view = segmented('Вигляд таймлайна', 'tboard-view', [
            ['Свята', 'animators', () => void window.TimelineView?.set?.('animators')],
            ['Кімнати', 'rooms', () => void window.TimelineView?.set?.('rooms')]
        ]);
        const period = segmented('Період графіка', 'tboard-period', [
            ['День', '#periodSelector .period-btn[data-period="1"]'],
            ['Тиждень', '#periodSelector .period-btn[data-period="7"]']
        ]);
        const status = segmented('Статус бронювань', 'tboard-status', [
            ['Усі', '#timelineHeaderFilters .status-filter-btn[data-filter="all"]'],
            ['Підтверджені', '#timelineHeaderFilters .status-filter-btn[data-filter="confirmed"]'],
            ['Попередні', '#timelineHeaderFilters .status-filter-btn[data-filter="preliminary"]']
        ]);

        const scale = segmented('Масштаб', 'tboard-scale', [
            ['Весь день', 'fit', () => setScale('fit')],
            ['Крупніше', 'large', () => setScale('large')]
        ]);

        const actions = panel.querySelector('.action-buttons');
        const counts = head.querySelector('.tboard-counts');
        tools = { print, create, lineBreak, view, period, status, scale, actions, counts };
        panel.append(head, print, create, lineBreak, view, period, status, scale);

        const dateText = document.createElement('span');
        dateText.className = 'tboard-date-text';
        dateText.setAttribute('aria-hidden', 'true');
        document.querySelector('.date-button-shell')?.appendChild(dateText);
        tools.dateText = dateText;
        return true;
    }

    function setText(el, text) {
        if (el && el.textContent !== text) el.textContent = text;
    }

    function dayTotals(lines) {
        if (lines?.dataset.dayBookingCount !== undefined) {
            return { total: Number(lines.dataset.dayBookingCount), preliminary: Number(lines.dataset.dayPreliminaryCount) };
        }
        // Older cached responses contain only bookings from this view, never Afisha cards.
        const bookings = summary.bookings.filter(item => !item.linkedTo && item.status !== 'cancelled');
        return { total: bookings.length, preliminary: bookings.filter(item => item.status === 'preliminary').length };
    }

    function syncCounts(active) {
        const { counts, actions } = tools;
        const day = showsDaySummary();
        const host = day && !active ? actions : head;
        if (counts.parentElement !== host) host.appendChild(counts);
        if (!day) return setText(counts, '');
        if (summary.status === 'loading') return setText(counts, 'Завантажую день…');
        if (summary.status === 'error' || !summary.bookings) return setText(counts, '');

        const lines = byId('timelineLines');
        const { total, preliminary } = dayTotals(lines);
        const parts = [`${total} ${plural(total, 'бронювання', 'бронювання', 'бронювань')}`];
        if (preliminary) parts.push(`${preliminary} ${plural(preliminary, 'попереднє', 'попередні', 'попередніх')}`);
        const hint = !total && !viewer() && typeof canAccess === 'function' && canAccess('create_booking')
            && lines?.querySelector('.timeline-line[data-assignment-allowed="true"]:not([data-room-quarantine]) .grid-cell:not([data-availability="unavailable"])');
        const label = parts.join(' · ');
        if (!hint) return setText(counts, label);
        if (counts.querySelector('.tboard-day-hint')) return;
        const advice = document.createElement('strong');
        advice.className = 'tboard-day-hint';
        advice.innerHTML = 'Оберіть <span>вільний </span>час';
        counts.replaceChildren(label + ' · ', advice);
    }

    function syncDate() {
        const range = byId('timelineLines')?.querySelector('.timeline-week-range');
        if (!daySelected() && range) return setText(tools.dateText, range.textContent);
        const [year, month, day] = String(byId('timelineDate')?.value || '').split('-').map(Number);
        if (!year) return setText(tools.dateText, 'Вибрати дату');
        const date = new Date(year, month - 1, day);
        const options = { weekday: 'long', day: 'numeric', month: 'long' };
        if (year !== new Date().getFullYear()) options.year = 'numeric';
        setText(tools.dateText, new Intl.DateTimeFormat('uk-UA', options).format(date));
    }

    function syncPressed(group, isPressed) {
        group.querySelectorAll('.tboard-segment').forEach(item => {
            const pressed = String(Boolean(isPressed(item.dataset.source)));
            if (item.getAttribute('aria-pressed') !== pressed) item.setAttribute('aria-pressed', pressed);
        });
    }

    function syncControls(day) {
        const canonical = selector => document.querySelector(selector)?.classList.contains('active');
        const currentView = isRooms() ? 'rooms' : 'animators';
        const currentScale = savedScale();
        setText(head.querySelector('.tboard-title'), isRooms() ? 'Таймлайн кімнат' : 'Таймлайн свят');
        syncPressed(tools.period, canonical);
        syncPressed(tools.status, canonical);
        syncPressed(tools.view, source => source === currentView);
        syncPressed(tools.scale, source => source === currentScale);
        tools.view.hidden = !isRooms() && typeof canUseRoomTimelineView === 'function' && !canUseRoomTimelineView();
        tools.scale.hidden = !day;
        tools.create.hidden = viewer();
    }

    // The legend content is rebuilt by the business context, so the additions are put
    // back whenever they are missing.
    // The dots and names under the grid belong to js/timeline-context.js. The board only adds
    // a chip and the category name beside them; the original text stays for screen readers.
    function syncLegend(active) {
        const legend = document.querySelector('.legend');
        const look = window.CategoryLook;
        if (!active || !legend || !look) return;
        const names = new Map(look.list().map(category => [category.key, category.name]));
        let decorated = false;
        legend.querySelectorAll('.legend-item:not(.tboard-legend-added)').forEach(item => {
            const dot = item.querySelector('.dot');
            const key = LEGEND_CATEGORIES.find(category => dot?.classList.contains(category));
            const preliminary = dot?.classList.contains('preliminary-dot');
            if (!key && !preliminary) return;
            decorated = true;
            let shown = item.querySelector('.tboard-legend-look');
            if (!shown) {
                item.dataset.boardName = item.textContent.trim();
                shown = document.createElement('span');
                shown.className = 'tboard-legend-look';
                shown.setAttribute('aria-hidden', 'true');
                shown.innerHTML = `${key ? look.chip(key) : '<span class="tboard-legend-state tboard-legend-state--preliminary"></span>'}<span></span>`;
                item.classList.add('tboard-legend-category');
                item.appendChild(shown);
            }
            setText(shown.lastElementChild, key ? (names.get(key) || item.dataset.boardName) : 'Попереднє');
        });
        if (!decorated || legend.querySelector('.tboard-legend-added')) return;
        const added = (className, mark, text) => {
            const item = document.createElement('span');
            item.className = `legend-item tboard-legend-added ${className}`;
            item.innerHTML = `${mark}<span>${text}</span>`;
            return item;
        };
        const preliminary = legend.querySelector('.preliminary-dot')?.closest('.legend-item') || null;
        legend.insertBefore(added('tboard-legend-greeting', look.chip('greeting'), 'Вітання'), preliminary);
        legend.insertBefore(added('tboard-legend-confirmed', '<span class="tboard-legend-state"></span>', 'Підтверджено'), preliminary);
    }

    // The animators of the day should fit the window: a row takes 74–92 px of what is left.
    function syncRowHeight() {
        const lines = byId('timelineLines');
        if (!lines || !isDay() || isRooms()) return false;
        const rows = lines.querySelectorAll('.timeline-line:not(.afisha-timeline-line)').length;
        if (!rows) return false;
        const afisha = lines.querySelector('.afisha-timeline-line')?.offsetHeight || 0;
        const below = (byId('addLineBtn')?.offsetHeight || 0) + (document.querySelector('.legend')?.offsetHeight || 0) + ROWS_BOTTOM_GAP;
        const top = lines.getBoundingClientRect().top + window.scrollY;
        const shortcuts = lines.querySelector(':scope > .timeline-shortcuts')?.offsetHeight || 0;
        const promotionHeight = shortcuts ? document.querySelector('.timeline-promotions')?.offsetHeight || 0 : 0;
        const free = window.innerHeight - top - afisha - below - shortcuts - promotionHeight;
        const height = `${Math.max(ANIMATOR_ROW_MIN, Math.min(ANIMATOR_ROW_MAX, Math.floor(free / rows)))}px`;
        if (lines.style.getPropertyValue('--tb-animator-row') === height) return false;
        lines.style.setProperty('--tb-animator-row', height);
        return true;
    }

    // Cards are measured on the drawn board, so a new row height or a new view measures them again.
    function fitCards() {
        document.querySelectorAll('#timelineLines .line-grid').forEach(grid => window.TimelineAfisha?.layout(grid));
    }

    // The now line is redrawn every minute; its label in the hour header follows it.
    function syncNowLabel() {
        const scale = byId('timeScale');
        if (!scale) return;
        const line = body().classList.contains('timeline-board-day')
            ? document.querySelector('#timelineLines .now-line-global')
            : null;
        let label = scale.querySelector('.tboard-now');
        const hours = [...scale.querySelectorAll('.time-mark.hour')];
        if (!line) {
            label?.remove();
            hours.forEach(hour => hour.classList.remove('tboard-under-now'));
            return;
        }
        if (!label) {
            label = document.createElement('span');
            label.className = 'tboard-now';
            label.setAttribute('aria-hidden', 'true');
            scale.appendChild(label);
        }
        const lineRect = line.getBoundingClientRect();
        const scaleRect = scale.getBoundingClientRect();
        const now = new Date();
        setText(label, `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
        const center = lineRect.left + lineRect.width / 2;
        label.style.left = `${center - scaleRect.left - scale.clientLeft}px`;
        const gridLeft = document.querySelector('#timelineLines .line-grid')?.getBoundingClientRect().left ?? center;
        line.style.setProperty('--tb-past-width', `${Math.max(0, center - gridLeft)}px`);
        // The red label covers the hour it stands on, so that hour gives way.
        const covered = hours.map(hour => Math.abs(hour.getBoundingClientRect().left - center) < HOUR_LABEL_CLEARANCE);
        hours.forEach((hour, index) => hour.classList.toggle('tboard-under-now', covered[index]));
    }

    function sync() {
        syncQueued = false;
        if (!build()) return;
        const active = isBoard();
        const day = isDay();
        body().classList.toggle('timeline-board', active);
        const dayChanged = body().classList.contains('timeline-board-day') !== day;
        body().classList.toggle('timeline-board-day', day);
        syncLegend(isParkTimeline());
        syncNowLabel();
        if (syncRowHeight() || dayChanged) fitCards();
        syncCounts(active);
        if (!active) return;
        const business = window.TimelineBusinessContext?.current?.()?.key || 'event_genix';
        if (namesRequestedFor !== business) {
            namesRequestedFor = business;
            window.CategoryLook?.load().then(changed => { if (changed) syncLegend(isBoard()); });
        }
        syncDate();
        syncControls(day);
    }

    function queueSync() {
        if (syncQueued) return;
        syncQueued = true;
        queueMicrotask(sync);
    }

    window.addEventListener('timeline:summary-changed', event => {
        const detail = event.detail || {};
        summary = { status: detail.status || 'ready', bookings: Array.isArray(detail.bookings) ? detail.bookings : null };
        queueSync();
    });

    // The density function in js/ui.js asks here which scale the day grid has now.
    window.TimelineBoard = Object.freeze({
        showsDaySummary,
        nameColumnWidth: NAME_COLUMN_WIDTH,
        dayScale: () => (isDay() ? savedScale() : '')
    });

    function start() {
        sync();
        // The side menu and the booking panel change the free width without a window resize.
        // The width is checked after the things that can change it: a ResizeObserver on the
        // board made WebKit report "ResizeObserver loop" page errors.
        const scroll = byId('timelineScroll');
        let refitTimer = null;
        let outerWidth = 0;
        const checkWidthSoon = () => {
            if (!scroll) return;
            clearTimeout(refitTimer);
            refitTimer = setTimeout(() => {
                // A redraw shows and hides the board's own scroll bar. Reacting to that would
                // redraw again without end, so only the outer width counts.
                if (scroll.offsetWidth === outerWidth) return;
                if (cardsHoldFocus()) { checkWidthSoon(); return; }
                outerWidth = scroll.offsetWidth;
                refit();
            }, REFIT_DELAY_MS);
        };
        window.addEventListener('resize', checkWidthSoon, { passive: true });
        window.addEventListener('timeline:summary-changed', checkWidthSoon);
        document.addEventListener('transitionend', checkWidthSoon, { passive: true });
        checkWidthSoon();
        // Every state mirrored here is a class on the body or on a canonical button.
        const observer = new MutationObserver(() => { queueSync(); checkWidthSoon(); });
        observer.observe(body(), { attributes: true, attributeFilter: ['class'] });
        const filters = byId('timelineHeaderFilters');
        if (filters) observer.observe(filters, { attributes: true, attributeFilter: ['class'], subtree: true });
        const lines = byId('timelineLines');
        if (lines) new MutationObserver(() => {
            if (isBoard()) syncDate();
            syncNowLabel();
            if (syncRowHeight()) fitCards();
        }).observe(lines, { childList: true });
        const legend = document.querySelector('.legend');
        if (legend) observer.observe(legend, { childList: true });
        window.matchMedia(DESKTOP).addEventListener('change', queueSync);
        byId('timelineDate')?.addEventListener('change', queueSync);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();
