/**
 * js/dashboard-widgets/announcements.js — «Оголошення»: internal team announcements (dashboard П-5 = C, D-06).
 *
 * Reads the `announcements` widget payload (services/teamAnnouncements.js): live posts for my roles in the
 * active business, pinned first, «Ще N →». Publishers (registry action `team.announcements.publish`,
 * creator + hr by default; the server sends `canPublish`) get «Нове оголошення» (one shared modal:
 * title, text, audience by role, start/end) and «В архів». Loaded after ambient.js, so this renderer
 * replaces the legacy one registered there.
 *
 * Extension point (Q-A): `data.sections` (read-only extra sections such as a park speaker block) is
 * rendered by `renderSection` once the server sends any; today it is always empty.
 */
(function initDashboardAnnouncementsWidget(global) {
    'use strict';

    const DW = global.DashboardWidgets = global.DashboardWidgets || {};
    const { escapeHtml, scopedApiUrl } = DW.util;

    const WIDGET_TYPE = 'announcements';
    const PUBLISH_ACTION = 'team.announcements.publish';
    const API_PATH = '/api/team-announcements';
    const BODY_PREVIEW_CHARS = 220;
    const MODAL_ID = 'teamAnnouncementModal';
    const LIST_MODAL_ID = 'teamAnnouncementListModal';

    const state = {
        actions: 'DashboardPage',
        lastFocus: null,
        audienceOptions: null,
        limits: { titleMax: 160, bodyMax: 4000 },
        submitting: false
    };

    // ── helpers ─────────────────────────────────────────────

    function authHeaders(json) {
        const headers = { Authorization: 'Bearer ' + (global.localStorage?.getItem('pzp_token') || '') };
        if (json) headers['Content-Type'] = 'application/json';
        return headers;
    }

    async function apiJson(path, options = {}) {
        const response = await global.fetch(scopedApiUrl(path), {
            method: options.method || 'GET',
            headers: authHeaders(Boolean(options.body)),
            body: options.body ? JSON.stringify(options.body) : undefined
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.success === false) {
            const error = new Error(payload.error || (response.status === 403 ? 'Недостатньо прав' : 'Помилка сервера'));
            error.status = response.status;
            error.code = payload.code || null;
            error.details = Array.isArray(payload.details) ? payload.details : [];
            throw error;
        }
        return payload;
    }

    function notify(message, type = 'success') {
        if (typeof global.showNotification === 'function') global.showNotification(message, type);
    }

    function formatDay(iso) {
        if (!iso) return '';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        return date.toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', timeZone: 'Europe/Kyiv' });
    }

    function formatDateTime(iso) {
        if (!iso) return '';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        return date.toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
    }

    function audienceText(item) {
        if (item.audienceAll || !Array.isArray(item.audienceLabels) || item.audienceLabels.length === 0) return 'Усім';
        const labels = Array.from(new Set(item.audienceLabels));
        return labels.length > 3 ? `${labels.slice(0, 3).join(', ')} +${labels.length - 3}` : labels.join(', ');
    }

    function canPublish(data) {
        // The server decides (`canPublish`); the client capability is only a fallback for an old payload.
        if (typeof data?.canPublish === 'boolean') return data.canPublish;
        return Boolean(DW.access?.canUseAction?.(PUBLISH_ACTION));
    }

    function refreshWidget() {
        DW.data?.invalidate?.([WIDGET_TYPE]);
        const actions = global[state.actions] || global.DashboardPage;
        if (actions && typeof actions.refreshWidget === 'function') return actions.refreshWidget(WIDGET_TYPE);
        return null;
    }

    const STATE_LABELS = { scheduled: 'Заплановано', ended: 'Завершено', archived: 'В архіві' };

    // ── widget ──────────────────────────────────────────────

    function renderItem(item, { publisher, full = false } = {}) {
        const body = String(item.body || item.content || '');
        const long = !full && body.length > BODY_PREVIEW_CHARS;
        const preview = long ? `${body.slice(0, BODY_PREVIEW_CHARS).trimEnd()}…` : body;
        const meta = [formatDay(item.startsAt || item.createdAt || item.created_at), item.authorName || item.author_name]
            .filter(Boolean).map(escapeHtml).join(' · ');
        const stateBadge = STATE_LABELS[item.state]
            ? `<span class="ta-badge ta-badge-${escapeHtml(item.state)}">${STATE_LABELS[item.state]}</span>` : '';
        const until = item.endsAt ? `<span class="ta-until">до ${escapeHtml(formatDateTime(item.endsAt))}</span>` : '';
        const archive = publisher && item.state !== 'archived'
            ? `<button type="button" class="ta-archive-btn" data-ta-action="archive" data-ta-id="${Number(item.id)}"
                    aria-label="Перенести в архів: ${escapeHtml(item.title || '')}">В архів</button>` : '';
        return `<article class="announcement-item ta-item${item.pinned ? ' high ta-pinned' : ''}" data-ta-id="${Number(item.id)}">
            <div class="ta-item-head">
                ${item.pinned ? '<span class="ta-badge ta-badge-pinned">Закріплено</span>' : ''}${stateBadge}
                <span class="ta-audience" title="Аудиторія">${escapeHtml(audienceText(item))}</span>
            </div>
            <h4 class="announcement-title">${escapeHtml(item.title || '')}</h4>
            ${body ? `<p class="announcement-content ta-body" data-ta-full="${long ? 'false' : 'true'}">${escapeHtml(preview)}</p>` : ''}
            ${long ? `<button type="button" class="ta-link-btn" data-ta-action="expand" data-ta-id="${Number(item.id)}" aria-expanded="false">Читати повністю</button>` : ''}
            <div class="announcement-meta ta-meta"><span>${meta}</span>${until}${archive}</div>
        </article>`;
    }

    function renderSection(section) {
        // Q-A extension point: a read-only section (title, items[{title, meta}], href, hrefLabel).
        if (!section || !section.title) return '';
        const items = (Array.isArray(section.items) ? section.items : [])
            .map(row => `<li>${escapeHtml(row.title || '')}${row.meta ? ` <span class="ta-meta">${escapeHtml(row.meta)}</span>` : ''}</li>`).join('');
        const link = section.href ? `<a href="${escapeHtml(section.href)}">${escapeHtml(section.hrefLabel || 'Відкрити')} →</a>` : '';
        return `<section class="ta-section" aria-label="${escapeHtml(section.title)}"><h4>${escapeHtml(section.title)}</h4><ul>${items}</ul>${link}</section>`;
    }

    function renderAnnouncements(container, data = {}, options = {}) {
        state.actions = options.actions || state.actions;
        const publisher = canPublish(data);
        const items = Array.isArray(data.announcements) ? data.announcements : [];
        const toolbar = publisher
            ? `<div class="ta-toolbar"><button type="button" class="dashboard-btn ta-new-btn" data-ta-action="new">+ Нове оголошення</button></div>`
            : '';
        const list = items.length
            ? `<div class="ta-list" role="list">${items.map(item => renderItem(item, { publisher })).join('')}</div>`
            : `<div class="widget-empty ta-empty">${publisher ? 'Оголошень поки немає. Напишіть перше для команди.' : 'Немає оголошень'}</div>`;
        const more = Number(data.moreCount) > 0
            ? `<button type="button" class="ta-link-btn" data-ta-action="all">Ще ${Number(data.moreCount)} →</button>`
            : (publisher && items.length ? '<button type="button" class="ta-link-btn" data-ta-action="all">Усі оголошення →</button>' : '');
        const sections = (Array.isArray(data.sections) ? data.sections : []).map(renderSection).join('');
        container.innerHTML = `<div class="ta-widget">${toolbar}${list}${sections}${more ? `<div class="widget-footer ta-footer">${more}</div>` : ''}</div>`;
        bindContainer(container);
    }

    function bindContainer(container) {
        if (container.dataset.taBound === '1') return;
        container.dataset.taBound = '1';
        container.addEventListener('click', event => {
            const button = event.target.closest?.('[data-ta-action]');
            if (!button || !container.contains(button)) return;
            event.preventDefault();
            handleAction(button.dataset.taAction, button);
        });
    }

    async function handleAction(action, button) {
        if (action === 'new') return openPublishModal(button);
        if (action === 'all') return openListModal(button);
        if (action === 'expand') return expandItem(button);
        if (action === 'archive') return archiveFromButton(button);
        return null;
    }

    async function expandItem(button) {
        const article = button.closest('.ta-item');
        const bodyEl = article?.querySelector('.ta-body');
        if (!bodyEl) return;
        const id = Number(button.dataset.taId);
        const data = DW.data?.get?.(WIDGET_TYPE);
        const item = (data?.announcements || []).find(row => Number(row.id) === id)
            || (state.listItems || []).find(row => Number(row.id) === id);
        if (item) bodyEl.textContent = item.body || item.content || '';
        bodyEl.dataset.taFull = 'true';
        button.remove();
    }

    async function archiveFromButton(button) {
        const id = Number(button.dataset.taId);
        if (!id) return;
        if (button.dataset.taConfirm !== '1') {
            // Two-step confirm without a blocking dialog.
            button.dataset.taConfirm = '1';
            button.textContent = 'Точно в архів?';
            button.classList.add('ta-confirm');
            global.setTimeout(() => {
                if (!button.isConnected || button.dataset.taBusy === '1') return;
                button.dataset.taConfirm = '';
                button.textContent = 'В архів';
                button.classList.remove('ta-confirm');
            }, 4000);
            return;
        }
        button.dataset.taBusy = '1';
        button.disabled = true;
        button.textContent = 'Архівую…';
        try {
            await apiJson(`${API_PATH}/${encodeURIComponent(id)}/archive`, { method: 'POST' });
            notify('Оголошення перенесено в архів');
            button.closest('.ta-item')?.remove();
            refreshWidget();
        } catch (error) {
            button.disabled = false;
            button.dataset.taBusy = '';
            button.dataset.taConfirm = '';
            button.textContent = 'В архів';
            notify(error.status === 404 ? 'Оголошення вже в архіві' : error.message, 'error');
            if (error.status === 404) refreshWidget();
        }
    }

    // ── modals ──────────────────────────────────────────────

    function modalShell(id, titleId, title, bodyHtml) {
        const modal = global.document.createElement('div');
        modal.id = id;
        modal.className = 'modal hidden ta-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', titleId);
        modal.innerHTML = `<div class="modal-content ta-modal-content">
            <div class="ta-modal-head">
                <h3 id="${titleId}">${escapeHtml(title)}</h3>
                <button type="button" class="ta-close" data-ta-close aria-label="Закрити">&times;</button>
            </div>
            ${bodyHtml}
        </div>`;
        modal.addEventListener('click', event => {
            if (event.target === modal || event.target.closest('[data-ta-close]')) closeModal(modal);
        });
        modal.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.stopPropagation(); closeModal(modal); }
            if (event.key === 'Tab') trapFocus(modal, event);
        });
        global.document.body.appendChild(modal);
        return modal;
    }

    function focusables(modal) {
        return [...modal.querySelectorAll('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')]
            .filter(el => !el.disabled && !el.closest('.hidden') && el.offsetParent !== null);
    }

    function trapFocus(modal, event) {
        const list = focusables(modal);
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (event.shiftKey && global.document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && global.document.activeElement === last) { event.preventDefault(); first.focus(); }
    }

    function openModal(modal, opener, focusSelector) {
        state.lastFocus = opener || global.document.activeElement;
        modal.classList.remove('hidden');
        global.document.body.classList.add('ta-modal-open');
        const target = focusSelector ? modal.querySelector(focusSelector) : focusables(modal)[0];
        global.setTimeout(() => target?.focus?.(), 0);
    }

    function closeModal(modal) {
        if (!modal || modal.classList.contains('hidden')) return;
        modal.classList.add('hidden');
        if (!global.document.querySelector('.ta-modal:not(.hidden)')) global.document.body.classList.remove('ta-modal-open');
        const back = state.lastFocus;
        state.lastFocus = null;
        if (back && back.isConnected) back.focus?.();
    }

    function publishFormHtml() {
        return `<form class="ta-form" novalidate>
            <div class="ta-field">
                <label for="taTitle">Заголовок</label>
                <input id="taTitle" name="title" type="text" required maxlength="${state.limits.titleMax}" autocomplete="off"
                    aria-describedby="taTitleError">
                <p class="ta-error" id="taTitleError" role="alert"></p>
            </div>
            <div class="ta-field">
                <label for="taBody">Текст <span class="ta-hint" id="taBodyCount" aria-live="polite"></span></label>
                <textarea id="taBody" name="body" rows="5" maxlength="${state.limits.bodyMax}" aria-describedby="taBodyError taBodyCount"></textarea>
                <p class="ta-error" id="taBodyError" role="alert"></p>
            </div>
            <fieldset class="ta-field ta-audience-field">
                <legend>Хто бачить</legend>
                <div class="ta-radio-row">
                    <label class="ta-choice"><input type="radio" name="audienceMode" value="all" checked> Уся команда</label>
                    <label class="ta-choice"><input type="radio" name="audienceMode" value="roles"> Лише вибрані ролі</label>
                </div>
                <div class="ta-roles hidden" id="taRoles" role="group" aria-label="Ролі"></div>
                <p class="ta-error" id="taAudienceError" role="alert"></p>
            </fieldset>
            <div class="ta-field-row">
                <div class="ta-field">
                    <label for="taStarts">Показувати з <span class="ta-hint">(порожньо — одразу)</span></label>
                    <input id="taStarts" name="startsAt" type="datetime-local" aria-describedby="taStartsError">
                    <p class="ta-error" id="taStartsError" role="alert"></p>
                </div>
                <div class="ta-field">
                    <label for="taEnds">Показувати до <span class="ta-hint">(необов'язково)</span></label>
                    <input id="taEnds" name="endsAt" type="datetime-local" aria-describedby="taEndsError">
                    <p class="ta-error" id="taEndsError" role="alert"></p>
                </div>
            </div>
            <label class="ta-choice ta-pin"><input type="checkbox" name="pinned"> Закріпити вгорі</label>
            <p class="ta-error ta-form-error" id="taFormError" role="alert"></p>
            <div class="ta-actions">
                <button type="button" class="dashboard-btn ta-secondary" data-ta-close>Скасувати</button>
                <button type="submit" class="dashboard-btn ta-primary">Опублікувати</button>
            </div>
        </form>`;
    }

    function ensurePublishModal() {
        let modal = global.document.getElementById(MODAL_ID);
        if (modal) return modal;
        modal = modalShell(MODAL_ID, 'taModalTitle', 'Нове оголошення', publishFormHtml());
        const form = modal.querySelector('form');
        form.addEventListener('submit', event => { event.preventDefault(); submitPublish(form); });
        form.addEventListener('change', event => {
            if (event.target.name === 'audienceMode') {
                modal.querySelector('#taRoles').classList.toggle('hidden', event.target.value !== 'roles');
            }
        });
        const body = form.querySelector('#taBody');
        const counter = form.querySelector('#taBodyCount');
        const updateCount = () => { counter.textContent = `${body.value.length}/${state.limits.bodyMax}`; };
        body.addEventListener('input', updateCount);
        updateCount();
        return modal;
    }

    async function loadAudienceOptions() {
        if (state.audienceOptions) return state.audienceOptions;
        // One request when the publisher opens the modal (not on dashboard load).
        const payload = await apiJson(`${API_PATH}?manage=1&limit=1`);
        state.audienceOptions = Array.isArray(payload.audienceOptions) ? payload.audienceOptions : [];
        if (payload.limits) state.limits = { ...state.limits, ...payload.limits };
        return state.audienceOptions;
    }

    function renderRoleOptions(modal, options) {
        const roles = modal.querySelector('#taRoles');
        roles.innerHTML = options.map(option => `<label class="ta-choice ta-role">
            <input type="checkbox" name="audienceRoles" value="${escapeHtml(option.role)}"> ${escapeHtml(option.label || option.role)}
        </label>`).join('') || '<p class="ta-hint">Не вдалося завантажити ролі</p>';
    }

    function resetForm(modal) {
        const form = modal.querySelector('form');
        form.reset();
        modal.querySelector('#taRoles').classList.add('hidden');
        form.querySelectorAll('.ta-error').forEach(el => { el.textContent = ''; });
        form.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
        form.querySelector('#taBodyCount').textContent = `0/${state.limits.bodyMax}`;
    }

    async function openPublishModal(opener) {
        const modal = ensurePublishModal();
        resetForm(modal);
        openModal(modal, opener, '#taTitle');
        try {
            renderRoleOptions(modal, await loadAudienceOptions());
        } catch (error) {
            renderRoleOptions(modal, []);
            modal.querySelector('#taFormError').textContent = error.message;
        }
    }

    function localInputToIso(value) {
        if (!value) return null;
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }

    const FIELD_ERROR_IDS = { title: 'taTitleError', body: 'taBodyError', audienceRoles: 'taAudienceError', startsAt: 'taStartsError', endsAt: 'taEndsError' };
    const FIELD_INPUT_IDS = { title: 'taTitle', body: 'taBody', startsAt: 'taStarts', endsAt: 'taEnds' };

    function showFieldErrors(form, details) {
        let firstInvalid = null;
        details.forEach(detail => {
            const errorEl = form.querySelector(`#${FIELD_ERROR_IDS[detail.field] || 'taFormError'}`);
            if (errorEl && !errorEl.textContent) errorEl.textContent = detail.message || 'Перевірте поле';
            const input = FIELD_INPUT_IDS[detail.field] ? form.querySelector(`#${FIELD_INPUT_IDS[detail.field]}`) : null;
            if (input) { input.setAttribute('aria-invalid', 'true'); firstInvalid = firstInvalid || input; }
        });
        firstInvalid?.focus?.();
    }

    function collectForm(form) {
        const mode = form.querySelector('input[name="audienceMode"]:checked')?.value || 'all';
        const audienceRoles = mode === 'all'
            ? 'all'
            : [...form.querySelectorAll('input[name="audienceRoles"]:checked')].map(input => input.value);
        return {
            title: form.elements.title.value,
            body: form.elements.body.value,
            audienceRoles,
            pinned: form.elements.pinned.checked,
            startsAt: localInputToIso(form.elements.startsAt.value),
            endsAt: localInputToIso(form.elements.endsAt.value)
        };
    }

    function validateLocally(payload) {
        const details = [];
        if (!payload.title.trim()) details.push({ field: 'title', message: 'Вкажіть заголовок' });
        if (Array.isArray(payload.audienceRoles) && payload.audienceRoles.length === 0) {
            details.push({ field: 'audienceRoles', message: 'Оберіть хоча б одну роль або «Уся команда»' });
        }
        if (payload.endsAt && payload.startsAt && payload.endsAt <= payload.startsAt) {
            details.push({ field: 'endsAt', message: 'Кінець має бути пізніше початку' });
        }
        return details;
    }

    async function submitPublish(form) {
        if (state.submitting) return;
        form.querySelectorAll('.ta-error').forEach(el => { el.textContent = ''; });
        form.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
        const payload = collectForm(form);
        const localErrors = validateLocally(payload);
        if (localErrors.length) return showFieldErrors(form, localErrors);
        const submit = form.querySelector('button[type="submit"]');
        state.submitting = true;
        submit.disabled = true;
        submit.textContent = 'Публікую…';
        try {
            const result = await apiJson(API_PATH, { method: 'POST', body: payload });
            closeModal(form.closest('.ta-modal'));
            const published = result.announcement || {};
            // A post for other roles does not show in my own widget, so say who sees it.
            notify(published.audienceAll === false
                ? `Оголошення опубліковано для: ${audienceText(published)}`
                : 'Оголошення опубліковано');
            refreshWidget();
        } catch (error) {
            if (error.details?.length) showFieldErrors(form, error.details);
            else form.querySelector('#taFormError').textContent = error.code === 'business_scope_read_only'
                ? 'Оберіть один бізнес у перемикачі, щоб опублікувати.'
                : error.message;
        } finally {
            state.submitting = false;
            submit.disabled = false;
            submit.textContent = 'Опублікувати';
        }
    }

    function ensureListModal() {
        let modal = global.document.getElementById(LIST_MODAL_ID);
        if (modal) return modal;
        modal = modalShell(LIST_MODAL_ID, 'taListTitle', 'Оголошення', '<div class="ta-list ta-list-full" aria-live="polite"></div>');
        modal.addEventListener('click', event => {
            const button = event.target.closest?.('[data-ta-action]');
            if (button && modal.contains(button)) { event.preventDefault(); handleAction(button.dataset.taAction, button); }
        });
        return modal;
    }

    async function openListModal(opener) {
        const modal = ensureListModal();
        const list = modal.querySelector('.ta-list-full');
        list.innerHTML = '<div class="widget-empty">Завантаження…</div>';
        openModal(modal, opener);
        const publisher = canPublish(DW.data?.get?.(WIDGET_TYPE));
        try {
            const payload = await apiJson(`${API_PATH}${publisher ? '?manage=1' : ''}`);
            state.listItems = payload.items || [];
            list.innerHTML = state.listItems.length
                ? state.listItems.map(item => renderItem(item, { publisher: payload.canPublish })).join('')
                : '<div class="widget-empty">Немає оголошень</div>';
        } catch (error) {
            list.innerHTML = `<div class="widget-empty">${escapeHtml(error.message)}</div>`;
        }
    }

    DW.registry.register(WIDGET_TYPE, renderAnnouncements, { family: 'announcements', title: 'Оголошення' });

    DW.announcements = Object.freeze({
        PUBLISH_ACTION,
        renderAnnouncements,
        renderItem,
        openPublishModal,
        openListModal,
        collectForm,
        validateLocally,
        audienceText
    });
})(typeof window !== 'undefined' ? window : globalThis);
