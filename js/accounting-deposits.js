(function initAccountingDepositsPage() {
    'use strict';

    const FINAL_STATUSES = [
        'Підтверджено',
        'Оплату не знайдено',
        'Сума не збігається',
        'Скасовано / повернено'
    ];
    const FILTER_LABELS = { pending: 'Чекають рішення', no_amount: 'Без суми', all: 'Усі' };
    const PAYMENT_METHODS = { cash: 'Готівка', card: 'Картка' };
    const state = {
        filter: 'pending',
        deposits: [],
        counts: null,
        count: 0,
        hasMore: false,
        selectedId: null,
        selectedProjection: null,
        loading: false,
        error: '',
        // Only the latest answer may draw: a slow earlier one must not overwrite it.
        listRequest: 0,
        detailRequest: 0,
        busy: false
    };

    function el(id) {
        return document.getElementById(id);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function notify(message, type = 'info') {
        if (typeof showNotification === 'function') {
            showNotification(message, type);
            return;
        }
        const box = el('notification');
        const text = el('notificationText');
        if (!box || !text) return;
        text.textContent = message;
        box.classList.remove('hidden');
        setTimeout(() => box.classList.add('hidden'), 2200);
    }

    function depositProjectionAmount(projection = {}) {
        const deposit = projection.deposit || {};
        const display = projection.display || {};
        const value = deposit.paidAmount ?? deposit.expectedAmount ?? deposit.amount ?? display.amount ?? 0;
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    function formatMoney(value) {
        const amount = Number(value);
        return `${new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 0 }).format(Number.isFinite(amount) ? amount : 0)} грн`;
    }

    function formatDate(value) {
        const text = String(value || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return value ? String(value) : '-';
        const [year, month, day] = text.split('-');
        return `${day}.${month}.${year}`;
    }

    function projectionTitle(projection = {}) {
        const deposit = projection.deposit || {};
        return deposit.clientNameSnapshot
            || projection.display?.clientName
            || deposit.primaryBookingId
            || 'Банкетний завдаток';
    }

    function projectionSubtitle(projection = {}) {
        const deposit = projection.deposit || {};
        const parts = [
            deposit.eventDate ? formatDate(deposit.eventDate) : '',
            deposit.primaryBookingId ? `#${deposit.primaryBookingId}` : '',
            deposit.banquetGroupId ? `Група #${deposit.banquetGroupId}` : ''
        ].filter(Boolean);
        return parts.join(' · ') || '-';
    }

    function countOf(filter) {
        const counts = state.counts;
        if (!counts) return null;
        if (filter === 'pending') return counts.pending;
        if (filter === 'no_amount') return counts.noAmount;
        if (filter === 'all') return counts.all;
        return counts.byStatus?.[filter] || 0;
    }

    function renderFilterCounts() {
        for (const option of el('depositStatusFilter')?.options || []) {
            const count = countOf(option.value);
            const label = FILTER_LABELS[option.value] || option.value;
            option.textContent = count === null ? label : `${label} (${count})`;
        }
    }

    function listMetaText() {
        if (state.loading && !state.deposits.length) return 'Завантаження...';
        if (state.error && !state.deposits.length) return 'Не вдалося завантажити';
        return state.count > state.deposits.length
            ? `Показано ${state.deposits.length} з ${state.count}`
            : `Записів: ${state.deposits.length}`;
    }

    function renderList() {
        const rows = el('depositReviewRows');
        const meta = el('depositListMeta');
        if (!rows) return;
        renderFilterCounts();
        if (meta) meta.textContent = listMetaText();
        const errorBlock = state.error ? `
            <div class="deposit-review-state" role="alert">
                <p>${escapeHtml(state.error)}</p>
                <button type="button" class="deposit-review-btn deposit-review-btn-secondary" data-deposit-retry>Повторити</button>
            </div>` : '';
        if (!state.deposits.length) {
            rows.innerHTML = errorBlock || `<div class="deposit-review-state">${state.loading ? 'Завантаження...' : 'Записів для цього фільтра немає.'}</div>`;
            return;
        }
        rows.innerHTML = errorBlock + state.deposits.map(projection => {
            const deposit = projection.deposit || {};
            const status = projection.accountingStatus || deposit.accountingStatus || projection.status || '-';
            const selected = String(state.selectedId || '') === String(deposit.id || '');
            const amount = depositProjectionAmount(projection);
            return `
                <button type="button" class="deposit-review-row" data-deposit-id="${escapeHtml(deposit.id || '')}" aria-selected="${selected ? 'true' : 'false'}">
                    <div>
                        <strong>${escapeHtml(projectionTitle(projection))}</strong>
                        <span class="deposit-review-muted">${escapeHtml(projectionSubtitle(projection))}</span>
                    </div>
                    <span>${escapeHtml(amount ? formatMoney(amount) : 'без суми')}</span>
                    <span class="deposit-review-pill">${escapeHtml(status)}</span>
                    <span class="deposit-review-muted">${escapeHtml(deposit.dueDate ? `до ${formatDate(deposit.dueDate)}` : 'без дедлайну')}</span>
                </button>
            `;
        }).join('') + (state.hasMore ? `
            <div class="deposit-review-state">
                <button type="button" class="deposit-review-btn deposit-review-btn-secondary" data-deposit-more ${state.loading ? 'disabled' : ''}>Показати ще</button>
            </div>` : '');
    }

    function renderEmptyDetail(message = 'Відкрийте конкретний завдаток для перевірки.') {
        const body = el('depositDetailBody');
        const title = el('depositDetailTitle');
        const meta = el('depositDetailMeta');
        if (title) title.textContent = 'Запис не вибрано';
        if (meta) meta.textContent = message;
        if (body) body.innerHTML = `<div class="deposit-review-state">${escapeHtml(message)}</div>`;
    }

    function renderDetail(projection = {}) {
        const deposit = projection.deposit || {};
        const body = el('depositDetailBody');
        const title = el('depositDetailTitle');
        const meta = el('depositDetailMeta');
        if (title) title.textContent = projectionTitle(projection);
        if (meta) meta.textContent = projectionSubtitle(projection);
        if (!body) return;
        const accountingStatus = projection.accountingStatus || deposit.accountingStatus || '';
        const finalStatus = FINAL_STATUSES.includes(accountingStatus) ? accountingStatus : '';
        const expectedAmount = Number(deposit.expectedAmount ?? deposit.amount) || 0;
        const options = (items, current, placeholder) => [['', placeholder], ...items]
            .map(([value, label]) => `<option value="${escapeHtml(value)}" ${value === current ? 'selected' : ''}>${escapeHtml(label)}</option>`)
            .join('');
        body.innerHTML = `
            <div class="deposit-review-facts">
                <div class="deposit-review-fact"><span>Очікувана сума</span><strong>${escapeHtml(expectedAmount ? formatMoney(expectedAmount) : 'не вказана')}</strong></div>
                <div class="deposit-review-fact"><span>Фактична сума</span><strong>${escapeHtml(deposit.paidAmount === null || deposit.paidAmount === undefined ? 'ще не внесена' : formatMoney(deposit.paidAmount))}</strong></div>
                <div class="deposit-review-fact"><span>Менеджер</span><strong>${escapeHtml(deposit.managerStatus || '-')}</strong></div>
                <div class="deposit-review-fact"><span>Бухгалтерія</span><strong>${escapeHtml(accountingStatus || '-')}</strong></div>
                <div class="deposit-review-fact"><span>Дедлайн</span><strong>${escapeHtml(formatDate(deposit.dueDate))}</strong></div>
                <div class="deposit-review-fact"><span>Дата події</span><strong>${escapeHtml(formatDate(deposit.eventDate))}</strong></div>
            </div>
            ${deposit.managerNote ? `<div class="deposit-review-fact" style="margin-bottom:16px"><span>Коментар менеджера</span><strong>${escapeHtml(deposit.managerNote)}</strong></div>` : ''}
            ${accountingStatus === 'Не перевірено' ? '<div class="deposit-review-actions" style="margin-bottom:16px"><button type="button" id="depositStartBtn" class="deposit-review-btn deposit-review-btn-secondary">Взяти в перевірку</button></div>' : ''}
            <form id="depositAccountingForm" class="deposit-review-form" novalidate>
                <label>
                    Скільки отримали, грн
                    <input type="text" inputmode="decimal" id="depositPaidAmount" autocomplete="off" maxlength="14" value="${escapeHtml(deposit.paidAmount ?? '')}" aria-describedby="depositPaidHint">
                </label>
                <span id="depositPaidHint" class="deposit-review-muted">${expectedAmount ? `Очікували ${escapeHtml(formatMoney(expectedAmount))}. Внесіть суму, яку справді отримали.` : 'Внесіть суму, яку справді отримали.'}</span>
                <label>
                    Як оплатили
                    <select id="depositPaymentMethod">${options(Object.entries(PAYMENT_METHODS), deposit.paymentMethod || '', 'Оберіть спосіб')}</select>
                </label>
                <label>
                    Рішення
                    <select id="depositAccountingStatus">${options(FINAL_STATUSES.map(status => [status, status]), finalStatus, 'Оберіть рішення')}</select>
                </label>
                <label>
                    Коментар бухгалтерії
                    <textarea id="depositAccountingNote" rows="4" maxlength="1000">${escapeHtml(deposit.accountingNote || '')}</textarea>
                </label>
                <div class="deposit-review-actions">
                    <button type="button" id="depositReloadBtn" class="deposit-review-btn deposit-review-btn-secondary">Оновити</button>
                    <button type="submit" class="deposit-review-btn deposit-review-btn-primary">Зберегти перевірку</button>
                </div>
            </form>
        `;
        el('depositStartBtn')?.addEventListener('click', startReview);
        el('depositReloadBtn')?.addEventListener('click', () => openDeposit(deposit.id));
        el('depositAccountingForm')?.addEventListener('submit', saveSelectedDeposit);
    }

    async function loadDeposits({ more = false } = {}) {
        const request = ++state.listRequest;
        const offset = more ? state.deposits.length : 0;
        state.loading = true;
        state.error = '';
        renderList();
        const result = await apiListBanquetDepositsForAccounting({ accountingStatus: state.filter, offset });
        if (request !== state.listRequest) return;
        state.loading = false;
        if (!result?.success) {
            state.error = result?.error || 'Не вдалося завантажити завдатки.';
            renderList();
            return;
        }
        const page = Array.isArray(result.deposits) ? result.deposits : [];
        const known = new Set(more ? state.deposits.map(item => String(item.deposit?.id)) : []);
        state.deposits = more ? state.deposits.concat(page.filter(item => !known.has(String(item.deposit?.id)))) : page;
        state.counts = result.counts || null;
        state.count = Number(result.count) || state.deposits.length;
        state.hasMore = Boolean(result.hasMore);
        renderList();
    }

    // Looking at a record only reads it. Taking it into review is a separate button.
    async function openDeposit(depositId) {
        if (!depositId || state.busy) return;
        const request = ++state.detailRequest;
        state.selectedId = depositId;
        state.selectedProjection = null;
        renderList();
        const body = el('depositDetailBody');
        if (body) body.innerHTML = '<div class="deposit-review-state">Відкриваємо запис...</div>';
        const result = await apiGetBanquetDeposit(depositId);
        if (request !== state.detailRequest) return;
        if (!result?.success) {
            renderEmptyDetail(result?.error || 'Не вдалося відкрити запис завдатку.');
            return;
        }
        state.selectedProjection = result;
        renderDetail(result);
    }

    async function runDetailAction(action, failure) {
        if (state.busy) return null;
        state.busy = true;
        const request = state.detailRequest;
        const buttons = [...(el('depositDetailBody')?.querySelectorAll('button') || [])];
        buttons.forEach(button => { button.disabled = true; });
        const result = await action();
        state.busy = false;
        buttons.forEach(button => { button.disabled = false; });
        if (!result?.success) {
            notify(result?.error || failure, 'error');
            return null;
        }
        if (request === state.detailRequest) {
            state.selectedProjection = result;
            renderDetail(result);
        }
        return result;
    }

    async function startReview() {
        const depositId = state.selectedProjection?.deposit?.id;
        if (!depositId) return;
        const note = el('depositAccountingNote')?.value;
        const result = await runDetailAction(() => apiStartBanquetDepositReview(depositId), 'Не вдалося взяти завдаток у перевірку.');
        if (!result) return;
        if (note && el('depositAccountingNote')) el('depositAccountingNote').value = note;
        await loadDeposits();
    }

    /** Whole hryvnias only: the database keeps no kopecks, so they are refused and never rounded. */
    function readPaidAmount() {
        const text = String(el('depositPaidAmount')?.value || '').replace(/[\s\u00a0]/g, '').replace(',', '.');
        if (!text) return { amount: null };
        if (!/^\d+(\.\d{1,2})?$/.test(text)) return { error: 'Сума має бути числом, наприклад 4000.' };
        const amount = Number(text);
        if (!Number.isInteger(amount)) return { error: 'Сума записується в цілих гривнях. Введіть її без копійок, а копійки вкажіть у коментарі.' };
        return { amount };
    }

    async function saveSelectedDeposit(event) {
        event.preventDefault();
        const depositId = state.selectedProjection?.deposit?.id;
        if (!depositId || state.busy) return;
        const refuse = (message, id) => {
            notify(message, 'error');
            el(id)?.focus();
        };
        const accountingStatus = el('depositAccountingStatus')?.value || '';
        const paymentMethod = el('depositPaymentMethod')?.value || '';
        const paid = readPaidAmount();
        if (paid.error) return refuse(paid.error, 'depositPaidAmount');
        if (!accountingStatus) return refuse('Оберіть рішення за завдатком.', 'depositAccountingStatus');
        if (accountingStatus === 'Підтверджено') {
            if (!paid.amount) return refuse('Внесіть суму, яку справді отримали.', 'depositPaidAmount');
            if (!paymentMethod) return refuse('Вкажіть, як оплатили: готівкою чи карткою.', 'depositPaymentMethod');
        }
        const payload = {
            paidAmount: paid.amount,
            accountingStatus,
            accountingNote: el('depositAccountingNote')?.value || ''
        };
        if (paymentMethod) payload.paymentMethod = paymentMethod;
        const result = await runDetailAction(() => apiUpdateBanquetDepositAccounting(depositId, payload), 'Не вдалося зберегти перевірку.');
        if (!result) return;
        notify('Перевірку завдатку збережено.', 'success');
        await loadDeposits();
    }

    function bindEvents() {
        el('depositStatusFilter')?.addEventListener('change', event => {
            state.filter = event.target.value || 'pending';
            state.deposits = [];
            loadDeposits();
        });
        el('depositRefreshBtn')?.addEventListener('click', () => loadDeposits());
        el('depositReviewRows')?.addEventListener('click', event => {
            if (event.target.closest('[data-deposit-retry]')) {
                loadDeposits();
                return;
            }
            if (event.target.closest('[data-deposit-more]')) {
                loadDeposits({ more: true });
                return;
            }
            const row = event.target.closest('[data-deposit-id]');
            if (!row) return;
            openDeposit(row.dataset.depositId);
        });
    }

    async function bootstrapAccountingDepositsShell() {

        try {
            const user = await apiVerifyToken();
            if (!user) throw Object.assign(new Error('Invalid token'), { status: 401 });
            if (typeof AppState !== 'undefined') AppState.currentUser = user;
            const userEl = el('currentUser');
            if (userEl) userEl.textContent = user.name || user.username || '';
            if (typeof bindLogoutButton === 'function') bindLogoutButton();
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
            else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
            return true;
        } catch (error) {
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ error: error, retry: () => window.location.reload(), containerId: 'main-content' })) {
                return false;
            }
            document.getElementById('mainApp')?.classList.add('hidden');
            if (typeof clearAuthenticatedPageShell === 'function') clearAuthenticatedPageShell();
            window.location.href = '/';
            return false;
        }
    }

    document.addEventListener('DOMContentLoaded', async () => {
        if (typeof initDarkMode === 'function') initDarkMode();
        const ready = await bootstrapAccountingDepositsShell();
        if (!ready) return;
        bindEvents();
        renderEmptyDetail();
        await loadDeposits();
    });
})();
