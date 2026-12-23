/**
 * Park animator timeline on a computer: page heading, one-line toolbar and legend.
 *
 * Presentation only. The canonical controls keep their ids, places and handlers;
 * the buttons built here click them and mirror their state. The phone, rooms,
 * education and week layouts are left as they are.
 */
(() => {
    'use strict';

    const DESKTOP = '(min-width: 1025px)';
    const ZOOM_LEVELS = [15, 30, 60];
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
            && classes.contains('timeline-view-animators')
            && !classes.contains('timeline-phone-layout')
            && window.matchMedia(DESKTOP).matches;
    }

    function button(className, label, attrs = {}) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = className;
        el.textContent = label;
        Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
        return el;
    }

    // A segmented control whose items press the matching canonical buttons.
    function segmented(label, className, sources) {
        const group = document.createElement('div');
        group.className = `tboard-segmented ${className}`;
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label);
        sources.forEach(([text, selector]) => {
            const item = button('tboard-segment', text, { 'aria-pressed': 'false' });
            item.dataset.source = selector;
            item.addEventListener('click', () => document.querySelector(selector)?.click());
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

        const period = segmented('Період графіка', 'tboard-period', [
            ['День', '#periodSelector .period-btn[data-period="1"]'],
            ['Тиждень', '#periodSelector .period-btn[data-period="7"]']
        ]);
        const status = segmented('Статус бронювань', 'tboard-status', [
            ['Усі', '#timelineHeaderFilters .status-filter-btn[data-filter="all"]'],
            ['Підтверджені', '#timelineHeaderFilters .status-filter-btn[data-filter="confirmed"]'],
            ['Попередні', '#timelineHeaderFilters .status-filter-btn[data-filter="preliminary"]']
        ]);

        const zoom = document.createElement('div');
        zoom.className = 'tboard-zoom';
        zoom.setAttribute('role', 'group');
        zoom.setAttribute('aria-label', 'Масштаб');
        const out = button('tboard-zoom-step', '−', { 'aria-label': 'Показати більше годин', title: 'Показати більше годин', 'data-step': '1' });
        const value = document.createElement('span');
        value.className = 'tboard-zoom-value';
        value.setAttribute('aria-live', 'polite');
        const into = button('tboard-zoom-step', '+', { 'aria-label': 'Наблизити', title: 'Наблизити', 'data-step': '-1' });
        [out, into].forEach(el => el.addEventListener('click', () => {
            const next = ZOOM_LEVELS[ZOOM_LEVELS.indexOf(currentZoom()) + Number(el.dataset.step)];
            if (next) document.querySelector(`#timelineHeaderFilters .zoom-btn[data-zoom="${next}"]`)?.click();
        }));
        zoom.append(out, value, into);

        tools = { print, create, lineBreak, period, status, zoom, value, out, into };
        panel.append(head, print, create, lineBreak, period, status, zoom);

        const dateText = document.createElement('span');
        dateText.className = 'tboard-date-text';
        dateText.setAttribute('aria-hidden', 'true');
        document.querySelector('.date-button-shell')?.appendChild(dateText);
        tools.dateText = dateText;
        return true;
    }

    function currentZoom() {
        const active = document.querySelector('#timelineHeaderFilters .zoom-btn.active');
        return Number(active?.dataset.zoom) || 15;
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

    function syncControls() {
        [tools.period, tools.status].forEach(group => group.querySelectorAll('.tboard-segment').forEach(item => {
            const pressed = Boolean(document.querySelector(item.dataset.source)?.classList.contains('active'));
            if (item.getAttribute('aria-pressed') !== String(pressed)) item.setAttribute('aria-pressed', String(pressed));
        }));
        const zoom = currentZoom();
        setText(tools.value, `${zoom} хв`);
        tools.out.disabled = zoom === ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
        tools.into.disabled = zoom === ZOOM_LEVELS[0];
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
        const day = active && document.querySelector('#periodSelector .period-btn[data-period="1"]')?.classList.contains('active');
        body().classList.toggle('timeline-board', active);
        body().classList.toggle('timeline-board-day', Boolean(day));
        syncLegend(active);
        syncNowLabel();
        if (!active) return;
        syncCounts();
        syncDate();
        syncControls();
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

    function start() {
        sync();
        // Every state mirrored here is a class on the body or on a canonical button.
        const observer = new MutationObserver(queueSync);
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
