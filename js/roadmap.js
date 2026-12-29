/**
 * roadmap.js - Full-screen product roadmap drawn as a blueprint of gears.
 *
 * Loaded on demand from the profile menu (js/components/sidebar.js). This file is public, so it holds
 * only the drawing: the text comes from GET /api/roadmap, which the server gives to allowed people.
 * Every item is one tooth of its section gear and one tooth of the big gear.
 */
(function () {
    'use strict';

    const HISTORY_KEY = 'eventGenixRoadmap';
    const ALL = 'all';
    const READY = 'ready';
    const AHEAD = 'ahead';

    const GLYPHS = {
        done: '<circle class="rm-g-solid" cx="12" cy="12" r="10"/><path class="rm-g-cut" d="M7 12.5l3.4 3.4L17 9"/>',
        release: '<circle cx="12" cy="12" r="9"/><path d="M12 17V7.5M8 11l4-4 4 4"/>',
        progress: '<circle cx="12" cy="12" r="9"/><path class="rm-g-solid" d="M12 3a9 9 0 0 1 0 18z"/>',
        planned: '<circle cx="12" cy="12" r="9"/>',
        owner: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.6a2.8 2.8 0 1 1 4 2.5c-.9.5-1.3 1-1.3 1.9M12 16.9v.2"/>',
        idea: '<circle cx="12" cy="12" r="9" stroke-dasharray="3.4 2.9"/>',
        paused: '<circle cx="12" cy="12" r="9"/><path d="M9.7 8.6v6.8M14.3 8.6v6.8"/>'
    };

    const MAX_BYTES = 1024 * 1024; // The server takes no larger request.
    const TOO_LARGE = 'Файл завеликий: карта має бути до 1 МБ. Скоротіть її та спробуйте ще раз.';
    const LOAD_ERROR = 'Не вдалося завантажити карту. Перевірте інтернет і спробуйте ще раз.';
    let data = null;
    let items = [];
    let statusKeys = [];
    const filter = { status: ALL, section: ALL };
    let root = null;
    let returnFocus = null;
    let inerted = [];
    let isOpen = false;

    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
    const isReady = item => Boolean(data.statuses[item.status].ready);
    const readyCount = list => list.filter(isReady).length;
    const byStatus = list => [...list].sort((a, b) => statusKeys.indexOf(a.status) - statusKeys.indexOf(b.status));

    function matchesStatus(item, status) {
        if (status === ALL) return true;
        if (status === READY) return isReady(item);
        if (status === AHEAD) return !isReady(item);
        return item.status === status;
    }

    function glyph(status) {
        return `<svg class="rm-glyph rm-s-${status}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${GLYPHS[status]}</svg>`;
    }

    /** One tooth per item, finished teeth first, so the lit arc is the progress. */
    function gear(list, { size, inner, outer, className = '' }) {
        const center = size / 2;
        const slice = (Math.PI * 2) / list.length;
        const point = (radius, angle) => `${(center + radius * Math.sin(angle)).toFixed(2)} ${(center - radius * Math.cos(angle)).toFixed(2)}`;
        const teeth = byStatus(list).map((item, index) => {
            const middle = slice * (index + 0.5);
            const base = Math.min(slice * 0.4, 0.3);
            const tip = base * 0.72;
            return `<path class="rm-tooth rm-s-${item.status}" d="M${point(inner, middle - base)}L${point(outer, middle - tip)}L${point(outer, middle + tip)}L${point(inner, middle + base)}Z"/>`;
        }).join('');
        const ring = inner - size * 0.035;
        return `<svg class="rm-gear ${className}" viewBox="0 0 ${size} ${size}" aria-hidden="true" focusable="false">`
            + `<g class="rm-gear-turn">${teeth}<circle class="rm-gear-ring" cx="${center}" cy="${center}" r="${ring.toFixed(1)}"/></g></svg>`;
    }

    const smallGear = list => gear(list, { size: 48, inner: 16, outer: 22.5, className: 'rm-gear--small' });

    function formatDate(value) {
        const [year, month, day] = value.split('-');
        return `${day}.${month}.${year}`;
    }

    function plural(count, one, few, many) {
        const tens = count % 100;
        const ones = count % 10;
        if (tens > 10 && tens < 20) return many;
        if (ones === 1) return one;
        return ones > 1 && ones < 5 ? few : many;
    }

    function statusButton(key, label, hint, mark) {
        return `<button type="button" class="rm-chip" data-status="${key}" aria-pressed="${key === filter.status}"${hint ? ` title="${escapeHtml(hint)}"` : ''}>`
            + `${mark}<span class="rm-chip-label">${escapeHtml(label)}</span><span class="rm-chip-count" data-count="${key}"></span></button>`;
    }

    function sectionButton(id, title, list) {
        return `<button type="button" class="rm-nav-item" data-section="${id}" aria-pressed="${id === filter.section}">`
            + `${smallGear(list)}<span class="rm-nav-title">${escapeHtml(title)}</span>`
            + `<span class="rm-nav-count">${readyCount(list)}/${list.length}</span></button>`;
    }

    function topBar(picker = '') {
        return `
            <header class="rm-top">
                <h2 id="rmTitle" class="rm-title" tabindex="-1">Дорожня карта</h2>
                ${picker}
                <button type="button" class="rm-close" aria-label="Закрити дорожню карту">
                    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
            </header>`;
    }

    function messagePage(text, button = '') {
        return `${topBar()}<div class="rm-page"><div class="rm-empty"><p role="status">${escapeHtml(text)}</p>${button}</div></div>`;
    }

    // No "accept" on the field: Android hides files whose type it does not recognize.
    function tools() {
        if (!data.canManage) return '';
        return `<div class="rm-tools">
                <button type="button" class="rm-tool" data-tool="upload">Оновити з файлу</button>
                ${data.hasPrevious ? '<button type="button" class="rm-tool" data-tool="restore">Повернути попередню версію</button>' : ''}
                <p class="rm-tool-note" role="status"></p>
            </div>`;
    }

    function shell() {
        const ready = readyCount(items);
        const percent = Math.round((ready / items.length) * 100);
        return `
            ${topBar(`<label class="rm-picker"><span class="rm-sr">Розділ</span>
                    <select id="rmSection">
                        <option value="${ALL}">Усі розділи</option>
                        ${data.sections.map(section => `<option value="${section.id}">${escapeHtml(section.title)} · ${readyCount(section.items)} з ${section.items.length}</option>`).join('')}
                    </select>
                </label>`)}
            <div class="rm-page">
                <section class="rm-hero" aria-label="Загальний поступ">
                    <div class="rm-dial">
                        ${gear(items, { size: 320, inner: 131, outer: 154, className: 'rm-gear--big' })}
                        <p class="rm-dial-text"><strong>${percent}%</strong><span>${ready} з ${items.length} готово</span></p>
                    </div>
                    <div class="rm-summary">
                        <p class="rm-lead">Кожен зубець шестерні — одна наша фішка. Суцільні вже крутять CRM, порожні ще попереду.</p>
                        <div class="rm-filters" role="group" aria-label="Показати за станом">
                            <div class="rm-switch">
                                ${statusButton(ALL, 'Усе', '', '')}
                                ${statusButton(READY, 'Зроблено', '', '')}
                                ${statusButton(AHEAD, 'Попереду', '', '')}
                            </div>
                            <div class="rm-chips">
                                ${statusKeys.filter(key => !data.statuses[key].ready).map(key => statusButton(key, data.statuses[key].label, data.statuses[key].hint, glyph(key))).join('')}
                            </div>
                        </div>
                        <dl class="rm-stamp">
                            <div><dt>Оновлено</dt><dd>${formatDate(data.updated)}</dd></div>
                            <div><dt>Версія CRM</dt><dd>${escapeHtml(data.version)}</dd></div>
                            <div><dt>Розділів</dt><dd>${data.sections.length}</dd></div>
                        </dl>
                        ${tools()}
                    </div>
                </section>
                <div class="rm-body">
                    <nav class="rm-nav" aria-label="Розділи">
                        ${sectionButton(ALL, 'Усі розділи', items)}
                        ${data.sections.map(section => sectionButton(section.id, section.title, section.items)).join('')}
                    </nav>
                    <div class="rm-list-wrap">
                        <p class="rm-found" role="status"></p>
                        <div class="rm-list"></div>
                    </div>
                </div>
            </div>`;
    }

    function row(item) {
        const status = data.statuses[item.status];
        const version = item.version ? `<span class="rm-version">${escapeHtml(item.version)}</span>` : '';
        return `<li class="rm-item rm-s-${item.status}">${glyph(item.status)}<div>`
            + `<h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.text)}</p>`
            + `<p class="rm-meta"><span class="rm-status">${escapeHtml(status.label)}</span>${version}</p></div></li>`;
    }

    function column(title, list, kind) {
        if (!list.length) return '';
        return `<div class="rm-col rm-col--${kind}"><h4 class="rm-col-title">${title}<span>${list.length}</span></h4>`
            + `<ul>${byStatus(list).map(row).join('')}</ul></div>`;
    }

    function sheet(section) {
        const visible = section.items.filter(item => matchesStatus(item, filter.status));
        if (!visible.length) return '';
        const ready = readyCount(section.items);
        const total = section.items.length;
        const columns = [
            column('Зроблено', visible.filter(isReady), 'ready'),
            column('Попереду', visible.filter(item => !isReady(item)), 'ahead')
        ].filter(Boolean);
        return `<section class="rm-sheet" aria-labelledby="rm-${section.id}">
                <header class="rm-sheet-head">${smallGear(section.items)}<h3 id="rm-${section.id}">${escapeHtml(section.title)}</h3>
                    <p>${ready === total ? 'усе готово' : `${ready} з ${total} готово`}</p></header>
                <div class="rm-cols${columns.length === 1 ? ' rm-cols--single' : ''}">${columns.join('')}</div>
            </section>`;
    }

    function render() {
        const scope = filter.section === ALL ? items : items.filter(item => item.section === filter.section);
        const shown = scope.filter(item => matchesStatus(item, filter.status)).length;
        root.querySelectorAll('[data-status]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.status === filter.status));
        });
        root.querySelectorAll('[data-count]').forEach(node => {
            node.textContent = scope.filter(item => matchesStatus(item, node.dataset.count)).length;
        });
        root.querySelectorAll('[data-section]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.section === filter.section));
        });
        root.querySelector('#rmSection').value = filter.section;
        root.querySelector('.rm-found').textContent = `${shown} ${plural(shown, 'пункт', 'пункти', 'пунктів')}`;
        const html = data.sections
            .filter(section => filter.section === ALL || section.id === filter.section)
            .map(sheet).join('');
        root.querySelector('.rm-list').innerHTML = html || `<div class="rm-empty"><p>У цьому розділі таких пунктів немає.</p>
            <button type="button" class="rm-reset">Показати всі пункти</button></div>`;
    }

    function setFilter(change) {
        Object.assign(filter, change);
        render();
        const list = root.querySelector('.rm-list-wrap');
        const topBar = root.querySelector('.rm-top').offsetHeight;
        // Deep in a long list a new filter would otherwise leave the reader past its end.
        if (list.getBoundingClientRect().top < topBar) root.scrollTop += list.getBoundingClientRect().top - topBar;
    }

    function onClick(event) {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.matches('.rm-close')) close();
        else if (button.dataset.tool) onTool(button.dataset.tool);
        else if (button.matches('.rm-reset')) {
            setFilter({ status: ALL, section: ALL });
            root.querySelector(`[data-status="${ALL}"]`).focus({ preventScroll: true });
        }
        else if (button.dataset.status) setFilter({ status: button.dataset.status === filter.status ? ALL : button.dataset.status });
        else if (button.dataset.section) setFilter({ section: button.dataset.section });
    }

    function onKeydown(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...root.querySelectorAll('button, select')].filter(node => !node.disabled && node.getClientRects().length);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        const outside = !root.contains(active) || !focusable.includes(active);
        if (event.shiftKey && (active === first || outside)) {
            event.preventDefault();
            last?.focus();
        } else if (!event.shiftKey && (active === last || !root.contains(active))) {
            event.preventDefault();
            first?.focus();
        }
    }

    async function request(path = '', options = {}) {
        const business = window.CrmBusinessContext?.current?.();
        const url = `/api/roadmap${path}${business ? `?businessContext=${encodeURIComponent(business)}` : ''}`;
        const headers = {
            ...(typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {}),
            ...(options.body ? { 'Content-Type': 'application/json' } : {})
        };
        const send = typeof apiFetchWithAuthRetry === 'function' ? apiFetchWithAuthRetry : fetch;
        const response = await send(url, { ...options, headers });
        const payload = await response?.json().catch(() => null);
        if (!response?.ok || !payload?.success) {
            const failure = new Error(response?.status === 403 ? 'Дорожня карта вам недоступна.' : payload?.error || LOAD_ERROR);
            failure.denied = response?.status === 403;
            throw failure;
        }
        return payload;
    }

    /** Puts an answer of the server on the screen; the person may have closed the roadmap meanwhile. */
    function show(payload) {
        data = payload.roadmap ? { ...payload.roadmap, ...payload } : null;
        statusKeys = Object.keys(payload.statuses);
        items = data ? data.sections.flatMap(section => section.items.map(item => ({ ...item, section: section.id }))) : [];
        Object.assign(filter, { status: ALL, section: ALL });
        if (data) {
            root.innerHTML = shell();
            render();
        } else {
            root.innerHTML = messagePage('Карти в CRM ще немає.', payload.canManage
                ? '<button type="button" class="rm-reset" data-tool="upload">Завантажити файл карти</button><p class="rm-tool-note" role="status"></p>' : '');
        }
        root.scrollTop = 0;
        root.querySelector('#rmTitle').focus({ preventScroll: true });
    }

    async function load() {
        const opened = root;
        try {
            const payload = await request();
            if (root === opened) show(payload);
        } catch (error) {
            if (root !== opened) return;
            root.innerHTML = messagePage(error.denied ? error.message : LOAD_ERROR,
                error.denied ? '' : '<button type="button" class="rm-reset" data-tool="reload">Спробувати ще раз</button>');
            root.querySelector('#rmTitle').focus({ preventScroll: true });
        }
    }

    function note(text) {
        const place = root.querySelector('.rm-tool-note');
        if (place) place.textContent = text;
    }

    async function change(path, options, doneText) {
        const opened = root;
        const buttons = [...root.querySelectorAll('[data-tool]')];
        buttons.forEach(button => { button.disabled = true; });
        note('Зберігаємо…');
        try {
            const payload = await request(path, options);
            if (root !== opened) return;
            show(payload);
            note(doneText);
        } catch (error) {
            if (root !== opened) return;
            buttons.forEach(button => { button.disabled = false; });
            note(error.message || LOAD_ERROR);
            buttons[0]?.focus({ preventScroll: true });
        }
    }

    function chooseFile() {
        const opened = root;
        const input = document.createElement('input');
        input.type = 'file';
        input.hidden = true;
        input.addEventListener('change', async () => {
            const file = input.files[0];
            input.remove();
            if (!file) return;
            // Spaces and line breaks are not sent, so only a file far over the limit is refused unread.
            if (file.size > MAX_BYTES * 10) return note(TOO_LARGE);
            let roadmap = null;
            try { roadmap = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); } catch { /* Not a roadmap file. */ }
            if (root !== opened) return;
            if (!roadmap) return note('Це не файл дорожньої карти.');
            const body = JSON.stringify(roadmap);
            if (new Blob([body]).size > MAX_BYTES) note(TOO_LARGE);
            else change('', { method: 'PUT', body }, 'Карту оновлено.');
        });
        root.append(input);
        input.click();
    }

    function onTool(tool) {
        if (tool === 'upload') chooseFile();
        else if (tool === 'restore') change('/restore', { method: 'POST' }, 'Показано попередню версію. Та сама кнопка поверне назад.');
        else {
            root.innerHTML = messagePage('Завантажуємо карту…');
            load();
        }
    }

    function onPopState(event) {
        // This step only closes the roadmap: the page under it must not react.
        event.stopImmediatePropagation();
        teardown();
    }

    function teardown() {
        if (!isOpen) return;
        isOpen = false;
        window.removeEventListener('popstate', onPopState, true);
        document.removeEventListener('keydown', onKeydown, true);
        inerted.forEach(node => { node.inert = false; });
        inerted = [];
        root.remove();
        root = null;
        data = null;
        items = [];
        if (returnFocus?.isConnected && returnFocus !== document.body) returnFocus.focus({ preventScroll: true });
        returnFocus = null;
    }

    function close() {
        if (!isOpen) return;
        // The browser Back button and the close button share one path, so no spare entry is left.
        if (history.state?.[HISTORY_KEY]) history.back();
        else teardown();
    }

    function open({ opener = null } = {}) {
        if (isOpen) return;
        isOpen = true;
        returnFocus = opener || document.activeElement;
        Object.assign(filter, { status: ALL, section: ALL });
        root = document.createElement('div');
        root.id = 'roadmap';
        root.className = 'roadmap';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'rmTitle');
        root.innerHTML = messagePage('Завантажуємо карту…');
        inerted = [...document.body.children].filter(node => !node.inert && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(node.tagName));
        inerted.forEach(node => { node.inert = true; });
        document.body.appendChild(root);
        root.addEventListener('click', onClick);
        root.addEventListener('change', event => {
            if (event.target.id === 'rmSection') setFilter({ section: event.target.value });
        });
        document.addEventListener('keydown', onKeydown, true);
        history.pushState({ ...(history.state || {}), [HISTORY_KEY]: true }, '');
        window.addEventListener('popstate', onPopState, true);
        root.querySelector('#rmTitle').focus({ preventScroll: true });
        load();
    }

    window.EventGenixRoadmapView = Object.freeze({ open, close });
})();
