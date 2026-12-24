/**
 * Park timeline on a computer, «Свята» and «Кімнати»: page heading, toolbar,
 * day scale and legend.
 *
 * Presentation only. The canonical controls keep their ids, places and handlers;
 * the buttons built here click them and mirror their state. The phone and
 * education layouts are left as they are; the week grid keeps its own scale.
 */
(() => {
    'use strict';

    const DESKTOP = '(min-width: 1025px)';
    const NAME_COLUMN_WIDTH = 138;
    const REFIT_DELAY_MS = 150;
    const LEGEND_COLLAPSED_COUNT = 3;
    let summary = { status: 'loading', bookings: null };
    let head = null;
    let tools = null;
    let legendOpen = false;
    let syncQueued = false;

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
        return classes.contains('timeline-dashboard-page')
            && classes.contains('timeline-mode-park')
            && (classes.contains('timeline-view-animators') || classes.contains('timeline-view-rooms'))
            && !classes.contains('timeline-phone-layout')
            && window.matchMedia(DESKTOP).matches;
    }

    function isDay() {
        return isBoard()
            && Boolean(document.querySelector('#periodSelector .period-btn[data-period="1"]')?.classList.contains('active'));
    }

    const isRooms = () => body().classList.contains('timeline-view-rooms');
    const scaleKey = () => (typeof timelineStorageKey === 'function' ? timelineStorageKey('board_scale') : 'pzp_board_scale');
    const savedScale = () => (localStorage.getItem(scaleKey()) === 'large' ? 'large' : 'fit');

    // Redraws the day only when the width of an hour really changed.
    function refit() {
        if (!isDay() || typeof applyTimelineResponsiveDensity !== 'function') return;
        const changed = applyTimelineResponsiveDensity();
        if (changed && byId('timelineLines')?.childElementCount && typeof renderTimeline === 'function') void renderTimeline();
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

        tools = { print, create, lineBreak, view, period, status, scale };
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

    function syncCounts() {
        const counts = head.querySelector('.tboard-counts');
        if (summary.status === 'loading') return setText(counts, 'Завантажую день…');
        if (summary.status === 'error' || !summary.bookings) return setText(counts, '');
        // A linked booking is the second host of the same party, not one more party.
        const bookings = summary.bookings.filter(item => !item.linkedTo && item.status !== 'cancelled');
        const preliminary = bookings.filter(item => item.status === 'preliminary').length;
        const parts = [bookings.length
            ? `${bookings.length} ${plural(bookings.length, 'бронь', 'броні', 'бронювань')}`
            : 'Бронювань немає'];
        const afisha = byId('timelineLines')?.querySelector('.afisha-line-count')?.textContent?.trim();
        if (afisha && !/^0\s/.test(afisha)) parts.push(`${afisha} афіші`);
        if (preliminary) parts.push(`${preliminary} ${plural(preliminary, 'попередня', 'попередні', 'попередніх')}`);
        setText(counts, parts.join(' · '));
    }

    function syncDate() {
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

    // The legend content is rebuilt by the business context, so the heading and
    // the "others" button are put back whenever they are missing.
    function syncLegend(active) {
        const legend = document.querySelector('.legend');
        if (!legend) return;
        const items = [...legend.querySelectorAll('.legend-item')];
        let more = legend.querySelector('.tboard-legend-more');
        if (active && items.length && !more) {
            const title = document.createElement('span');
            title.className = 'tboard-legend-title';
            title.textContent = 'Кольори:';
            legend.prepend(title);
            more = button('tboard-legend-more', '', { 'aria-expanded': 'false' });
            more.addEventListener('click', () => { legendOpen = !legendOpen; syncLegend(isBoard()); });
            legend.appendChild(more);
        }
        if (!more) return;
        more.hidden = items.length <= LEGEND_COLLAPSED_COUNT;
        setText(more, legendOpen ? 'згорнути ▴' : 'та інші ▾');
        more.setAttribute('aria-expanded', String(legendOpen));
        items.forEach((item, index) => {
            item.classList.toggle('tboard-legend-extra', !legendOpen && index >= LEGEND_COLLAPSED_COUNT);
        });
    }

    // The now line is redrawn every minute; its label in the hour header follows it.
    function syncNowLabel() {
        const scale = byId('timeScale');
        if (!scale) return;
        const line = body().classList.contains('timeline-board-day')
            ? document.querySelector('#timelineLines .now-line-global')
            : null;
        let label = scale.querySelector('.tboard-now');
        if (!line) { label?.remove(); return; }
        if (!label) {
            label = document.createElement('span');
            label.className = 'tboard-now';
            label.setAttribute('aria-hidden', 'true');
            label.textContent = 'зараз';
            scale.appendChild(label);
        }
        const lineRect = line.getBoundingClientRect();
        const scaleRect = scale.getBoundingClientRect();
        label.style.left = `${lineRect.left + lineRect.width / 2 - scaleRect.left - scale.clientLeft}px`;
    }

    function sync() {
        syncQueued = false;
        if (!build()) return;
        const active = isBoard();
        const day = isDay();
        body().classList.toggle('timeline-board', active);
        body().classList.toggle('timeline-board-day', day);
        syncLegend(active);
        syncNowLabel();
        if (!active) return;
        syncCounts();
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
        if (lines) new MutationObserver(syncNowLabel).observe(lines, { childList: true });
        const legend = document.querySelector('.legend');
        if (legend) observer.observe(legend, { childList: true });
        window.matchMedia(DESKTOP).addEventListener('change', queueSync);
        byId('timelineDate')?.addEventListener('change', queueSync);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();
