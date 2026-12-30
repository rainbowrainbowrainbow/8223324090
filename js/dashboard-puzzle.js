/**
 * js/dashboard-puzzle.js — the page of the dashboard «Пазл»: screens of pieces, turning, arranging, sheets, states.
 *
 * The rules live elsewhere: where a piece stands (dashboard-mosaic.js), what it says (dashboard-puzzle-cards.js), what a set
 * may contain (dashboard-pages-model.js), how it is kept and agreed between devices (dashboard-pages-store.js).
 * js/dashboard-page.js signs the person in and asks `start` which dashboard opens. Spec: docs/specs/dashboard-puzzle.md
 */
const DashboardPuzzle = (() => {
    'use strict';

    const DW = window.DashboardWidgets;
    const Model = window.DashboardPagesModel;
    const { GAP, arrange, gridFor } = window.DashboardMosaic;
    const { createDashboardPages, pageRequest, rememberedView } = window.DashboardPagesStore;
    const { escapeHtml: esc, businessScopeKey, getKyivDateKey, safeHref } = DW.util;
    const { LIMITS, SIZES, pageName } = Model;

    const REFRESH_MS = 60 * 1000;
    const SIZE_NAMES = Object.freeze({ s: 'Цифра', m: 'Рядок', l: 'Картка', x: 'Широка' });
    const DEVICES = Object.freeze({ phone: ['На телефоні', 'з телефона'], tablet: ['На планшеті', 'з планшета'], desktop: ['На комп\'ютері', 'з комп\'ютера'] });
    const FED_BY_TASKS = ['tasks', 'my_focus', 'team_tasks', 'nearest_event', 'quick_stats', 'exceptions', 'event_risk_summary'];
    const FED_BY_SIGNALS = ['alerts', 'exceptions', 'event_risk_summary'];

    const ICONS = Object.freeze({
        back: '<path d="m15 6-6 6 6 6"/>', next: '<path d="m9 6 6 6-6 6"/>', up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
        close: '<path d="M6 6l12 12M18 6 6 18"/>', plus: '<path d="M12 5v14M5 12h14"/>', undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
        grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3"/>',
        settings: '<path d="M4 7h10m4 0h2M4 17h2m4 0h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
        lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
        offline: '<path d="M3 3l18 18M5 12a10 10 0 0 1 4-2.4M2 8.5A15 15 0 0 1 7 5.6M19 12a10 10 0 0 0-5-2.7M22 8.5A15 15 0 0 0 11 5M8.5 15.5a5 5 0 0 1 7 0M12 19.5h.01"/>'
    });
    const icon = (name, size = 20) => (ICONS[name]
        ? `<svg class="dw-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true">${ICONS[name]}</svg>`
        : DW.util.icon(name, { size }));

    let root = null; // the section of the page; built when «Пазл» opens for the first time
    let store = null;
    let owner = ''; // whose set and numbers these are: the person, the role, the session, the business
    let openClassic = () => {};
    let asking = 0; // questions about the set that have no answer yet
    let grid = { columns: 2, rows: 4 };
    let screens = []; // [{ page, pieces, place, count }]: the screens of all pages one after another
    let current = 0;
    let wanted = null; // { page, card } to return to after «Назад» or a reload
    let editing = false;
    let picked = ''; // the chosen card of the open page while arranging
    let told = ''; // the last message of arranging, until the next action
    let drag = null;
    let sheet = ''; // the name of the open sheet
    let sheetOpener = '';
    let askedAbout = 0; // the revision of the conflict that has been shown
    let earlier = []; // earlier sets offered in the sheet «Сторінки»
    let timer = 0;
    let day = '';

    const part = name => root.querySelector(`[data-part="${name}"]`);
    const state = () => store.getState();
    const isShown = () => Boolean(root) && !root.hidden;
    const screen = () => screens[current];
    const openPage = () => screen()?.page;
    const anchor = () => screen()?.pieces[0]?.type || '';
    const pieces = () => [...root.querySelectorAll('.pz-piece')];
    const titleOf = type => state().cards?.find(card => card.type === type)?.title || DW.registry.title(type);
    const announce = text => { part('announcer').textContent = text; };
    const isCalm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const placeText = ({ page, place, count }) => pageName(page) + (count > 1 ? `, екран ${place + 1} із ${count}` : '');

    function device() {
        if (Math.min(window.screen.width, window.screen.height) < 600) return 'phone';
        return window.matchMedia('(pointer: coarse)').matches ? 'tablet' : 'desktop';
    }

    /** While arranging the words stand in the tools: a floating message would cover the buttons. */
    function say(text, tone = '') {
        if (!editing) return window.showNotification?.(text, tone, { duration: 3500 });
        told = text;
        drawTools();
        announce(text);
    }

    // --- Writing to the page: only what has changed, and the focus stays on the same control ---

    const focusedKey = () => (root.contains(document.activeElement) ? document.activeElement.dataset.key || '' : '');

    function focusOn(key) {
        const control = key && root.querySelector(`[data-key="${key}"]:not(:disabled)`);
        if (control && control !== document.activeElement) control.focus({ preventScroll: true });
        return Boolean(control);
    }

    function put(box, markup) {
        if (box.drawnMarkup === markup) return false;
        const key = box.contains(document.activeElement) ? focusedKey() : '';
        box.drawnMarkup = markup;
        box.innerHTML = markup;
        focusOn(key);
        return true;
    }

    // --- Which dashboard opens ---

    /** Called after sign-in. Returns true when «Пазл» has taken the page, so the old dashboard need not load. */
    function start(options) {
        openClassic = options.openClassic;
        if (!store) listen();
        connect();
        const opens = rememberedView(window.localStorage, window.AppState.currentUser.id) === 'pages';
        agree(); // before the first drawing: until the answer there is nothing to complain about
        if (opens) show();
        return opens;
    }

    function ownerNow() {
        const session = window.localStorage.getItem('pzp_auth_session_generation') || '';
        return JSON.stringify([window.AppState?.currentUser?.id, DW.access.effectiveRole(), session, businessScopeKey()]);
    }

    /** Takes the set of this person in this business. */
    function connect() {
        const scope = businessScopeKey();
        const business = scope.activeContext || scope.current;
        const userId = window.AppState.currentUser.id;
        const mine = createDashboardPages({
            request: pageRequest(business), storage: window.localStorage, userId, business, device,
            onChange: () => { if (store === mine) storeChanged(); }
        });
        [store, owner, day, editing, picked, askedAbout] = [mine, ownerNow(), getKyivDateKey(), false, '', 0];
    }

    async function agree() {
        const mine = store;
        asking += 1;
        try {
            await mine.sync();
        } finally {
            asking -= 1;
            if (isShown()) drawNotice();
        }
    }

    function storeChanged() {
        const { status, view } = state();
        const tryButton = document.getElementById('dashboardPuzzleButton');
        if (tryButton) tryButton.hidden = status !== 'ready';
        if (status === 'refused' || view === 'classic') {
            if (isShown()) leave();
        } else if (!isShown()) {
            if (view === 'pages') show();
        } else if (!drag) {
            draw();
        }
    }

    async function choose(view) {
        if (!await store.setView(view)) return say('Не вдалося перемкнути дашборд. Перевір інтернет і спробуй ще раз.', 'error');
        if (view === 'pages') say('Це «Пазл». Старий дашборд лишається: повернутись можна будь-коли.');
    }

    function show() {
        if (!root) build();
        document.querySelector('.dashboard-page').hidden = true;
        root.hidden = false;
        wanted = window.history.state?.puzzle || null;
        measure();
        draw();
        clearInterval(timer);
        timer = setInterval(tick, REFRESH_MS);
    }

    function leave() {
        clearInterval(timer);
        closeSheet();
        editing = false;
        root.hidden = true;
        document.querySelector('.dashboard-page').hidden = false;
        openClassic();
    }

    // --- Numbers: only for the open page, and again when they are older than the shared limit ---

    async function loadPage({ force = false, missing = false } = {}) {
        if (!state().cards) return;
        const types = (openPage()?.cards || []).map(card => card.type).filter(type => !missing || DW.compact.read(type).state === 'loading');
        await Promise.allSettled(types.map(type => loadCard(type, force)));
    }

    async function loadCard(type, force = false) {
        await DW.compact.load(type, { force });
        if (!isShown() || drag) return;
        pieces().filter(piece => piece.dataset.card === type).forEach(fill);
        drawFreshness();
        drawNotice();
    }

    async function tick() {
        if (document.hidden || drag || !isShown()) return;
        if (day !== getKyivDateKey()) {
            day = getKyivDateKey();
            DW.data.invalidate('all');
        }
        await loadPage();
        // «Через 40 хв» and the line «зараз» move even when nothing new has come.
        if (!drag) pieces().forEach(fill);
    }

    function reload(types) {
        if (!isShown()) return;
        DW.data.invalidate(types);
        loadPage({ missing: true });
    }

    async function refresh() {
        const buttons = [...root.querySelectorAll('.pz-fresh')];
        buttons.forEach(button => button.setAttribute('aria-busy', 'true'));
        await Promise.allSettled([agree(), loadPage({ force: true })]);
        buttons.forEach(button => button.removeAttribute('aria-busy'));
        announce('Дані оновлено');
    }

    // --- The page ---

    function build() {
        root = document.getElementById('dashboardPuzzle');
        root.innerHTML = `
            <h1 class="dashboard-sr-only">Дашборд</h1>
            <div class="pz-bar"><div><nav class="pz-tabs" data-part="tabs" aria-label="Сторінки дашборду"></nav><div class="pz-actions" data-part="actions"></div></div></div>
            <div class="pz-notice" data-part="notice" role="status" hidden></div>
            <div class="pz-screens" data-part="screens" data-key="screens" tabindex="0" role="group" aria-label="Екрани дашборду, гортай стрілками"></div>
            <div class="pz-foot"><div>
                <button type="button" class="pz-icon" data-do="turn" data-value="-1" data-key="back" aria-label="Попередній екран">${icon('back')}</button>
                <div class="pz-where"><span data-part="place"></span><button type="button" class="pz-fresh" data-do="refresh" data-key="refresh-below" title="Оновити зараз"></button></div>
                <button type="button" class="pz-icon" data-do="turn" data-value="1" data-key="next" aria-label="Наступний екран">${icon('next')}</button>
            </div></div>
            <div class="pz-tools" data-part="tools" hidden></div>
            <p class="dashboard-sr-only" id="puzzleKeys">Стрілки пересувають картку, Delete прибирає, Escape завершує.</p>
            <p class="dashboard-sr-only" data-part="announcer" role="status" aria-live="polite"></p>
            <dialog class="pz-sheet" data-part="sheet" aria-labelledby="puzzleSheetTitle"></dialog>`;
        root.addEventListener('click', click);
        root.addEventListener('change', event => { if (event.target.dataset.rename) rename(event.target); });
        root.addEventListener('keydown', keydown);
        root.addEventListener('pointerdown', dragStart);
        // Chosen words under a piece: Chrome would drag the words and leave the piece where it is.
        root.addEventListener('dragstart', event => { if (editing) event.preventDefault(); });
        part('screens').addEventListener('scroll', scrolled, { passive: true });
        for (const hand of ['pointerdown', 'touchstart', 'wheel']) part('screens').addEventListener(hand, () => { ours = false; }, { passive: true });
        part('sheet').addEventListener('close', () => {
            sheet = '';
            focusOn(sheetOpener);
            resized();
            drawNotice();
        });
        // In the next frame: a size changed inside the observer itself is an error of the page in Safari.
        new ResizeObserver(() => requestAnimationFrame(resized)).observe(part('screens'));
        window.addEventListener('resize', () => requestAnimationFrame(resized)); // the lowest strip no longer follows the window
        document.fonts?.addEventListener?.('loadingdone', resized); // the words were measured in the font of the device
    }

    function resized() {
        // The keyboard of a phone makes the page lower while a name is typed: that is no reason to rearrange it.
        if (!isShown() || drag || part('sheet').open) return;
        const card = anchor();
        if (measure()) draw({ card });
        fit(pieces());
    }

    /**
     * Reads the free space; returns true when the grid has changed. It is what the tabs and the place leave of the window:
     * a notice and the tools of arranging come and go, the cards keep their places.
     */
    function measure() {
        // Above are the header and paddings of the shell, below its paddings with the place of the phone's menu.
        let below = 0;
        for (let outer = root.parentElement; outer; outer = outer.parentElement) below += parseFloat(getComputedStyle(outer).paddingBottom) || 0;
        root.style.setProperty('--pz-top', `${Math.round(root.getBoundingClientRect().top + window.scrollY)}px`);
        root.style.setProperty('--pz-bottom', `${below}px`);
        const strips = [...root.querySelectorAll('.pz-bar, .pz-foot')].reduce((sum, strip) => sum + strip.offsetHeight, 0);
        // Letters that the phone enlarges take more room, as in a smaller window. The page writes in 14 px.
        const letters = Math.max(1, parseFloat(getComputedStyle(root.querySelector('#puzzleKeys')).fontSize) / 14);
        const next = gridFor((part('screens').clientWidth - 2 * GAP) / letters, (parseFloat(getComputedStyle(root).minHeight) - strips - 2 * GAP) / letters);
        if (next.columns === grid.columns && next.rows === grid.rows) return false;
        grid = next;
        return true;
    }

    /** The screen of a card; without it the same screen of the page, without the page the nearest one. */
    function placeOf(pageId, type = '', place = 0) {
        const own = screens.filter(item => item.page.id === pageId);
        const found = own.find(item => item.pieces.some(piece => piece.type === type)) || own[Math.min(place, own.length - 1)];
        return found ? screens.indexOf(found) : Math.max(0, Math.min(current, screens.length - 1));
    }

    /** Draws everything that follows from the set. `card` stays in sight; without it the same screen stays. */
    function draw({ card = '', focus = focusedKey() } = {}) {
        const { pages, cards, status, conflict } = state();
        if (cards) DW.registry.setWidgetAccess(cards.filter(item => item.available).map(item => item.type));
        const target = wanted || { page: openPage()?.id, card };
        const place = screen()?.place;
        screens = pages.flatMap(page => {
            const laid = arrange(page.cards, grid);
            return (laid.length ? laid : [[]]).map((list, index, all) => ({ page, pieces: list, place: index, count: all.length }));
        });
        current = placeOf(target.page, target.card, place);
        if (screens.length) wanted = null;
        if (!openPage()?.cards.some(item => item.type === picked)) picked = '';

        const box = part('screens');
        const before = standing();
        box.style.setProperty('--pz-columns', grid.columns);
        box.style.setProperty('--pz-rows', grid.rows);
        box.classList.toggle('is-editing', editing);
        const drawnAnew = put(box, screens.length ? screens.map(screenMarkup).join('') : `<section class="pz-screen">${messageMarkup(status === 'failed' ? 'error' : 'loading')}</section>`);
        pieces().forEach(fill);
        drawPlace();
        drawNotice();
        pick(picked);
        focusOn(focus);
        if (drawnAnew && editing) glide(before);
        loadPage({ missing: true });
        if (conflict && conflict.revision !== askedAbout) askAboutConflict();
    }

    const piecesInSight = () => pieces().filter(piece => !piece.parentElement.inert);
    const standing = () => new Map(piecesInSight().map(piece => [piece.dataset.card, piece.getBoundingClientRect()]));

    /** Pieces slide to their new places, so the eye sees what has moved. */
    function glide(before) {
        if (isCalm()) return;
        for (const piece of piecesInSight()) {
            const [from, to] = [before.get(piece.dataset.card), piece.getBoundingClientRect()];
            const start = from ? `translate(${from.left - to.left}px, ${from.top - to.top}px)` : 'scale(.92)';
            if (!from || from.left !== to.left || from.top !== to.top) piece.animate?.([{ transform: start }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.3, 1.35, .5, 1)' });
        }
    }

    function screenMarkup({ page, pieces: list, place, count }, index) {
        const free = grid.rows - Math.max(0, ...list.map(piece => piece.row + piece.height));
        const add = `data-do="add" data-key="add:${page.id}"`;
        const pick = piece => `<button type="button" class="pz-pick" data-do="pick" data-key="pick:${page.id}:${piece.type}" aria-pressed="false" aria-describedby="puzzleKeys"
                aria-label="${esc(titleOf(piece.type))}, місце ${piece.index + 1} із ${page.cards.length}"></button><span class="pz-grip" data-do="pick" aria-hidden="true">${icon('grip')}</span>`;
        return `<section class="pz-screen" aria-label="${esc(placeText({ page, place, count }))}"${index === current ? '' : ' inert'}>
            ${list.map(piece => `<article class="pz-piece${piece.type === 'exceptions' ? ' is-lead' : ''}${piece.column + piece.width === grid.columns ? ' is-last' : ''}"
                data-page="${page.id}" data-card="${piece.type}" data-place="${piece.index}" data-shape="${piece.shape}"
                style="grid-area:${piece.row + 1}/${piece.column + 1}/span ${piece.height}/span ${piece.width}"><div class="pz-content"></div>${editing ? pick(piece) : ''}</article>`).join('')}
            ${!list.length ? `<div class="pz-empty">${icon('plus', 26)}<b>Порожня сторінка</b><button type="button" class="pz-button is-main" ${add}>Додати показник</button></div>`
        : free ? `<button type="button" class="pz-free" ${add} style="grid-area:${grid.rows - free + 1}/1/-1/-1">${icon('plus')}<span>${editing ? 'Додати показник' : 'Вільне місце'}</span></button>` : ''}
        </section>`;
    }

    // --- A piece ---

    function fill(piece) {
        const { card: type, page, shape } = piece.dataset;
        const answer = DW.compact.read(type);
        piece.dataset.state = answer.state;
        piece.setAttribute('aria-busy', String(answer.state === 'loading'));
        if (put(piece.firstElementChild, headMarkup(type, page, shape, answer) + bodyMarkup(type, page, shape, answer))) fitSoon(piece);
    }

    let unfit = new Set();
    const isCut = words => words.scrollHeight > words.clientHeight + 2 || words.scrollWidth > words.clientWidth + 1;

    /** All changed pieces are measured together, just before they are seen: a size read after every change costs a slow phone a second. */
    function fitSoon(piece) {
        if (!unfit.size) requestAnimationFrame(() => fit([...unfit].filter(item => item.isConnected)));
        unfit.add(piece);
    }

    /** Whole words and whole rows only. Where a word does not fit, the piece gets the tight look: smaller letters, a note under its row. */
    function fit(list) {
        unfit = new Set();
        const numbers = list.map(piece => piece.querySelector('.pz-number b')).filter(Boolean);
        numbers.forEach(number => { number.style.fontSize = ''; });
        list.forEach(piece => piece.classList.remove('is-tight'));
        const size = item => parseFloat(getComputedStyle(item).fontSize);
        // In em: a phone with larger letters enlarges what is given in px once more, and the sum would be cut.
        const sizes = numbers.map(number => (number.scrollWidth > number.clientWidth
            ? `${(Math.floor(size(number) * number.clientWidth / number.scrollWidth) / size(number.parentElement)).toFixed(3)}em` : ''));
        numbers.forEach((number, place) => { number.style.fontSize = sizes[place]; });
        fitRows(list);
        const tight = list.filter(piece => [...piece.querySelectorAll('.pz-title, .pz-row-title, .pz-number span, .pz-week span')].some(isCut));
        tight.forEach(piece => piece.classList.add('is-tight'));
        if (tight.length) fitRows(tight);
    }

    /** A narrow block says its time or nothing, rows without a place are counted by the title. */
    function fitRows(list) {
        list.forEach(piece => piece.querySelectorAll('[data-fit] > [hidden]').forEach(row => { row.hidden = false; })); // what is hidden has no size
        let blocks = list.flatMap(piece => [...piece.querySelectorAll('.pz-lines i > span')]);
        for (const words of ['name', 'time', 'nothing']) {
            blocks.forEach(block => { block.textContent = block.dataset[words] || ''; });
            blocks = blocks.filter(block => block.scrollWidth > block.clientWidth || block.offsetHeight > block.parentElement.clientHeight);
        }
        const lists = list.map(piece => ({ box: piece.querySelector('[data-fit]'), more: piece.querySelector('.pz-more'), least: piece.dataset.shape === 'm' ? 0 : 1 }))
            .filter(({ box, more }) => box && more);
        for (const item of lists) {
            const look = getComputedStyle(item.box);
            item.side = Number(look.getPropertyValue('--pz-side')) || 1;
            item.lines = Math.max(item.least, Math.floor((item.box.getBoundingClientRect().height + 0.5) / parseFloat(look.getPropertyValue('--pz-line')))) * item.side;
        }
        for (let long = lists; long.length;) {
            long.forEach(({ box, lines }) => [...box.children].forEach((row, place) => { row.hidden = place >= lines; }));
            long = long.filter(({ box, lines, side }) => lines > side && box.scrollHeight > box.clientHeight + 1); // a row may be higher than the lowest one
            long.forEach(item => { item.lines -= item.side; });
        }
        for (const { box, more, lines } of lists) {
            const rest = lines && box.dataset.total ? box.dataset.total - Math.min(lines, box.children.length) : 0;
            more.hidden = rest < 1;
            more.textContent = `ще ${rest}`;
        }
    }

    function headMarkup(type, page, shape, { state: answered, icon: sign, model, stale, time }) {
        const ready = answered === 'ready';
        const title = ready && shape === 'x' && model.chart?.kind === 'lanes' ? `${esc(titleOf(type))}: <b>${esc(model.value)}</b> ${esc(model.caption)}` : esc(titleOf(type));
        const inside = `${icon(sign || 'info', 18)}<span class="pz-title">${title}</span>${stale ? `<small class="pz-old" title="Новіші дані не завантажились">за ${time}</small>` : ''}${ready ? '<small class="pz-more" hidden></small>' : ''}`;
        const href = ready && !editing && safeHref(model.href, '');
        const key = `data-key="open:${page}:${type}"`;
        const opens = ready && !editing && model.rows.length;
        return `<h2 class="pz-head">${href ? `<a href="${esc(href)}" ${key}>${inside}${icon('next', 16)}</a>`
            : opens ? `<button type="button" data-do="rows" data-value="${type}" ${key} aria-haspopup="dialog">${inside}${icon('next', 16)}</button>` : `<div>${inside}</div>`}</h2>`;
    }

    const MESSAGES = Object.freeze({
        denied: ['lock', 'Немає доступу', 'Чисел тут не видно. Доступ може відкрити директор.'],
        unavailable: ['info', 'Немає в цьому бізнесі', 'Тут ці дані ще не ведуть.'],
        error: ['alert', 'Не завантажилось', 'Інші картки працюють.']
    });

    function messageMarkup(name, type = '', key = 'page', shape = 'l') {
        if (name === 'loading') return '<div class="pz-wait"><i></i><i></i><i></i><span class="dashboard-sr-only">Завантажую</span></div>';
        const [sign, title, text] = type || name !== 'error' ? MESSAGES[name] : ['alert', 'Дашборд не завантажився', 'Перевір інтернет і спробуй ще раз.'];
        const again = name === 'error' ? `<button type="button" class="pz-button" data-do="retry" data-value="${type}" data-key="retry:${key}">${/[sm]/.test(shape) ? 'Ще раз' : 'Спробувати ще раз'}</button>` : '';
        return `<div class="pz-message is-${name}">${icon(sign, 24)}<b>${title}</b><span>${text}</span>${again}</div>`;
    }

    function rowMarkup({ icon: sign, title, note, tone, done, href }) {
        const link = !editing && safeHref(href, '');
        const inside = `${icon(sign || 'info', 18)}<span class="pz-row-title">${esc(title)}</span>${note ? `<small>${esc(note)}</small>` : ''}`;
        return `<li class="${tone ? `is-${tone}` : ''}${done ? ' is-done' : ''}">${link ? `<a href="${esc(link)}">${inside}</a>` : `<div>${inside}</div>`}</li>`;
    }

    const rowsMarkup = (rows, total) => (rows.length ? `<ul class="pz-rows" data-fit data-total="${total}">${rows.map(rowMarkup).join('')}</ul>` : '');
    const clock = minutes => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;

    const CHARTS = {
        steps({ done, total, label }) {
            const marks = Math.min(total, 12);
            return `<div class="pz-steps" role="img" aria-label="${esc(label)}">${Array.from({ length: marks }, (_, place) => `<i${place < Math.round(done / total * marks) ? ' class="is-done"' : ''}></i>`).join('')}</div>`;
        },
        week: ({ days }) => `<ol class="pz-week">${days.map(item => `<li class="${item.works ? 'is-work' : ''}${item.today ? ' is-today' : ''}"><b>${esc(item.label)}</b><span>${esc(item.text)}</span></li>`).join('')}</ol>`,
        bars: ({ unit, bars }) => `<p class="pz-unit">${esc(unit)}</p><ol class="pz-bars">${bars.map(bar => `<li class="${bar.today ? 'is-today' : ''}" title="${esc(bar.text)}"><b aria-hidden="true">${esc(bar.mark)}</b><i style="--pz-part:${bar.part.toFixed(3)}"></i><span aria-hidden="true">${esc(bar.label)}</span><span class="dashboard-sr-only">${esc(bar.text)}</span></li>`).join('')}</ol>`,
        stages({ stages }) {
            const most = Math.max(...stages.map(stage => stage.value));
            return `<ul class="pz-stages" data-fit>${stages.map(stage => `<li><span>${esc(stage.label)}</span><i><u style="width:${(stage.value / most * 100).toFixed(1)}%"></u></i><b>${stage.value}</b></li>`).join('')}</ul>`;
        },
        lanes({ axis, now, lanes }, wide) {
            const at = minutes => (Math.min(Math.max(minutes, axis.start), axis.end) - axis.start) / (axis.end - axis.start) * 100;
            const step = 60 * Math.max(1, Math.ceil((axis.end - axis.start) / 60 / 6));
            const hours = Array.from({ length: Math.ceil((axis.end - axis.start) / step) }, (_, place) => axis.start + place * step);
            const line = now !== null && now >= axis.start && now <= axis.end ? `<em style="left:${at(now).toFixed(2)}%"></em>` : '';
            const block = ({ start, end, text, look, label }) => `<i class="is-${look}" style="left:${at(start).toFixed(2)}%;width:${Math.max(1.5, at(end) - at(start) - 0.4).toFixed(2)}%" title="${esc(label)}"><span data-name="${wide ? esc(text) : clock(start)}" data-time="${clock(start)}"></span></i>`;
            return `<div class="pz-lanes${wide ? ' is-wide' : ''}" role="img" aria-label="${esc(lanes.map(lane => `${lane.name}: ${lane.blocks.map(item => item.label).join('; ')}`).join('. '))}">
                ${wide ? `<div class="pz-hours"><span></span><div>${hours.map(minutes => `<s style="left:${at(minutes).toFixed(2)}%">${clock(minutes)}</s>`).join('')}</div></div>` : ''}
                <div class="pz-lines" data-fit data-total="${lanes.length}">${lanes.map(lane => `<div><b>${esc(lane.name)}</b><div>${lane.blocks.map(block).join('')}${line}</div></div>`).join('')}</div></div>`;
        }
    };

    function bodyMarkup(type, page, shape, { state: answered, model }) {
        if (answered !== 'ready') return messageMarkup(answered, type, `${page}:${type}`, shape);
        const [small, line, wide] = [shape === 's', shape === 'm', shape === 'x'];
        const numberWith = (words, tone, brief) => `<p class="pz-number${brief ? ' has-brief' : ''}"><b>${esc(model.value)}</b><span${tone ? ` class="is-${tone}"` : ''}>${esc(words)}</span>${brief ? `<small>${esc(brief)}</small>` : ''}</p>`;
        if (model.empty) return small ? numberWith('поки немає') : `<div class="pz-message is-empty">${icon('check', 24)}<span>${esc(model.empty)}</span></div>`;
        const number = numberWith((small && model.brief) || model.caption, model.tone, (line || model.chart?.kind === 'bars') && model.brief);
        if (small) return number;
        const { chart, total } = model;
        const rows = rowsMarkup(line ? model.rows.slice(0, 1) : model.rows, total);
        if (chart?.kind === 'steps') return line ? number + rows + CHARTS.steps(chart) : number + CHARTS.steps(chart) + rows;
        if (chart?.kind === 'week') return number + (line ? '' : rows) + CHARTS.week(chart);
        if (line || !chart) return number + rows;
        if (chart.kind === 'lanes') return (wide ? '' : number) + CHARTS.lanes(chart, wide);
        if (chart.kind === 'bars') return `${number}<ul class="pz-rows is-one is-line">${model.rows.map(rowMarkup).join('')}</ul>${CHARTS.bars(chart)}`;
        return number + CHARTS.stages(chart) + (chart.silent ? `<ul class="pz-rows is-one">${rowMarkup(model.rows[0])}</ul>` : '');
    }

    // --- Tabs, place, freshness, notice ---

    function drawPlace({ smooth = false } = {}) {
        const box = part('screens');
        const way = wayToPlace();
        if (ours || Math.abs(way) > 1) {
            ours = true;
            box.scrollTo({ left: box.scrollLeft + way, behavior: smooth && !isCalm() ? 'smooth' : 'instant' });
        }
        [...box.children].forEach((item, index) => { item.inert = index !== current; });

        const open = openPage()?.id;
        const tabs = part('tabs');
        put(tabs, state().pages.map(page => `<button type="button" data-do="page" data-value="${page.id}" data-key="tab:${page.id}"${page.id === open ? ' aria-current="page"' : ''}>${esc(pageName(page))}</button>`).join(''));
        const tab = tabs.querySelector('[aria-current]');
        if (tab) tabs.scrollLeft = tab.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2;
        put(part('actions'), editing
            ? `<button type="button" class="pz-icon" data-do="undo" data-key="undo" aria-label="Скасувати останню зміну" title="Скасувати останню зміну"${state().canUndo ? '' : ' disabled'}>${icon('undo')}</button>
               <button type="button" class="pz-button is-main" data-do="finish" data-key="finish">Готово</button>`
            : `<button type="button" class="pz-fresh" data-do="refresh" data-key="refresh" title="Оновити зараз"></button>
               <button type="button" class="pz-button pz-classic" data-do="classic" data-key="classic">Старий дашборд</button>
               <button type="button" class="pz-button pz-settings" data-do="edit" data-key="edit" aria-label="Налаштувати">${icon('settings')}<span>Налаштувати</span></button>`);
        part('place').textContent = screen() ? placeText(screen()) : '';
        root.querySelector('[data-key="back"]').disabled = current < 1;
        root.querySelector('[data-key="next"]').disabled = current >= screens.length - 1;
        drawFreshness();
        if (open && !wanted) rememberPlace({ page: open, card: anchor() });
    }

    /** «Назад» and a reload return to the same screen. */
    function rememberPlace(puzzle) {
        const kept = window.history.state;
        if (JSON.stringify(kept?.puzzle) !== JSON.stringify(puzzle)) window.history.replaceState({ ...kept, puzzle }, '');
    }

    const answeredAt = () => (openPage()?.cards || []).map(card => DW.data.getMeta(card.type)).filter(meta => meta?.fetchedAt).map(meta => meta.fetchedAt);

    /** The page is as fresh as its oldest number. */
    function drawFreshness() {
        const times = answeredAt();
        for (const button of root.querySelectorAll('.pz-fresh')) {
            button.hidden = !openPage()?.cards.length;
            button.textContent = times.length ? `Оновлено о ${DW.compact.kyivTime(Math.min(...times))}` : 'Оновити';
        }
    }

    function noticeNow() {
        const { saving, error, status, fresh, conflict } = state();
        if (conflict && sheet !== 'conflict') return ['alert', 'Дашборд змінили на іншому пристрої. Вибери, який варіант лишити.', 'conflict', 'Вибрати'];
        if (saving === 'failed') return ['alert', `Зміни не збереглись. ${error}`.trim(), 'save', 'Ще раз'];
        if (navigator.onLine === false) {
            const times = answeredAt();
            return ['offline', times.length ? `Немає інтернету. Показано дані за ${DW.compact.kyivTime(Math.min(...times))}, оновимо самі.` : 'Немає інтернету. Завантажимо самі, щойно з\'явиться.'];
        }
        if (saving === 'waiting') return ['info', 'Зміни збережено на цьому пристрої. Надішлемо самі, щойно сервер відповість.'];
        if (status === 'ready' && !fresh && !asking) return ['alert', 'Сервер не відповів. Показано сторінки з цього пристрою.', 'agree', 'Ще раз'];
        return null;
    }

    function drawNotice() {
        const notice = noticeNow();
        const box = part('notice');
        box.hidden = !notice;
        const [sign, text, command, label] = notice || [];
        put(box, notice ? `${icon(sign, 18)}<span>${esc(text)}</span>${command ? `<button type="button" class="pz-button" data-do="${command}" data-key="notice">${label}</button>` : ''}` : '');
    }

    // --- Turning ---

    function goTo(index, { smooth = true } = {}) {
        const before = openPage()?.id;
        current = Math.max(0, Math.min(index, screens.length - 1));
        drawPlace({ smooth });
        if (before === openPage()?.id) return;
        pick('');
        loadPage();
    }

    function turn(by) {
        goTo(current + by);
        announce(placeText(screen()));
    }

    let settling = 0;
    let resting = 0;
    let ours = false; // the strip is being turned by the script and not by a hand; until it has rested in its place
    let passed = null;

    /** How far the open screen is from its place. Measured: the width of a phone may be a fraction. */
    function wayToPlace() {
        const own = part('screens').children[current];
        return own ? own.getBoundingClientRect().left - part('screens').getBoundingClientRect().left : 0;
    }

    /** A swipe opens the screen it stops at. A pause halfway through our own turning (a loaded phone) or a jump right after it is not a swipe. */
    function scrolled() {
        clearTimeout(settling);
        clearTimeout(resting);
        settling = setTimeout(() => {
            const box = part('screens');
            const left = box.scrollLeft;
            if (ours && Math.abs(wayToPlace()) > 1) {
                if (left === passed) box.scrollTo({ left: left + wayToPlace(), behavior: 'instant' });
                passed = left;
                scrolled();
                return;
            }
            passed = null;
            if (ours) resting = setTimeout(() => { ours = false; }, 900);
            const index = Math.round(left / (box.clientWidth || 1));
            if (isShown() && !drag && index !== current && screens[index]) goTo(index);
        }, 110);
    }

    // --- Arranging ---

    function beginEditing() {
        editing = true;
        draw({ focus: 'finish' });
    }

    async function finish() {
        const { dirty } = state();
        editing = false;
        picked = '';
        const saved = store.finish();
        draw({ focus: 'edit' });
        if (await saved && dirty) say('Збережено. Так само буде на інших пристроях', 'success');
    }

    function pick(type) {
        [picked, told] = [type, ''];
        for (const piece of pieces()) {
            const mine = piece.dataset.card === type && piece.dataset.page === openPage().id;
            piece.classList.toggle('is-picked', mine);
            piece.querySelector('.pz-pick')?.setAttribute('aria-pressed', String(mine));
        }
        drawTools();
    }

    /** The place of a card after one step; past the end of a page it goes to the neighbour page. */
    function stepOf(type, by) {
        const { pages } = state();
        const page = openPage();
        const to = page.cards.findIndex(card => card.type === type) + by;
        if (page.cards[to]) return { page, to };
        const next = pages[pages.findIndex(item => item.id === page.id) + by];
        return next ? { page: next, to: by > 0 ? 0 : next.cards.length } : null;
    }

    function drawTools() {
        const box = part('tools');
        box.hidden = !editing;
        const card = openPage()?.cards.find(item => item.type === picked);
        const step = (by, key, word) => {
            const target = stepOf(picked, by);
            const label = target && target.page.id !== openPage().id ? `На «${esc(pageName(target.page))}»` : word;
            return `<button type="button" class="pz-button" data-do="move" data-value="${by}" data-key="${key}"${target ? '' : ' disabled'}>${by < 0 ? icon('back') : ''}<span>${label}</span>${by > 0 ? icon('next') : ''}</button>`;
        };
        put(box, !editing ? '' : card
            ? `<strong>${esc(told || titleOf(picked))}</strong>${step(-1, 'earlier', 'Раніше')}${step(1, 'later', 'Далі')}
                <div class="pz-sizes" role="group" aria-label="Розмір">${SIZES.map(size => `<button type="button" data-do="size" data-value="${size}" data-key="size:${size}" aria-pressed="${size === (card.size || 'l')}">${SIZE_NAMES[size]}</button>`).join('')}</div>
                <button type="button" class="pz-button is-danger" data-do="remove" data-key="remove">Прибрати</button>`
            : `<strong>${esc(told || 'Торкнись картки або тягни її за крапки')}</strong>
                <button type="button" class="pz-button is-main" data-do="add" data-key="add">${icon('plus')}<span>Додати показник</span></button>
                <button type="button" class="pz-button" data-do="pages" data-key="pages">Сторінки</button>`);
    }

    /** Turns to the card and chooses it. */
    function look(type, pageId = openPage().id) {
        current = placeOf(pageId, type);
        drawPlace();
        pick(type);
        loadPage({ missing: true });
    }

    /** Puts a card at a place of a page, its own or another one. */
    function carry(type, from, { page, to }) {
        const [away, name] = [page.id !== from, pageName(page)];
        if (away && page.cards.some(card => card.type === type)) return say(`«${titleOf(type)}» уже є на сторінці «${name}»`);
        if (away && page.cards.length >= LIMITS.cards) return say(`На сторінці «${name}» вже ${LIMITS.cards} карток`);
        const key = focusedKey();
        store.edit(pages => {
            if (!away) return Model.moveCard(pages, from, type, to);
            const card = pages.find(item => item.id === from).cards.find(item => item.type === type);
            return Model.moveCard(Model.addCard(Model.removeCard(pages, from, type), page.id, card), page.id, type, to);
        });
        look(type, page.id);
        if (!focusOn(key)) focusOn(`pick:${page.id}:${type}`);
        announce(`${titleOf(type)}: сторінка «${name}», місце ${to + 1}`);
    }

    function moveBy(type, by) {
        const target = stepOf(type, by);
        if (target) carry(type, openPage().id, target);
    }

    function removeCard(type) {
        store.edit(pages => Model.removeCard(pages, openPage().id, type));
        focusOn('undo');
        say(`«${titleOf(type)}» прибрано. Можна скасувати`);
    }

    // --- Dragging: the dots for a finger, the whole piece for a mouse ---

    function dragStart(event) {
        const grip = event.target.closest('.pz-grip');
        const handle = grip || (event.pointerType === 'mouse' && event.button === 0 && event.target.closest('.pz-pick'));
        if (!handle || drag) return;
        if (grip) event.preventDefault();
        const piece = handle.closest('.pz-piece');
        const from = { piece, type: piece.dataset.card, page: piece.dataset.page, x: event.clientX, y: event.clientY };
        const listeners = {
            pointermove: moving => { if (moving.pointerId === event.pointerId) dragMove(moving, from); },
            pointerup: ending => { if (ending.pointerId === event.pointerId) release(ending); },
            pointercancel: ending => { if (ending.pointerId === event.pointerId) release(ending); }
        };
        const release = ending => {
            Object.entries(listeners).forEach(([name, listener]) => document.removeEventListener(name, listener));
            if (drag) dragEnd(ending.type === 'pointerup');
        };
        Object.entries(listeners).forEach(([name, listener]) => document.addEventListener(name, listener));
    }

    function dragMove(event, from) {
        const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
        if (!drag) {
            if (Math.hypot(dx, dy) < 7) return;
            const { left, top, width, height } = from.piece.getBoundingClientRect();
            const ghost = from.piece.cloneNode(true);
            ghost.classList.add('is-ghost');
            ghost.setAttribute('aria-hidden', 'true');
            ghost.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
            root.append(ghost);
            from.piece.classList.add('is-dragged');
            drag = { ...from, ghost, over: null, side: 0, turning: 0 };
        }
        drag.ghost.style.transform = `translate(${dx}px, ${dy}px) rotate(-1.5deg)`;
        const over = document.elementFromPoint(event.clientX, event.clientY)?.closest('.pz-piece, .pz-free, .pz-empty') || null;
        if (over !== drag.over) {
            drag.over?.classList.remove('is-target');
            drag.over = over === drag.piece ? null : over;
            drag.over?.classList.add('is-target');
        }
        const box = part('screens').getBoundingClientRect();
        const side = event.clientX < box.left + 28 ? -1 : event.clientX > box.right - 28 ? 1 : 0;
        if (side === drag.side) return;
        drag.side = side;
        clearTimeout(drag.turning);
        if (side) drag.turning = setTimeout(turnWhileDragging, 650);
    }

    function turnWhileDragging() {
        const next = current + drag.side;
        if (!screens[next]) return;
        current = next;
        drawPlace();
        drag.turning = setTimeout(turnWhileDragging, 900);
    }

    function dragEnd(dropped) {
        const { type, page: from, over, ghost, piece, turning } = drag;
        clearTimeout(turning);
        ghost.remove();
        piece.classList.remove('is-dragged');
        over?.classList.remove('is-target');
        drag = null;
        // The click that ends the drag must not choose the piece under the pointer.
        const swallow = event => { event.stopPropagation(); event.preventDefault(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 60);
        draw();
        if (!dropped || !over) return;
        const page = openPage();
        const last = page.cards.length - (page.id === from ? 1 : 0);
        carry(type, from, { page, to: over.matches('.pz-piece') ? Number(over.dataset.place) : last });
    }

    // --- Sheets ---

    function openSheet(name, title, content) {
        const box = part('sheet');
        if (!box.open) sheetOpener = focusedKey();
        sheet = name;
        box.classList.toggle('is-question', name === 'conflict');
        box.innerHTML = `<header><h2 id="puzzleSheetTitle">${esc(title)}</h2><button type="button" class="pz-icon" data-do="close" aria-label="Закрити">${icon('close')}</button></header>
            <div class="pz-sheet-body">${content}</div>`;
        if (!box.open) box.showModal();
    }

    function closeSheet() {
        if (part('sheet').open) part('sheet').close();
    }

    function openRows(type) {
        const { model } = DW.compact.read(type);
        const rest = model.total - model.rows.length;
        openSheet('rows', titleOf(type), `<p class="pz-hint">${esc(DW.compact.about(type))}</p><ul class="pz-rows is-full">${model.rows.map(rowMarkup).join('')}</ul>
            ${rest > 0 ? `<p class="pz-hint">І ще ${rest}: тут лише найважливіші.</p>` : ''}`);
    }

    function openAdd() {
        if (!editing) beginEditing();
        const page = openPage();
        const has = new Set(page.cards.map(card => card.type));
        const offered = state().cards.filter(card => card.available && card.kept);
        const free = offered.filter(({ type }) => !has.has(type) && !offered.some(card => card.type === DW.compact.twinOf(type)));
        openSheet('add', `Додати на «${pageName(page)}»`, page.cards.length >= LIMITS.cards ? `<p class="pz-hint">На сторінці вже ${LIMITS.cards} карток. Прибери зайву або зроби нову сторінку.</p>`
            : !free.length ? '<p class="pz-hint">Усе, що тобі доступно, вже на цій сторінці.</p>'
                : `<ul class="pz-choice">${free.map(card => `<li>${icon(DW.compact.read(card.type).icon || 'info')}<div><b>${esc(card.title)}</b><small>${esc(DW.compact.about(card.type))}</small></div>
                    <button type="button" class="pz-button" data-do="take" data-value="${card.type}" aria-label="Додати: ${esc(card.title)}">Додати</button></li>`).join('')}</ul>`);
    }

    function take(type) {
        const page = openPage();
        store.edit(pages => Model.addCard(pages, page.id, { type, size: 's' }));
        closeSheet();
        look(type);
        focusOn(`pick:${page.id}:${type}`);
        say('Додано. Вибери розмір');
    }

    function openPages() {
        openSheet('pages', 'Сторінки', `<ul class="pz-pages" data-part="pageList"></ul>
            <button type="button" class="pz-button" data-do="page-add" data-key="page-add">${icon('plus')}<span>Нова сторінка</span></button>
            <h3>Повернути</h3>
            <button type="button" class="pz-button" data-do="reset" data-key="reset">Як було спочатку</button>
            <div data-part="versions"><p class="pz-hint">Завантажую попередні варіанти…</p></div>
            <h3>Старий дашборд</h3>
            <p class="pz-hint">Він лишається як був. Повернутись до «Пазла» можна будь-коли, сторінки не зникнуть.</p>
            <button type="button" class="pz-button" data-do="classic" data-key="sheet-classic">Відкрити старий дашборд</button>`);
        drawPageList();
        drawVersions();
    }

    function drawPageList() {
        const { pages } = state();
        const button = (command, page, to, sign, label, enabled) => `<button type="button" class="pz-icon" data-do="${command}" data-page="${page.id}" data-value="${to}" data-key="${command}:${sign}:${page.id}"
            aria-label="${label}: ${esc(pageName(page))}" title="${label}"${enabled ? '' : ' disabled'}>${icon(sign)}</button>`;
        put(part('pageList'), pages.map((page, place) => `<li><input type="text" value="${esc(pageName(page))}" maxlength="${LIMITS.name}" data-rename="${page.id}" data-key="name:${page.id}" aria-label="Назва сторінки ${place + 1}">
            ${button('page-move', page, place - 1, 'up', 'Вище', place > 0)}${button('page-move', page, place + 1, 'down', 'Нижче', place < pages.length - 1)}
            ${button('page-remove', page, '', 'close', 'Прибрати сторінку', pages.length > 1)}</li>`).join(''));
        root.querySelector('[data-key="page-add"]').disabled = pages.length >= LIMITS.pages;
    }

    async function drawVersions() {
        const list = await store.versions();
        if (sheet !== 'pages') return;
        // Compared with the pages on the screen: the number of the last save may still be on its way.
        earlier = (list || []).filter(version => !Model.samePages(version.pages, state().pages)).slice(0, 8);
        const when = version => new Date(version.savedAt).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        const about = version => [`сторінок: ${version.pages.length}`, `карток: ${version.pages.reduce((sum, page) => sum + page.cards.length, 0)}`, DEVICES[version.device]?.[1]].filter(Boolean).join(', ');
        put(part('versions'), !list ? '<p class="pz-hint">Попередні варіанти не завантажились.</p>'
            : !earlier.length ? '<p class="pz-hint">Попередніх варіантів ще немає.</p>'
                : `<ul class="pz-choice">${earlier.map((version, place) => `<li><div><b>${esc(when(version))}</b><small>${about(version)}</small></div>
                    <button type="button" class="pz-button" data-do="version" data-value="${place}" aria-label="Повернути варіант: ${esc(when(version))}">Повернути</button></li>`).join('')}</ul>`);
    }

    function askAboutConflict() {
        const { conflict } = state();
        askedAbout = conflict.revision;
        const [where, from] = DEVICES[conflict.device] || ['На іншому пристрої', 'з іншого пристрою'];
        openSheet('conflict', 'Дашборд змінили на іншому пристрої', `<p>${where} о ${DW.compact.kyivTime(conflict.savedAt)} зберегли інший набір, а тут є твої зміни. Що лишити?</p>
            <button type="button" class="pz-button is-main" data-do="resolve" data-value="theirs">Взяти варіант ${from}</button>
            <button type="button" class="pz-button" data-do="resolve" data-value="mine">Лишити мій</button>
            <p class="pz-hint">Другий варіант не зникне: його можна повернути в «Налаштувати», «Сторінки».</p>`);
        drawNotice();
    }

    function rename(input) {
        const id = input.dataset.rename;
        store.edit(pages => Model.renamePage(pages, id, input.value));
        // The list is not drawn anew: the person may be on the way to the next control of it.
        input.value = pageName(state().pages.find(page => page.id === id));
        for (const button of input.parentElement.querySelectorAll('button')) button.setAttribute('aria-label', `${button.title}: ${input.value}`);
    }

    /** Replaces the whole set; it can be undone like any other change. */
    function replaceAll(pages, words) {
        closeSheet();
        if (!store.edit(() => pages)) return say('Це той самий набір');
        goTo(0, { smooth: false });
        say(`${words}. Можна скасувати`);
    }

    const COMMANDS = {
        page: id => goTo(placeOf(id)),
        turn: by => turn(Number(by)),
        refresh,
        retry: type => (type ? loadCard(type, true) : agree()),
        agree,
        save: () => store.save(),
        classic() {
            closeSheet();
            store.finish();
            choose('classic');
        },
        edit: beginEditing,
        finish,
        undo: () => store.undo(),
        pick(_, handle) {
            const { card } = handle.closest('.pz-piece').dataset;
            pick(picked === card ? '' : card);
        },
        move: by => moveBy(picked, Number(by)),
        size(size) {
            const type = picked;
            store.edit(pages => Model.resizeCard(pages, openPage().id, type, size));
            look(type);
        },
        remove: () => removeCard(picked),
        add: openAdd,
        take,
        rows: openRows,
        close: closeSheet,
        pages: openPages,
        'page-add'() {
            const id = Model.ownPageId();
            store.edit(pages => Model.addPage(pages, { id, name: 'Моя сторінка' }));
            goTo(placeOf(id), { smooth: false });
            drawPageList();
            focusOn(`name:${id}`);
            document.activeElement.select?.();
        },
        'page-move'(to, button) {
            store.edit(pages => Model.movePage(pages, button.dataset.page, Number(to)));
            drawPageList();
        },
        'page-remove'(_, button) {
            store.edit(pages => Model.removePage(pages, button.dataset.page));
            drawPageList();
            say('Сторінку прибрано. Можна скасувати');
        },
        reset: () => replaceAll(state().template, 'Повернуто початковий набір'),
        version: place => replaceAll(earlier[place].pages, 'Варіант повернуто'),
        conflict: askAboutConflict,
        async resolve(choice) {
            editing = false;
            closeSheet();
            if (await store.resolve(choice)) say(choice === 'mine' ? 'Лишився варіант із цього пристрою' : 'Взято варіант з іншого пристрою');
        }
    };

    function click(event) {
        if (event.target === part('sheet')) return closeSheet(); // the dark area around a sheet belongs to the dialog
        const button = event.target.closest('[data-do]');
        if (button) COMMANDS[button.dataset.do](button.dataset.value, button);
    }

    function keydown(event) {
        if (part('sheet').open) return;
        const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
        const card = event.target.classList.contains('pz-pick') && event.target.parentElement.dataset.card;
        if (card && by) moveBy(card, by);
        else if (card && event.key === 'Delete') removeCard(card);
        else if (event.target === part('screens') && by && /Left|Right/.test(event.key)) turn(by);
        else if (editing && event.key === 'Escape') {
            if (picked) pick('');
            else finish();
        } else return;
        event.preventDefault();
    }

    // --- The world around ---

    /** Another person, role or business: nothing of the previous one stays on the screen. */
    function contextChanged() {
        if (!window.AppState?.currentUser || owner === ownerNow()) return;
        DW.data.invalidate('all');
        DW.compact.forgetRefusals();
        connect();
        agree();
        if (isShown()) {
            closeSheet();
            draw();
        }
    }

    async function comeBack() {
        if (document.hidden) return;
        await agree();
        tick();
    }

    function listen() {
        for (const name of ['app:user-changed', 'rolePreviewChanged', 'workingRoleChanged', 'permissions:lifecycle', 'timeline:business-context-changed', 'crmBusinessContextChanged',
            'crmBusinessScopeChanged', 'crmBusinessContextHydrated', 'crmBusinessProfileChanged']) window.addEventListener(name, contextChanged);
        window.addEventListener('crm:tasks-updated', () => reload(FED_BY_TASKS));
        window.addEventListener('crm:alerts-updated', () => reload(FED_BY_SIGNALS));
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) store.save({ leaving: true });
            else comeBack();
        });
        window.addEventListener('pageshow', event => { if (event.persisted) comeBack(); });
        window.addEventListener('online', comeBack);
        window.addEventListener('offline', () => { if (isShown()) drawNotice(); });
        document.getElementById('dashboardPuzzleButton')?.addEventListener('click', () => choose('pages'));
    }

    return Object.freeze({ start, isShown });
})();

window.DashboardPuzzle = DashboardPuzzle;
