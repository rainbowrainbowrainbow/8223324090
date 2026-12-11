/**
 * js/hr-team/ui-controls.js — shared controls of the Team section and the staff card.
 *
 * Classic script, global HrTeamUi (stream E, direction A «Реєстр»,
 * docs/audits/team-section-2026-12-10/DESIGN_DIRECTION.md). Styles live in
 * css/hr-team/base.css.
 *
 * Every control keeps the native element as the value holder: its id, name, value,
 * disabled state and input/change events stay exactly as before, so dirty scopes,
 * save payloads and tests that address fields by id keep working.
 */
(function initHrTeamUi(global) {
    'use strict';

    const SCOPE_ROOT_IDS = ['tab-team', 'staffEditModal'];
    // Not enhanced: the hidden legacy payroll editor (TEAM-006, Red) and the creation
    // dialog, which stream A owns (its smoke tabs straight into the native date).
    const SKIP_SELECTOR = '[data-legacy-payroll-scheme-editor], #hrCreateStaffDialog, [data-ht-skip]';

    const MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень',
        'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
    const MONTHS_GENITIVE = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
        'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
    const MONTHS_SHORT = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
    const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];

    // 24px viewBox, stroke icons. The first twelve replace the emoji of the Team
    // form dialogs (TEAM-031); the rest are utility icons of the controls.
    const ICONS = {
        lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
        calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01"/>',
        money: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6.5 9.5v.01M17.5 14.5v.01"/>',
        repeat: '<path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3"/><path d="M20 13v2a3 3 0 0 1-3 3H5l3 3"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
        timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4M9 2h6"/>',
        briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
        undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
        cap: '<path d="M2 9l10-5 10 5-10 5-10-5z"/><path d="M6 11v5c3 2 9 2 12 0v-5"/>',
        target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
        calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
        chevron: '<path d="m6 9 6 6 6-6"/>',
        upload: '<path d="M12 16V4M6 10l6-6 6 6"/><path d="M4 20h16"/>',
        file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
        close: '<path d="M6 6l12 12M18 6 6 18"/>',
        more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
        warning: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17v.5"/>',
        check: '<path d="m5 12 5 5 9-10"/>',
        search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        prev: '<path d="m15 6-6 6 6 6"/>',
        next: '<path d="m9 6 6 6-6 6"/>'
    };

    const STATUS_TONES = new Set(['ok', 'info', 'muted', 'warn', 'danger']);
    const hasDom = typeof document !== 'undefined' && typeof HTMLInputElement !== 'undefined';
    const inputValueDescriptor = hasDom ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') : null;

    function escapeText(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[char]));
    }

    function icon(name, options = {}) {
        const body = ICONS[name];
        if (!body) return '';
        const label = String(options.label || '').trim();
        const a11y = label ? `role="img" aria-label="${escapeText(label)}"` : 'aria-hidden="true" focusable="false"';
        const extra = options.className ? ` ${escapeText(options.className)}` : '';
        return `<svg class="ht-icon${extra}" viewBox="0 0 24 24" ${a11y}>${body}</svg>`;
    }

    function status(tone, text) {
        const safeTone = STATUS_TONES.has(tone) ? tone : 'muted';
        return `<span class="ht-status" data-tone="${safeTone}">${escapeText(text)}</span>`;
    }

    function attention(items = []) {
        const list = (Array.isArray(items) ? items : []).map(item => String(item || '').trim()).filter(Boolean);
        if (!list.length) return '';
        const label = `Увага: ${list.join(', ')}`;
        return `<span class="ht-attention" role="img" aria-label="${escapeText(label)}" title="${escapeText(list.join('\n'))}">${list.length}</span>`;
    }

    // ---------- dates ----------

    const pad = number => String(number).padStart(2, '0');

    function isoFromParts(year, month, day) {
        return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
    }

    function partsFromIso(iso) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        if (!match) return null;
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const check = new Date(year, month - 1, day);
        if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
        return { year, month, day };
    }

    // 2026-03-14 -> 14.03.2026
    function formatDate(iso) {
        const parts = partsFromIso(iso);
        return parts ? `${pad(parts.day)}.${pad(parts.month)}.${parts.year}` : '';
    }

    // 14.03.2026 (also 14/03/2026, 14-03-2026, 14032026) -> 2026-03-14, otherwise ''
    function parseDate(text) {
        const raw = String(text || '').trim();
        let match = /^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})$/.exec(raw);
        if (!match && /^\d{8}$/.test(raw)) match = [raw, raw.slice(0, 2), raw.slice(2, 4), raw.slice(4)];
        if (!match) return '';
        const iso = isoFromParts(Number(match[3]), Number(match[2]), Number(match[1]));
        return partsFromIso(iso) ? iso : '';
    }

    // 2026-12 -> грудень 2026
    function formatMonth(value) {
        const match = /^(\d{4})-(\d{2})$/.exec(String(value || ''));
        if (!match) return '';
        const month = Number(match[2]);
        return month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${match[1]}` : '';
    }

    function todayIso() {
        const now = new Date();
        return isoFromParts(now.getFullYear(), now.getMonth() + 1, now.getDate());
    }

    function setNativeValue(native, value) {
        if (inputValueDescriptor) inputValueDescriptor.set.call(native, value);
        else native.value = value;
    }

    function getNativeValue(native) {
        return inputValueDescriptor ? inputValueDescriptor.get.call(native) : native.value;
    }

    function commitNative(native, value) {
        if (getNativeValue(native) === value) return;
        setNativeValue(native, value);
        native.dispatchEvent(new Event('input', { bubbles: true }));
        native.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function fieldLabel(native) {
        const own = native.getAttribute('aria-label');
        if (own) return own;
        const label = native.labels && native.labels[0];
        if (!label) return '';
        const clone = label.cloneNode(true);
        clone.querySelectorAll('input, select, textarea, button, .ht-cal').forEach(node => node.remove());
        return clone.textContent.replace(/\s+/g, ' ').replace(/\*/g, '').trim();
    }

    function wrapNative(native, className) {
        const wrapper = document.createElement('span');
        wrapper.className = className;
        native.parentNode.insertBefore(wrapper, native);
        wrapper.appendChild(native);
        native.classList.add('ht-native');
        native.tabIndex = -1;
        native.setAttribute('aria-hidden', 'true');
        return wrapper;
    }

    // Keep the visible part in step with the native field: programmatic .value,
    // disabled/hidden/required changes and Playwright-style fills.
    function observeNative(native, wrapper, render, syncState) {
        Object.defineProperty(native, 'value', {
            configurable: true,
            get() { return getNativeValue(this); },
            set(value) { setNativeValue(this, value); render(); }
        });
        native.addEventListener('input', render);
        native.addEventListener('change', render);
        if (typeof MutationObserver === 'function') {
            new MutationObserver(syncState).observe(native, {
                attributes: true,
                attributeFilter: ['disabled', 'hidden', 'required', 'readonly', 'min', 'max', 'aria-invalid', 'aria-describedby']
            });
        }
        // A click on the field label must reach the visible control.
        Array.from(native.labels || []).forEach(label => {
            label.addEventListener('click', event => {
                if (wrapper.contains(event.target)) return;
                event.preventDefault();
                wrapper.querySelector('.ht-date-text, .ht-month-text')?.focus();
            });
        });
        // Code that focuses the native field (validation, restore) lands on the visible one.
        native.addEventListener('focus', () => {
            const visible = wrapper.querySelector('.ht-date-text, .ht-month-text');
            if (visible && !visible.disabled) visible.focus();
        });
    }

    // ---------- calendar popover ----------

    let openPicker = null;
    const PROXY_HANDLERS = new WeakMap();

    // The visible date text is not a data field: its input/change events stop at the
    // window (capture) so dirty scopes and the unsaved-changes guard only ever see the
    // native field, which receives input + change when a full date is committed.
    function bindProxyEvents() {
        if (bindProxyEvents.bound || !hasDom) return;
        bindProxyEvents.bound = true;
        ['input', 'change'].forEach(type => global.addEventListener(type, event => {
            const handlers = PROXY_HANDLERS.get(event.target);
            if (!handlers) return;
            event.stopPropagation();
            handlers[type](event);
        }, true));
    }

    function closePicker(options = {}) {
        if (!openPicker) return;
        const { popover, trigger } = openPicker;
        popover.hidden = true;
        popover.innerHTML = '';
        trigger.setAttribute('aria-expanded', 'false');
        openPicker = null;
        if (options.restoreFocus) trigger.focus();
    }

    function bindGlobalPickerClose() {
        if (bindGlobalPickerClose.bound || !hasDom) return;
        bindGlobalPickerClose.bound = true;
        document.addEventListener('pointerdown', event => {
            if (openPicker && !openPicker.wrapper.contains(event.target)) closePicker();
        }, true);
        document.addEventListener('focusin', event => {
            if (openPicker && !openPicker.wrapper.contains(event.target)) closePicker();
        });
    }

    function placePopover(popover, wrapper) {
        popover.classList.remove('is-end');
        const box = wrapper.getBoundingClientRect();
        const width = Math.min(324, (global.innerWidth || 1024) - 32);
        if (box.left + width > (global.innerWidth || 1024) - 16) popover.classList.add('is-end');
    }

    function renderDayGrid(state) {
        const { popover, view, selected, min, max } = state;
        const first = new Date(view.year, view.month - 1, 1);
        const lead = (first.getDay() + 6) % 7;
        const days = new Date(view.year, view.month, 0).getDate();
        const today = todayIso();
        const cells = WEEKDAYS.map(day => `<span class="ht-cal-weekday" aria-hidden="true">${day}</span>`);
        for (let i = 0; i < lead; i += 1) cells.push('<span aria-hidden="true"></span>');
        for (let day = 1; day <= days; day += 1) {
            const iso = isoFromParts(view.year, view.month, day);
            const outOfRange = (min && iso < min) || (max && iso > max);
            cells.push(`<button type="button" class="ht-cal-day${iso === today ? ' is-today' : ''}" data-value="${iso}"
                aria-label="${day} ${MONTHS_GENITIVE[view.month - 1]} ${view.year}" aria-pressed="${iso === selected}"
                tabindex="-1"${outOfRange ? ' disabled' : ''}>${day}</button>`);
        }
        popover.innerHTML = `<div class="ht-cal-head">
                <button type="button" data-step="-1" aria-label="Попередній місяць">${icon('prev')}</button>
                <span aria-live="polite">${MONTHS[view.month - 1]} ${view.year}</span>
                <button type="button" data-step="1" aria-label="Наступний місяць">${icon('next')}</button>
            </div>
            <div class="ht-cal-grid">${cells.join('')}</div>
            <div class="ht-cal-foot">
                <button type="button" data-action="today">Сьогодні</button>
                <button type="button" data-action="clear">Очистити</button>
            </div>`;
    }

    function renderMonthGrid(state) {
        const { popover, view, selected, min, max } = state;
        const now = new Date();
        const current = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
        const cells = MONTHS_SHORT.map((short, index) => {
            const value = `${view.year}-${pad(index + 1)}`;
            const outOfRange = (min && value < min) || (max && value > max);
            return `<button type="button" class="ht-cal-month${value === current ? ' is-today' : ''}" data-value="${value}"
                aria-label="${MONTHS[index]} ${view.year}" aria-pressed="${value === selected}" tabindex="-1"${outOfRange ? ' disabled' : ''}>${short}</button>`;
        });
        popover.innerHTML = `<div class="ht-cal-head">
                <button type="button" data-step="-1" aria-label="Попередній рік">${icon('prev')}</button>
                <span aria-live="polite">${view.year}</span>
                <button type="button" data-step="1" aria-label="Наступний рік">${icon('next')}</button>
            </div>
            <div class="ht-cal-grid is-months">${cells.join('')}</div>
            <div class="ht-cal-foot">
                <button type="button" data-action="today">Поточний місяць</button>
                <button type="button" data-action="clear">Очистити</button>
            </div>`;
    }

    function focusPickerCell(state, preferred) {
        const cells = Array.from(state.popover.querySelectorAll('.ht-cal-day:not(:disabled), .ht-cal-month:not(:disabled)'));
        const target = cells.find(cell => cell.dataset.value === preferred)
            || cells.find(cell => cell.getAttribute('aria-pressed') === 'true')
            || cells.find(cell => cell.classList.contains('is-today'))
            || cells[0];
        cells.forEach(cell => { cell.tabIndex = cell === target ? 0 : -1; });
        target?.focus();
    }

    function openCalendar(control) {
        const { native, wrapper, trigger, mode } = control;
        if (native.disabled || native.readOnly) return;
        if (openPicker && openPicker.trigger === trigger) { closePicker({ restoreFocus: true }); return; }
        closePicker();
        bindGlobalPickerClose();
        const value = getNativeValue(native);
        const base = mode === 'month'
            ? (/^\d{4}-\d{2}$/.test(value) ? value : todayIso().slice(0, 7))
            : (partsFromIso(value) ? value : todayIso());
        const state = {
            ...control,
            popover: control.popover,
            selected: value,
            min: native.getAttribute('min') || '',
            max: native.getAttribute('max') || '',
            view: { year: Number(base.slice(0, 4)), month: Number(base.slice(5, 7)) }
        };
        const render = preferred => {
            if (mode === 'month') renderMonthGrid(state); else renderDayGrid(state);
            focusPickerCell(state, preferred);
        };
        state.popover.onclick = event => {
            const stepButton = event.target.closest('[data-step]');
            if (stepButton) {
                const step = Number(stepButton.dataset.step);
                if (mode === 'month') state.view.year += step;
                else {
                    const next = new Date(state.view.year, state.view.month - 1 + step, 1);
                    state.view = { year: next.getFullYear(), month: next.getMonth() + 1 };
                }
                render();
                state.popover.querySelector(`[data-step="${step}"]`)?.focus();
                return;
            }
            const action = event.target.closest('[data-action]')?.dataset.action;
            if (action === 'clear') { commitNative(native, ''); closePicker({ restoreFocus: true }); return; }
            if (action === 'today') {
                const today = mode === 'month' ? todayIso().slice(0, 7) : todayIso();
                if ((state.min && today < state.min) || (state.max && today > state.max)) return;
                commitNative(native, today);
                closePicker({ restoreFocus: true });
                return;
            }
            const cell = event.target.closest('[data-value]');
            if (cell && !cell.disabled) {
                commitNative(native, cell.dataset.value);
                closePicker({ restoreFocus: true });
            }
        };
        state.popover.onkeydown = event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePicker({ restoreFocus: true }); return; }
            const cell = event.target.closest('[data-value]');
            if (!cell) return;
            const moves = mode === 'month'
                ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }
                : { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
            let delta = moves[event.key];
            if (event.key === 'PageUp') delta = mode === 'month' ? -12 : 'prev';
            if (event.key === 'PageDown') delta = mode === 'month' ? 12 : 'next';
            if (delta === undefined) return;
            event.preventDefault();
            let targetValue;
            if (mode === 'month') {
                const [year, month] = cell.dataset.value.split('-').map(Number);
                const next = new Date(year, month - 1 + delta, 1);
                targetValue = `${next.getFullYear()}-${pad(next.getMonth() + 1)}`;
                state.view.year = next.getFullYear();
            } else {
                const parts = partsFromIso(cell.dataset.value);
                const next = delta === 'prev' || delta === 'next'
                    ? new Date(parts.year, parts.month - 1 + (delta === 'prev' ? -1 : 1), parts.day)
                    : new Date(parts.year, parts.month - 1, parts.day + delta);
                targetValue = isoFromParts(next.getFullYear(), next.getMonth() + 1, next.getDate());
                state.view = { year: next.getFullYear(), month: next.getMonth() + 1 };
            }
            render(targetValue);
        };
        state.popover.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        placePopover(state.popover, wrapper);
        openPicker = { popover: state.popover, trigger, wrapper };
        render(value);
    }

    function createPopover(wrapper, label) {
        const popover = document.createElement('div');
        popover.className = 'ht-cal';
        popover.hidden = true;
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-label', label ? `Календар: ${label}` : 'Календар');
        wrapper.appendChild(popover);
        return popover;
    }

    // ---------- date ----------

    function enhanceDate(native) {
        if (!hasDom || !native || native.dataset.htEnhanced) return native;
        native.dataset.htEnhanced = 'date';
        const label = fieldLabel(native);
        const wrapper = wrapNative(native, 'ht-date');
        const text = document.createElement('input');
        text.type = 'text';
        text.className = 'ht-date-text';
        text.inputMode = 'numeric';
        text.autocomplete = 'off';
        text.placeholder = 'дд.мм.рррр';
        text.maxLength = 10;
        if (label) text.setAttribute('aria-label', label);
        text.dataset.htProxy = 'date';
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'ht-picker-btn';
        trigger.setAttribute('aria-label', label ? `Обрати дату: ${label}` : 'Обрати дату');
        trigger.setAttribute('aria-haspopup', 'dialog');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.innerHTML = icon('calendar');
        wrapper.append(text, trigger);
        const popover = createPopover(wrapper, label);

        const render = () => {
            const shown = formatDate(getNativeValue(native));
            if (document.activeElement !== text || parseDate(text.value) !== getNativeValue(native)) text.value = shown;
            text.removeAttribute('aria-invalid');
        };
        const syncState = () => {
            text.disabled = native.disabled;
            trigger.disabled = native.disabled || native.readOnly;
            text.readOnly = native.readOnly;
            text.required = native.required;
            wrapper.hidden = native.hidden;
            const describedBy = native.getAttribute('aria-describedby');
            if (describedBy) text.setAttribute('aria-describedby', describedBy); else text.removeAttribute('aria-describedby');
            if (native.getAttribute('aria-invalid') === 'true') text.setAttribute('aria-invalid', 'true');
            if (native.disabled && openPicker?.trigger === trigger) closePicker();
        };
        const commitText = () => {
            const raw = text.value.trim();
            if (!raw) { commitNative(native, ''); return; }
            const iso = parseDate(raw);
            const min = native.getAttribute('min');
            const max = native.getAttribute('max');
            if (!iso || (min && iso < min) || (max && iso > max)) {
                text.setAttribute('aria-invalid', 'true');
                return;
            }
            commitNative(native, iso);
            text.value = formatDate(iso);
        };
        // Typing in the text field is handled by the capture listener in
        // bindProxyEvents(), so only the committed native value reaches dirty tracking.
        PROXY_HANDLERS.set(text, { change: commitText, input: event => {
            // Auto-insert dots while typing digits: 14032026 -> 14.03.2026
            if (event.inputType && event.inputType.startsWith('delete')) return;
            const digits = text.value.replace(/\D/g, '').slice(0, 8);
            const formatted = digits.length > 4
                ? `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`
                : digits.length > 2 ? `${digits.slice(0, 2)}.${digits.slice(2)}` : digits;
            if (/^[\d.]*$/.test(text.value)) text.value = formatted;
            text.removeAttribute('aria-invalid');
            if (formatted.length === 10 && parseDate(formatted)) commitText();
        } });
        bindProxyEvents();
        text.addEventListener('blur', () => {
            commitText();
            if (text.getAttribute('aria-invalid') !== 'true') render();
        });
        text.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); commitText(); }
            if (event.key === 'ArrowDown' && event.altKey) { event.preventDefault(); openCalendar(control); }
        });
        const control = { native, wrapper, trigger, popover, mode: 'date' };
        trigger.addEventListener('click', () => openCalendar(control));
        observeNative(native, wrapper, render, syncState);
        syncState();
        render();
        return native;
    }

    // ---------- month ----------

    function enhanceMonth(native) {
        if (!hasDom || !native || native.dataset.htEnhanced) return native;
        native.dataset.htEnhanced = 'month';
        const label = fieldLabel(native);
        const wrapper = wrapNative(native, 'ht-month');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ht-month-text';
        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-expanded', 'false');
        const trigger = document.createElement('span');
        trigger.className = 'ht-picker-btn';
        trigger.setAttribute('aria-hidden', 'true');
        trigger.innerHTML = icon('calendar');
        wrapper.append(button, trigger);
        const popover = createPopover(wrapper, label);
        const control = { native, wrapper, trigger: button, popover, mode: 'month' };

        const render = () => {
            const text = formatMonth(getNativeValue(native));
            button.textContent = text;
            button.setAttribute('aria-label', `${label || 'Місяць'}: ${text || 'не обрано'}`);
        };
        const syncState = () => {
            button.disabled = native.disabled || native.readOnly;
            wrapper.hidden = native.hidden;
            const describedBy = native.getAttribute('aria-describedby');
            if (describedBy) button.setAttribute('aria-describedby', describedBy); else button.removeAttribute('aria-describedby');
            if (button.disabled && openPicker?.trigger === button) closePicker();
        };
        button.addEventListener('click', () => openCalendar(control));
        observeNative(native, wrapper, render, syncState);
        syncState();
        render();
        return native;
    }

    // ---------- file ----------

    function enhanceFile(native) {
        if (!hasDom || !native || native.dataset.htEnhanced) return native;
        native.dataset.htEnhanced = 'file';
        const isImage = /^image\//.test(String(native.accept || '').split(',')[0].trim());
        const wrapper = document.createElement('span');
        wrapper.className = 'ht-file';
        native.parentNode.insertBefore(wrapper, native);
        wrapper.innerHTML = `<span class="ht-file-icon">${icon(isImage ? 'upload' : 'file')}</span>
            <span class="ht-file-text" aria-hidden="true"><span class="ht-file-title"></span><span class="ht-file-hint"></span></span>`;
        wrapper.insertBefore(native, wrapper.firstChild);
        native.classList.add('ht-native');
        const title = wrapper.querySelector('.ht-file-title');
        const hint = wrapper.querySelector('.ht-file-hint');
        const emptyTitle = isImage ? 'Перетягніть фото або <u>оберіть файл</u>' : 'Перетягніть файл або <u>оберіть на компʼютері</u>';

        const render = () => {
            const files = Array.from(native.files || []);
            if (!files.length) {
                title.innerHTML = emptyTitle;
                hint.textContent = native.multiple ? 'Можна кілька файлів' : 'Файл ще не обрано';
            } else {
                title.textContent = files.length === 1 ? files[0].name : `Обрано файлів: ${files.length}`;
                hint.textContent = 'Натисніть, щоб обрати інший';
            }
        };
        const syncState = () => {
            wrapper.classList.toggle('is-disabled', native.disabled);
            wrapper.hidden = native.hidden;
        };
        Object.defineProperty(native, 'value', {
            configurable: true,
            get() { return getNativeValue(this); },
            set(value) { setNativeValue(this, value); render(); }
        });
        native.addEventListener('change', render);
        native.addEventListener('input', render);
        ['dragenter', 'dragover'].forEach(type => wrapper.addEventListener(type, () => {
            if (!native.disabled) wrapper.classList.add('is-dragover');
        }));
        ['dragleave', 'drop'].forEach(type => wrapper.addEventListener(type, () => wrapper.classList.remove('is-dragover')));
        if (typeof MutationObserver === 'function') {
            new MutationObserver(syncState).observe(native, { attributes: true, attributeFilter: ['disabled', 'hidden'] });
        }
        syncState();
        render();
        return native;
    }

    // ---------- select ----------

    // Selects stay fully native (keyboard, screen readers, mobile pickers); base.css
    // draws the field, the chevron and theme-aware options. The class marks them as done.
    function enhanceSelect(select) {
        if (!hasDom || !select || select.multiple) return select;
        select.classList.add('ht-select');
        return select;
    }

    // ---------- enhance ----------

    function shouldSkip(element) {
        if (!element || element.dataset.htEnhanced || element.closest(SKIP_SELECTOR)) return true;
        // Hidden file inputs are triggered by their own buttons (Excel import).
        return element.type === 'file' && element.hidden;
    }

    function enhance(root) {
        if (!hasDom || !root || typeof root.querySelectorAll !== 'function') return;
        const candidates = root.matches?.('input, select') ? [root] : [];
        candidates.push(...root.querySelectorAll('input[type="date"], input[type="month"], input[type="file"], select'));
        candidates.forEach(element => {
            if (element.matches('select')) {
                if (!element.multiple && !element.closest(SKIP_SELECTOR)) enhanceSelect(element);
                return;
            }
            if (shouldSkip(element)) return;
            if (element.type === 'date') enhanceDate(element);
            else if (element.type === 'month') enhanceMonth(element);
            else if (element.type === 'file') enhanceFile(element);
        });
    }

    function observeRoot(root) {
        if (!root || root.dataset.htObserved) return;
        root.dataset.htObserved = 'true';
        enhance(root);
    }

    // One document observer: enhances fields added inside a scope root and picks up
    // scope roots that appear later (harnesses and lazily mounted markup).
    function init() {
        SCOPE_ROOT_IDS.forEach(id => observeRoot(document.getElementById(id)));
        if (init.observing || typeof MutationObserver !== 'function') return;
        init.observing = true;
        const rootSelector = SCOPE_ROOT_IDS.map(id => `#${id}`).join(', ');
        new MutationObserver(records => {
            records.forEach(record => record.addedNodes.forEach(node => {
                if (node.nodeType !== 1 || node.closest('.ht-date, .ht-month, .ht-file, .ht-cal')) return;
                if (node.parentElement?.closest(rootSelector)) { enhance(node); return; }
                if (node.matches(rootSelector)) observeRoot(node);
                node.querySelectorAll(rootSelector).forEach(observeRoot);
            }));
        }).observe(document.documentElement, { childList: true, subtree: true });
    }

    const api = {
        ICONS,
        MONTHS,
        MONTHS_GENITIVE,
        icon,
        status,
        attention,
        formatDate,
        parseDate,
        formatMonth,
        enhance,
        enhanceDate,
        enhanceMonth,
        enhanceFile,
        enhanceSelect,
        closePicker,
        init
    };
    global.HrTeamUi = api;

    if (hasDom) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
        else init();
    }
})(typeof window !== 'undefined' ? window : globalThis);
