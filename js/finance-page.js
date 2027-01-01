/**
 * js/finance-page.js — Finance module frontend (v16.0)
 *
 * Dashboard, transactions CRUD, monthly P&L, salary report, CSV export.
 */

/* global apiVerifyToken, initDarkMode, apiGetBudgetComparison, apiSaveBudget */

// ==========================================
// HELPERS — apiRequest & showNotification
// ==========================================

async function apiRequest(method, url, body) {
    const res = await apiFetchWithAuthRetry(url, {
        method,
        headers: getAuthHeaders(Boolean(body)),
        body: body ? JSON.stringify(body) : undefined
    });
    if (!res || handleAuthError(res)) return;
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const error = new Error(err.error || `HTTP ${res.status}`);
        error.status = res.status;
        error.code = err.code;
        throw error;
    }
    return await res.json();
}

function showNotification(message, type = '') {
    let c = document.getElementById('toastContainer');
    if (!c) { c = document.createElement('div'); c.id = 'toastContainer'; c.className = 'toast-container'; document.body.appendChild(c); }
    const t = document.createElement('div');
    t.className = 'toast' + (type ? ' ' + type : '');
    t.textContent = message;
    c.appendChild(t);
    setTimeout(() => { t.classList.add('toast-exit'); setTimeout(() => t.remove(), 300); }, 3000);
}

// ==========================================
// STATE
// ==========================================

const FinState = {
    categories: [],
    transactions: [],
    dashboard: null,
    monthlyReport: null,
    salaryReport: null,
    salaryWorkspace: null,
    salaryMode: 'overview',
    selectedSalaryStaffId: null,
    creatingSalaryScheme: false,
    page: 1,
    totalPages: 1,
    editingId: null,
    currentTab: 'transactions',
    mode: 'overview',
    analyticsOverview: null,
    analyticsCharts: null,
    comparison: null,
    dealsLifecycle: null,
    unifiedLoaded: false,
    unifiedErrors: []
};

// Data behind the overview and insights screens. Each mode requests only what it draws;
// the operations mode has its own request per tab.
const UNIFIED_SOURCES = {
    analyticsOverview: '/api/analytics/overview',
    analyticsCharts: '/api/analytics/charts',
    comparison: '/api/analytics/comparison',
    dealsLifecycle: '/api/analytics/deals-lifecycle'
};
const UNIFIED_MODE_SOURCES = {
    overview: ['analyticsOverview', 'analyticsCharts'],
    insights: ['analyticsOverview', 'analyticsCharts', 'comparison', 'dealsLifecycle'],
    operations: []
};

const PAYMENT_LABELS = {
    cash: 'Готівка',
    card: 'Картка',
    transfer: 'Переказ',
    mixed: 'Змішаний'
};

function heldMoneyNote(money) {
    const parts = ['Вартість підтверджених подій до сьогодні включно'];
    if (Number(money.otherIncome) > 0) parts.push(`інші доходи ${formatMoney(money.otherIncome)}`);
    if (Number(money.planned) > 0) parts.push(`окремо заплановано ${formatMoney(money.planned)} (${Number(money.plannedCount) || 0})`);
    return parts.join(' · ');
}

const DEPT_LABELS = {
    animators: 'Аніматори',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    tech: 'Технічний',
    cleaning: 'Прибирання',
    security: 'Охорона'
};

const SALARY_SCHEME_LABELS = {
    per_shift: 'Сума за вихід',
    hourly: 'Погодинна',
    monthly_fixed: 'Фікс за місяць',
    percent: 'Відсоток',
    hybrid: 'Гібридна',
    manual: 'Ручна'
};

const SALARY_SCHEME_DISPLAY_LABELS = {
    ...SALARY_SCHEME_LABELS,
    piece: 'За одиницю'
};

const SALARY_STATUS_LABELS = {
    draft: 'Чернетка',
    reviewed: 'Перевірено',
    approved: 'Затверджено',
    paid: 'Виплачено',
    legacy_accounted: 'Історично враховано',
    legacy_manual_salary_finance: 'Історична ручна зарплатна операція',
    legacy_zrs_voided: 'Історичний ЗРС скасовано',
    legacy_workflow: 'Історичний workflow',
    voided: 'Скасовано'
};

// ==========================================
// FORMATTING
// ==========================================

// Whole hryvnias stay short, a sum with kopecks always shows both digits: 4 320 ₴, 90,90 ₴.
function formatMoney(amount) {
    const value = Number(amount) || 0;
    return value.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

// '2026-12-30' → '30.12'
function formatDayMonth(value) {
    const [, month, day] = String(value || '').slice(0, 10).split('-');
    return month && day ? `${day}.${month}` : '';
}

// '2026-12' → 'гру'
function formatMonthShort(value) {
    const names = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
    return names[Number(String(value || '').slice(5, 7)) - 1] || '';
}

function formatDate(dateStr) {
    if (!dateStr) return '—';
    const value = String(dateStr);
    const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/);
    if (parts) return `${parts[3]}.${parts[2]}.${parts[1]}`;
    return value;
}

function formatCompactMoney(amount) {
    const value = Number(amount) || 0;
    const abs = Math.abs(value);
    if (abs >= 1000000) return `${Math.round(value / 100000) / 10} млн ₴`;
    if (abs >= 1000) return `${Math.round(value / 100) / 10} тис ₴`;
    return formatMoney(value);
}

function renderFinanceChartReadout(chartEl, chartId, items = []) {
    if (!chartEl) return;
    const container = chartEl.closest('.fin-chart') || chartEl.parentElement;
    if (!container) return;
    container.querySelector(`.fin-chart-readout[data-chart="${chartId}"]`)?.remove();
    const visibleItems = items.filter(Boolean);
    if (!visibleItems.length) return;
    const readout = document.createElement('div');
    readout.className = 'fin-chart-readout';
    readout.dataset.chart = chartId;
    readout.innerHTML = visibleItems.map(item => `
        <span class="fin-chart-readout-item">
            <b>${escapeHtml(item.label)}</b>
            <span>${escapeHtml(item.value)}</span>
        </span>
    `).join('');
    chartEl.insertAdjacentElement('afterend', readout);
}

// ==========================================
// PERIOD HELPERS
// ==========================================

function getCurrentMonthRange() {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const lastDay = new Date(year, month, 0).getDate();
    return {
        from: `${year}-${String(month).padStart(2, '0')}-01`,
        to: `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
    };
}

function getFilterDates() {
    const from = document.getElementById('dateFromFilter')?.value;
    const to = document.getElementById('dateToFilter')?.value;
    if (from && to) return { from, to };
    return getCurrentMonthRange();
}

function getAnalyticsParams() {
    const { from, to } = getFilterDates();
    return new URLSearchParams({ period: 'custom', from, to }).toString();
}

function getInitialFinanceMode() {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    if (['overview', 'operations', 'insights'].includes(mode)) return mode;
    const tab = params.get('tab');
    if (tab === 'insights') return 'insights';
    if (['dashboard', 'transactions', 'operations', 'shift', 'cash', 'forecast',
        'pnl', 'debts', 'monthly', 'salary', 'freelance', 'budget', 'advanced', 'costing', 'accounts', 'personal'].includes(tab)) {
        return 'operations';
    }
    return 'overview';
}

function getInitialFinanceTab() {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    const map = {
        dashboard: 'dashboard',
        transactions: 'transactions',
        operations: 'transactions',
        shift: 'shift',
        cash: 'shift',
        forecast: 'forecast',
        pnl: 'pnl',
        debts: 'debts',
        monthly: 'monthly',
        salary: 'salary',
        freelance: 'freelance',
        budget: 'budget',
        advanced: 'advanced',
        costing: 'costing',
        accounts: 'accounts',
        personal: 'accounts'
    };
    return map[tab] || 'transactions';
}

// ==========================================
// API CALLS
// ==========================================

let categoryRequestGeneration = 0;
let categoryDataScope = '';
async function fetchCategories() {
    const generation = ++categoryRequestGeneration;
    const business = financeActorBusinessKey();
    if (categoryDataScope && categoryDataScope !== business) {
        FinState.categories = [];
        for (const id of ['editCategory', 'budgetCategorySelect', 'categoryFilter']) {
            const select = document.getElementById(id);
            if (select) select.value = '';
        }
        const record = document.getElementById('financeCategoryRecord');
        record?.replaceChildren(new Option('Нова категорія', ''));
        const modal = document.getElementById('financeCategoryModal');
        if (modal && !modal.classList.contains('hidden')) setCategoryError('Бізнес або користувач змінився. Закрийте форму й відкрийте її заново.');
        refreshCategorySelectors();
    }
    categoryDataScope = business;
    try {
        const res = await apiRequest('GET', '/api/finance/categories');
        if (generation !== categoryRequestGeneration || business !== financeActorBusinessKey()) return;
        if (!Array.isArray(res)) throw new Error('Не вдалося завантажити категорії');
        FinState.categories = res;
        refreshCategorySelectors();
    } catch (err) {
        console.error('Failed to fetch categories', err);
    }
}

async function fetchDashboard() {
    try {
        const { from, to } = getFilterDates();
        const res = await apiRequest('GET', `/api/finance/dashboard?from=${from}&to=${to}`);
        FinState.dashboard = res;
        renderStats(res);
        renderDailyChart(res.daily || []);
        renderCategoryBreakdown(res.incomeByCategory || [], res.expenseByCategory || []);
        renderIncomeCategoryNote(res.totals);
    } catch (err) {
        console.error('Failed to fetch dashboard', err);
    }
}

let unifiedRequestGeneration = 0;
let unifiedScopeKey = '';
const unifiedPending = new Set();

// Full reload: the period, business or data changed, so nothing loaded earlier is valid.
function fetchUnifiedOverview() {
    unifiedRequestGeneration++;
    unifiedScopeKey = financeBusinessKey();
    unifiedPending.clear();
    FinState.unifiedErrors = [];
    FinState.unifiedLoaded = false;
    for (const key of ['dashboard', ...Object.keys(UNIFIED_SOURCES)]) FinState[key] = null;
    return loadUnifiedSources();
}

function isUnifiedSourceSettled(key) {
    return Boolean(FinState[key]) || FinState.unifiedErrors.includes(key);
}

// Requests only the sources the current mode still lacks.
async function loadUnifiedSources() {
    const needed = UNIFIED_MODE_SOURCES[FinState.mode] || [];
    if (!needed.length) return;
    if (needed.every(isUnifiedSourceSettled)) {
        FinState.unifiedLoaded = true;
        renderCurrentFinanceMode();
        return;
    }
    FinState.unifiedLoaded = false;
    for (const id of ['faExecutiveZone', 'faActionRail', 'faWorkspace']) {
        const container = document.getElementById(id);
        if (container) container.innerHTML = '<p role="status">Завантаження показників…</p>';
    }
    const missing = needed.filter(key => !isUnifiedSourceSettled(key) && !unifiedPending.has(key));
    if (!missing.length) return;

    const generation = unifiedRequestGeneration;
    const business = financeBusinessKey();
    const analyticsParams = getAnalyticsParams();
    missing.forEach(key => unifiedPending.add(key));
    const results = await Promise.allSettled(missing.map(key => apiRequest('GET', `${UNIFIED_SOURCES[key]}?${analyticsParams}`)));

    if (generation !== unifiedRequestGeneration) return;
    missing.forEach(key => unifiedPending.delete(key));
    if (business !== financeBusinessKey()) return;
    results.forEach((result, index) => {
        const key = missing[index];
        FinState[key] = result.status === 'fulfilled' && result.value ? result.value : null;
        if (!FinState[key]) FinState.unifiedErrors.push(key);
    });
    // The mode may have changed while waiting; draw only when it has everything it needs.
    if (FinState.mode !== 'operations' && UNIFIED_MODE_SOURCES[FinState.mode].every(isUnifiedSourceSettled)) {
        FinState.unifiedLoaded = true;
        renderCurrentFinanceMode();
    }
}

function retryUnifiedSources() {
    FinState.unifiedErrors = [];
    return loadUnifiedSources();
}

// The list and both exports send the same filters.
function transactionFilterParams() {
    const params = new URLSearchParams(getFilterDates());
    const filters = { type: 'typeFilter', categoryId: 'categoryFilter', paymentMethod: 'paymentFilter', search: 'searchInput' };
    for (const [name, id] of Object.entries(filters)) {
        const value = document.getElementById(id)?.value;
        if (value) params.set(name, value);
    }
    return params;
}

let transactionsRequestGeneration = 0;
async function fetchTransactions() {
    const generation = ++transactionsRequestGeneration;
    const business = financeBusinessKey();
    try {
        const params = transactionFilterParams();
        params.set('page', FinState.page);
        params.set('limit', 50);
        const res = await apiRequest('GET', `/api/finance/transactions?${params}`);
        if (generation !== transactionsRequestGeneration || business !== financeBusinessKey()) return;
        FinState.transactions = res.transactions || [];
        FinState.totalPages = res.totalPages || 1;
        renderTransactionTable();
        renderPagination();
    } catch (err) {
        console.error('Failed to fetch transactions', err);
    }
}

async function fetchMonthlyReport() {
    try {
        const year = document.getElementById('yearFilter')?.value || new Date().getFullYear();
        const res = await apiRequest('GET', `/api/finance/report/monthly?year=${year}`);
        FinState.monthlyReport = res;
        renderMonthlyReport(res);
        renderMonthlyChart(res.months || []);
    } catch (err) {
        console.error('Failed to fetch monthly report', err);
    }
}

let salaryRequestGeneration = 0;
let salaryAvailability = { available: false, message: 'Оберіть місяць, щоб перевірити доступ до звіту.' };

function salarySurfaceAvailability() {
    return window.getLegacyBusinessSurfaceAvailability?.('finance_salary')
        || { available: false, code: 'business_profile_unavailable', message: 'Очікуємо перевірку доступу до бізнесу.' };
}

function salaryRequestContextKey() {
    return JSON.stringify([
        window.getLegacyBusinessSurfaceContextKey?.('finance_salary') || '',
        document.getElementById('salaryMonth')?.value || ''
    ]);
}

function clearSalaryWorkspace(availability = salarySurfaceAvailability()) {
    FinState.salaryReport = null;
    FinState.salaryWorkspace = null;
    FinState.selectedSalaryStaffId = null;
    FinState.creatingSalaryScheme = false;
    salaryAvailability = availability.available
        ? { available: false, message: 'Перевіряємо доступ і завантажуємо звіт…' } : availability;
    for (const id of ['salaryStaffList', 'salaryMainPanel', 'salaryPreviewPanel']) {
        const panel = document.getElementById(id);
        if (panel) panel.innerHTML = id === 'salaryMainPanel'
            ? `<div class="salary-muted" role="status">${escapeHtml(salaryAvailability.message || 'Звіт тимчасово недоступний.')}</div>` : '';
    }
    document.querySelectorAll('.salary-mode-btn, #salaryCreateSchemeBtn, #salaryGenerateReportBtn')
        .forEach(button => { button.disabled = true; });
}

function invalidateSalaryBusinessContext() {
    salaryRequestGeneration++;
    clearSalaryWorkspace();
    resetFreelancePayroll();
    syncFreelancePayrollPanel();
    if (FinState.currentTab === 'salary') void fetchSalaryReport();
}

async function fetchSalaryReport() {
    const generation = ++salaryRequestGeneration;
    const requestKey = salaryRequestContextKey();
    const current = () => generation === salaryRequestGeneration && requestKey === salaryRequestContextKey();
    const availability = salarySurfaceAvailability();
    clearSalaryWorkspace(availability.available
        ? { available: false, message: 'Перевіряємо доступ і завантажуємо звіт…' } : availability);
    if (!availability.available) return;
    try {
        const month = document.getElementById('salaryMonth')?.value;
        if (!month) return;
        // The guarded report must authorize this workspace before loading legacy schemes.
        const report = await apiRequest('GET', `/api/finance/report/salary?month=${month}`);
        if (!current() || !report || !salarySurfaceAvailability().available) return;
        const workspace = await apiRequest('GET', `/api/payroll/schemes?month=${month}`);
        if (!current() || !workspace || !salarySurfaceAvailability().available) return;
        salaryAvailability = { available: true };
        FinState.salaryReport = report;
        FinState.salaryWorkspace = {
            ...(workspace || {}),
            ...(report || {}),
            staff: report?.staff || workspace?.staff || [],
            schemes: workspace?.schemes || [],
            totals: report?.totals || workspace?.totals || {},
            month
        };
        const rows = FinState.salaryWorkspace.staff || [];
        if (!rows.some(row => String(row.staffId || row.id) === String(FinState.selectedSalaryStaffId))) {
            FinState.selectedSalaryStaffId = rows[0]?.staffId || rows[0]?.id || null;
        }
        renderSalaryWorkspace();
    } catch (err) {
        if (!current()) return;
        clearSalaryWorkspace({ available: false, code: err.code,
            message: err.code === 'finance_salary_not_migrated' ? err.message : 'Не вдалося завантажити звіт. Оновіть сторінку та повторіть спробу.' });
        if (err.code === 'finance_salary_not_migrated') {
            window.noteLegacyBusinessSurfaceUnavailable?.('finance_salary', { code: err.code, message: err.message });
        }
    }
}

async function saveTransaction() {
    if (!financeCanManageTransactions()) {
        showNotification('Недостатньо прав для керування фінансовими транзакціями', 'error');
        return;
    }
    const btn = document.getElementById('saveTransBtn');
    if (btn && btn.disabled) return;
    const type = document.getElementById('editType')?.value;
    const categoryId = document.getElementById('editCategory')?.value;
    const amountInput = String(document.getElementById('editAmount')?.value || '').trim();
    const amount = Number(amountInput);
    const date = document.getElementById('editDate')?.value;
    const paymentMethod = document.getElementById('editPayment')?.value;
    const description = document.getElementById('editDescription')?.value.trim();

    // The income of a booking priced to the kopeck. Its sum is not typed here: left out, the server keeps it.
    const stored = FinState.editingId ? FinState.transactions.find(t => t.id === FinState.editingId)?.amount : null;
    const keepsKopecks = stored != null && !Number.isInteger(stored) && amount === stored;
    if (!keepsKopecks && (!/^\d+$/.test(amountInput) || !Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647)) {
        showNotification('Вкажіть додатну цілу суму гривень (до 2 147 483 647)', 'error');
        return;
    }
    if (!date) {
        showNotification('Вкажіть дату', 'error');
        return;
    }

    const data = { type, categoryId: categoryId ? parseInt(categoryId) : null, ...(keepsKopecks ? {} : { amount }), date, paymentMethod: paymentMethod || null, description: description || null };

    if (btn) btn.disabled = true;
    try {
        if (FinState.editingId) {
            await apiRequest('PUT', `/api/finance/transactions/${FinState.editingId}`, data);
            showNotification('Транзакцію оновлено');
        } else {
            await apiRequest('POST', '/api/finance/transactions', data);
            showNotification('Транзакцію створено');
        }
        await closeTransModal(true);
        refreshData();
    } catch (err) {
        showNotification(financeErrorText(err, 'Не вдалося зберегти транзакцію. Перевірте список, перш ніж повторювати.'), 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}

// The park's calendar day. toISOString() still shows yesterday until 2-3 am in Kyiv.
function financeToday() {
    return freelancePayrollDate.format(new Date());
}

const FINANCE_ERROR_TEXT = {
    finance_amount_invalid: 'Вкажіть додатну цілу суму гривень (до 2 147 483 647)',
    finance_transaction_changed: 'Поки форма була відкрита, цю транзакцію змінили. Оновіть сторінку й перевірте дані.',
    PAYROLL_PAYMENT_MANAGED: 'Цю транзакцію створила виплата зарплати, тому тут її не змінити. Змініть або скасуйте саму виплату в розділі зарплати.',
    'Transaction not found': 'Цієї транзакції вже немає. Оновіть сторінку.',
    'Category not found in selected business': 'Такої категорії немає в обраному бізнесі. Виберіть іншу.',
    'Category type does not match transaction type': 'Категорія не підходить до типу транзакції. Виберіть іншу.',
    'Booking not found in selected business': 'Такого бронювання немає в обраному бізнесі.',
    'Account not found in selected business': 'Такого рахунку немає в обраному бізнесі.'
};

// Tells the person why the server refused. English and technical texts never reach the screen.
function financeErrorText(err, fallback) {
    const message = String(err?.message || '');
    const known = FINANCE_ERROR_TEXT[err?.code] || FINANCE_ERROR_TEXT[message];
    if (known) return known;
    if (/[а-яіїєґ]/i.test(message)) return message;
    if (err?.status === 403) return 'Недостатньо прав для цієї дії';
    return fallback;
}

async function deleteTransaction(id) {
    if (!financeCanManageTransactions()) {
        showNotification('Недостатньо прав для керування фінансовими транзакціями', 'error');
        return;
    }
    const isPayment = FinState.transactions.find(t => t.id === id)?.type === 'payment';
    const question = isPayment ? 'Видалити оплату? Борг бронювання знову зросте на цю суму.' : 'Видалити транзакцію?';
    if (!await confirmModal(question, { type: 'danger', okText: 'Видалити' })) return;
    try {
        await apiRequest('DELETE', `/api/finance/transactions/${id}`);
        showNotification('Транзакцію видалено');
        refreshData();
    } catch (err) {
        showNotification(financeErrorText(err, 'Не вдалося видалити транзакцію. Оновіть сторінку й перевірте список.'), 'error');
    }
}

// ==========================================
// RENDERING — STATS
// ==========================================

function renderStats(data) {
    const el = document.getElementById('finStats');
    if (!data || !data.totals) {
        el.innerHTML = '';
        return;
    }
    const t = data.totals;
    el.innerHTML = `
        <div class="fin-stat-card fin-stat-income">
            <div class="fin-stat-value">${formatMoney(t.held ?? t.income)}</div>
            <div class="fin-stat-label">Проведено (${t.incomeCount})</div>
        </div>
        <div class="fin-stat-card fin-stat-bookings">
            <div class="fin-stat-value">${formatMoney(t.received || 0)}</div>
            <div class="fin-stat-label">Отримано (${t.receivedCount || 0})</div>
        </div>
        <div class="fin-stat-card fin-stat-expense">
            <div class="fin-stat-value">${formatMoney(t.expense)}</div>
            <div class="fin-stat-label">Витрати (${t.expenseCount})</div>
        </div>
        <div class="fin-stat-card fin-stat-profit">
            <div class="fin-stat-value">${formatMoney(t.profit)}</div>
            <div class="fin-stat-label">Проведено мінус витрати</div>
        </div>
    `;
}

// ==========================================
// RENDERING — DAILY CHART
// ==========================================

function renderDailyChart(daily) {
    const el = document.getElementById('dailyChart');
    if (!daily || daily.length === 0) {
        el.innerHTML = '<div style="text-align:center;color:var(--gray-400);padding:40px">Немає даних за період</div>';
        renderFinanceChartReadout(el, 'dailyFinanceLegacy', []);
        return;
    }

    const maxVal = Math.max(...daily.map(d => Math.max(d.income, d.expense, d.received || 0)), 1);

    el.innerHTML = daily.map(d => {
        const incH = Math.max((d.income / maxVal) * 140, 2);
        const recH = Math.max(((d.received || 0) / maxVal) * 140, 2);
        const expH = Math.max((d.expense / maxVal) * 140, 2);
        const dayLabel = d.date.substring(8); // DD
        return `
            <div class="fin-bar-group">
                <div class="fin-bar-pair">
                    <div class="fin-bar income" style="height:${incH}px" title="Проведено: ${formatMoney(d.income)}"></div>
                    <div class="fin-bar received" style="height:${recH}px" title="Отримано: ${formatMoney(d.received || 0)}"></div>
                    <div class="fin-bar expense" style="height:${expH}px" title="Витрати: ${formatMoney(d.expense)}"></div>
                </div>
                <div class="fin-bar-label">${dayLabel}</div>
            </div>
        `;
    }).join('');
    const dayMoney = window.CrmAnalyticsWidgets?.fmtDayMoney;
    renderFinanceChartReadout(el, 'dailyFinanceLegacy', daily.map(d => ({
        label: formatDayMonth(d.date),
        value: dayMoney ? dayMoney(d, formatCompactMoney) : `+${formatCompactMoney(d.income)} / -${formatCompactMoney(d.expense)}`
    })));
}

// ==========================================
// RENDERING — CATEGORY BREAKDOWN
// ==========================================

function renderCategoryBreakdown(incomeData, expenseData) {
    renderCatSection('incomeCats', incomeData, '#10B981');
    renderCatSection('expenseCats', expenseData, '#EF4444');
}

// Planned value comes from bookings, independently of the income entries in the journal.
function renderIncomeCategoryNote(totals = {}) {
    const el = document.getElementById('incomeCatsNote');
    if (!el) return;
    const planned = Number(totals.planned) || 0;
    el.hidden = planned <= 0;
    el.textContent = planned > 0 ? `Майбутні події на ${formatMoney(planned)} не входять до «Проведено». Тут вони враховані лише за наявності запису доходу за цей період.` : '';
}

function renderCatSection(elId, data, color) {
    const el = document.getElementById(elId);
    if (!data || data.length === 0) {
        el.innerHTML = '<div style="color:var(--gray-400);font-size:13px;padding:8px">Немає даних</div>';
        return;
    }
    const maxTotal = Math.max(...data.map(d => d.total), 1);
    el.innerHTML = data.map(d => `
        <div class="fin-cat-row">
            <span class="fin-cat-icon">${escapeHtml(d.icon) || '📋'}</span>
            <span class="fin-cat-name">${escapeHtml(d.name)}</span>
            <div class="fin-cat-bar">
                <div class="fin-cat-bar-fill" style="width:${Math.round(d.total / maxTotal * 100)}%;background:${d.color || color}"></div>
            </div>
            <span class="fin-cat-amount" style="color:${d.color || color}">${formatMoney(d.total)}</span>
        </div>
    `).join('');
}

// ==========================================
// RENDERING — UNIFIED FINANCE + ANALYTICS
// ==========================================

function financeMetricParts() {
    const analytics = FinState.analyticsOverview || {};
    const dashboard = FinState.dashboard || {};
    const bookings = analytics.bookings || {};
    const finance = analytics.finance || dashboard.totals || {};
    const customers = analytics.customers || {};
    const hr = analytics.hr || {};
    const totals = dashboard.totals || {};
    const income = Number(finance.income ?? totals.income ?? 0);
    const expense = Number(finance.expense ?? totals.expense ?? 0);
    const profit = Number(finance.profit ?? totals.profit ?? (income - expense));
    const margin = income > 0 ? Math.round((profit / income) * 100) : 0;
    const received = Number(finance.received ?? totals.received ?? 0);
    return { bookings, finance, customers, hr, income, received, expense, profit, margin };
}

function renderExecutiveCards() {
    const el = document.getElementById('faExecutiveZone');
    if (!el) return;
    if (FinState.unifiedErrors.includes('analyticsOverview')) {
        showFinancePanelError(el, retryUnifiedSources);
        return;
    }
    const { finance, income, received, expense, profit, margin } = financeMetricParts();
    el.innerHTML = `
        <article class="fa-exec-card green">
            <div class="fa-exec-label">Проведено</div>
            <div class="fa-exec-value">${formatMoney(income)}</div>
            <div class="fa-exec-meta">${heldMoneyNote(finance)}</div>
        </article>
        <article class="fa-exec-card blue">
            <div class="fa-exec-label">Отримано</div>
            <div class="fa-exec-value">${formatMoney(received)}</div>
            <div class="fa-exec-meta">Фактичні надходження з урахуванням завдатків і повернень</div>
        </article>
        <article class="fa-exec-card red">
            <div class="fa-exec-label">Витрати</div>
            <div class="fa-exec-value">${formatMoney(expense)}</div>
            <div class="fa-exec-meta">Фінансові операції за період</div>
        </article>
        <article class="fa-exec-card ${profit < 0 ? 'red' : 'purple'}">
            <div class="fa-exec-label">Проведено мінус витрати</div>
            <div class="fa-exec-value">${formatMoney(profit)}</div>
            <div class="fa-exec-meta">Маржа ${margin}% за цими даними</div>
        </article>
    `;
}

function renderActionRail() {
    const el = document.getElementById('faActionRail');
    if (!el) return;
    if (FinState.unifiedErrors.includes('analyticsOverview')) {
        el.replaceChildren();
        return;
    }
    const { profit, margin } = financeMetricParts();
    const needsAttention = profit < 0 || margin < 15;
    el.innerHTML = `<div class="fa-attention ${needsAttention ? 'is-warning' : ''}">
        <div><strong>${needsAttention ? 'Потребує уваги' : 'Показники за період'}</strong>
        <span>${profit < 0 ? 'Витрати більші за проведене.' : margin < 15 ? 'Маржа нижча за 15%.' : 'Перегляньте рух коштів і аналітику за потреби.'}</span></div>
        <button type="button" class="btn-page-secondary" data-fa-action="${needsAttention ? 'transactions' : 'insights'}">${needsAttention ? 'Перевірити транзакції' : 'Відкрити аналітику'}</button>
    </div>`;
}

function renderOverviewWorkspace() {
    const el = document.getElementById('faWorkspace');
    if (!el) return;
    el.innerHTML = `
        <div class="fa-panel-grid fa-overview-trend">
            <section class="an-chart-container">
                <h3 class="an-chart-title">Фінансові потоки по днях <span>· інші розрізи у «Результати й аналітика»</span></h3>
                <div id="dailyFinanceChart" class="an-bar-chart"></div>
                <div class="an-legend">
                    <span class="an-legend-item"><span class="an-legend-dot an-legend-dot--success"></span>Проведено</span>
                    <span class="an-legend-item"><span class="an-legend-dot an-legend-dot--info"></span>Отримано</span>
                    <span class="an-legend-item"><span class="an-legend-dot an-legend-dot--danger"></span>Витрати</span>
                </div>
            </section>
        </div>
    `;
    if (showUnifiedSourceError('analyticsCharts', ['dailyFinanceChart'])) return;
    const widgets = window.CrmAnalyticsWidgets || {};
    const charts = FinState.analyticsCharts || {};
    widgets.renderDailyFinanceChart?.(charts.dailyFinance || []);
}

function renderInsightsWorkspace() {
    const el = document.getElementById('faWorkspace');
    if (!el) return;
    const { bookings, customers, hr } = financeMetricParts();
    const bookingRevenue = Number(bookings.revenue ?? FinState.dashboard?.bookingRevenue?.revenue ?? 0);
    const bookingCount = Number(bookings.total ?? FinState.dashboard?.bookingRevenue?.count ?? 0);
    const avgCheck = Number(bookings.avgCheck ?? (bookingCount ? bookingRevenue / bookingCount : 0));
    el.innerHTML = `
        <section id="financeInsightsMetrics" class="an-section" aria-label="Деталі показників за період">
            <h3 class="an-section-title">Деталі показників за період</h3>
            <div class="fa-insights-metrics">
                <article class="fa-insight-metric"><span>Нові клієнти</span><strong>${Number(customers.newCustomers || 0)}</strong><small>Попередній період: ${Number(customers.prevNew || 0)}</small></article>
                <article class="fa-insight-metric"><span>Навантаження команди</span><strong>${Number(hr.totalHours || 0)} год</strong><small>Активних працівників: ${Number(hr.activeStaff || 0)}</small></article>
                <article class="fa-insight-metric"><span>Середній чек бронювання</span><strong>${formatMoney(avgCheck)}</strong><small>Бронювань за період: ${bookingCount}</small></article>
                <article class="fa-insight-metric"><span>Статуси бронювань</span><strong>${Number(bookings.confirmed || 0)} підтверджено</strong><small>Попередніх: ${Number(bookings.preliminary || 0)}</small></article>
            </div>
        </section>
        <div class="fa-panel-grid">
            <section class="an-chart-container"><h3 class="an-chart-title">Доходи бронювань по днях</h3><div id="dailyBookingsChart" class="an-bar-chart"></div>
                <div class="an-legend">
                    <span class="an-legend-item"><span class="an-legend-dot an-legend-dot--success"></span>Виручка</span>
                    <span class="an-legend-item"><span class="an-legend-dot an-legend-dot--info"></span>Кількість бронювань</span>
                </div></section>
            <section class="an-chart-container"><h3 class="an-chart-title">Топ програм за виручкою</h3><div id="topProgramsChart"></div></section>
        </div>
        <section class="an-chart-container"><h3 class="an-chart-title">Фінансові категорії</h3><p class="fa-scope-note">Доходи й витрати з фінансового журналу за датою операції. Дохід за бронюванням може потрапити сюди ще до події та оплати.</p><div id="finCatsChart"></div></section>
        <div id="comparisonContent"></div>
        <div id="dealsLifecycleContent"></div>
        <section class="an-section">
            <h3 class="an-section-title">Операційні патерни</h3>
            <div class="fa-panel-grid">
                <section class="an-chart-container">
                    <h3 class="an-chart-title">Кількість бронювань за днями тижня</h3>
                    <div id="weekdayChart" class="an-bar-chart an-bar-chart--weekday"></div>
                </section>
                <section class="an-chart-container">
                    <h3 class="an-chart-title">Сегменти клієнтів</h3>
                    <div id="segmentsChart"></div>
                </section>
            </div>
        </section>
    `;
    const widgets = window.CrmAnalyticsWidgets || {};
    const charts = FinState.analyticsCharts || {};
    showUnifiedSourceError('analyticsOverview', ['financeInsightsMetrics']);
    if (!showUnifiedSourceError('analyticsCharts', ['dailyBookingsChart', 'topProgramsChart', 'finCatsChart', 'weekdayChart', 'segmentsChart'])) {
        widgets.renderDailyBookingsChart?.(charts.dailyBookings || []);
        widgets.renderTopPrograms?.(charts.topPrograms || []);
        widgets.renderFinCategories?.(charts.financeCategories || []);
        widgets.renderWeekdayChart?.(charts.weekdayLoad);
        widgets.renderSegments?.(charts.customerSegments || {});
    }
    if (!showUnifiedSourceError('comparison', ['comparisonContent'])) widgets.renderComparison?.(FinState.comparison);
    if (!showUnifiedSourceError('dealsLifecycle', ['dealsLifecycleContent']) && FinState.dealsLifecycle && (Number.isFinite(Number(FinState.dealsLifecycle.accepted))
        || FinState.dealsLifecycle.trend?.length)) widgets.renderDealsLifecycle?.(FinState.dealsLifecycle);
}

// A failed source replaces only its own blocks; the rest of the screen stays usable.
function showUnifiedSourceError(key, blockIds) {
    if (!FinState.unifiedErrors.includes(key)) return false;
    for (const id of blockIds) showFinancePanelError(document.getElementById(id), retryUnifiedSources);
    return true;
}

function renderCurrentFinanceMode() {
    if (FinState.mode === 'operations') return;
    renderExecutiveCards();
    renderActionRail();
    if (FinState.mode === 'insights') renderInsightsWorkspace();
    else renderOverviewWorkspace();
}

// ==========================================
// RENDERING — TRANSACTIONS TABLE
// ==========================================

function renderTransactionTable() {
    const tbody = document.getElementById('transTableBody');
    const canManageTransactions = financeCanManageTransactions();
    const actionHeader = document.getElementById('transActionHeader');
    if (actionHeader) actionHeader.hidden = !canManageTransactions;
    if (!FinState.transactions.length) {
        tbody.innerHTML = `<tr><td colspan="${canManageTransactions ? 8 : 7}" style="text-align:center;color:var(--gray-400);padding:24px">Немає транзакцій за період</td></tr>`;
        return;
    }

    tbody.innerHTML = FinState.transactions.map(t => {
        // A booking payment follows the booking's debt, so it is removed whole, never edited.
        const isPayment = t.type === 'payment';
        const amount = typeof t.amount === 'string' && t.amount.trim() ? Number(t.amount) : t.amount;
        let displayAmount = '—';
        if (Number.isFinite(amount)) {
            // Negative expenses reverse the usual outflow. Apply the direction only once.
            const signed = t.type === 'expense' ? -amount : amount;
            const sign = signed < 0 ? '-' : signed > 0 ? '+' : '';
            displayAmount = sign + formatMoney(Math.abs(signed));
        }
        const typeLabel = isPayment ? 'Оплата' : (t.type === 'income' ? 'Дохід' : 'Витрата');
        const action = isPayment
            ? `<button type="button" class="btn-page-secondary fin-transaction-edit" onclick="confirmDeleteTransaction(${t.id})">Видалити</button>`
            : `<button type="button" class="btn-page-secondary fin-transaction-edit" onclick="event.stopPropagation(); editTransaction(${t.id}, this)">Редагувати</button>`;
        return `
        <tr${canManageTransactions && !isPayment ? ` onclick="editTransaction(${t.id})" title="Натисніть для редагування"` : ''}>
            <td data-label="Дата">${formatDate(t.date)}</td>
            <td data-label="Тип"><span class="fin-type-badge ${t.type}">${typeLabel}</span></td>
            <td data-label="Категорія">${escapeHtml(t.categoryIcon) || ''} ${escapeHtml(t.categoryName) || '—'}</td>
            <td data-label="Опис" class="fin-cell-description">${escapeHtml(t.description) || '—'}${t.payrollHistoricalClassification ? `<br><small>${escapeHtml(SALARY_STATUS_LABELS[t.payrollHistoricalClassification] || t.payrollHistoricalClassification)} · ${escapeHtml(t.payrollHistoricalMessage || '')}</small>` : ''}</td>
            <td data-label="Сума" class="fin-amount-${t.type}">${displayAmount}</td>
            <td data-label="Оплата">${t.paymentMethod ? `<span class="fin-payment-badge">${PAYMENT_LABELS[t.paymentMethod] || escapeHtml(t.paymentMethod)}</span>` : '—'}</td>
            <td data-label="Створив">${escapeHtml(t.createdBy) || '—'}</td>
            ${canManageTransactions ? `<td class="fin-cell-action">${action}</td>` : ''}
        </tr>`;
    }).join('');
}

// ==========================================
// RENDERING — PAGINATION
// ==========================================

// First and last page, plus the neighbours of the current one.
function paginationPages(current, total) {
    const pages = new Set([1, total]);
    for (let p = current - 1; p <= current + 1; p++) if (p > 1 && p < total) pages.add(p);
    return [...pages].sort((a, b) => a - b);
}

function renderPagination() {
    const el = document.getElementById('pagination');
    if (FinState.totalPages <= 1) { el.innerHTML = ''; return; }

    let html = `<button aria-label="Попередня сторінка" ${FinState.page <= 1 ? 'disabled' : ''} onclick="goToPage(${FinState.page - 1})">←</button>`;
    let previous = 0;
    for (const p of paginationPages(FinState.page, FinState.totalPages)) {
        if (p - previous > 1) html += '<span class="fin-pagination-gap" aria-hidden="true">…</span>';
        html += `<button class="${p === FinState.page ? 'active' : ''}" ${p === FinState.page ? 'aria-current="page"' : ''} onclick="goToPage(${p})">${p}</button>`;
        previous = p;
    }
    html += `<button aria-label="Наступна сторінка" ${FinState.page >= FinState.totalPages ? 'disabled' : ''} onclick="goToPage(${FinState.page + 1})">→</button>`;
    el.innerHTML = html;
}

// ==========================================
// RENDERING — MONTHLY REPORT
// ==========================================

function renderMonthlyReport(data) {
    if (!data || !data.months) return;

    const tbody = document.getElementById('monthlyTableBody');
    tbody.innerHTML = data.months.map(m => `
        <tr>
            <td>${m.monthName}</td>
            <td class="fin-amount-income">${formatMoney(m.income)}</td>
            <td class="fin-amount-expense">${formatMoney(m.expense)}</td>
            <td style="color:${m.profit >= 0 ? '#10B981' : '#EF4444'};font-weight:700">${formatMoney(m.profit)}</td>
        </tr>
    `).join('');

    const tfoot = document.getElementById('monthlyTableFoot');
    const t = data.totals;
    tfoot.innerHTML = `
        <tr>
            <td>РАЗОМ</td>
            <td class="fin-amount-income">${formatMoney(t.income)}</td>
            <td class="fin-amount-expense">${formatMoney(t.expense)}</td>
            <td style="color:${t.profit >= 0 ? '#10B981' : '#EF4444'};font-weight:700">${formatMoney(t.profit)}</td>
        </tr>
    `;
}

function renderMonthlyChart(months) {
    const el = document.getElementById('monthlyChart');
    if (!months || months.length === 0) {
        el.innerHTML = '<div style="text-align:center;color:var(--gray-400);padding:40px">Немає даних</div>';
        renderFinanceChartReadout(el, 'monthlyFinance', []);
        return;
    }

    const maxVal = Math.max(...months.map(m => Math.max(m.income, m.expense)), 1);
    const SHORT_MONTHS = ['Січ', 'Лют', 'Бер', 'Кві', 'Тра', 'Чер', 'Лип', 'Сер', 'Вер', 'Жов', 'Лис', 'Гру'];

    el.innerHTML = months.map((m, i) => {
        const incH = Math.max((m.income / maxVal) * 140, 2);
        const expH = Math.max((m.expense / maxVal) * 140, 2);
        return `
            <div class="fin-bar-group">
                <div class="fin-bar-pair">
                    <div class="fin-bar income" style="height:${incH}px" title="${m.monthName} · доходи за обліком ${formatMoney(m.income)}"></div>
                    <div class="fin-bar expense" style="height:${expH}px" title="${m.monthName} · витрати за обліком ${formatMoney(m.expense)}"></div>
                </div>
                <div class="fin-bar-label">${SHORT_MONTHS[i]}</div>
            </div>
        `;
    }).join('');
    renderFinanceChartReadout(el, 'monthlyFinance', months.map((m, i) => ({
        label: SHORT_MONTHS[i] || m.monthName || String(i + 1),
        value: `+${formatCompactMoney(m.income)} / -${formatCompactMoney(m.expense)}`
    })));
}

// ==========================================
// RENDERING — SALARY REPORT
// ==========================================

function renderSalaryReport(data) {
    renderSalaryReportTable(data || FinState.salaryWorkspace);
}

function getSalaryRows() {
    return FinState.salaryWorkspace?.staff || FinState.salaryReport?.staff || [];
}

function getSelectedSalaryRow() {
    const rows = getSalaryRows();
    return rows.find(row => String(row.staffId || row.id) === String(FinState.selectedSalaryStaffId)) || rows[0] || null;
}

function getSalarySchemes() {
    return FinState.salaryWorkspace?.schemes || [];
}

function getEditableSchemeForRow(row) {
    if (!row) return null;
    const schemes = getSalarySchemes();
    return schemes.find(s => String(s.id) === String(row.schemeId)) || null;
}

function salaryNumber(value) {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
}

function salarySchemePill(type) {
    const schemeType = type || 'hourly';
    return `<span class="salary-pill ${schemeType}">${SALARY_SCHEME_DISPLAY_LABELS[schemeType] || schemeType}</span>`;
}

function salaryStatusPill(status) {
    const value = status || 'draft';
    return `<span class="salary-status ${value}">${SALARY_STATUS_LABELS[value] || value}</span>`;
}

function financeCanUsePayrollAction(action) {
    if (typeof canUseAction === 'function') return canUseAction(action) === true;
    if (typeof canAccess === 'function') return canAccess(action) === true;
    return false;
}

function financeCanManageTransactions() {
    return typeof canAccessPage === 'function'
        && canAccessPage('/finance')
        && financeCanUsePayrollAction('finance.manage');
}
function financeCanExportData() {
    return financeCanUsePayrollAction('finance.export') && financeCanUsePayrollAction('view_revenue');
}


function financeCanExportPayroll() {
    return financeCanUsePayrollAction('hr.payroll.view') && financeCanUsePayrollAction('hr.payroll.export');
}

const PAYROLL_INSTALLMENT_KIND_LABELS = {
    advance: 'Аванс',
    final: 'Фінальна зарплата'
};

const PAYROLL_INSTALLMENT_STATUS_LABELS = {
    draft: 'Чернетка',
    approved: 'Погоджено',
    due: 'До сплати',
    overdue: 'Прострочено',
    partially_paid: 'Частково виплачено',
    paid: 'Виплачено',
    overpaid: 'Переплата',
    reversed: 'Сторновано',
    not_due: 'Ще не час',
    conflict: 'Конфлікт',
    error: 'Помилка',
    view_only: 'Тільки перегляд'
};

const PAYROLL_BLOCKER_MESSAGES = {
    PAYROLL_LEAVE_POLICY_UNDEFINED: 'Для відпустки, лікарняного, вихідного або неоплачуваного дня потрібно вказати правило оплати. Погодження заблоковано без правила оплати.',
    PAYROLL_LEAVE_POLICY_UNSUPPORTED: 'Обране правило оплати відсутності не підходить для розрахунку зарплати. Погодження заблоковано.',
    PAYROLL_ATTENDANCE_OPEN: 'Є незакритий запис відвідування. Погодити зарплату можна тільки після закриття табеля.',
    PAYROLL_MONTHLY_NORM_REQUIRED: 'Не визначена місячна норма для розрахунку зарплати. Погодження заблоковано.',
    PAYROLL_ADVANCE_PLANNED_NORM_REQUIRED: 'Не визначена планова норма для авансу. Погодження заблоковано.'
};

function payrollBlockerMessage(issue = {}) {
    const code = String(issue.code || '').trim();
    return PAYROLL_BLOCKER_MESSAGES[code] || issue.message || 'Зарплату треба перевірити перед погодженням.';
}

function payrollDateValue(value) {
    if (!value) return '';
    if (typeof value === 'string') return value.slice(0, 10);
    try {
        return new Date(value).toISOString().slice(0, 10);
    } catch (err) {
        return '';
    }
}

function payrollNextMonthStart(value) {
    const date = payrollDateValue(value);
    const match = date.match(/^(\d{4})-(\d{2})-\d{2}$/);
    if (!match) return '';
    return new Date(Date.UTC(Number(match[1]), Number(match[2]), 1)).toISOString().slice(0, 10);
}

function payrollDisplayDate(value) {
    const date = payrollDateValue(value);
    return date ? formatDate(date) : '—';
}

function payrollDisplayDateTime(value) {
    if (!value) return '—';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return payrollDisplayDate(value);
    return parsed.toLocaleString('uk-UA', {
        dateStyle: 'short',
        timeStyle: 'short'
    });
}

function salaryInstallments(row = {}) {
    const installments = row.installments
        || row.payrollInstallments
        || row.payroll_installments
        || row.payrollSettlement?.installments
        || row.payroll_settlement?.installments
        || row.settlementModel?.installments
        || row.settlement_model?.installments
        || [];
    return Array.isArray(installments) ? installments : [];
}

function salaryInstallmentMovements(installment = {}) {
    const movements = installment.movements
        || installment.paymentMovements
        || installment.payment_movements
        || [];
    return Array.isArray(movements) ? movements : [];
}

function payrollAmount(value) {
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : 0;
}

function nullablePayrollAmount(value) {
    if (value === null || value === undefined || value === '') return null;
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : null;
}

function formatPayrollFactAmount(value) {
    const amount = nullablePayrollAmount(value);
    return amount === null ? '—' : formatMoney(amount);
}

function payrollRowPaidAmount(row = {}) {
    const direct = nullablePayrollAmount(row.paidAmount ?? row.paid_amount);
    if (direct !== null) return direct;
    const installments = salaryInstallments(row);
    return installments.length
        ? installments.reduce((sum, installment) => sum + payrollAmount(installment.paidAmount ?? installment.paid_amount), 0)
        : null;
}

function payrollRowBalanceAmount(row = {}) {
    const direct = nullablePayrollAmount(
        row.balanceAmount ?? row.balance_amount ?? row.outstandingAmount ?? row.outstanding_amount
    );
    if (direct !== null) return direct;
    const installments = salaryInstallments(row);
    return installments.length
        ? installments.reduce((sum, installment) => sum + payrollAmount(installment.outstandingAmount ?? installment.outstanding_amount ?? installment.balanceAmount ?? installment.balance_amount), 0)
        : null;
}

function payrollRowDisplayStatus(row = {}) {
    return row.payrollSettlement?.legacy?.historicalStatus
        || row.payroll_settlement?.legacy?.historicalStatus
        || row.status
        || 'draft';
}

function payrollInstallmentTone(status) {
    if (['paid', 'not_due'].includes(status)) return 'is-positive';
    if (['overdue', 'partially_paid'].includes(status)) return 'is-warning';
    if (['overpaid', 'reversed', 'conflict', 'error'].includes(status)) return 'is-negative';
    return 'is-neutral';
}

function payrollInstallmentBlockers(installment = {}) {
    const direct = Array.isArray(installment.blockers) ? installment.blockers : [];
    const blocking = Array.isArray(installment.blockingIssues) ? installment.blockingIssues : [];
    const payroll = Array.isArray(installment.payrollBlockingIssues) ? installment.payrollBlockingIssues : [];
    const snapshot = installment.calculationSnapshot || installment.calculation_snapshot || {};
    const snapshotBlockers = Array.isArray(snapshot.blockers) ? snapshot.blockers : [];
    return [...direct, ...blocking, ...payroll, ...snapshotBlockers];
}

function renderPayrollInstallmentBlockers(installment = {}) {
    const blockers = payrollInstallmentBlockers(installment);
    if (!blockers.length) return '';
    return `<div class="salary-additional-warning" role="alert">
        ${blockers.map(issue => `<div><code>${escapeHtml(issue.code || 'PAYROLL_BLOCKED')}</code> — ${escapeHtml(payrollBlockerMessage(issue))}</div>`).join('')}
    </div>`;
}

function payrollBusinessContext() {
    return FinState.salaryWorkspace?.businessContext
        || FinState.salaryReport?.businessContext
        || FinState.currentBusinessContext
        || 'event_genix';
}

function payrollApiUrl(url, businessContext = payrollBusinessContext()) {
    if (!businessContext) return url;
    const separator = url.includes('?') ? '&' : '?';
    return `${url}${separator}businessContext=${encodeURIComponent(businessContext)}`;
}

function payrollIdempotencyKey(prefix, id) {
    if (globalThis.crypto?.randomUUID) return `${prefix}-${id}-${globalThis.crypto.randomUUID()}`;
    return `${prefix}-${id}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function payrollApiRequest(method, url, body, headers = {}) {
    const requestHeaders = { ...headers, ...getAuthHeaders(false) };
    if (body) requestHeaders['Content-Type'] = 'application/json';
    const res = await apiFetchWithAuthRetry(url, {
        method,
        headers: requestHeaders,
        body: body ? JSON.stringify(body) : undefined
    });
    if (!res || handleAuthError(res)) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
        const err = new Error(data?.error || data?.message || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = data?.code;
        throw err;
    }
    return data;
}

async function fetchPayrollPaymentOptions() {
    return payrollApiRequest('GET', payrollApiUrl('/api/payroll/payment-options'));
}

const freelancePayrollLabels = { unpaid: 'До виплати', partially_paid: 'Частково оплачено', paid: 'Оплачено' };
const freelancePayrollDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });
let freelancePayrollRequest = 0;

function freelancePayrollPanelVisible() {
    const scope = window.getCrmBusinessScope?.();
    return scope?.mode === 'single' && scope.activeContext === 'event_genix'
        && financeCanUsePayrollAction('view_payroll');
}

function freelancePayrollApiUrl(path) {
    return payrollApiUrl(`/api/payroll/freelance/${path}`, 'event_genix');
}

function freelanceRateFields() {
    return [
        { name: 'rateUnit', label: 'Спосіб розрахунку', type: 'select', required: true,
            options: '<option value="hour">За годину</option><option value="fixed">За вихід</option>' },
        { name: 'rate', label: 'Ставка або сума, грн', required: true }
    ];
}

function formatFreelanceMinutes(value) {
    const minutes = Number(value) || 0;
    return [Math.floor(minutes / 60) ? Math.floor(minutes / 60) + ' год' : '', minutes % 60 + ' хв'].filter(Boolean).join(' ');
}

function formatFreelanceClock(minutes) {
    const time = String(Math.floor(minutes / 60) % 24).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
    return minutes >= 1440 ? time + ' (+1 день)' : time;
}

function freelancePlannedInterval(block) {
    const day = offset => offset === 1 ? ' (+1 день)' : '';
    return block.shiftStart + day(block.startDayOffset) + '–' + block.shiftEnd + day(block.endDayOffset);
}

function freelanceScheduleUrl(staffId, date, segmentId) {
    const query = new URLSearchParams({ scheduleStaff: staffId, scheduleDate: date, scheduleSegment: segmentId });
    return '/staff?' + query;
}

function renderFreelanceWorkday(day, canRules, canConfirm, date) {
    const needsTerms = day.attendanceState === 'ready' && day.segments.some(block =>
        block.workMode === 'freelance' && block.observedMinutes > 0 && !block.termsId);
    return `<article class="freelance-workday">
        <header class="freelance-record-meta">
            <h4 id="freelanceWorkday-${Number(day.shift_id)}" tabindex="-1">${escapeHtml(day.staff_name)}</h4>
            <p>${escapeHtml(day.attendanceStatusLabel)}${day.attendanceState === 'ready'
                ? ' · ' + formatFreelanceMinutes(day.actualMinutes) : ''}</p>
            ${needsTerms ? '<p>Погодьте умови відпрацьованих блоків перед підтвердженням.</p>' : ''}
        </header>
        <ul class="freelance-blocks">
            ${day.segments.map(block => `<li>
                <div>
                    <strong>План ${escapeHtml(freelancePlannedInterval(block))}</strong>
                    <span> · ${formatFreelanceMinutes(block.plannedMinutes)}</span>
                    <span> · ${block.workMode === 'freelance' ? 'Фріланс' : 'За графіком'}</span>
                    ${block.workMode === 'freelance' ? `<p>Факт
                        ${block.actualIntervals?.length ? escapeHtml(block.actualIntervals
                            .map(interval => formatFreelanceClock(interval.start) + '–' + formatFreelanceClock(interval.end))
                            .join(', ') + ' · ' + formatFreelanceMinutes(block.observedMinutes)) : '—'}
                        · До розрахунку ${formatFreelanceMinutes(block.confirmedMinutes)}
                    </p>
                    <a href="${escapeHtml(freelanceScheduleUrl(day.staff_id, date, block.id))}">Відкрити в графіку</a>
                    <p>
                        ${block.rate ? escapeHtml(`${block.rate} грн ${block.rateUnit === 'hour' ? 'за годину' : 'за вихід'}`) : 'Оплату не погоджено'}
                        ${Number.isInteger(block.estimatedAmount) && !day.confirmed_at
                            ? ` · Орієнтовно ${formatMoney(block.estimatedAmount)}` : ''}
                    </p>` : ''}
                </div>
                ${block.workMode === 'freelance' && canRules && !day.confirmed_at ? `<button type="button" class="btn-page-secondary"
                    data-freelance-terms="${Number(block.id)}">Погодити умови</button>` : ''}
            </li>`).join('')}
        </ul>
        ${canConfirm && day.attendanceState === 'ready' && !needsTerms ? `<button type="button" class="btn-page-primary"
            data-freelance-confirm="${Number(day.shift_id)}">Підтвердити час</button>` : ''}
    </article>`;
}

function renderFreelanceSettlement(row, canPay, canReverse) {
    return `<article class="freelance-settlement" id="freelanceSettlement-${Number(row.segment_id)}">
        <header class="freelance-record-meta">
            <h4 tabindex="-1">${escapeHtml(row.staff_name)}</h4>
            <p><time datetime="${escapeHtml(row.work_date)}">${escapeHtml(formatDate(row.work_date))}</time>
                · ${escapeHtml(row.planned_start.slice(0, 5))}–${escapeHtml(row.planned_end.slice(0, 5))}</p>
            <p class="freelance-settlement-state">${escapeHtml(freelancePayrollLabels[row.status])}</p>
        </header>
        <dl class="freelance-amounts">
            <div><dt>До розрахунку</dt><dd>${formatFreelanceMinutes(row.minutes)}</dd></div>
            <div><dt>Нараховано</dt><dd>${formatMoney(row.amount)}</dd></div>
            <div><dt>Виплачено</dt><dd>${formatMoney(row.paid)}</dd></div>
            <div><dt>Залишок</dt><dd>${formatMoney(row.outstanding)}</dd></div>
        </dl>
        <div class="freelance-settlement-actions">
            ${canPay && Number(row.outstanding) > 0 ? `<button type="button" class="btn-page-primary"
                data-freelance-pay="${Number(row.segment_id)}">Зафіксувати виплату</button>` : ''}
        </div>
        ${row.movements.length ? `<details class="freelance-history">
            <summary class="btn-page-secondary">Історія виплат (${row.movements.length})</summary>
            <ul>${row.movements.map(move => `<li>
                <span>${escapeHtml(formatDate(move.date))} · ${escapeHtml(move.actor)}
                    · ${move.reversalOf ? 'Сторно' : 'Виплата'} <strong>${formatMoney(move.amount)}</strong></span>
                ${canReverse && !move.reversalOf && !row.movements.some(other => other.reversalOf === move.id)
                    ? `<button type="button" class="btn-page-danger"
                    data-freelance-reverse="${Number(move.id)}" data-freelance-block="${Number(row.segment_id)}">Сторнувати</button>` : ''}
            </li>`).join('')}</ul>
        </details>` : ''}
    </article>`;
}

function isFreelancePayrollActive() {
    return FinState.mode === 'operations' && FinState.currentTab === 'freelance' && freelancePayrollPanelVisible();
}

function resetFreelancePayroll() {
    freelancePayrollRequest++;
    const content = document.getElementById('freelancePayrollContent');
    if (!content) return;
    document.querySelector('#salaryPayrollActionModal[data-freelance-dialog]')?.close();
    content.replaceChildren();
    content.onclick = null;
    content.removeAttribute('aria-busy');
    document.getElementById('freelancePayrollRetry').hidden = true;
    document.getElementById('freelancePayrollStatus').textContent = '';
}

async function loadFreelancePayroll(restoreFocus) {
    const panel = document.getElementById('freelancePayrollPanel');
    const content = document.getElementById('freelancePayrollContent');
    const input = document.getElementById('freelancePayrollDate');
    if (!panel || !content || !input || !isFreelancePayrollActive()) return;
    const status = document.getElementById('freelancePayrollStatus');
    const retry = document.getElementById('freelancePayrollRetry');
    const date = input.value;
    const request = ++freelancePayrollRequest;
    const isCurrent = () => request === freelancePayrollRequest && input.value === date
        && isFreelancePayrollActive();
    content.replaceChildren();
    content.onclick = null;
    retry.hidden = true;
    status.textContent = date ? 'Завантаження фріланс-розрахунків…' : 'Виберіть робочу дату.';
    if (!date) return;
    content.setAttribute('aria-busy', 'true');
    try {
        const [work, settlement] = await Promise.all(['day', 'settlement'].map(path => payrollApiRequest('GET',
            freelancePayrollApiUrl(`${path}?date=${encodeURIComponent(date)}`))));
        if (!isCurrent()) return;
        if (!Array.isArray(work?.data) || !Array.isArray(settlement?.data)) {
            throw new Error('Не вдалося завантажити фріланс-розрахунки.');
        }
        const days = work.data;
        const payments = settlement.data;
        const canRules = financeCanUsePayrollAction('manage_payroll_rules');
        const canConfirm = financeCanUsePayrollAction('manage_payroll_accrual');
        const canPay = financeCanUsePayrollAction('confirm_payroll_payment');
        const canReverse = financeCanUsePayrollAction('reverse_payroll_payment');
        const dayRows = days.map(day => renderFreelanceWorkday(day, canRules, canConfirm, date)).join('');
        const renderSettlement = row => renderFreelanceSettlement(row, canPay, canReverse);
        const datePayments = payments.filter(row => row.work_date === date);
        const overdue = payments.filter(row => row.work_date < date && Number(row.outstanding) > 0);
        if (!days.length && !datePayments.length && !overdue.length) {
            status.textContent = 'За вибрану дату даних немає.';
            content.removeAttribute('aria-busy');
            return;
        }
        status.textContent = '';
        content.innerHTML = `
            <section aria-labelledby="freelanceWorkHeading">
                <h3 id="freelanceWorkHeading">Виходи за вибрану дату</h3>
                ${dayRows || '<p>Фріланс-виходів за цю дату немає.</p>'}
            </section>
            <section aria-labelledby="freelancePaymentsHeading">
                <h3 id="freelancePaymentsHeading">Розрахунки за вибрану дату</h3>
                ${datePayments.length ? datePayments.map(renderSettlement).join('') : '<p>Підтверджених розрахунків за цю дату немає.</p>'}
            </section>
            ${overdue.length ? `<section aria-labelledby="freelanceOverdueHeading">
                <h3 id="freelanceOverdueHeading">Залишки за попередні дні</h3>
                ${overdue.map(renderSettlement).join('')}
            </section>` : ''}`;
        content.removeAttribute('aria-busy');
        if (restoreFocus && document.activeElement === document.body) {
            const { selector, rowId } = restoreFocus;
            (content.querySelector(selector) || (rowId && content.querySelector(`#${rowId} h4`))
                || document.getElementById('freelanceTitle')).focus({ preventScroll: true });
        }

        content.onclick = async event => {
            const button = event.target.closest('button');
            if (!button || !isCurrent() || content.querySelector('button[aria-busy="true"]')) return;
            const { freelanceTerms, freelanceConfirm, freelancePay, freelanceReverse, freelanceBlock } = button.dataset;
            button.focus({ preventScroll: true });
            button.setAttribute('aria-busy', 'true');
            button.setAttribute('aria-disabled', 'true');
            let focusTarget;
            try {
                if (freelanceTerms) {
                    const day = days.find(item => item.segments.some(block => Number(block.id) === Number(freelanceTerms)));
                    const values = await openPayrollDialog({ title: 'Погодити умови виходу', freelance: true, fields: [
                        ...freelanceRateFields(), { name: 'reason', label: 'Причина', required: true }
                    ] });
                    if (!values || !isCurrent()) return;
                    await payrollApiRequest('POST', freelancePayrollApiUrl('terms'), {
                        ...values, staffId: day.staff_id, segmentId: freelanceTerms, date
                    });
                    focusTarget = { selector: `[data-freelance-terms="${freelanceTerms}"]` };
                } else if (freelanceConfirm) {
                    const day = days.find(item => Number(item.shift_id) === Number(freelanceConfirm));
                    const suggested = new Map((day.suggestedAllocations || []).map(item => [Number(item.segmentId), item.minutes]));
                    const fields = day.segments.map(block => ({
                        name: String(block.id),
                        label: freelancePlannedInterval(block) + ' · ' + (block.workMode === 'freelance' ? 'Фріланс' : 'За графіком') + ' (хв)',
                        type: 'number', value: suggested.get(Number(block.id)) ?? '', required: true
                    }));
                    if (day.unassignedMinutes) fields.push({
                        name: 'allocationReason', label: `Причина рознесення ${day.unassignedMinutes} хв поза планом`, required: true
                    });
                    const values = await openPayrollDialog({
                        title: `Підтвердити ${day.actualMinutes || 0} хв за блоками`, freelance: true, fields
                    });
                    if (!values || !isCurrent()) return;
                    await payrollApiRequest('POST', freelancePayrollApiUrl('attendance'), {
                        staffId: day.staff_id, attendanceId: day.attendance_id, date,
                        recordVersion: day.record_version, allocationReason: values.allocationReason,
                        allocations: day.segments.map(block => ({ segmentId: block.id, minutes: Number(values[block.id]) }))
                    });
                    focusTarget = { selector: `#freelanceWorkday-${Number(day.shift_id)}` };
                } else if (freelancePay || freelanceReverse) {
                    const row = payments.find(item => Number(item.segment_id) === Number(freelancePay || freelanceBlock));
                    if (!await recordFreelanceFinanceMovement(row, freelanceReverse, isCurrent)) return;
                    const rowId = `freelanceSettlement-${Number(row.segment_id)}`;
                    focusTarget = { selector: freelanceReverse ? `#${rowId} summary` : `[data-freelance-pay="${freelancePay}"]`, rowId };
                } else return;
                if (isCurrent()) await loadFreelancePayroll(document.activeElement === button ? focusTarget : undefined);
            } catch (error) {
                showNotification(error.message, 'error');
            } finally {
                button.removeAttribute('aria-busy');
                button.removeAttribute('aria-disabled');
            }
        };
    } catch (error) {
        if (isCurrent()) {
            content.removeAttribute('aria-busy');
            status.textContent = error.message || 'Не вдалося завантажити фріланс-розрахунки.';
            retry.hidden = false;
        }
    }
}

async function recordFreelanceFinanceMovement(row, reversalOf, isCurrent) {
    const options = await payrollApiRequest('GET', freelancePayrollApiUrl('payment-options'));
    if (!options || !isCurrent()) return false;
    const original = row.movements.find(move => Number(move.id) === Number(reversalOf));
    const accounts = reversalOf ? options.accounts.filter(account => Number(account.id) === Number(original?.accountId)) : options.accounts;
    const methods = reversalOf ? [original?.paymentMethod].filter(Boolean) : options.paymentMethods;
    const categories = reversalOf ? options.categories.income : options.categories.expense;
    const values = await openPayrollDialog({ title: reversalOf ? 'Сторнувати фріланс-виплату' : 'Зафіксувати фріланс-виплату', freelance: true, destructive: Boolean(reversalOf), fields: [
        { name: 'paymentDate', label: 'Фактична дата', type: 'date', value: freelancePayrollDate.format(new Date()), required: true },
        ...(!reversalOf ? [{ name: 'amount', label: 'Сума, грн', type: 'number', step: '1', value: row.outstanding, required: true }] : []),
        { name: 'accountId', label: 'Рахунок', type: 'select', options: payrollOptionList(accounts), required: true },
        { name: 'paymentMethod', label: 'Спосіб оплати', type: 'select', required: true,
            options: payrollOptionList(methods.map(method => ({ value: method, label: PAYMENT_LABELS[method] || method }))) },
        { name: 'categoryId', label: 'Категорія', type: 'select', options: payrollOptionList(categories), required: true },
        { name: 'reason', label: 'Призначення', required: true }
    ] });
    if (!values || !isCurrent()) return false;
    const endpoint = reversalOf ? 'reversals' : 'payments';
    const saved = await payrollApiRequest('POST', freelancePayrollApiUrl(endpoint), {
        ...values, reversalOf, segmentId: row.segment_id,
        idempotencyKey: payrollIdempotencyKey(`freelance-${endpoint}`, row.segment_id)
    });
    if (saved) showNotification(reversalOf ? 'Сторно зафіксовано' : 'Виплату зафіксовано');
    return Boolean(saved);
}

function syncFreelancePayrollPanel() {
    const panel = document.getElementById('freelancePayrollPanel');
    if (!panel) return;
    const available = freelancePayrollPanelVisible();
    panel.hidden = !available;
    document.getElementById('freelanceFinanceTab').hidden = !available;
    const rate = document.getElementById('freelanceRateButton');
    rate.hidden = !financeCanUsePayrollAction('manage_payroll_rules');
    document.getElementById('freelancePayrollExport').hidden = !available || !financeCanExportPayroll();
    if (!available) {
        resetFreelancePayroll();
        document.getElementById('freelancePayrollStatus').textContent =
            'Фріланс-розрахунки доступні в контексті Park користувачам із правом перегляду зарплат.';
        return;
    }
    if (panel.dataset.bound) {
        void loadFreelancePayroll();
        return;
    }
    panel.dataset.bound = 'true';
    const date = document.getElementById('freelancePayrollDate');
    // The schedule links here with its own day (?freelanceDate=YYYY-MM-DD); otherwise open today.
    const linkedDate = new URLSearchParams(window.location.search).get('freelanceDate');
    date.value = /^\d{4}-\d{2}-\d{2}$/.test(linkedDate || '') ? linkedDate : freelancePayrollDate.format(new Date());
    document.getElementById('freelancePayrollExport').addEventListener('click', () => {
        if (isFreelancePayrollActive() && date.value) void exportPayrollXLSX(date.value.slice(0, 7));
    });
    document.getElementById('freelancePayrollRetry').addEventListener('click', () => {
        date.focus({ preventScroll: true });
        void loadFreelancePayroll();
    });
    date.addEventListener('change', () => {
        resetFreelancePayroll();
        void loadFreelancePayroll();
    });
    rate.addEventListener('click', async () => {
        if (!isFreelancePayrollActive() || rate.getAttribute('aria-busy') === 'true') return;
        const requestedDate = date.value;
        const generation = freelancePayrollRequest;
        const isCurrent = () => isFreelancePayrollActive() && requestedDate === date.value
            && generation === freelancePayrollRequest && financeCanUsePayrollAction('manage_payroll_rules');
        rate.focus({ preventScroll: true });
        rate.setAttribute('aria-busy', 'true');
        rate.setAttribute('aria-disabled', 'true');
        try {
            const result = await payrollApiRequest('GET', freelancePayrollApiUrl('rates'));
            if (!result || !isCurrent()) return;
            const { professions, staff } = result.data;
            const values = await openPayrollDialog({ title: 'Нова версія фріланс-ставки', freelance: true, fields: [
                { name: 'professionKey', label: 'Професія', type: 'select', required: true,
                    options: payrollOptionList(professions.map(item => ({ id: item.key, name: item.title }))) },
                { name: 'staffId', label: 'Для кого', type: 'select',
                    options: payrollOptionList([{ id: '', name: 'Для всієї професії' }, ...staff]) },
                ...freelanceRateFields(),
                { name: 'effectiveFrom', label: 'Діє з', type: 'date', value: date.value, required: true }
            ] });
            if (values && isCurrent()) {
                const saved = await payrollApiRequest('POST', freelancePayrollApiUrl('rates'), {
                    ...values, staffId: values.staffId || null
                });
                if (saved) showNotification('Версію ставки збережено');
            }
        } catch (error) {
            showNotification(error.message, 'error');
        } finally {
            rate.removeAttribute('aria-busy');
            rate.removeAttribute('aria-disabled');
        }
    });
    void loadFreelancePayroll();
}

function payrollOptionList(items = []) {
    return (Array.isArray(items) ? items : []).map(item => {
        const id = item.id ?? item.value ?? '';
        const label = item.name || item.title || item.label || item.code || id;
        return `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`;
    }).join('');
}

function openPayrollDialog({ title, fields, freelance = false, destructive = false }) {
    if (document.getElementById('salaryPayrollActionModal')) return Promise.resolve(null);
    return new Promise(resolve => {
        const modal = document.createElement('dialog');
        modal.id = 'salaryPayrollActionModal';
        modal.setAttribute('aria-labelledby', 'salaryPayrollActionTitle');
        if (freelance) modal.dataset.freelanceDialog = '';
        modal.innerHTML = `
            <div class="modal-content modal-medium">
                <button type="button" class="modal-close" data-payroll-dialog-cancel aria-label="Закрити">×</button>
                <h3 id="salaryPayrollActionTitle">${escapeHtml(title)}</h3>
                <form class="salary-payroll-dialog-form">
                    <div class="salary-form-grid">
                        ${fields.map((field, index) => {
                            const id = `payroll-dialog-field-${index}`;
                            const attrs = `id="${id}" name="${escapeHtml(field.name)}" ${field.required ? 'required' : ''}
                                ${index === 0 && !destructive ? 'autofocus' : ''}`;
                            const label = `<label for="${id}">${escapeHtml(field.label)}</label>`;
                            const value = escapeHtml(field.value ?? '');
                            if (field.type === 'select') {
                                return `<div>${label}<select ${attrs}>${field.options || ''}</select></div>`;
                            }
                            if (field.type === 'textarea') {
                                return `<div>${label}<textarea ${attrs}>${value}</textarea></div>`;
                            }
                            return `<div>${label}<input ${attrs} type="${escapeHtml(field.type || 'text')}" value="${value}"
                                ${field.step ? `step="${escapeHtml(field.step)}"` : ''}></div>`;
                        }).join('')}
                    </div>
                    <div class="salary-actions">
                        <button type="button" class="btn-page-secondary" data-payroll-dialog-cancel ${destructive ? 'autofocus' : ''}>Скасувати</button>
                        <button type="submit" class="${destructive ? 'btn-page-danger' : 'btn-page-primary'}">${destructive ? 'Сторнувати' : 'Підтвердити'}</button>
                    </div>
                </form>
            </div>
        `;
        let values = null;
        modal.addEventListener('close', () => {
            modal.remove();
            resolve(values);
        }, { once: true });
        modal.querySelectorAll('[data-payroll-dialog-cancel]').forEach(button => {
            button.addEventListener('click', () => modal.close());
        });
        modal.addEventListener('click', event => {
            if (event.target === modal) modal.close();
        });
        modal.querySelector('form').addEventListener('submit', event => {
            event.preventDefault();
            values = Object.fromEntries(new FormData(event.currentTarget).entries());
            modal.close();
        });
        document.body.appendChild(modal);
        modal.showModal();
    });
}

async function approveFinancePayrollInstallment(installmentId) {
    const question = 'Погодити це нарахування? Після погодження його можна виплачувати, а змінити дату чи скасувати аванс уже не вийде.';
    if (!await confirmModal(question, { type: 'warning', okText: 'Погодити' })) return;
    await payrollApiRequest('POST', payrollApiUrl(`/api/payroll/installments/${installmentId}/approve`), {});
    showNotification('Нарахування погоджено');
}

async function cancelFinancePayrollAdvance(installmentId) {
    const values = await openPayrollDialog({
        title: 'Скасувати аванс',
        fields: [
            { name: 'reason', label: 'Причина', type: 'textarea', value: '', required: true }
        ]
    });
    if (!values) return;
    await payrollApiRequest('POST', `/api/payroll/installments/${installmentId}/cancel`, {
        reason: values.reason
    });
    showNotification('Аванс скасовано. Фінальну зарплату перераховано на весь місяць');
}

async function updateFinancePayrollSchedule(installmentId, currentDate) {
    const values = await openPayrollDialog({
        title: 'Змінити планову дату виплати',
        fields: [
            { name: 'scheduledPaymentDate', label: 'Планова дата', type: 'date', value: payrollDateValue(currentDate), required: true },
            { name: 'reason', label: 'Причина', type: 'textarea', value: '' }
        ]
    });
    if (!values) return;
    await payrollApiRequest('PATCH', `/api/payroll/installments/${installmentId}/schedule`, {
        scheduledPaymentDate: values.scheduledPaymentDate,
        reason: values.reason || ''
    });
    showNotification('Планову дату оновлено');
}

async function confirmFinancePayrollPayment(installmentId, defaultAmount) {
    const options = await fetchPayrollPaymentOptions();
    const businessContext = options?.businessContext || payrollBusinessContext();
    const expenseCategories = options?.categories?.expense || [];
    const accounts = options?.accounts || [];
    const paymentMethods = options?.paymentMethods || ['cash', 'card', 'transfer', 'mixed'];
    const values = await openPayrollDialog({
        title: 'Підтвердити виплату зарплати',
        fields: [
            { name: 'actualPaymentDate', label: 'Фактична дата', type: 'date', value: financeToday(), required: true },
            { name: 'amount', label: 'Сума', type: 'number', value: defaultAmount || 0, required: true },
            { name: 'accountId', label: 'Рахунок', type: 'select', options: payrollOptionList(accounts), required: true },
            { name: 'paymentMethod', label: 'Спосіб оплати', type: 'select', options: paymentMethods.map(method => `<option value="${escapeHtml(method)}">${escapeHtml(PAYMENT_LABELS[method] || method)}</option>`).join(''), required: true },
            { name: 'categoryId', label: 'Категорія витрати', type: 'select', options: payrollOptionList(expenseCategories), required: true },
            { name: 'reason', label: 'Коментар', type: 'textarea', value: 'Виплата зарплати' }
        ]
    });
    if (!values) return;
    await payrollApiRequest('POST', payrollApiUrl(`/api/payroll/installments/${installmentId}/payments/confirm`, businessContext), {
        amount: values.amount,
        actualPaymentDate: values.actualPaymentDate,
        accountId: values.accountId,
        paymentMethod: values.paymentMethod,
        categoryId: values.categoryId,
        businessContext,
        reason: values.reason || 'Виплата зарплати',
        description: values.reason || 'Виплата зарплати'
    }, { 'Idempotency-Key': payrollIdempotencyKey('payroll-confirm', installmentId) });
    showNotification('Виплату підтверджено');
}

async function reverseFinancePayrollPayment(movementId, defaultAmount) {
    const options = await fetchPayrollPaymentOptions();
    const businessContext = options?.businessContext || payrollBusinessContext();
    const incomeCategories = options?.categories?.income || [];
    const accounts = options?.accounts || [];
    const paymentMethods = options?.paymentMethods || ['cash', 'card', 'transfer', 'mixed'];
    const values = await openPayrollDialog({
        title: 'Сторнувати виплату зарплати',
        fields: [
            { name: 'actualPaymentDate', label: 'Дата сторно', type: 'date', value: financeToday(), required: true },
            { name: 'amount', label: 'Сума сторно', type: 'number', value: defaultAmount || 0, required: true },
            { name: 'accountId', label: 'Рахунок', type: 'select', options: payrollOptionList(accounts), required: true },
            { name: 'paymentMethod', label: 'Спосіб оплати', type: 'select', options: paymentMethods.map(method => `<option value="${escapeHtml(method)}">${escapeHtml(PAYMENT_LABELS[method] || method)}</option>`).join(''), required: true },
            { name: 'categoryId', label: 'Категорія повернення', type: 'select', options: payrollOptionList(incomeCategories), required: true },
            { name: 'reason', label: 'Причина', type: 'textarea', value: '', required: true }
        ]
    });
    if (!values) return;
    await payrollApiRequest('POST', payrollApiUrl(`/api/payroll/payments/${movementId}/reverse`, businessContext), {
        amount: values.amount,
        actualPaymentDate: values.actualPaymentDate,
        accountId: values.accountId,
        paymentMethod: values.paymentMethod,
        categoryId: values.categoryId,
        businessContext,
        reason: values.reason,
        description: values.reason
    }, { 'Idempotency-Key': payrollIdempotencyKey('payroll-reverse', movementId) });
    showNotification('Сторно створено');
}

async function handleFinancePayrollAction(button) {
    const action = button?.dataset?.payrollAction;
    if (!action) return;
    const installmentId = button.dataset.installmentId;
    const movementId = button.dataset.movementId;
    const amount = payrollAmount(button.dataset.amount);
    const currentDate = button.dataset.currentDate || '';
    button.disabled = true;
    try {
        if (action === 'approve') await approveFinancePayrollInstallment(installmentId);
        if (action === 'cancel') await cancelFinancePayrollAdvance(installmentId);
        if (action === 'schedule') await updateFinancePayrollSchedule(installmentId, currentDate);
        if (action === 'confirm') await confirmFinancePayrollPayment(installmentId, amount);
        if (action === 'reverse') await reverseFinancePayrollPayment(movementId, amount);
        await fetchSalaryReport();
    } catch (err) {
        const suffix = err?.status === 409 ? ' Можливо, цю дію вже виконано: перевірте список виплат.' : '';
        showNotification(`${err.message || 'Не вдалося виконати дію із зарплатою.'}${suffix}`, 'error');
    } finally {
        button.disabled = false;
    }
}

function renderFinancePayrollInstallmentActions(installment = {}) {
    const id = installment.id;
    if (!id) return '';
    const status = installment.settlementStatus || installment.workflowStatus || installment.workflow_status || 'draft';
    const balance = payrollAmount(installment.outstandingAmount ?? installment.outstanding_amount ?? installment.balanceAmount ?? installment.balance_amount);
    const blockers = payrollInstallmentBlockers(installment);
    const blockerTitle = blockers.length ? blockers.map(payrollBlockerMessage).join(' ') : '';
    const buttons = [];
    if (financeCanUsePayrollAction('manage_payroll_accrual') && status === 'draft') {
        buttons.push(`<button type="button" class="salary-payroll-action" data-payroll-action="schedule" data-installment-id="${Number(id)}" data-current-date="${escapeHtml(installment.scheduledPaymentDate || '')}">Планова дата</button>`);
    }
    if (financeCanUsePayrollAction('approve_payroll_installment') && status === 'draft') {
        buttons.push(`<button type="button" class="salary-payroll-action" data-payroll-action="approve" data-installment-id="${Number(id)}" ${blockers.length ? `disabled title="${escapeHtml(blockerTitle)}" aria-disabled="true"` : ''}>Погодити</button>`);
        if (installment.kind === 'advance') {
            buttons.push(`<button type="button" class="salary-payroll-action is-danger" data-payroll-action="cancel" data-installment-id="${Number(id)}">Скасувати аванс</button>`);
        }
    }
    if (financeCanUsePayrollAction('confirm_payroll_payment') && balance > 0 && !['draft', 'reversed'].includes(status)) {
        buttons.push(`<button type="button" class="salary-payroll-action is-primary" data-payroll-action="confirm" data-installment-id="${Number(id)}" data-amount="${balance}">Підтвердити виплату</button>`);
    }
    return buttons.length ? `<div class="salary-payroll-actions">${buttons.join('')}</div>` : '';
}

function renderFinancePayrollMovements(installment = {}) {
    const movements = salaryInstallmentMovements(installment);
    if (!movements.length) return '<div class="salary-muted">Фактичних виплат ще немає.</div>';
    return `<div class="salary-payroll-movements">${movements.map(movement => {
        const isPayment = (movement.type || movement.movementType || movement.movement_type) === 'payment';
        const amount = payrollAmount(movement.amount);
        const actor = movement.actorUsername || movement.actor_username || movement.actor || '—';
        const role = movement.actorRole || movement.actor_role || '';
        const recordedAt = movement.createdAt || movement.created_at;
        return `<div class="salary-payroll-movement ${isPayment ? '' : 'is-reversal'}">
            <div><strong>${escapeHtml(isPayment ? 'Оплата' : 'Сторно')} · ${formatMoney(amount)}</strong><span>${payrollDisplayDate(movement.actualPaymentDate || movement.actual_payment_date)} · зафіксовано ${payrollDisplayDateTime(recordedAt)} · ${escapeHtml(actor)}${role ? ` (${escapeHtml(role)})` : ''}</span></div>
            <small>${escapeHtml(movement.reason || '')}${movement.financeTransactionId || movement.finance_transaction_id ? ` · Операція №${escapeHtml(movement.financeTransactionId || movement.finance_transaction_id)}` : ''}</small>
            ${isPayment && financeCanUsePayrollAction('reverse_payroll_payment') ? `<button type="button" class="salary-payroll-action is-danger" data-payroll-action="reverse" data-movement-id="${Number(movement.id)}" data-amount="${amount}">Сторнувати</button>` : ''}
        </div>`;
    }).join('')}</div>`;
}

function renderFinancePayrollInstallments(row = {}) {
    const installments = salaryInstallments(row);
    if (!installments.length) {
        const reportId = row.reportId ?? row.payroll_report_id ?? null;
        if (!reportId) {
            return '<div class="salary-payroll-installments is-legacy"><div class="salary-muted">Нарахування за цей місяць ще не створено.</div></div>';
        }
        const legacy = row.payrollSettlement?.legacy || row.payroll_settlement?.legacy || null;
        const message = legacy?.message
            || (legacy?.historicalStatus === 'legacy_accounted'
                ? 'Історично враховано; факт виплати користувачем не підтверджено'
                : `Історичний статус: ${legacy?.historicalStatus || legacy?.reportStatus || row.status || 'невідомий'}. Факт виплати не підтверджено.`);
        return `<div class="salary-payroll-installments is-legacy"><div class="salary-muted">${escapeHtml(message)}</div></div>`;
    }
    return `<div class="salary-payroll-installments" aria-label="Нарахування і виплати">
        ${installments.map(installment => {
            const status = installment.settlementStatus || installment.workflowStatus || installment.workflow_status || 'draft';
            const approvedBy = installment.approvedByUsername || installment.approved_by_username || installment.approvedBy || installment.approved_by || '—';
            const approvedAt = installment.approvedAt || installment.approved_at;
            const actualDates = installment.actualPaymentDates || installment.actual_payment_dates || [];
            const paymentMovements = salaryInstallmentMovements(installment).filter(movement => (
                movement.movementType || movement.movement_type || movement.type
            ) === 'payment');
            const paymentConfirmers = [...new Set(paymentMovements.map(movement => (
                movement.actorUsername || movement.actor_username || movement.actor || ''
            )).filter(Boolean))];
            const lastConfirmation = paymentMovements.map(movement => movement.createdAt || movement.created_at)
                .filter(Boolean)
                .sort()
                .at(-1);
            return `<article class="salary-payroll-installment ${payrollInstallmentTone(status)}">
                <header>
                    <div>
                        <strong>${escapeHtml(PAYROLL_INSTALLMENT_KIND_LABELS[installment.kind] || installment.kind || 'Нарахування')}</strong>
                        <span>${payrollDisplayDate(installment.earningFrom || installment.earning_from)}–${payrollDisplayDate(installment.earningTo || installment.earning_to)}</span>
                    </div>
                    <span class="salary-status ${escapeHtml(status)}">${escapeHtml(PAYROLL_INSTALLMENT_STATUS_LABELS[status] || status)}</span>
                </header>
                <div class="salary-payroll-grid">
                    <div><span>Нараховано</span><b>${formatMoney(installment.calculatedAmount ?? installment.calculated_amount ?? installment.lockedAmount ?? installment.locked_amount)}</b></div>
                    <div><span>Виплачено</span><b>${formatMoney(installment.paidAmount ?? installment.paid_amount)}</b></div>
                    <div><span>Залишок</span><b>${formatMoney(installment.outstandingAmount ?? installment.outstanding_amount ?? installment.balanceAmount ?? installment.balance_amount)}</b></div>
                    <div><span>Планова дата</span><b>${payrollDisplayDate(installment.scheduledPaymentDate || installment.scheduled_payment_date)}</b></div>
                    <div><span>Фактичні дати</span><b>${(Array.isArray(actualDates) ? actualDates : []).map(payrollDisplayDate).join(', ') || '—'}</b></div>
                    <div><span>Погоджено</span><b>${escapeHtml(approvedBy)}</b><small>${payrollDisplayDateTime(approvedAt)}</small></div>
                    <div><span>Виплату підтверджено</span><b>${escapeHtml(paymentConfirmers.join(', ') || '—')}</b><small>${payrollDisplayDateTime(lastConfirmation)}</small></div>
                </div>
                ${renderPayrollInstallmentBlockers(installment)}
                ${renderFinancePayrollInstallmentActions(installment)}
                ${renderFinancePayrollMovements(installment)}
            </article>`;
        }).join('')}
    </div>`;
}

function renderSalaryWorkspace() {
    const availability = salarySurfaceAvailability();
    if (!availability.available || !salaryAvailability.available) {
        clearSalaryWorkspace(availability.available ? salaryAvailability : availability);
        return;
    }
    renderSalaryModeButtons();
    renderSalaryActionButtons();
    renderSalaryStaffList();
    renderSalaryMainPanel();
    renderSalaryPreviewPanel();
}

function setSalaryMode(mode) {
    if (!['overview', 'builder', 'report'].includes(mode)) return;
    FinState.salaryMode = mode;
    if (mode !== 'builder') FinState.creatingSalaryScheme = false;
    renderSalaryWorkspace();
}

function renderSalaryModeButtons() {
    document.querySelectorAll('.salary-mode-btn').forEach(btn => {
        const active = btn.dataset.mode === FinState.salaryMode;
        const requiresRules = btn.dataset.mode === 'builder';
        const visible = !requiresRules || financeCanUsePayrollAction('manage_payroll_rules');
        btn.hidden = !visible;
        btn.disabled = !visible;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
}

function renderSalaryActionButtons() {
    const createSchemeBtn = document.getElementById('salaryCreateSchemeBtn');
    const generateReportBtn = document.getElementById('salaryGenerateReportBtn');
    if (createSchemeBtn) {
        const allowed = financeCanUsePayrollAction('manage_payroll_rules');
        createSchemeBtn.hidden = !allowed;
        createSchemeBtn.disabled = !allowed;
    }
    if (generateReportBtn) {
        const allowed = financeCanUsePayrollAction('manage_payroll_accrual');
        generateReportBtn.hidden = !allowed;
        generateReportBtn.disabled = !allowed;
        generateReportBtn.textContent = 'Розрахувати';
    }
    if (!financeCanUsePayrollAction('manage_payroll_rules') && FinState.salaryMode === 'builder') {
        FinState.salaryMode = 'overview';
        FinState.creatingSalaryScheme = false;
    }
}

function renderSalaryStaffList() {
    const container = document.getElementById('salaryStaffList');
    if (!container) return;
    const rows = getSalaryRows();
    if (!rows.length) {
        container.innerHTML = '<div class="salary-muted" style="padding:12px">Немає працівників із зарплатою за цей місяць.</div>';
        return;
    }

    container.innerHTML = rows.map(row => {
        const staffId = row.staffId || row.id;
        const active = String(staffId) === String(FinState.selectedSalaryStaffId);
        const paid = payrollRowPaidAmount(row);
        const balance = payrollRowBalanceAmount(row);
        return `
            <button type="button" class="salary-staff-item ${active ? 'active' : ''}" data-staff-id="${staffId}">
                <span style="min-width:0">
                    <span class="salary-staff-name">${escapeHtml(row.name)}</span>
                    <span class="salary-staff-meta">${escapeHtml(DEPT_LABELS[row.department] || row.department || '—')} · ${escapeHtml(row.position || row.roleType || '—')}</span>
                    <span style="display:block;margin-top:6px">${salarySchemePill(row.schemeType)}</span>
                    <span class="salary-staff-meta">Виплачено: ${formatPayrollFactAmount(paid)} · До виплати: ${formatPayrollFactAmount(balance)}</span>
                </span>
                <span class="salary-staff-amount">${formatMoney(row.netAmount || row.estimatedSalary || 0)}</span>
            </button>
        `;
    }).join('');
}

function renderSalaryMainPanel() {
    const panel = document.getElementById('salaryMainPanel');
    if (!panel) return;
    if (FinState.salaryMode === 'builder') {
        renderSalaryBuilder(panel);
    } else if (FinState.salaryMode === 'report') {
        renderSalaryReportTable(FinState.salaryWorkspace);
    } else {
        renderSalaryOverview(panel);
    }
}

function renderSalaryOverview(panel) {
    const data = FinState.salaryWorkspace || {};
    const rows = getSalaryRows();
    const selected = getSelectedSalaryRow();
    const totals = data.totals || {};
    const typeCounts = rows.reduce((acc, row) => {
        const key = row.schemeType || 'hourly';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
    }, {});

    panel.innerHTML = `
        <div class="salary-panel-title">
            <h3>Огляд зарплат за ${escapeHtml(data.month || '')}</h3>
            <span class="salary-muted">${rows.length} працівників</span>
        </div>
        <div class="salary-summary-grid">
            <div class="salary-summary-card"><b>${formatMoney(totals.net || data.totalSalary || 0)}</b><span>Нараховано</span></div>
            <div class="salary-summary-card"><b>${formatPayrollFactAmount(totals.paid)}</b><span>Виплачено</span></div>
            <div class="salary-summary-card"><b>${formatPayrollFactAmount(totals.balance ?? totals.outstanding)}</b><span>До виплати</span></div>
            <div class="salary-summary-card"><b>${formatMoney(totals.base || 0)}</b><span>База</span></div>
            <div class="salary-summary-card"><b>${formatMoney(totals.additional || 0)}</b><span>Одночасна доплата</span></div>
            <div class="salary-summary-card"><b>${formatMoney(totals.bonuses || 0)}</b><span>Бонуси / %</span></div>
            <div class="salary-summary-card"><b>${formatMoney((totals.deductions || 0) + (totals.advances || 0))}</b><span>Утримано</span></div>
        </div>
        <div class="salary-blocks">
            <div class="salary-block">
                <h4>Типи схем</h4>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                    ${Object.keys(typeCounts).map(type => `${salarySchemePill(type)} <span class="salary-muted">${typeCounts[type]}</span>`).join('')}
                </div>
            </div>
            <div class="salary-block salary-block--base">
                <h4>${selected ? escapeHtml(selected.name) : 'Працівник не вибраний'}</h4>
                ${selected ? `
                    <div class="salary-form-grid" style="margin-bottom:0">
                        <div><span class="salary-muted">Схема</span><br>${salarySchemePill(selected.schemeType)}</div>
                        <div><span class="salary-muted">Статус звіту</span><br>${salaryStatusPill(payrollRowDisplayStatus(selected))}</div>
                        <div><span class="salary-muted">Години</span><br><b>${salaryNumber(selected.hoursWorked || selected.totalHours).toLocaleString('uk-UA')} год</b></div>
                        <div><span class="salary-muted">Виходи</span><br><b>${salaryNumber(selected.daysWorked || selected.shifts).toLocaleString('uk-UA')}</b></div>
                    </div>
                ` : '<div class="salary-muted">Оберіть працівника у списку.</div>'}
            </div>
            ${selected ? `
                <div class="salary-block salary-block--base">
                    <h4>Факт виплати</h4>
                    <div class="salary-form-grid" style="margin-bottom:0">
                        <div><span class="salary-muted">Виплачено</span><br><b>${formatPayrollFactAmount(payrollRowPaidAmount(selected))}</b></div>
                        <div><span class="salary-muted">До виплати</span><br><b>${formatPayrollFactAmount(payrollRowBalanceAmount(selected))}</b></div>
                    </div>
                    ${renderFinancePayrollInstallments(selected)}
                </div>
            ` : ''}
        </div>
    `;
}

function renderSalaryBuilder(panel) {
    const row = getSelectedSalaryRow();
    if (!row) {
        panel.innerHTML = '<div class="salary-muted">Оберіть працівника, щоб налаштувати зарплатну схему.</div>';
        return;
    }
    const scheme = FinState.creatingSalaryScheme ? null : getEditableSchemeForRow(row);
    const config = scheme?.config || {};
    const schemeType = scheme?.schemeType || row.schemeType || 'per_shift';
    const title = scheme?.title || row.schemeTitle || SALARY_SCHEME_LABELS[schemeType] || '';
    const selectedMonth = document.getElementById('salaryMonth')?.value
        || FinState.salaryWorkspace?.month
        || FinState.salaryReport?.month
        || '';
    const selectedEffectiveFrom = /^\d{4}-\d{2}$/.test(selectedMonth)
        ? `${selectedMonth}-01`
        : '';
    const sourceEffectiveFrom = payrollDateValue(scheme?.effectiveFrom);
    const effectiveFrom = sourceEffectiveFrom && (!selectedEffectiveFrom || selectedEffectiveFrom <= sourceEffectiveFrom)
        ? payrollNextMonthStart(sourceEffectiveFrom)
        : selectedEffectiveFrom;

    panel.innerHTML = `
        <div class="salary-panel-title">
            <h3>${FinState.creatingSalaryScheme || !scheme ? 'Нова зарплатна схема' : 'Нова версія схеми'}</h3>
            <span class="salary-muted">${escapeHtml(row.name)}</span>
        </div>
        <div class="salary-form-grid">
            <div>
                <label>Назва схеми</label>
                <input type="text" class="salary-builder-input" data-field="title" value="${escapeHtml(title)}" placeholder="Сума за вихід">
            </div>
            <div>
                <label>Тип схеми</label>
                <select class="salary-builder-input" data-field="schemeType">
                    ${Object.keys(SALARY_SCHEME_LABELS).map(type => `<option value="${type}" ${type === schemeType ? 'selected' : ''}>${SALARY_SCHEME_LABELS[type]}</option>`).join('')}
                </select>
            </div>
            <div>
                <label>Нова версія діє з</label>
                <input type="date" class="salary-builder-input" data-field="effectiveFrom" value="${escapeHtml(effectiveFrom)}" required>
            </div>
        </div>
        <div id="salaryBuilderFields">${renderSalaryBuilderFields(schemeType, config, row)}</div>
        <div class="salary-inline-result">
            <span>Preview до виплати</span>
            <b id="salaryBuilderNet">${formatMoney(0)}</b>
        </div>
        <div class="salary-actions">
            <button type="button" class="btn-page-secondary" id="salaryResetBuilderBtn">Скинути</button>
            <button type="button" class="btn-page-primary" id="salarySaveSchemeBtn">Створити нову версію</button>
        </div>
    `;
    updateSalaryBuilderPreview();
}

function renderSalaryBuilderFields(type, config, row) {
    const c = config || {};
    if (type === 'per_shift') {
        return `
            <div class="salary-block salary-block--base">
                <h4>Простий сценарій: сума за вихід</h4>
                <div class="salary-form-grid">
                    <div>
                        <label>Сума за 1 вихід</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="perShiftRate" value="${salaryNumber(c.rate ?? c.perShiftRate ?? c.amount)}" placeholder="1500">
                    </div>
                    <div>
                        <label>Кількість виходів для preview</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="shiftCount" value="${salaryNumber(c.shiftCount ?? c.shifts ?? row.daysWorked ?? row.shifts)}" placeholder="12">
                    </div>
                </div>
            </div>
        `;
    }
    if (type === 'hourly') {
        return `
            <div class="salary-block salary-block--base">
                <h4>Погодинна схема</h4>
                <div class="salary-form-grid">
                    <div>
                        <label>Ставка за годину</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="hourlyRate" value="${salaryNumber(c.hourlyRate ?? c.rate ?? row.hourlyRate)}">
                    </div>
                    <div>
                        <label>Години для preview</label>
                        <input type="number" min="0" step="0.5" class="salary-builder-input" data-field="hours" value="${salaryNumber(c.hours ?? row.hoursWorked ?? row.totalHours)}">
                    </div>
                </div>
            </div>
        `;
    }
    if (type === 'monthly_fixed') {
        return `
            <div class="salary-block salary-block--base">
                <h4>Фікс за місяць</h4>
                <div class="salary-form-grid">
                    <div>
                        <label>Місячна сума</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="monthlyAmount" value="${salaryNumber(c.monthlyAmount ?? c.fixedAmount ?? c.amount)}">
                    </div>
                    <div>
                        <label>Місяць норми</label>
                        <input type="month" class="salary-builder-input" data-field="monthlyNormMonth" value="${escapeHtml(c.monthlyNormMonth || c.monthly_norm_month || '')}">
                    </div>
                    <div>
                        <label>Норма, годин</label>
                        <input type="number" min="0" step="0.25" class="salary-builder-input" data-field="monthlyNormHours" value="${salaryNumber(c.monthlyNormMinutes ?? c.monthly_norm_minutes) / 60}">
                    </div>
                    <div>
                        <label>Джерело норми</label>
                        <input type="text" maxlength="120" class="salary-builder-input" data-field="monthlyNormSource" value="${escapeHtml(c.monthlyNormSource || c.monthly_norm_source || '')}">
                    </div>
                    <label>
                        <input type="checkbox" class="salary-builder-input" data-field="monthlyNormConfirmed" ${(c.monthlyNormConfirmed ?? c.monthly_norm_confirmed) === true ? 'checked' : ''}>
                        Норму перевірено
                    </label>
                </div>
            </div>
        `;
    }
    if (type === 'percent') {
        return `
            <div class="salary-block salary-block--percent">
                <h4>Відсоток від показника</h4>
                <div class="salary-form-grid">
                    <div>
                        <label>Відсоток</label>
                        <input type="number" min="0" step="0.1" class="salary-builder-input" data-field="percentRate" value="${salaryNumber(c.percentRate ?? c.rate)}">
                    </div>
                    <div>
                        <label>База для preview</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="percentBase" value="${salaryNumber(c.percentBase ?? c.baseAmount)}">
                    </div>
                    <div>
                        <label>Джерело</label>
                        <select class="salary-builder-input" data-field="sourceMetric">
                            <option value="manual" ${(c.sourceMetric || c.source || 'manual') === 'manual' ? 'selected' : ''}>Ручний показник</option>
                            <option value="finance_income" ${(c.sourceMetric || c.source) === 'finance_income' ? 'selected' : ''}>Дохід місяця</option>
                        </select>
                    </div>
                </div>
            </div>
        `;
    }
    if (type === 'manual') {
        return `
            <div class="salary-block salary-block--base">
                <h4>Ручна fallback схема</h4>
                <div class="salary-form-grid">
                    <div>
                        <label>Сума до нарахування</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="manualAmount" value="${salaryNumber(c.manualAmount ?? c.amount)}">
                    </div>
                </div>
            </div>
        `;
    }

    const base = c.base || {};
    const bonus = (Array.isArray(c.bonusRules) && c.bonusRules[0]) || {};
    const percent = (Array.isArray(c.percentRules) && c.percentRules[0]) || {};
    const deduction = (Array.isArray(c.deductions) && c.deductions[0]) || {};
    const advance = (Array.isArray(c.zrsRules) && c.zrsRules[0])
        || (Array.isArray(c.zrs) && c.zrs[0])
        || (Array.isArray(c.advances) && c.advances[0])
        || {};
    return `
        <div class="salary-blocks">
            <div class="salary-block salary-block--base">
                <h4>Базова частина</h4>
                <div class="salary-form-grid">
                    <div>
                        <label>Тип бази</label>
                        <select class="salary-builder-input" data-field="baseKind">
                            ${['hourly','per_shift','monthly_fixed','manual'].map(kind => `<option value="${kind}" ${(base.kind || c.baseKind || 'hourly') === kind ? 'selected' : ''}>${SALARY_SCHEME_LABELS[kind] || kind}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label>Ставка / сума</label>
                        <input type="number" min="0" step="1" class="salary-builder-input" data-field="baseRate" value="${salaryNumber(base.rate ?? base.amount ?? c.baseRate ?? c.baseAmount)}">
                    </div>
                    <div>
                        <label>Кількість для preview</label>
                        <input type="number" min="0" step="0.5" class="salary-builder-input" data-field="baseQuantity" value="${salaryNumber(base.quantity ?? c.baseQuantity ?? row.hoursWorked ?? row.totalHours)}">
                    </div>
                    <div>
                        <label>Місяць норми (для фіксу)</label>
                        <input type="month" class="salary-builder-input" data-field="monthlyNormMonth" value="${escapeHtml(base.monthlyNormMonth || base.monthly_norm_month || '')}">
                    </div>
                    <div>
                        <label>Норма, годин (для фіксу)</label>
                        <input type="number" min="0" step="0.25" class="salary-builder-input" data-field="monthlyNormHours" value="${salaryNumber(base.monthlyNormMinutes ?? base.monthly_norm_minutes) / 60}">
                    </div>
                    <div>
                        <label>Джерело норми</label>
                        <input type="text" maxlength="120" class="salary-builder-input" data-field="monthlyNormSource" value="${escapeHtml(base.monthlyNormSource || base.monthly_norm_source || '')}">
                    </div>
                    <label>
                        <input type="checkbox" class="salary-builder-input" data-field="monthlyNormConfirmed" ${(base.monthlyNormConfirmed ?? base.monthly_norm_confirmed) === true ? 'checked' : ''}>
                        Норму перевірено
                    </label>
                </div>
            </div>
            <div class="salary-block salary-block--bonus">
                <h4>Бонуси</h4>
                <div class="salary-form-grid">
                    <div><label>Назва</label><input type="text" class="salary-builder-input" data-field="bonusLabel" value="${escapeHtml(bonus.label || 'Премія')}"></div>
                    <div><label>Сума</label><input type="number" min="0" step="1" class="salary-builder-input" data-field="bonusAmount" value="${salaryNumber(bonus.amount ?? c.bonusAmount)}"></div>
                </div>
            </div>
            <div class="salary-block salary-block--percent">
                <h4>Відсоткова частина</h4>
                <div class="salary-form-grid">
                    <div><label>%</label><input type="number" min="0" step="0.1" class="salary-builder-input" data-field="hybridPercentRate" value="${salaryNumber(percent.rate ?? percent.percentRate)}"></div>
                    <div><label>База</label><input type="number" min="0" step="1" class="salary-builder-input" data-field="hybridPercentBase" value="${salaryNumber(percent.baseAmount ?? percent.percentBase)}"></div>
                </div>
            </div>
            <div class="salary-block salary-block--deduction">
                <h4>Утримання / штрафи</h4>
                <div class="salary-form-grid">
                    <div><label>Назва</label><input type="text" class="salary-builder-input" data-field="deductionLabel" value="${escapeHtml(deduction.label || 'Утримання')}"></div>
                    <div><label>Сума</label><input type="number" min="0" step="1" class="salary-builder-input" data-field="deductionAmount" value="${salaryNumber(deduction.amount ?? c.deductionAmount)}"></div>
                </div>
            </div>
            <div class="salary-block salary-block--advance">
                <h4>ЗРС / legacy утримання</h4>
                <div class="salary-form-grid">
                    <div><label>Назва</label><input type="text" class="salary-builder-input" data-field="advanceLabel" value="${escapeHtml(advance.label || 'ЗРС')}"></div>
                    <div><label>Сума</label><input type="number" min="0" step="1" class="salary-builder-input" data-field="advanceAmount" value="${salaryNumber(advance.amount ?? c.advanceAmount)}"></div>
                </div>
            </div>
        </div>
    `;
}

function fieldValue(name) {
    return document.getElementById('salaryMainPanel')?.querySelector(`[data-field="${name}"]`)?.value || '';
}

function fieldChecked(name) {
    return document.getElementById('salaryMainPanel')?.querySelector(`[data-field="${name}"]`)?.checked === true;
}

function collectSalaryMonthlyNorm() {
    return {
        monthlyNormMinutes: Math.round(salaryNumber(fieldValue('monthlyNormHours')) * 60),
        monthlyNormMonth: fieldValue('monthlyNormMonth') || null,
        monthlyNormSource: fieldValue('monthlyNormSource') || null,
        monthlyNormConfirmed: fieldChecked('monthlyNormConfirmed')
    };
}

function collectSalaryBuilderDraft() {
    const row = getSelectedSalaryRow();
    const type = fieldValue('schemeType') || row?.schemeType || 'per_shift';
    const title = fieldValue('title') || SALARY_SCHEME_LABELS[type] || '';
    let config = {};

    if (type === 'per_shift') {
        config = { rate: salaryNumber(fieldValue('perShiftRate')), shiftCount: salaryNumber(fieldValue('shiftCount')) };
    } else if (type === 'hourly') {
        config = { hourlyRate: salaryNumber(fieldValue('hourlyRate')), hours: salaryNumber(fieldValue('hours')) };
    } else if (type === 'monthly_fixed') {
        config = {
            monthlyAmount: salaryNumber(fieldValue('monthlyAmount')),
            ...collectSalaryMonthlyNorm()
        };
    } else if (type === 'percent') {
        config = {
            percentRate: salaryNumber(fieldValue('percentRate')),
            percentBase: salaryNumber(fieldValue('percentBase')),
            sourceMetric: fieldValue('sourceMetric') || 'manual'
        };
    } else if (type === 'manual') {
        config = { manualAmount: salaryNumber(fieldValue('manualAmount')) };
    } else {
        const bonusAmount = salaryNumber(fieldValue('bonusAmount'));
        const percentRate = salaryNumber(fieldValue('hybridPercentRate'));
        const deductionAmount = salaryNumber(fieldValue('deductionAmount'));
        const advanceAmount = salaryNumber(fieldValue('advanceAmount'));
        const baseKind = fieldValue('baseKind') || 'hourly';
        config = {
            base: {
                ...(baseKind === 'monthly_fixed' ? collectSalaryMonthlyNorm() : {}),
                kind: baseKind,
                rate: salaryNumber(fieldValue('baseRate')),
                amount: salaryNumber(fieldValue('baseRate')),
                quantity: salaryNumber(fieldValue('baseQuantity'))
            },
            bonusRules: bonusAmount ? [{ kind: 'fixed', label: fieldValue('bonusLabel') || 'Премія', amount: bonusAmount }] : [],
            percentRules: percentRate ? [{ kind: 'percent', label: 'Відсоток', rate: percentRate, baseAmount: salaryNumber(fieldValue('hybridPercentBase')) }] : [],
            deductions: deductionAmount ? [{ kind: 'fixed', label: fieldValue('deductionLabel') || 'Утримання', amount: deductionAmount }] : [],
            zrsRules: advanceAmount ? [{ kind: 'fixed', label: fieldValue('advanceLabel') || 'ЗРС', amount: advanceAmount }] : []
        };
    }

    return { row, schemeType: type, title, effectiveFrom: fieldValue('effectiveFrom'), config };
}

function canonicalSalaryBuilderPreview() {
    const row = getSelectedSalaryRow();
    if (!row) return null;
    return {
        ...row,
        canonicalPreview: true
    };
}

function canonicalSalaryNet(payload) {
    return salaryNumber(payload?.summary?.net ?? payload?.netAmount ?? payload?.estimatedSalary ?? 0);
}

function renderSalaryPreviewPanel() {
    const panel = document.getElementById('salaryPreviewPanel');
    if (!panel) return;
    const payload = FinState.salaryMode === 'builder' ? canonicalSalaryBuilderPreview() : getSelectedSalaryRow();
    if (!payload) {
        panel.innerHTML = '<div class="salary-muted">Оберіть працівника для preview.</div>';
        return;
    }
    const summary = payload.summary || {
        base: payload.baseAmount || 0,
        bonuses: (payload.bonusesAmount || 0) - (payload.percentAmount || 0),
        percent: payload.percentAmount || 0,
        gross: payload.grossAmount || 0,
        deductions: payload.deductionsAmount || 0,
        advances: payload.advancesAmount || 0,
        net: payload.netAmount || payload.estimatedSalary || 0
    };
    const lines = payload.lines || [];
    const previewTransparency = payrollTransparency(payload);
    const previewAdditionalRoles = Array.isArray(previewTransparency.additionalRoles)
        ? previewTransparency.additionalRoles
        : [];
    const previewBlockers = Array.isArray(payload.payrollBlockingIssues)
        ? payload.payrollBlockingIssues
        : (Array.isArray(payload.payroll_blocking_issues) ? payload.payroll_blocking_issues : []);
    const additionalBlocked = previewBlockers.length > 0 || previewAdditionalRoles.some(role => (
        role.status === 'blocked' || role.amount === null || role.amount === undefined
    ));
    panel.innerHTML = `
        <div class="salary-panel-title">
            <h4>Попередній розрахунок</h4>
            ${salaryStatusPill(payload.status)}
        </div>
        ${payload.canonicalPreview ? '<div class="salary-muted salary-canonical-preview-note">Показано останній серверний розрахунок. Збережіть схему та натисніть «Розрахувати», щоб оновити суму.</div>' : ''}
        <div style="margin-bottom:12px">
            <div style="font-weight:900">${escapeHtml(payload.name || 'Нова схема')}</div>
            <div style="margin-top:6px">${salarySchemePill(payload.schemeType)}</div>
        </div>
        <div class="salary-preview-card">
            <div class="salary-preview-row"><span>База</span><b>${formatMoney(summary.base || 0)}</b></div>
            <div class="salary-preview-row"><span>Одночасна додаткова професія</span>${additionalBlocked
                ? '<b class="salary-additional-warning">Не розраховано</b>'
                : `<b class="salary-plus">+ ${formatMoney(summary.additional || 0)}</b>`}</div>
            <div class="salary-preview-row"><span>Бонуси / %</span><b class="salary-plus">+ ${formatMoney((summary.bonuses || 0) + (summary.percent || 0) + (summary.manual || 0))}</b></div>
            <div class="salary-preview-row"><span>Утримання</span><b class="salary-minus">- ${formatMoney(summary.deductions || 0)}</b></div>
            <div class="salary-preview-row"><span>ЗРС</span><b class="salary-minus">- ${formatMoney(summary.advances || 0)}</b></div>
            <div class="salary-preview-total"><span>До виплати</span><b>${formatMoney(summary.net || 0)}</b></div>
        </div>
        ${FinState.salaryMode === 'builder' ? '' : renderFinancePayrollInstallments(payload)}
        ${renderPayrollTimeBreakdown(payload)}
        <div class="salary-lines">${renderPayrollAdditionalBreakdown(payload)}</div>
        <div class="salary-lines">
            ${lines.length ? lines.map(item => `
                <div class="salary-line-item">
                    <span>${escapeHtml(item.label || item.lineType || item.group)}</span>
                    <b>${['deduction','advance'].includes(item.group) ? '-' : '+'}${formatMoney(Math.abs(salaryNumber(item.amount)))}</b>
                </div>
            `).join('') : '<div class="salary-muted">Складові розрахунку зʼявляться після налаштування схеми.</div>'}
        </div>
    `;
}

function updateSalaryBuilderPreview() {
    if (FinState.salaryMode !== 'builder') return;
    const net = document.getElementById('salaryBuilderNet');
    if (net) net.textContent = formatMoney(canonicalSalaryNet(canonicalSalaryBuilderPreview()));
    renderSalaryPreviewPanel();
}

async function saveSalaryScheme() {
    if (!financeCanUsePayrollAction('manage_payroll_rules')) {
        showNotification('Недостатньо прав для керування правилами payroll', 'error');
        return;
    }
    const draft = collectSalaryBuilderDraft();
    if (!draft.row) return;
    const existing = FinState.creatingSalaryScheme ? null : getEditableSchemeForRow(draft.row);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.effectiveFrom || '')) {
        showNotification('Вкажіть дату, з якої діє нова версія схеми', 'error');
        return;
    }
    const sourceEffectiveFrom = payrollDateValue(existing?.effectiveFrom);
    if (sourceEffectiveFrom && draft.effectiveFrom <= sourceEffectiveFrom) {
        showNotification('Нова версія має починатися пізніше за поточну', 'error');
        return;
    }
    const body = {
        staffId: draft.row.staffId || draft.row.id,
        schemeType: draft.schemeType,
        title: draft.title,
        isActive: true,
        effectiveFrom: draft.effectiveFrom,
        supersedesSchemeId: existing?.id || null,
        config: draft.config
    };
    try {
        await apiRequest('POST', '/api/payroll/schemes', body);
        FinState.creatingSalaryScheme = false;
        showNotification('Нову effective-dated версію зарплатної схеми створено');
        await fetchSalaryReport();
        FinState.salaryMode = 'builder';
        renderSalaryWorkspace();
    } catch (err) {
        showNotification(err.message || 'Не вдалося зберегти схему', 'error');
    }
}

async function generateSalaryReport() {
    if (!financeCanUsePayrollAction('manage_payroll_accrual')) {
        showNotification('Недостатньо прав для нарахування payroll', 'error');
        return;
    }
    const month = document.getElementById('salaryMonth')?.value;
    if (!month) return;
    try {
        const result = await apiRequest('POST', `/api/payroll/generate?month=${month}`, {});
        showNotification(`Звіт згенеровано: ${result.generated || 0}`);
        FinState.salaryMode = 'report';
        await fetchSalaryReport();
    } catch (err) {
        showNotification(err.message || 'Не вдалося згенерувати звіт', 'error');
    }
}

async function exportPayrollCSV() {
    const month = document.getElementById('salaryMonth')?.value;
    if (!financeCanExportPayroll()) {
        showNotification('У вас немає права завантажувати зарплату.', 'error');
        return;
    }
    if (!month) return;
    let touchWindow = null;
    try {
        touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Зарплата, CSV')
            : null;
        const response = await apiFetchWithAuthRetry(`/api/payroll/export?month=${encodeURIComponent(month)}`, {
            headers: getAuthHeaders(false)
        });
        if (!response.ok) throw new Error('Не вдалося завантажити зарплату');
        const blob = await response.blob();
        const filename = `payroll_${month}.csv`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Файл зарплати CSV готовий' });
        } else {
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = filename;
            anchor.click();
            URL.revokeObjectURL(url);
        }
    } catch (err) {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Не вдалося завантажити зарплату в CSV', 'error');
    }
}

async function exportPayrollXLSX(month = document.getElementById('salaryMonth')?.value) {
    if (!financeCanExportPayroll()) {
        showNotification('У вас немає права завантажувати зарплату.', 'error');
        return;
    }
    if (!month) return;
    let touchWindow = null;
    try {
        touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Зарплата, Excel')
            : null;
        const response = await apiFetchWithAuthRetry(`/api/payroll/export-xlsx?month=${encodeURIComponent(month)}`, {
            headers: getAuthHeaders(false)
        });
        if (!response.ok) throw new Error('Не вдалося завантажити зарплату');
        const blob = await response.blob();
        const filename = `payroll_${month}.xlsx`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Файл зарплати Excel готовий' });
        } else {
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = filename;
            anchor.click();
            URL.revokeObjectURL(url);
        }
    } catch (err) {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Не вдалося завантажити зарплату в Excel', 'error');
    }
}

function payrollTransparency(row = {}) {
    return row.payrollTransparency || row.payroll_transparency || {
        physicalHours: row.physicalHours ?? row.physical_hours ?? row.hoursWorked ?? 0,
        baseRoleHours: row.baseRoleHours ?? row.base_role_hours ?? row.hoursWorked ?? 0,
        additionalRoleHours: row.additionalRoleHours ?? row.additional_role_hours ?? 0,
        additionalAmount: row.additionalAmount ?? row.additional_amount ?? 0,
        additionalRoles: row.additionalRoles || row.additional_roles || []
    };
}

function renderPayrollTimeBreakdown(row = {}) {
    const transparency = payrollTransparency(row);
    return `<div class="salary-time-breakdown">
        <span><b>${salaryNumber(transparency.physicalHours).toLocaleString('uk-UA')}</b> фізичних год</span>
        <span>${salaryNumber(transparency.baseRoleHours).toLocaleString('uk-UA')} год основної професії</span>
        <span>${salaryNumber(transparency.additionalRoleHours).toLocaleString('uk-UA')} год додаткової професії</span>
    </div>`;
}

function payrollAdditionalRoleBlocker(role = {}, blockers = []) {
    if (role.blockerCode || role.blocker_code) {
        return {
            code: role.blockerCode || role.blocker_code,
            message: role.blockerMessage || role.blocker_message || role.blockerCode || role.blocker_code
        };
    }
    return blockers.find(issue => (
        (!issue.professionKey && !issue.profession_key
            || (issue.professionKey || issue.profession_key) === (role.professionKey || role.profession_key))
        && (!issue.date || issue.date === (role.workDate || role.work_date))
    )) || null;
}

function renderPayrollAdditionalBreakdown(row = {}) {
    const transparency = payrollTransparency(row);
    const roles = Array.isArray(transparency.additionalRoles) ? transparency.additionalRoles : [];
    const blockers = Array.isArray(row.payrollBlockingIssues)
        ? row.payrollBlockingIssues
        : (Array.isArray(row.payroll_blocking_issues) ? row.payroll_blocking_issues : []);
    if (!roles.length && !blockers.length) return '<span class="salary-muted">Немає</span>';
    const lines = roles.map(role => {
        const blocker = payrollAdditionalRoleBlocker(role, blockers);
        const blocked = role.status === 'blocked'
            || role.amount === null
            || role.amount === undefined
            || Boolean(blocker);
        const trace = [
            role.attendanceRef ? `attendance #${role.attendanceRef}` : '',
            role.segmentRef ? `segment #${role.segmentRef}` : '',
            role.roleRef ? `role #${role.roleRef}` : ''
        ].filter(Boolean).join(' · ');
        const status = blocked
            ? '<span class="salary-additional-warning">Потрібна перевірка</span>'
            : '';
        const amount = blocked
            ? '<strong class="salary-additional-warning">Не розраховано</strong>'
            : `<strong>+ ${formatMoney(role.amount || 0)}</strong>`;
        const rateLabel = role.rate === null || role.rate === undefined
            ? 'ставку не визначено'
            : formatMoney(role.rate);
        const multiplierLabel = role.multiplier === null || role.multiplier === undefined
            ? 'multiplier не визначено'
            : salaryNumber(role.multiplier).toLocaleString('uk-UA');
        const rateUnit = role.rateUnit || role.rate_unit || 'hour';
        const formula = rateUnit === 'day' ? `1 вихід × ${rateLabel}`
            : rateUnit === 'month' ? (role.formula || `${rateLabel} / місяць`)
                : `${salaryNumber(role.hours).toLocaleString('uk-UA')} год × ${rateLabel} × ${multiplierLabel}`;
        return `<div class="salary-additional-line">
            <div><b>${escapeHtml(role.professionKey || '—')}</b>${status}</div>
            <div>${escapeHtml(formula)}</div>
            ${amount}
            ${blocker ? `<div class="salary-additional-warning"><code>${escapeHtml(blocker.code || 'PAYROLL_BLOCKED')}</code> — ${escapeHtml(blocker.message || '')}</div>` : ''}
            <small>${escapeHtml([role.rateSource, role.formula, role.exceptionReason ? `Причина: ${role.exceptionReason}` : '', trace || role.policyVersion || 'Немає snapshot reference'].filter(Boolean).join(' · '))}</small>
        </div>`;
    });
    if (blockers.length) {
        lines.push(`<div class="salary-additional-warning" role="alert">
            ${blockers.map(issue => `<code>${escapeHtml(issue.code || 'PAYROLL_BLOCKED')}</code> — ${escapeHtml(issue.message || 'Зарплату треба перевірити')}`).join('<br>')}
        </div>`);
    }
    return lines.join('');
}

function renderPayrollProfessionBreakdown(row = {}) {
    const items = row.professionRateSummary || row.profession_rate_summary || [];
    if (!Array.isArray(items) || !items.length) return '<span class="salary-muted">—</span>';
    return items.map(item => {
        const profession = item.profession_key || item.professionKey || '—';
        const quantity = item.rate_unit === 'day'
            ? `${item.days || 0} дн`
            : item.rate_unit === 'month'
                ? 'місяць'
                : `${item.actual_hours ?? item.hours ?? 0} год`;
        const source = item.allocation_source || item.allocationSource || 'none';
        const kind = item.kind === 'overtime' ? ' · overtime'
            : item.kind === 'simultaneous_additional' ? ' · Доплата за додаткову професію' : '';
        const payConditions = [item.profile_title || '', item.rate_source || '', item.work_date || '', item.formula || '']
            .filter(Boolean).map(value => escapeHtml(value)).join(' · ');
        return `<div class="salary-muted"><b>${escapeHtml(profession)}</b> · ${escapeHtml(quantity)} · ${formatMoney(item.rate || 0)} / ${escapeHtml(item.rate_unit || 'hour')} · ${formatMoney(item.amount || 0)}${kind} · ${escapeHtml(source)}${payConditions ? `<div>${payConditions}</div>` : ''}</div>`;
    }).join('');
}

function renderSalaryReportTable(data) {
    const panel = document.getElementById('salaryMainPanel');
    if (!panel) return;
    const rows = data?.staff || [];
    const totals = data?.totals || {};
    if (!rows.length) {
        panel.innerHTML = '<div class="salary-muted">Немає зарплатних даних за цей період.</div>';
        return;
    }
    const canExportPayroll = financeCanExportPayroll();

    panel.innerHTML = `
        <div class="salary-report-tools">
            <div>
                <div style="font-weight:900">Звіт за ${escapeHtml(data.month || '')}</div>
                <div class="salary-muted">Breakdown по схемах, нарахуваннях, утриманнях і ЗРС.</div>
                <div class="salary-role-hours-note">Оплачувані години професій можуть перевищувати фізичні години через одночасну роботу. Суми рядків округлюються до гривні.</div>
            </div>
            <div>
                ${canExportPayroll ? `<button type="button" class="btn-page-secondary" id="salaryReportExportBtn">CSV</button>
                <button type="button" class="btn-page-secondary" id="salaryReportExportXlsxBtn">Excel</button>` : ''}
                <button type="button" class="btn-page-secondary" id="salaryReportRefreshBtn">Оновити</button>
            </div>
        </div>
        <div class="fin-table-wrap">
            <table class="fin-table">
                <thead>
                    <tr>
                        <th>Працівник</th>
                        <th>Відділ</th>
                        <th>Посада</th>
                        <th>Схема</th>
                        <th>Час</th>
                        <th>Професії / фактична оплата</th>
                        <th>База</th>
                        <th>Додаткова одночасна оплата</th>
                        <th>Бонуси / %</th>
                        <th>Утримання</th>
                        <th>ЗРС</th>
                        <th>Нараховано</th>
                        <th>Статус</th>
                        <th>Виплачено</th>
                        <th>До виплати</th>
                        <th>Нарахування і виплати</th>
                    </tr>
                </thead>
                <tbody id="salaryTableBody">
                    ${rows.map(row => `
                        <tr data-staff-id="${row.staffId || row.id}">
                            <td style="font-weight:700">${escapeHtml(row.name)}</td>
                            <td>${escapeHtml(DEPT_LABELS[row.department] || row.department || '—')}</td>
                            <td>${escapeHtml(row.position || row.roleType || '—')}</td>
                            <td>${salarySchemePill(row.schemeType)}</td>
                            <td>${renderPayrollTimeBreakdown(row)}</td>
                            <td>${renderPayrollProfessionBreakdown(row)}</td>
                            <td>${formatMoney(row.baseAmount || 0)}</td>
                            <td class="salary-plus">${renderPayrollAdditionalBreakdown(row)}</td>
                            <td class="salary-plus">${formatMoney(row.bonusesAmount || 0)}</td>
                            <td class="salary-minus">${formatMoney(row.deductionsAmount || 0)}</td>
                            <td class="salary-minus">${formatMoney(row.advancesAmount || 0)}</td>
                            <td class="fin-amount-expense">${formatMoney(row.netAmount || row.estimatedSalary || 0)}</td>
                            <td>${salaryStatusPill(payrollRowDisplayStatus(row))}</td>
                            <td class="salary-plus">${formatPayrollFactAmount(payrollRowPaidAmount(row))}</td>
                            <td class="salary-minus">${formatPayrollFactAmount(payrollRowBalanceAmount(row))}</td>
                            <td>${renderFinancePayrollInstallments(row)}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot id="salaryTableFoot">
                    <tr>
                        <td colspan="6" style="text-align:right;font-weight:900">Разом:</td>
                        <td>${formatMoney(totals.base || 0)}</td>
                        <td class="salary-plus">${formatMoney(totals.additional || 0)}</td>
                        <td class="salary-plus">${formatMoney(totals.bonuses || 0)}</td>
                        <td class="salary-minus">${formatMoney(totals.deductions || 0)}</td>
                        <td class="salary-minus">${formatMoney(totals.advances || 0)}</td>
                        <td class="fin-amount-expense">${formatMoney(totals.net || data.totalSalary || 0)}</td>
                        <td></td>
                        <td class="salary-plus">${formatPayrollFactAmount(totals.paid)}</td>
                        <td class="salary-minus">${formatPayrollFactAmount(totals.balance ?? totals.outstanding)}</td>
                        <td></td>
                    </tr>
                </tfoot>
            </table>
        </div>
    `;
}

// ==========================================
// MODALS
// ==========================================

let _transEditInitialState = '';
let _accountModalInitialState = '';
let accountEditor = { scope: '', busy: false };
let accountDataScope = '';
let accountRequestGeneration = 0;
let financeAccounts = [];
const pendingAccountChanges = new Set();

function getTransEditState() {
    const ids = ['editType', 'editCategory', 'editAmount', 'editDate', 'editPayment', 'editDescription'];
    return ids.map(id => {
        const el = document.getElementById(id);
        return el ? String(el.value || '') : '';
    }).join('|');
}

function isTransEditDirty() {
    return getTransEditState() !== _transEditInitialState;
}

function getAccountModalState() {
    const ids = ['accName', 'accEmoji', 'accType', 'accDescription'];
    return ids.map(id => {
        const el = document.getElementById(id);
        if (el?.type === 'checkbox') return el.checked ? '1' : '0';
        return el ? String(el.value || '') : '';
    }).join('|');
}

function isAccountModalDirty() {
    return getAccountModalState() !== _accountModalInitialState;
}

let transEditTrigger = null;

function openTransModal(id, trigger = null, type = 'income') {
    if (!financeCanManageTransactions()) {
        showNotification('Недостатньо прав для керування фінансовими транзакціями', 'error');
        return;
    }
    FinState.editingId = id || null;
    const modal = document.getElementById('transEditModal');
    const title = document.getElementById('transEditTitle');

    if (id) {
        title.textContent = 'Редагувати транзакцію';
        const tx = FinState.transactions.find(t => t.id === id);
        if (tx) {
            document.getElementById('editType').value = tx.type;
            updateCategoryOptions(tx.type, tx.categoryId || '');
            document.getElementById('editCategory').value = tx.categoryId || '';
            document.getElementById('editAmount').value = tx.amount;
            document.getElementById('editDate').value = tx.date;
            document.getElementById('editPayment').value = tx.paymentMethod || '';
            document.getElementById('editDescription').value = tx.description || '';
        }
    } else {
        title.textContent = 'Нова транзакція';
        document.getElementById('editType').value = type;
        updateCategoryOptions(type);
        document.getElementById('editAmount').value = '';
        document.getElementById('editDate').value = financeToday();
        document.getElementById('editPayment').value = '';
        document.getElementById('editDescription').value = '';
    }

    _transEditInitialState = getTransEditState();
    transEditTrigger = trigger;
    if (typeof openModal === 'function') openModal(modal, trigger, {
        initialFocus: '#editType', onRequestClose: () => closeTransModal(false)
    });
    else {
        modal.classList.remove('hidden');
        document.getElementById('editType')?.focus();
    }
    if (window.UnsafeDismissGuard && modal) window.UnsafeDismissGuard.remember(modal);
}

async function closeTransModal(force = false) {
    const modal = document.getElementById('transEditModal');
    const closeNow = () => {
        if (typeof closeModal === 'function') closeModal(modal, { force: true });
        else {
            modal?.classList.add('hidden');
            if (transEditTrigger?.isConnected) transEditTrigger.focus();
        }
        FinState.editingId = null;
        _transEditInitialState = getTransEditState();
        transEditTrigger = null;
    };
    if (window.UnsafeDismissGuard && modal) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, closeNow, {
            force,
            isDirty: isTransEditDirty,
            message: 'Є незбережені зміни транзакції. Закрити без збереження?',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
    }
    closeNow();
    return true;
}

function updateCategoryOptions(type, selected = '') {
    const sel = document.getElementById('editCategory');
    if (!sel) return;
    const previousLabel = sel.selectedOptions[0]?.textContent;
    const filtered = FinState.categories.filter(c => c.type === type);
    sel.innerHTML = '<option value="">Без категорії</option>' +
        filtered.map(c => `<option value="${c.id}">${escapeHtml(c.icon) || ''} ${escapeHtml(c.name)}</option>`).join('');
    const transaction = FinState.transactions.find(item => item.id === FinState.editingId);
    if (selected && !filtered.some(item => String(item.id) === String(selected))) {
        const original = transaction?.type === type && String(transaction.categoryId) === String(selected);
        const label = original ? transaction.categoryName : previousLabel;
        const option = new Option(`${(label || 'Категорія').replace(/ \(архівна\)$/, '')} (архівна)`, String(selected));
        sel.add(option);
    }
    sel.value = String(selected);
}

// Category editing uses the existing finance.manage capability and CRUD API.
let categoryEditor = { targetId: '', id: null, initial: '', busy: false, business: '' };

function financeBusinessKey() {
    const context = typeof getCrmBusinessContext === 'function' ? getCrmBusinessContext() : '';
    const scope = typeof getCrmBusinessScope === 'function' ? getCrmBusinessScope() : null;
    return JSON.stringify([context, scope?.mode || 'single', [...(scope?.selectedContexts || [])].sort()]);
}

function financeActorBusinessKey() {
    const actorId = typeof AppState !== 'undefined' ? AppState.currentUser?.id : null;
    return JSON.stringify([actorId ?? null, financeBusinessKey()]);
}

function invalidateFinanceCategoryContext() {
    if (categoryDataScope && categoryDataScope !== financeActorBusinessKey()) void fetchCategories();
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessContextHydrated',
    'crmBusinessProfileChanged', 'permissions:lifecycle', 'workingRoleChanged', 'rolePreviewChanged']) {
    window.addEventListener(eventName, invalidateFinanceCategoryContext);
}

function refreshCategorySelectors() {
    if (!categoryDataScope) categoryDataScope = financeActorBusinessKey();
    populateCategoryFilter();
    const transactionCategory = document.getElementById('editCategory');
    updateCategoryOptions(document.getElementById('editType')?.value || 'income', transactionCategory?.value || '');
    const budgetCategory = document.getElementById('budgetCategorySelect');
    if (budgetCategory) {
        const selected = budgetCategory.value;
        const previousLabel = budgetCategory.selectedOptions[0]?.textContent;
        budgetCategory.replaceChildren(...FinState.categories.map(category => new Option(
            `${category.icon || ''} ${category.name} (${category.type === 'income' ? 'дохід' : 'витрата'})`, String(category.id))));
        if (selected && !FinState.categories.some(category => String(category.id) === selected)) {
            const option = new Option(`${(previousLabel || 'Категорія').replace(/ \(архівна\)$/, '')} (архівна)`, selected);
            option.disabled = true;
            budgetCategory.add(option);
        }
        budgetCategory.value = selected;
    }
    window.dispatchEvent(new CustomEvent('finance:categories-updated'));
}

function categoryEditorState() {
    return JSON.stringify(['financeCategoryName', 'financeCategoryType', 'financeCategoryIcon', 'financeCategoryColor']
        .map(id => document.getElementById(id)?.value || ''));
}

function setCategoryError(message = '') {
    const error = document.getElementById('financeCategoryError');
    error.textContent = message;
    error.hidden = !message;
}

function populateCategoryEditor(id = '') {
    const category = FinState.categories.find(item => String(item.id) === String(id));
    categoryEditor.id = category?.id || null;
    const type = document.getElementById('financeCategoryType');
    type.value = category?.type || categoryEditor.forcedType || (categoryEditor.targetId === 'editCategory' ? document.getElementById('editType').value : 'expense');
    type.disabled = Boolean(category) || Boolean(categoryEditor.forcedType) || categoryEditor.targetId === 'editCategory';
    const name = document.getElementById('financeCategoryName');
    name.value = category?.name || '';
    name.disabled = category?.isSystem === true;
    const icon = document.getElementById('financeCategoryIcon');
    const value = category?.icon || '📁';
    if (![...icon.options].some(option => option.value === value)) icon.add(new Option(value || 'Без іконки', value));
    icon.value = value;
    document.getElementById('financeCategoryColor').value = /^#[0-9a-f]{6}$/i.test(category?.color || '') ? category.color : '#6366f1';
    document.getElementById('archiveFinanceCategoryBtn').hidden = !category || category.isSystem === true;
    document.getElementById('useFinanceCategoryBtn').hidden = !category || !categoryEditor.targetId;
    document.getElementById('financeCategoryNote').textContent = category?.isSystem
        ? 'Системна назва використовується автоматичним обліком. Можна змінити іконку та колір.'
        : 'Архівація прибирає категорію з нових операцій. Історія зберігається.';
    setCategoryError();
    categoryEditor.initial = categoryEditorState();
    window.UnsafeDismissGuard?.remember(document.getElementById('financeCategoryModal'));
}

function openCategoryModal(targetId = '', trigger = document.activeElement, options = {}) {
    if (!financeCanManageTransactions()) return;
    const forcedType = ['income', 'expense'].includes(options.type) ? options.type : null;
    categoryEditor = { targetId, forcedType, id: null, initial: '', busy: false, business: financeActorBusinessKey() };
    const record = document.getElementById('financeCategoryRecord');
    const type = forcedType || (targetId === 'editCategory' ? document.getElementById('editType').value : null);
    record.replaceChildren(new Option('Нова категорія', ''), ...FinState.categories
        .filter(category => !type || category.type === type)
        .map(category => new Option(`${category.icon || ''} ${category.name} (${category.type === 'income' ? 'дохід' : 'витрата'})`, String(category.id))));
    populateCategoryEditor();
    const modal = document.getElementById('financeCategoryModal');
    if (typeof openModal === 'function') openModal(modal, trigger, {
        initialFocus: '#financeCategoryName', onRequestClose: () => closeCategoryModal()
    });
    else { modal.classList.remove('hidden'); document.getElementById('financeCategoryName').focus(); }
    window.UnsafeDismissGuard?.remember(modal);
}

async function closeCategoryModal(force = false) {
    if (categoryEditor.busy) return false;
    const modal = document.getElementById('financeCategoryModal');
    const close = () => {
        if (typeof closeModal === 'function') closeModal(modal, { force: true });
        else modal.classList.add('hidden');
    };
    if (window.UnsafeDismissGuard) return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, close, {
        force, isDirty: () => categoryEditorState() !== categoryEditor.initial,
        message: 'Закрити без збереження категорії?', okText: 'Закрити', cancelText: 'Повернутись'
    });
    if (!force && categoryEditorState() !== categoryEditor.initial && typeof confirmModal === 'function'
        && !await confirmModal('Закрити без збереження категорії?', { type: 'warning' })) return false;
    close();
    return true;
}

function setCategoryBusy(busy) {
    categoryEditor.busy = busy;
    if (busy) {
        categoryEditor.focusBeforeRequest = document.activeElement;
        categoryEditor.disabledFields = [...document.querySelectorAll('#financeCategoryForm button, #financeCategoryForm input, #financeCategoryForm select')]
            .map(control => [control, control.disabled]);
        categoryEditor.disabledFields.forEach(([control]) => { control.disabled = true; });
    } else {
        categoryEditor.disabledFields?.forEach(([control, disabled]) => { control.disabled = disabled; });
        categoryEditor.disabledFields = null;
        const modal = document.getElementById('financeCategoryModal');
        const focusTarget = categoryEditor.focusBeforeRequest;
        if (!modal.contains(document.activeElement) && modal.contains(focusTarget) && !focusTarget.disabled) focusTarget.focus();
        categoryEditor.focusBeforeRequest = null;
    }
}

async function saveFinanceCategory(event) {
    event?.preventDefault();
    if (categoryEditor.busy || !financeCanManageTransactions()) return;
    if (categoryEditor.business !== financeActorBusinessKey()) {
        setCategoryError('Бізнес змінився. Закрийте форму й відкрийте її заново.'); return;
    }
    const editor = categoryEditor;
    const name = document.getElementById('financeCategoryName').value.trim();
    const type = document.getElementById('financeCategoryType').value;
    if (!name) { setCategoryError('Вкажіть назву категорії.'); return; }
    if (FinState.categories.some(category => category.id !== categoryEditor.id && category.type === type
        && category.name.trim().toLocaleLowerCase('uk-UA') === name.toLocaleLowerCase('uk-UA'))) {
        document.getElementById('useFinanceCategoryBtn').hidden = !categoryEditor.targetId || Boolean(categoryEditor.id);
        setCategoryError('Категорія з такою назвою вже є. Оберіть її зі списку.'); return;
    }
    const body = { name, type, icon: document.getElementById('financeCategoryIcon').value,
        color: document.getElementById('financeCategoryColor').value };
    const existing = FinState.categories.find(category => category.id === categoryEditor.id);
    if (existing?.isSystem) delete body.name;
    setCategoryBusy(true);
    setCategoryError();
    let saved = false;
    try {
        const result = await apiRequest(existing ? 'PUT' : 'POST', `/api/finance/categories${existing ? `/${existing.id}` : ''}`, body);
        if (!result || (existing ? result.success !== true : !result.id)) throw new Error('Категорію не збережено. Повторіть спробу.');
        if (editor !== categoryEditor) return;
        if (editor.business !== financeActorBusinessKey()) { setCategoryError('Бізнес або користувач змінився. Оновіть категорії у вибраному бізнесі.'); return; }
        const category = existing ? { ...existing, ...body } : result;
        FinState.categories = existing ? FinState.categories.map(item => item.id === category.id ? category : item) : [...FinState.categories, category];
        refreshCategorySelectors();
        const target = document.getElementById(categoryEditor.targetId);
        if (target) target.value = String(category.id);
        saved = true;
        showNotification('Категорію збережено');
    } catch (error) { if (editor === categoryEditor) setCategoryError(error.message); }
    finally { if (editor === categoryEditor) setCategoryBusy(false); }
    if (saved) await closeCategoryModal(true);
}

async function useFinanceCategory() {
    const editor = categoryEditor;
    if (editor.busy || !editor.targetId || !financeCanManageTransactions()
        || editor.business !== financeActorBusinessKey()) return;
    const name = document.getElementById('financeCategoryName').value.trim().toLocaleLowerCase('uk-UA');
    const type = document.getElementById('financeCategoryType').value;
    const category = editor.id
        ? FinState.categories.find(item => item.id === editor.id)
        : FinState.categories.find(item => item.type === type && item.name.trim().toLocaleLowerCase('uk-UA') === name);
    if (!category) { setCategoryError('Оберіть наявну категорію зі списку.'); return; }
    if (!await closeCategoryModal()) return;
    if (editor !== categoryEditor || editor.business !== financeActorBusinessKey() || !financeCanManageTransactions()
        || !FinState.categories.some(item => item.id === category.id)) return;
    const target = document.getElementById(editor.targetId);
    if (target && [...target.options].some(option => option.value === String(category.id) && !option.disabled)) {
        target.value = String(category.id);
        target.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

async function archiveFinanceCategory() {
    const editor = categoryEditor;
    const category = FinState.categories.find(item => item.id === categoryEditor.id);
    if (!category || category.isSystem || categoryEditor.busy || !financeCanManageTransactions()) return;
    if (categoryEditor.business !== financeActorBusinessKey()) { setCategoryError('Бізнес або користувач змінився. Відкрийте форму заново.'); return; }
    if (!await confirmModal(`Архівувати категорію «${category.name}»? Старі операції збережуться.`, { type: 'warning' })) return;
    if (editor !== categoryEditor || editor.business !== financeActorBusinessKey() || !financeCanManageTransactions() || editor.busy) return;
    setCategoryBusy(true);
    let archived = false;
    try {
        const result = await apiRequest('DELETE', `/api/finance/categories/${category.id}`);
        if (!result?.success) throw new Error('Не вдалося архівувати категорію.');
        if (editor !== categoryEditor) return;
        if (editor.business !== financeActorBusinessKey()) { setCategoryError('Бізнес або користувач змінився. Оновіть категорії у вибраному бізнесі.'); return; }
        FinState.categories = FinState.categories.filter(item => item.id !== category.id);
        refreshCategorySelectors();
        archived = true;
        showNotification('Категорію архівовано');
    } catch (error) { if (editor === categoryEditor) setCategoryError(error.message); }
    finally { if (editor === categoryEditor) setCategoryBusy(false); }
    if (archived) await closeCategoryModal(true);
}

// Global functions for onclick
window.editTransaction = function(id, trigger) {
    openTransModal(id, trigger);
};

window.confirmDeleteTransaction = function(id) {
    deleteTransaction(id);
};

window.goToPage = function(page) {
    if (page < 1 || page > FinState.totalPages) return;
    FinState.page = page;
    fetchTransactions();
};

// ==========================================
// FILTER HELPERS
// ==========================================

function populateCategoryFilter() {
    const sel = document.getElementById('categoryFilter');
    if (!sel) return;
    const selected = sel.value;
    const previousLabel = sel.selectedOptions[0]?.textContent;
    sel.innerHTML = '<option value="">Всі категорії</option>' +
        FinState.categories.map(c => `<option value="${c.id}">${escapeHtml(c.icon) || ''} ${escapeHtml(c.name)}</option>`).join('');
    if (selected && !FinState.categories.some(category => String(category.id) === selected)) {
        sel.add(new Option(`${(previousLabel || 'Категорія').replace(/ \(архівна\)$/, '')} (архівна)`, selected));
    }
    sel.value = selected;
}

function populateYearFilter() {
    const sel = document.getElementById('yearFilter');
    if (!sel) return;
    const currentYear = new Date().getFullYear();
    sel.innerHTML = '';
    for (let y = currentYear; y >= currentYear - 5; y--) {
        sel.innerHTML += `<option value="${y}">${y}</option>`;
    }
}

// ==========================================
// MODE / TAB SWITCHING
// ==========================================

function updateFinancePeriodControls() {
    const controls = document.getElementById('financePeriodControls');
    if (!controls) return;
    const visible = FinState.mode !== 'operations'
        || ['transactions', 'dashboard'].includes(FinState.currentTab);
    controls.style.display = visible ? '' : 'none';
}

const FINANCE_TAB_GROUPS = {
    transactions: 'cash', shift: 'cash', accounts: 'cash', debts: 'cash',
    pnl: 'results', monthly: 'results', dashboard: 'results', advanced: 'results',
    budget: 'planning', forecast: 'planning', costing: 'planning', salary: 'team', freelance: 'team'
};
const FINANCE_SCOPE = {
    overview: 'Період нижче впливає лише на показники огляду.',
    insights: 'Період нижче впливає на аналітику цього екрана.',
    transactions: 'Період нижче фільтрує транзакції.',
    dashboard: 'Період нижче впливає на доходи та витрати цього графіка.',
    pnl: 'P&L має власний вибір року та показує облік фінансових операцій.',
    costing: 'Плани, факти та управлінський P&L мають окремі джерела й власні дати.',
    budget: 'Бюджет має власний вибір року й місяця.',
    salary: 'Зарплати мають власний вибір місяця.',
    forecast: 'Прогноз має власний горизонт від 7 до 90 днів.'
};

function updateFinanceViewChrome() {
    const isOverview = FinState.mode === 'overview';
    const isInsights = FinState.mode === 'insights';
    const group = isOverview ? 'overview' : isInsights ? 'results' : FINANCE_TAB_GROUPS[FinState.currentTab] || 'cash';
    const activeTab = document.querySelector(`.fin-tab[data-tab="${FinState.currentTab}"]`);
    const title = isOverview ? 'Огляд' : isInsights ? 'Інсайти' : activeTab?.textContent.trim() || 'Транзакції';
    document.querySelectorAll('[data-finance-group]').forEach(button => {
        const active = button.dataset.financeGroup === group;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-finance-context]').forEach(context => {
        context.hidden = isOverview || context.dataset.financeContext !== group;
    });
    document.querySelector('.fa-context-mode')?.classList.toggle('active', isInsights);
    const transactionActionsVisible = !isOverview && !isInsights && FinState.currentTab === 'transactions' && financeCanManageTransactions();
    ['addTransactionBtn', 'addExpenseBtn'].forEach(id => {
        const button = document.getElementById(id);
        if (button) button.style.display = transactionActionsVisible ? '' : 'none';
    });
    const heading = document.getElementById('financeTabHeading');
    if (heading) {
        heading.hidden = isOverview || isInsights || FinState.currentTab === 'freelance';
        heading.textContent = title;
    }
    const location = document.getElementById('financeCurrentLocation');
    if (location) location.textContent = title;
    const description = document.getElementById('financeViewDescription');
    const groupDescriptions = {
        cash: 'Транзакції, каса, рахунки й борги.',
        results: 'Операційні результати, порівняння й тренди.',
        planning: 'Бюджет, прогноз і собівартість послуг.',
        team: 'Нарахування й виплати команди.'
    };
    if (description) description.textContent = isOverview ? 'Ключові показники й питання, які потребують уваги.'
        : isInsights ? 'Порівняння, тренди й склад показників.'
            : groupDescriptions[group] || 'Дані та дії вибраного розділу.';
    const scope = document.getElementById('financeScopeNote');
    if (scope) {
        scope.textContent = FINANCE_SCOPE[isOverview ? 'overview' : isInsights ? 'insights' : FinState.currentTab] || 'Цей розділ використовує власні фільтри.';
        scope.hidden = !isOverview && !isInsights && !FINANCE_SCOPE[FinState.currentTab];
    }
}

function writeFinanceUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('mode', FinState.mode);
    if (FinState.mode === 'operations') url.searchParams.set('tab', FinState.currentTab);
    else url.searchParams.delete('tab');
    if (url.href !== window.location.href) window.history.pushState({ financeView: true }, '', url);
}

function setFinanceMode(mode, options = {}) {
    if (!['overview', 'operations', 'insights'].includes(mode)) mode = 'overview';
    if (mode !== 'operations' && FinState.currentTab === 'freelance') resetFreelancePayroll();
    FinState.mode = mode;

    const executive = document.getElementById('faExecutiveZone');
    const actions = document.getElementById('faActionRail');
    const workspace = document.getElementById('faWorkspace');
    const operationsNav = document.getElementById('financeOperationsNav');
    const operationsWorkspace = document.getElementById('financeOperationalWorkspace');
    const isOperations = mode === 'operations';
    if (executive) executive.style.display = mode === 'overview' ? '' : 'none';
    if (actions) actions.style.display = mode === 'overview' ? '' : 'none';
    if (workspace) workspace.style.display = isOperations ? 'none' : '';
    if (operationsNav) operationsNav.style.display = mode === 'overview' ? 'none' : '';
    if (operationsWorkspace) operationsWorkspace.style.display = isOperations ? '' : 'none';
    updateFinancePeriodControls();

    if (isOperations) {
        if (options.switchTab !== false) switchTab(options.tab || FinState.currentTab || 'transactions', { preserveMode: true, history: false });
        updateFinanceViewChrome();
        if (options.history) writeFinanceUrl();
        return;
    }
    if (unifiedScopeKey === financeBusinessKey()) loadUnifiedSources();
    else fetchUnifiedOverview();
    updateFinanceViewChrome();
    if (options.history) writeFinanceUrl();
}

function switchTab(tabName, options = {}) {
    if (!tabName) tabName = 'transactions';
    if (tabName === 'personal') tabName = 'accounts';
    if (tabName !== 'freelance' && FinState.currentTab === 'freelance') resetFreelancePayroll();
    FinState.currentTab = tabName;
    if (!options.preserveMode) setFinanceMode('operations', { switchTab: false, history: false });
    updateFinancePeriodControls();

    document.querySelectorAll('.fin-tab').forEach(btn => {
        const active = btn.dataset.tab === tabName;
        btn.classList.toggle('active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });

    const tabs = ['tabDashboard','tabTransactions','tabMonthly','tabSalary','tabFreelance','tabBudget','tabCosting',
                  'tabShift','tabForecast','tabPnl','tabDebts','tabAdvanced','tabAccounts'];
    tabs.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });
    const activePanel = document.getElementById({
        dashboard: 'tabDashboard', transactions: 'tabTransactions',
        monthly: 'tabMonthly', salary: 'tabSalary', freelance: 'tabFreelance', budget: 'tabBudget',
        shift: 'tabShift', forecast: 'tabForecast', pnl: 'tabPnl',
        debts: 'tabDebts', advanced: 'tabAdvanced', accounts: 'tabAccounts',
        costing: 'tabCosting'
    }[tabName]);
    if (activePanel) activePanel.style.display = tabName === 'costing' ? 'block' : '';

    if (tabName === 'dashboard') fetchDashboard();
    if (tabName === 'transactions') fetchTransactions();
    if (tabName === 'monthly') fetchMonthlyReport();
    if (tabName === 'salary') fetchSalaryReport();
    syncFreelancePayrollPanel();
    if (tabName === 'budget') initBudgetTab();
    if (tabName === 'costing') loadCostingWorkspace();
    if (tabName === 'shift') loadShiftData();
    if (tabName === 'forecast') loadForecast();
    if (tabName === 'pnl') loadPnlReport();
    if (tabName === 'debts') loadDebts();
    if (tabName === 'advanced') loadAdvancedDashboard();
    if (tabName === 'accounts') loadAccounts();
    updateFinanceViewChrome();
    if (options.history) writeFinanceUrl();
}

// ==========================================
// CSV EXPORT
// ==========================================

async function exportCSV() {
    if (!financeCanExportData()) {
        showNotification('Недостатньо прав для експорту фінансів', 'error');
        return;
    }
    let touchWindow = null;
    try {
        touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Finance CSV')
            : null;
        const { from, to } = getFilterDates();
        const res = await apiFetchWithAuthRetry(`/api/finance/export?${transactionFilterParams()}`, {
            headers: getAuthHeaders(false)
        });
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const filename = `finance_${from}_${to}.csv`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'CSV завантажено' });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            showNotification('CSV завантажено');
        }
    } catch (err) {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Помилка експорту', 'error');
    }
}

// ==========================================
// EXCEL EXPORT (v17.0)
// ==========================================

async function exportXLSX() {
    if (!financeCanExportData()) {
        showNotification('Недостатньо прав для експорту фінансів', 'error');
        return;
    }
    let touchWindow = null;
    try {
        touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Finance Excel')
            : null;
        const { from, to } = getFilterDates();
        const res = await apiFetchWithAuthRetry(`/api/finance/export-xlsx?${transactionFilterParams()}`, {
            headers: getAuthHeaders(false)
        });
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const filename = `finance_${from}_${to}.xlsx`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Excel завантажено' });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            showNotification('Excel завантажено');
        }
    } catch (err) {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Помилка експорту', 'error');
    }
}

// ==========================================
// BUDGET (v17.0)
// ==========================================

let budgetInitialized = false;
let budgetRequestGeneration = 0;

function showFinancePanelError(container, retry, message = 'Не вдалося завантажити дані. Суми недоступні.') {
    if (!container) return;
    container.innerHTML = `<div class="fin-load-error" role="alert"><p>${escapeHtml(message)}</p><button type="button" class="btn-page-secondary">Спробувати ще раз</button></div>`;
    container.querySelector('button').addEventListener('click', retry);
}

function initBudgetTab() {
    if (!budgetInitialized) {
        // Populate year selector
        const yearSelect = document.getElementById('budgetYear');
        if (yearSelect && yearSelect.options.length === 0) {
            const currentYear = new Date().getFullYear();
            for (let y = currentYear - 1; y <= currentYear + 1; y++) {
                const opt = document.createElement('option');
                opt.value = y;
                opt.textContent = y;
                if (y === currentYear) opt.selected = true;
                yearSelect.appendChild(opt);
            }
        }

        // Set current month
        const monthSelect = document.getElementById('budgetMonth');
        if (monthSelect) monthSelect.value = new Date().getMonth() + 1;

        // Populate category selector
        const catSelect = document.getElementById('budgetCategorySelect');
        if (catSelect && catSelect.options.length === 0) {
            for (const cat of FinState.categories) {
                const opt = document.createElement('option');
                opt.value = cat.id;
                opt.textContent = `${cat.icon || ''} ${cat.name} (${cat.type === 'income' ? 'дохід' : 'витрата'})`;
                catSelect.appendChild(opt);
            }
        }

        budgetInitialized = true;
    }
    loadBudgetComparison();
}

async function loadBudgetComparison() {
    const generation = ++budgetRequestGeneration;
    const business = financeBusinessKey();
    const year = parseInt(document.getElementById('budgetYear')?.value) || new Date().getFullYear();
    const month = parseInt(document.getElementById('budgetMonth')?.value) || (new Date().getMonth() + 1);
    const container = document.getElementById('budgetComparison');
    if (!container) return;
    container.innerHTML = '<p role="status">Завантаження бюджету…</p>';
    const data = await apiGetBudgetComparison(year, month).catch(() => null);
    if (generation !== budgetRequestGeneration || business !== financeBusinessKey()) return;
    if (!data || !Array.isArray(data.comparison) || !data.totals) {
        showFinancePanelError(container, loadBudgetComparison); return;
    }
    if (data.comparison.length === 0) {
        container.innerHTML = '<div style="padding:24px;text-align:center;color:var(--gray-400);">Бюджет на цей місяць ще не встановлено. Додайте план нижче.</div>';
        return;
    }

    // Render totals
    const t = data.totals;
    let html = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:20px;">
        <div class="fin-stat-card fin-stat-income">
            <div class="fin-stat-value">${formatMoney(t.incomeActual)}</div>
            <div class="fin-stat-label">Дохід (план: ${formatMoney(t.incomePlanned)})</div>
        </div>
        <div class="fin-stat-card fin-stat-expense">
            <div class="fin-stat-value">${formatMoney(t.expenseActual)}</div>
            <div class="fin-stat-label">Витрати (план: ${formatMoney(t.expensePlanned)})</div>
        </div>
        <div class="fin-stat-card fin-stat-profit">
            <div class="fin-stat-value">${formatMoney(t.profitActual)}</div>
            <div class="fin-stat-label">Прибуток (план: ${formatMoney(t.profitPlanned)})</div>
        </div>
    </div>`;

    // Render comparison table
    const canRemovePlan = financeCanManageTransactions();
    html += `<div class="fin-table-wrap"><table class="fin-monthly-table">
        <thead><tr>
            <th style="text-align:left">Категорія</th>
            <th>План ₴</th>
            <th>Факт ₴</th>
            <th>Різниця ₴</th>
            <th>%</th>
            ${canRemovePlan ? '<th aria-label="Дії"></th>' : ''}
        </tr></thead><tbody>`;

    for (const c of data.comparison) {
        const diffColor = c.categoryType === 'expense'
            ? (c.diff > 0 ? '#EF4444' : '#10B981')
            : (c.diff >= 0 ? '#10B981' : '#EF4444');
        const pctColor = c.categoryType === 'expense'
            ? (c.percentUsed > 100 ? '#EF4444' : '#10B981')
            : (c.percentUsed >= 80 ? '#10B981' : '#F59E0B');

        html += `<tr>
            <td style="text-align:left">${escapeHtml(c.categoryIcon || '')} ${escapeHtml(c.categoryName)}${c.hasPlan === false ? '<small class="fin-category-note"> · Поза планом</small>' : ''}</td>
            <td>${c.hasPlan === false ? '—' : formatMoney(c.planned)}</td>
            <td>${formatMoney(c.actual)}</td>
            <td style="color:${diffColor};font-weight:700">${c.diff > 0 ? '+' : ''}${formatMoney(c.diff)}</td>
            <td style="color:${pctColor};font-weight:700">${c.percentUsed == null ? '—' : `${Number(c.percentUsed)}%`}</td>
            ${canRemovePlan ? `<td>${Number.isSafeInteger(Number(c.planId)) && Number(c.planId) > 0
                ? `<button type="button" class="btn-page-ghost" data-remove-budget-plan="${Number(c.planId)}" aria-label="Прибрати план «${escapeHtml(c.categoryName)}»">Прибрати план</button>` : ''}</td>` : ''}
        </tr>`;
    }

    html += '</tbody></table></div>';
    container.innerHTML = html;
    container.querySelectorAll('[data-remove-budget-plan]').forEach(button => {
        const plan = data.comparison.find(c => String(c.planId) === button.dataset.removeBudgetPlan);
        button.addEventListener('click', () => { void removeBudgetPlan(plan, business, button); });
    });
}

async function removeBudgetPlan(plan, business, button) {
    if (!financeCanManageTransactions()) {
        showNotification('Недостатньо прав для керування бюджетом', 'error');
        return;
    }
    button.disabled = true;
    try {
        const confirmed = await confirmModal(
            `Прибрати план «${plan.categoryName}» на ${formatMoney(plan.planned)}? Доходи й витрати цієї категорії залишаться.`,
            { type: 'danger', okText: 'Прибрати план' });
        if (!confirmed) return;
        if (business !== financeBusinessKey()) {
            showNotification('Бізнес змінився. Відкрийте бюджет ще раз.', 'error');
            return;
        }
        const result = await apiRequest('DELETE', `/api/finance/budget/${plan.planId}`);
        if (!result?.success) return;
        showNotification('План прибрано');
        await loadBudgetComparison();
    } catch (err) {
        if (err?.status === 404) {
            showNotification('Цей план уже прибрано. Список оновлено.');
            await loadBudgetComparison();
        } else showNotification('Не вдалося прибрати план. Оновіть список і спробуйте ще раз.', 'error');
    } finally {
        button.disabled = false;
    }
}

// Whole hryvnias only; «4000,00» is the same whole sum, while «100,50» must not silently become 100.
function parseBudgetAmount(value) {
    const text = String(value || '').replace(/\s/g, '');
    const match = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(text);
    if (!match) return { error: 'Вкажіть суму плану цифрами.' };
    if (Number(match[2] || 0) > 0) return { error: 'План записується в цілих гривнях. Введіть суму без копійок.' };
    const amount = Number(match[1]);
    return amount > 2147483647 ? { error: 'Сума завелика.' } : { amount };
}

async function saveBudgetPlan() {
    const year = parseInt(document.getElementById('budgetYear')?.value);
    const month = parseInt(document.getElementById('budgetMonth')?.value);
    const categoryId = parseInt(document.getElementById('budgetCategorySelect')?.value);
    const { amount: plannedAmount, error } = parseBudgetAmount(document.getElementById('budgetAmountInput')?.value);

    if (!categoryId) {
        showNotification('Вкажіть категорію', 'error');
        return;
    }
    if (error) {
        showNotification(error, 'error');
        return;
    }

    if (!FinState.categories.some(category => Number(category.id) === categoryId)) {
        showNotification('Категорію архівовано. Оберіть активну категорію для плану.', 'error');
        return;
    }

    const result = await apiSaveBudget({ year, month, categoryId, plannedAmount });
    if (result && result.success) {
        showNotification('Бюджет збережено');
        document.getElementById('budgetAmountInput').value = '';
        loadBudgetComparison();
    } else {
        showNotification(result?.error || 'Помилка', 'error');
    }
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ==========================================
// DATA REFRESH
// ==========================================

function refreshData() {
    fetchUnifiedOverview();
    if (FinState.currentTab === 'dashboard') fetchDashboard();
    if (FinState.currentTab === 'transactions') fetchTransactions();
    if (FinState.currentTab === 'monthly') fetchMonthlyReport();
    if (FinState.currentTab === 'salary') fetchSalaryReport();
}

// ==========================================
// INIT
// ==========================================

let financePageInitInFlight = false;

async function initFinancePage() {
    if (financePageInitInFlight) return;
    financePageInitInFlight = true;
    // Dark mode
    if (typeof initDarkMode === 'function') initDarkMode();

    // Auth check. apiVerifyToken owns refresh-only session recovery.
    try {
        const user = await apiVerifyToken();
        if (!user) throw new Error('Invalid token');

        const permissions = typeof hydrateActionPermissions === 'function'
            ? await hydrateActionPermissions(user)
            : null;
        if (!permissions) {
            financePageInitInFlight = false;
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell({ markRuntimeReady: false });
            if (typeof renderPermissionBootstrapError === 'function') {
                // The dashboard panel is still hidden at this point: the card must not be drawn inside it.
                renderPermissionBootstrapError({ overlay: true, retry: initFinancePage });
            }
            return;
        }
        if (typeof clearAuthSessionBootstrapError === 'function') clearAuthSessionBootstrapError();
        AppState.currentUser = user;
        const _userEl = document.getElementById('currentUser'); if (_userEl) _userEl.textContent = user.name || user.username;

        const canManageTransactions = financeCanManageTransactions();
        document.querySelectorAll('[data-finance-categories]').forEach(button => { button.hidden = !canManageTransactions; });
        const addBtn = document.getElementById('addTransactionBtn');
        if (addBtn) addBtn.style.display = canManageTransactions ? '' : 'none';
        const addExpBtn = document.getElementById('addExpenseBtn');
        if (addExpBtn) addExpBtn.style.display = canManageTransactions ? '' : 'none';
        const canExportFinance = financeCanExportData();
        ['exportCsvBtn', 'exportXlsxBtn'].forEach(id => {
            document.getElementById(id)?.classList.toggle('hidden', !canExportFinance);
        });
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    } catch (err) {
        if (err?.message === 'Invalid token') {
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'main-content' })) {
                return;
            }
            window.location.href = '/';
            document.getElementById('mainApp')?.classList.add('hidden');
            if (typeof clearAuthenticatedPageShell === 'function') clearAuthenticatedPageShell();
            return;
        }
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        if (typeof handleStandaloneInitError === 'function') {
            handleStandaloneInitError('finance', err, (failure) => {
                renderStandaloneFatalError({
                    moduleName: 'finance',
                    containerId: 'tabDashboard',
                    title: 'Не вдалося відкрити фінанси',
                    message: 'Авторизація пройшла, але ініціалізація фінансового модуля впала.',
                    error: failure
                });
            });
        } else {
            console.error('[finance:init] runtime failure', err);
        }
        return;
    }

    if (typeof bindLogoutButton === 'function') bindLogoutButton();

    // Set default dates to current month
    const range = getCurrentMonthRange();
    const dateFrom = document.getElementById('dateFromFilter');
    const dateTo = document.getElementById('dateToFilter');
    if (dateFrom) dateFrom.value = range.from;
    if (dateTo) dateTo.value = range.to;

    // Salary month default
    const salaryMonth = document.getElementById('salaryMonth');
    if (salaryMonth) {
        const now = new Date();
        salaryMonth.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    clearSalaryWorkspace();
    document.getElementById('tabSalary')?.addEventListener('click', event => {
        if (!event.target.closest('button')) return;
        const availability = salarySurfaceAvailability();
        if (availability.available && salaryAvailability.available) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        clearSalaryWorkspace(availability.available ? salaryAvailability : availability);
    }, true);

    // Year filter
    populateYearFilter();

    // v30.6: P&L year filter
    const pnlYear = document.getElementById('pnlYear');
    if (pnlYear) {
        const curYear = new Date().getFullYear();
        for (let y = curYear; y >= curYear - 5; y--) {
            pnlYear.innerHTML += `<option value="${y}">${y}</option>`;
        }
    }

    // Fetch initial data
    await fetchCategories();
    FinState.mode = getInitialFinanceMode();
    FinState.currentTab = getInitialFinanceTab();
    setFinanceMode(FinState.mode, { tab: FinState.currentTab, history: false });

    // Tab clicks
    document.querySelectorAll('.fin-tab').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab, { history: true }));
    });

    document.querySelectorAll('[data-finance-group]').forEach(btn => {
        btn.addEventListener('click', () => {
            const group = btn.dataset.financeGroup;
            if (group === 'overview') setFinanceMode('overview', { history: true });
            else if (group === 'results') setFinanceMode('insights', { history: true });
            else switchTab({ cash: 'transactions', planning: 'budget', team: 'salary' }[group], { history: true });
        });
    });
    document.querySelector('.fa-context-mode')?.addEventListener('click', () => setFinanceMode('insights', { history: true }));
    window.addEventListener('popstate', () => {
        const mode = getInitialFinanceMode();
        if (mode === 'operations') switchTab(getInitialFinanceTab(), { history: false });
        else setFinanceMode(mode, { history: false });
    });

    document.getElementById('faActionRail')?.addEventListener('click', (event) => {
        const card = event.target.closest('[data-fa-action]');
        if (!card) return;
        const action = card.dataset.faAction;
        if (action === 'insights') setFinanceMode('insights', { history: true });
        else switchTab(action, { history: true });
    });

    // Add transaction button (income by default)
    document.getElementById('addTransactionBtn')?.addEventListener('click', event => openTransModal(null, event.currentTarget));
    document.querySelectorAll('[data-finance-categories]').forEach(button => {
        button.addEventListener('click', () => openCategoryModal(button.dataset.financeCategories || '', button));
    });
    document.getElementById('financeCategoryForm')?.addEventListener('submit', saveFinanceCategory);
    document.getElementById('cancelFinanceCategoryBtn')?.addEventListener('click', () => closeCategoryModal());
    document.getElementById('archiveFinanceCategoryBtn')?.addEventListener('click', archiveFinanceCategory);
    document.getElementById('useFinanceCategoryBtn')?.addEventListener('click', useFinanceCategory);
    document.getElementById('financeCategoryRecord')?.addEventListener('change', async event => {
        const nextId = event.target.value;
        if (categoryEditorState() !== categoryEditor.initial && !await confirmModal('Перейти до іншої категорії без збереження змін?', { type: 'warning' })) {
            event.target.value = categoryEditor.id || ''; return;
        }
        populateCategoryEditor(nextId);
    });

    // v33.3: Quick-add expense button
    document.getElementById('addExpenseBtn')?.addEventListener('click', event => {
        openTransModal(null, event.currentTarget, 'expense');
    });

    // Export CSV & XLSX
    document.getElementById('exportCsvBtn')?.addEventListener('click', exportCSV);
    document.getElementById('exportXlsxBtn')?.addEventListener('click', exportXLSX);

    // Save transaction
    document.getElementById('saveTransBtn')?.addEventListener('click', saveTransaction);
    document.getElementById('cancelTransBtn')?.addEventListener('click', () => closeTransModal(false));

    // Type change → update category options
    document.getElementById('editType')?.addEventListener('change', (e) => {
        updateCategoryOptions(e.target.value);
    });

    // Modal close buttons
    document.querySelectorAll('.modal-close').forEach(btn => {
        btn.addEventListener('click', () => {
            const modal = btn.closest('.modal');
            if (modal?.id === 'transEditModal') closeTransModal(false);
            else if (modal?.id === 'addAccountModal') closeAddAccountModal(false);
            else if (modal?.id === 'debtPaymentModal') closeDebtPayment();
            else if (modal?.id === 'currencyRatesModal' && typeof closeModal === 'function') closeModal(modal);
            else modal?.classList.add('hidden');
        });
    });

    // Modal backdrop click
    document.querySelectorAll('.modal').forEach(modal => {
        modal.addEventListener('click', (e) => {
            if (e.target !== modal) return;
            if (modal.id === 'transEditModal') closeTransModal(false);
            else if (modal.id === 'addAccountModal') closeAddAccountModal(false);
            else if (modal.id === 'financeCategoryModal') closeCategoryModal();
            else if (modal.id === 'debtPaymentModal') closeDebtPayment();
            else if (modal.id === 'currencyRatesModal' && typeof closeModal === 'function') closeModal(modal);
            else modal.classList.add('hidden');
        });
    });

    // Filter change handlers (debounced search)
    let searchTimer;
    document.getElementById('searchInput')?.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            FinState.page = 1;
            fetchTransactions();
        }, 300);
    });

    ['typeFilter', 'categoryFilter', 'paymentFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
            FinState.page = 1;
            fetchTransactions();
        });
    });

    // Date filter changes → refresh all data
    ['dateFromFilter', 'dateToFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
            FinState.page = 1;
            refreshData();
        });
    });

    // Year filter change
    document.getElementById('yearFilter')?.addEventListener('change', fetchMonthlyReport);

    // Salary month change
    document.getElementById('salaryMonth')?.addEventListener('change', () => {
        FinState.creatingSalaryScheme = false;
        fetchSalaryReport();
    });
    document.querySelectorAll('.salary-mode-btn').forEach(btn => {
        btn.addEventListener('click', () => setSalaryMode(btn.dataset.mode));
    });
    document.getElementById('salaryCreateSchemeBtn')?.addEventListener('click', () => {
        if (!financeCanUsePayrollAction('manage_payroll_rules')) {
            showNotification('Недостатньо прав для керування правилами payroll', 'error');
            return;
        }
        if (!FinState.selectedSalaryStaffId) {
            const first = getSalaryRows()[0];
            FinState.selectedSalaryStaffId = first?.staffId || first?.id || null;
        }
        FinState.creatingSalaryScheme = true;
        setSalaryMode('builder');
    });
    document.getElementById('salaryGenerateReportBtn')?.addEventListener('click', generateSalaryReport);
    document.getElementById('salaryStaffList')?.addEventListener('click', (event) => {
        const item = event.target.closest('[data-staff-id]');
        if (!item) return;
        FinState.selectedSalaryStaffId = item.dataset.staffId;
        FinState.creatingSalaryScheme = false;
        renderSalaryWorkspace();
    });
    document.getElementById('salaryMainPanel')?.addEventListener('input', (event) => {
        if (!event.target.classList.contains('salary-builder-input')) return;
        updateSalaryBuilderPreview();
    });
    document.getElementById('salaryMainPanel')?.addEventListener('change', (event) => {
        if (event.target.matches('[data-field="schemeType"]')) {
            const fields = document.getElementById('salaryBuilderFields');
            const row = getSelectedSalaryRow();
            if (fields && row) fields.innerHTML = renderSalaryBuilderFields(event.target.value, {}, row);
            updateSalaryBuilderPreview();
            return;
        }
        if (event.target.classList.contains('salary-builder-input')) updateSalaryBuilderPreview();
    });
    document.getElementById('salaryMainPanel')?.addEventListener('click', (event) => {
        const actionButton = event.target.closest('[data-payroll-action]');
        if (actionButton) {
            event.preventDefault();
            event.stopPropagation();
            handleFinancePayrollAction(actionButton);
            return;
        }
        const row = event.target.closest('tr[data-staff-id]');
        if (row) {
            FinState.selectedSalaryStaffId = row.dataset.staffId;
            renderSalaryWorkspace();
            return;
        }
        if (event.target.id === 'salarySaveSchemeBtn') saveSalaryScheme();
        if (event.target.id === 'salaryResetBuilderBtn') {
            FinState.creatingSalaryScheme = false;
            renderSalaryWorkspace();
        }
        if (event.target.id === 'salaryReportRefreshBtn') fetchSalaryReport();
        if (event.target.id === 'salaryReportExportBtn') exportPayrollCSV();
        if (event.target.id === 'salaryReportExportXlsxBtn') exportPayrollXLSX();
    });
    document.getElementById('salaryPreviewPanel')?.addEventListener('click', (event) => {
        const actionButton = event.target.closest('[data-payroll-action]');
        if (!actionButton) return;
        event.preventDefault();
        event.stopPropagation();
        handleFinancePayrollAction(actionButton);
    });

    // v30.6: Shift buttons
    document.getElementById('openShiftBtn')?.addEventListener('click', openShift);
    document.getElementById('closeShiftBtn')?.addEventListener('click', closeShift);
    document.getElementById('debtPaymentForm')?.addEventListener('submit', submitDebtPayment);

    document.getElementById('openCurrencyRatesBtn')?.addEventListener('click', () => openCurrencyRatesModal({ updateUrl: true }));
    document.getElementById('refreshCurrencyRatesBtn')?.addEventListener('click', () => loadCurrencyRatesModal({ force: true }));
    window.addEventListener('finance:open-currency-rates', () => openCurrencyRatesModal({ updateUrl: true }));
    if (new URLSearchParams(window.location.search).get('currency') === 'rates' || window.location.hash === '#currency-rates') {
        setTimeout(() => openCurrencyRatesModal({ updateUrl: false }), 0);
    }
}

document.addEventListener('DOMContentLoaded', () => { void initFinancePage(); });

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessContextHydrated',
    'crmBusinessProfileChanged', 'permissions:lifecycle', 'workingRoleChanged', 'rolePreviewChanged']) {
    window.addEventListener(eventName, invalidateSalaryBusinessContext);
}
window.addEventListener('legacyBusinessSurfaceUnavailable', event => {
    if (event.detail?.surface === 'finance_salary') invalidateSalaryBusinessContext();
});

// ==========================================
// v30.6: CASH REGISTER SHIFTS
// ==========================================

let manualMoneyWorkspace = null;
function refreshManualMoneyWorkspace() {
    const container = document.getElementById('financeMoneyWorkspace');
    if (!container || !window.FinanceMoneyWorkspace) return;
    if (manualMoneyWorkspace) { void manualMoneyWorkspace.refresh(); return; }
    manualMoneyWorkspace = window.FinanceMoneyWorkspace.mount({
        container, apiRequest,
        canManage: () => financeCanManageTransactions()
            && (typeof canWriteCrmBusinessScope !== 'function' || canWriteCrmBusinessScope()),
        getBusinessKey: () => JSON.stringify([AppState.currentUser?.id, financeBusinessKey()]),
        getCategories: () => FinState.categories,
        // Until manual accounting is switched on, the tab shows only the shift people really use.
        onAvailability: available => {
            container.hidden = !available;
            const legacy = document.querySelector('#tabShift .fm-legacy');
            if (legacy && !available) legacy.open = true;
            legacy?.classList.toggle('fm-legacy--main', !available);
        },
        onCreateAccount: () => openAddAccountModal(null, document.getElementById('fmCreateAccount')),
        onCreateCategory: ({ targetId, type }) => openCategoryModal(targetId, document.activeElement, { type })
    });
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'permissions:lifecycle', 'workingRoleChanged', 'rolePreviewChanged']) {
    window.addEventListener(eventName, () => { if (manualMoneyWorkspace) void manualMoneyWorkspace.refresh(); });
}

function setShiftControls(state) {
    const show = (id, visible) => {
        const element = document.getElementById(id);
        if (element) element.style.display = visible ? '' : 'none';
    };
    show('openingCashInput', state === 'closed');
    show('openShiftBtn', state === 'closed');
    show('closeShiftBtn', state === 'open');
    show('closeShiftSection', state === 'open');
}

let shiftRequestGeneration = 0;
async function loadShiftData() {
    refreshManualMoneyWorkspace();
    const generation = ++shiftRequestGeneration;
    const business = financeBusinessKey();
    const current = () => generation === shiftRequestGeneration && business === financeBusinessKey();
    const container = document.getElementById('shiftStatus');
    if (!container) return;
    let shiftKnown = false;
    try {
        const data = await apiRequest('GET', '/api/finance/shift/current');
        if (!current()) return;

        if (data.isOpen && data.shift) {
            const s = data.shift;
            container.innerHTML = `
                <div class="fin-stat-card" style="border-left:4px solid #10B981">
                    <div style="font-weight:800;color:#10B981;margin-bottom:8px">Зміна відкрита</div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px">
                        <div>Каса на початок: <b>${formatMoney(s.openingCash)}</b></div>
                        <div>Отримано готівкою: <b style="color:#10B981">+${formatMoney(s.cashIncome)}</b></div>
                        <div>Витрачено готівкою: <b style="color:#EF4444">-${formatMoney(s.cashExpense)}</b></div>
                        <div>Має бути в касі: <b style="color:#6366F1">${formatMoney(s.expectedCash)}</b></div>
                    </div>
                </div>
            `;
            setShiftControls('open');
        } else {
            container.innerHTML = `
                <div class="fin-stat-card" style="border-left:4px solid #9CA3AF">
                    <div style="font-weight:800;color:#9CA3AF">Зміна закрита</div>
                    <div style="font-size:13px;margin-top:4px">Відкрийте нову зміну для обліку готівки</div>
                </div>
            `;
            setShiftControls('closed');
        }
        shiftKnown = true;

        // Load history
        const history = await apiRequest('GET', '/api/finance/shift/history?limit=10');
        if (!current()) return;
        const tbody = document.getElementById('shiftHistoryBody');
        if (tbody && history.shifts) {
            tbody.innerHTML = history.shifts.map(s => {
                const diff = s.cash_difference;
                const diffColor = diff === 0 ? '#10B981' : (diff > 0 ? '#3B82F6' : '#EF4444');
                return `<tr>
                    <td data-label="Відкриття">${s.opened_at ? new Date(s.opened_at).toLocaleString('uk-UA') : '—'}</td>
                    <td data-label="Закриття">${s.closed_at ? new Date(s.closed_at).toLocaleString('uk-UA') : '—'}</td>
                    <td data-label="Початок">${formatMoney(s.opening_cash)}</td>
                    <td data-label="Кінець">${s.closing_cash !== null ? formatMoney(s.closing_cash) : '—'}</td>
                    <td data-label="Очікувано">${s.expected_cash !== null ? formatMoney(s.expected_cash) : '—'}</td>
                    <td data-label="Різниця" style="color:${diffColor};font-weight:700">${diff !== null ? (diff > 0 ? '+' : '') + formatMoney(diff) : '—'}</td>
                    <td data-label="Статус"><span class="fin-type-badge ${s.status === 'open' ? 'income' : 'expense'}">${s.status === 'open' ? 'Відкрита' : 'Закрита'}</span></td>
                </tr>`;
            }).join('');
        }
    } catch (err) {
        console.error('Failed to load shift data', err);
        if (!current()) return;
        if (!shiftKnown) {
            setShiftControls('unknown');
            showFinancePanelError(container, loadShiftData, 'Не вдалося дізнатись, чи відкрита зміна.');
        }
        const tbody = document.getElementById('shiftHistoryBody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="7" role="alert">Не вдалося дізнатись історію змін.</td></tr>';
    }
}

// Whole hryvnias only: an empty or unclear field must not silently become 0.
function shiftCashInput(id) {
    const text = document.getElementById(id)?.value?.trim() || '';
    if (/^\d{1,10}$/.test(text) && Number(text) <= 2147483647) return Number(text);
    showNotification('Вкажіть готівку в касі цілим числом. Якщо каса порожня, напишіть 0', 'error');
    return null;
}

async function submitShift({ inputId, buttonId, question, okText, path, field, onDone }) {
    const cash = shiftCashInput(inputId);
    if (cash === null) return;
    const business = financeActorBusinessKey();
    if (!await confirmModal(question(cash), { type: 'warning', okText })) return;
    if (business !== financeActorBusinessKey()) {
        showNotification('Бізнес або користувач змінився. Перевірте касу й повторіть.', 'error');
        return;
    }
    const button = document.getElementById(buttonId);
    if (button?.disabled) return;
    if (button) button.disabled = true;
    try {
        const result = await apiRequest('POST', path, { [field]: cash });
        if (!result) return;
        onDone(result);
        const input = document.getElementById(inputId);
        if (input) input.value = '';
    } catch (err) {
        showNotification(financeErrorText(err, 'Не вдалося підтвердити дію зі зміною. Перевірте стан зміни, перш ніж повторювати.'), 'error');
    } finally {
        if (button) button.disabled = false;
    }
    await loadShiftData();
}

function openShift() {
    return submitShift({
        inputId: 'openingCashInput', buttonId: 'openShiftBtn', okText: 'Відкрити зміну',
        path: '/api/finance/shift/open', field: 'openingCash',
        question: cash => `Відкрити зміну? Готівка в касі на початок: ${formatMoney(cash)}.`,
        onDone: () => showNotification('Зміну відкрито')
    });
}

function closeShift() {
    return submitShift({
        inputId: 'closingCashInput', buttonId: 'closeShiftBtn', okText: 'Закрити зміну',
        path: '/api/finance/shift/close', field: 'closingCash',
        question: cash => `Закрити зміну? Фактична готівка в касі: ${formatMoney(cash)}. Закриту зміну не можна відкрити знову.`,
        onDone: ({ summary }) => showNotification(`Зміну закрито. Різниця: ${summary.difference >= 0 ? '+' : '-'}${formatMoney(Math.abs(summary.difference))}`)
    });
}

// ==========================================
// v30.6: REVENUE FORECAST
// ==========================================

let forecastRequestGeneration = 0;
async function loadForecast() {
    const generation = ++forecastRequestGeneration;
    const business = financeActorBusinessKey();
    const container = document.getElementById('forecastContent');
    if (!container) return;
    container.innerHTML = '<p role="status">Завантаження прогнозу…</p>';
    const current = () => generation === forecastRequestGeneration && business === financeActorBusinessKey();
    try {
        const days = document.getElementById('forecastDays')?.value || 30;
        const data = await apiRequest('GET', `/api/finance/forecast?days=${days}`);
        if (!current()) return;
        if (!data?.totals || !['expectedOutstanding', 'expectedRevenue', 'bookingCount'].every(key =>
            data.totals[key] != null && Number.isFinite(Number(data.totals[key])))
            || !Array.isArray(data.weekly) || !Array.isArray(data.historicalAverage)) throw new Error('Invalid forecast response');

        let html = `<div class="fin-stats" style="margin-bottom:16px">
            <div class="fin-stat-card fin-stat-income">
                <div class="fin-stat-value">${formatMoney(data.totals.expectedOutstanding)}</div>
                <div class="fin-stat-label">Залишок до сплати (${Number(days)} дн.)</div>
            </div>
            <div class="fin-stat-card fin-stat-bookings">
                <div class="fin-stat-value">${Number(data.totals.bookingCount)}</div>
                <div class="fin-stat-label">Підтверджених бронювань</div>
            </div>
            <div class="fin-stat-card fin-stat-profit">
                <div class="fin-stat-value">${formatMoney(data.totals.expectedRevenue)}</div>
                <div class="fin-stat-label">Вартість підтверджених бронювань</div>
            </div>
        </div><p class="fin-category-note">${escapeHtml(formatDate(data.period?.from))} — ${escapeHtml(formatDate(data.period?.to))}.
            Залишок розрахований із ціни та позначеної оплати в бронюваннях; повністю оплачені бронювання мають нульовий залишок.
            Дата заходу не є гарантованою датою оплати. Це оцінка за записами бронювань, а не звірка всіх платіжних систем.</p>`;

        // Weekly breakdown
        if (data.weekly && data.weekly.length > 0) {
            html += `<div class="fin-table-wrap"><table class="fin-monthly-table">
                <thead><tr><th style="text-align:left">Тиждень від</th><th>Бронювань</th><th>Залишок до сплати</th></tr></thead>
                <tbody>${data.weekly.map(w => `<tr>
                    <td style="text-align:left">${escapeHtml(formatDate(w.week_start))}</td>
                    <td>${Number(w.booking_count)}</td>
                    <td class="fin-amount-income">${w.expected_outstanding == null ? 'Недоступно' : formatMoney(w.expected_outstanding)}</td>
                </tr>`).join('')}</tbody>
            </table></div>`;
        }

        // Historical pattern
        if (data.historicalAverage && data.historicalAverage.length > 0) {
            const DOW = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
            html += `<div style="margin-top:16px"><h4 style="font-weight:800;margin-bottom:8px">Середня вартість бронювань за днями тижня (останні 90 днів)</h4>
                <p class="fin-category-note">Враховано всі календарні дні, зокрема дні без бронювань. Відсутність запису не підтверджує, що заклад працював без продажів. Це вартість бронювань, а не фактично отримані гроші.</p>
                <div class="fin-table-wrap"><table class="fin-monthly-table">
                <thead><tr><th style="text-align:left">День</th><th>Середня вартість</th><th>Середня к-сть</th></tr></thead>
                <tbody>${data.historicalAverage.map(h => `<tr>
                    <td style="text-align:left">${DOW[Number(h.dow)] || '—'}</td>
                    <td class="fin-amount-income">${formatMoney(h.avg_revenue)}</td>
                    <td>${Number(h.avg_count).toLocaleString('uk-UA', { maximumFractionDigits: 2 })}</td>
                </tr>`).join('')}</tbody>
            </table></div></div>`;
        }

        container.innerHTML = html;
    } catch (err) {
        console.error('Failed to load forecast', err);
        if (current()) showFinancePanelError(container, loadForecast);
    }
}

// ==========================================
// v30.6: ENHANCED P&L REPORT
// ==========================================

let pnlRequestGeneration = 0;
async function loadPnlReport() {
    const generation = ++pnlRequestGeneration;
    const business = financeActorBusinessKey();
    const container = document.getElementById('pnlContent');
    if (!container) return;
    container.innerHTML = '<p role="status">Завантаження P&L…</p>';
    const current = () => generation === pnlRequestGeneration && business === financeActorBusinessKey();
    try {
        const year = document.getElementById('pnlYear')?.value || new Date().getFullYear();
        const month = document.getElementById('pnlMonth')?.value || '';
        let url = `/api/finance/report/pnl?year=${year}`;
        if (month) url += `&month=${month}`;

        const data = await apiRequest('GET', url);
        if (!current()) return;
        if (!data?.summary || !['totalIncome', 'totalExpenses', 'grossProfit', 'margin', 'previousIncome', 'previousExpenses', 'previousProfit'].every(key =>
            data.summary[key] != null && Number.isFinite(Number(data.summary[key])))
            || data.bookingRevenue == null || !Number.isFinite(Number(data.bookingRevenue))
            || !Array.isArray(data.revenue) || !Array.isArray(data.expenses)) throw new Error('Invalid P&L response');

        const s = data.summary;
        const incChange = Number(s.incomeChange) || 0;
        const expChange = Number(s.expenseChange) || 0;

        let html = `<div class="fin-stats">
            <div class="fin-stat-card fin-stat-income">
                <div class="fin-stat-value">${formatMoney(s.totalIncome)}</div>
                <div class="fin-stat-label">Доходи за обліком ${incChange !== 0 ? `<span style="color:${incChange >= 0 ? '#10B981' : '#EF4444'}">(${incChange >= 0 ? '+' : ''}${incChange}%)</span>` : ''}</div>
            </div>
            <div class="fin-stat-card fin-stat-expense">
                <div class="fin-stat-value">${formatMoney(s.totalExpenses)}</div>
                <div class="fin-stat-label">Витрати ${expChange !== 0 ? `<span style="color:${expChange <= 0 ? '#10B981' : '#EF4444'}">(${expChange >= 0 ? '+' : ''}${expChange}%)</span>` : ''}</div>
            </div>
            <div class="fin-stat-card fin-stat-profit">
                <div class="fin-stat-value">${formatMoney(s.grossProfit)}</div>
                <div class="fin-stat-label">Результат за обліком (маржа ${Number(s.margin)}%)</div>
            </div>
            <div class="fin-stat-card fin-stat-bookings">
                <div class="fin-stat-value">${formatMoney(data.bookingRevenue)}</div>
                <div class="fin-stat-label">Вартість підтверджених бронювань</div>
            </div>
        </div><div class="fin-category-note">
            <p><strong>${formatMoney(s.totalIncome)} − ${formatMoney(s.totalExpenses)} = ${formatMoney(s.grossProfit)}</strong> — доходи мінус витрати фінансового журналу.</p>
            <p>Період обліку: ${escapeHtml(formatDate(data.period?.from))} — ${escapeHtml(formatDate(data.period?.to))}; основа — дата визнання операції, а за її відсутності дата платежу.
            Результат включає лише внесені доходи й витрати та не підтверджує повноту всіх витрат бізнесу.</p>
            <p>Вартість бронювань — довідкова повна ціна підтверджених основних бронювань за датою заходу.
            Різниця з доходами журналу не є боргом або автоматичним доказом помилки; потрібна звірка окремих записів.</p>
        </div>`;

        // Revenue breakdown
        html += `<div class="fin-categories"><div class="fin-cat-section">
            <h4 style="color:#10B981">Доходи по статтях</h4>`;
        if (data.revenue.length > 0) {
            const maxInc = Math.max(...data.revenue.map(r => r.total), 1);
            html += data.revenue.map(r => `<div class="fin-cat-row">
                <span class="fin-cat-icon">${escapeHtml(r.icon) || '📋'}</span>
                <span class="fin-cat-name">${escapeHtml(r.name)}</span>
                <div class="fin-cat-bar"><div class="fin-cat-bar-fill" style="width:${Math.round(r.total / maxInc * 100)}%;background:#10B981"></div></div>
                <span class="fin-cat-amount" style="color:#10B981">${formatMoney(r.total)}</span>
            </div>`).join('');
        } else {
            html += '<div style="color:var(--gray-400);font-size:13px;padding:8px">Немає даних</div>';
        }
        html += '</div><div class="fin-cat-section"><h4 style="color:#EF4444">Витрати по статтях</h4>';
        if (data.expenses.length > 0) {
            const maxExp = Math.max(...data.expenses.map(r => r.total), 1);
            html += data.expenses.map(r => `<div class="fin-cat-row">
                <span class="fin-cat-icon">${escapeHtml(r.icon) || '📋'}</span>
                <span class="fin-cat-name">${escapeHtml(r.name)}</span>
                <div class="fin-cat-bar"><div class="fin-cat-bar-fill" style="width:${Math.round(r.total / maxExp * 100)}%;background:#EF4444"></div></div>
                <span class="fin-cat-amount" style="color:#EF4444">${formatMoney(r.total)}</span>
            </div>`).join('');
        } else {
            html += '<div style="color:var(--gray-400);font-size:13px;padding:8px">Немає даних</div>';
        }
        html += '</div></div>';

        // Previous period comparison
        html += `<div class="fin-chart"><h4>Порівняння з попереднім періодом</h4>
            <p class="fin-category-note">${escapeHtml(formatDate(data.previousPeriod?.from))} — ${escapeHtml(formatDate(data.previousPeriod?.to))}.
                Порівнюються повні календарні місяці або роки. Поточний незавершений період містить лише вже внесені операції.</p>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;text-align:center">
                <div><div style="font-size:12px;color:var(--gray-500)">Попередній дохід</div><div style="font-weight:800">${formatMoney(s.previousIncome)}</div></div>
                <div><div style="font-size:12px;color:var(--gray-500)">Попередні витрати</div><div style="font-weight:800">${formatMoney(s.previousExpenses)}</div></div>
                <div><div style="font-size:12px;color:var(--gray-500)">Попередній прибуток</div><div style="font-weight:800;color:${s.previousProfit >= 0 ? '#10B981' : '#EF4444'}">${formatMoney(s.previousProfit)}</div></div>
            </div>
        </div>`;

        container.innerHTML = html;
    } catch (err) {
        console.error('Failed to load P&L', err);
        if (current()) showFinancePanelError(container, loadPnlReport);
    }
}

// ==========================================
// v30.6: DEBTS
// ==========================================

let debtsRequestGeneration = 0;
let debtRows = [];

function renderDebts(container, data) {
    const canPay = financeCanManageTransactions();
    let html = `<div class="fin-stats" style="margin-bottom:16px">
        <div class="fin-stat-card fin-stat-expense">
            <div class="fin-stat-value">${formatMoney(data.totalDebt)}</div>
            <div class="fin-stat-label">Загальний борг</div>
        </div>
        <div class="fin-stat-card" style="border-left:3px solid #F59E0B">
            <div class="fin-stat-value" style="color:#F59E0B">${Number(data.count)}</div>
            <div class="fin-stat-label">Неоплачених бронювань</div>
        </div>
    </div><p class="fin-category-note">Підтверджені бронювання з датою заходу до сьогодні включно. Майбутні платежі сюди не входять.</p>`;

    if (data.hasMore) html += `<p role="status">Показано ${debtRows.length} із ${Number(data.count)} бронювань. Загальний борг враховує всі ${Number(data.count)}.</p>`;

    if (debtRows.length > 0) {
        html += `<div class="fin-table-wrap"><table class="fin-table fin-table--cards">
            <thead><tr><th>Дата</th><th>Бронювання</th><th>Клієнт</th><th>Ціна</th><th>Сплачено</th><th>Борг</th>${canPay ? '<th>Дія</th>' : ''}</tr></thead>
            <tbody>${debtRows.map(d => `<tr>
                <td data-label="Дата">${formatDate(d.date)}</td>
                <td data-label="Бронювання">${escapeHtml(d.label || d.programName || d.bookingId)}</td>
                <td data-label="Клієнт"><span>${escapeHtml(d.customerName || '—')}<br><small>${escapeHtml(d.customerPhone || '')}</small></span></td>
                <td data-label="Ціна">${formatMoney(d.price)}</td>
                <td data-label="Сплачено">${formatMoney(d.paidAmount || 0)}</td>
                <td data-label="Борг" class="fin-amount-expense">${formatMoney(d.debtAmount)}</td>
                ${canPay ? `<td class="fin-cell-action"><button type="button" data-booking-id="${escapeHtml(d.bookingId)}" class="btn-page-primary fin-debt-paid">Додати оплату</button></td>` : ''}
            </tr>`).join('')}</tbody>
        </table></div>`;
        if (data.hasMore) html += '<button type="button" id="debtsMoreBtn" class="btn-page-secondary fin-more">Показати ще</button>';
    } else {
        html += '<div style="text-align:center;color:var(--gray-400);padding:40px">Немає боргів</div>';
    }

    container.innerHTML = html;
    container.querySelectorAll('.fin-debt-paid').forEach(button => {
        button.addEventListener('click', () => openDebtPayment(button.dataset.bookingId, button));
    });
    container.querySelector('#debtsMoreBtn')?.addEventListener('click', loadMoreDebts);
}

async function loadDebts() {
    const generation = ++debtsRequestGeneration;
    const business = financeBusinessKey();
    const container = document.getElementById('debtsContent');
    if (!container) return;
    container.innerHTML = '<p role="status">Завантаження боргів…</p>';
    try {
        const data = await apiRequest('GET', '/api/finance/debts');
        if (generation !== debtsRequestGeneration || business !== financeBusinessKey()) return;
        if (!data || !Array.isArray(data.debts)) throw new Error('Invalid debt response');
        debtRows = data.debts;
        renderDebts(container, data);
    } catch (err) {
        console.error('Failed to load debts', err);
        if (generation === debtsRequestGeneration && business === financeBusinessKey()) showFinancePanelError(container, loadDebts);
    }
}

async function loadMoreDebts() {
    const generation = ++debtsRequestGeneration;
    const business = financeBusinessKey();
    const container = document.getElementById('debtsContent');
    const button = document.getElementById('debtsMoreBtn');
    if (button) button.disabled = true;
    try {
        const data = await apiRequest('GET', `/api/finance/debts?offset=${debtRows.length}`);
        if (generation !== debtsRequestGeneration || business !== financeBusinessKey()) return;
        if (!data || !Array.isArray(data.debts)) throw new Error('Invalid debt response');
        // The list may move between pages when somebody pays, so no booking is shown twice.
        const shown = new Set(debtRows.map(d => d.bookingId));
        debtRows = debtRows.concat(data.debts.filter(d => !shown.has(d.bookingId)));
        renderDebts(container, data);
    } catch (err) {
        console.error('Failed to load more debts', err);
        if (generation !== debtsRequestGeneration || business !== financeBusinessKey()) return;
        if (button) button.disabled = false;
        showNotification('Не вдалося завантажити решту боргів. Спробуйте ще раз.', 'error');
    }
}

let debtPayment = null;

// Names every sum of the booking. One amount with kopecks puts two digits on all of them, so the column adds up by eye.
function renderDebtPaymentSums(debt) {
    const rows = [
        ...(debt.discountAmount > 0 ? [['Було', debt.originalPrice], ['Знижка', -debt.discountAmount]] : []),
        ['До сплати', debt.price], ['Внесено', debt.paidAmount || 0], ['Залишок', debt.debtAmount]
    ];
    const digits = debt.amountScale === 2 || rows.some(([, value]) => !Number.isInteger(value)) ? 2 : 0;
    document.getElementById('debtPaymentSums').replaceChildren(...rows.map(([name, value]) => {
        const row = document.createElement('div');
        const term = document.createElement('dt');
        const sum = document.createElement('dd');
        term.textContent = name;
        sum.textContent = `${value < 0 ? '−' : ''}${Math.abs(value).toLocaleString('uk-UA', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ₴`;
        row.append(term, sum);
        return row;
    }));
}

function openDebtPayment(bookingId, trigger = null) {
    const debt = debtRows.find(d => String(d.bookingId) === String(bookingId));
    if (!debt || debtPayment?.busy) return;
    if (!financeCanManageTransactions()) {
        showNotification('Недостатньо прав для керування фінансовими транзакціями', 'error');
        return;
    }
    const exact = debt.amountScale === 2;
    const field = document.getElementById('debtPaymentAmount');
    field.inputMode = exact ? 'decimal' : 'numeric';
    debtPayment = { bookingId: debt.bookingId, requestId: exact ? crypto.randomUUID() : undefined, debtAmount: Number(debt.debtAmount), scope: financeActorBusinessKey(), busy: false };
    const today = financeToday();
    document.getElementById('debtPaymentBooking').textContent =
        `${debt.label || debt.programName || debt.bookingId} · ${formatDate(debt.date)}`;
    renderDebtPaymentSums(debt);
    field.value = exact ? debt.debtAmount.toFixed(2).replace('.', ',') : debt.debtAmount;
    document.getElementById('debtPaymentMethod').value = '';
    document.getElementById('debtPaymentDate').value = today;
    document.getElementById('debtPaymentDate').max = today;
    document.getElementById('debtPaymentError').textContent = '';
    openModal(document.getElementById('debtPaymentModal'), trigger, {
        initialFocus: '#debtPaymentAmount', onRequestClose: closeDebtPayment
    });
}

function closeDebtPayment() {
    if (debtPayment?.busy) return false;
    debtPayment = null;
    closeModal(document.getElementById('debtPaymentModal'), { force: true });
    return true;
}

async function submitDebtPayment(event) {
    event.preventDefault();
    const payment = debtPayment;
    if (!payment || payment.busy) return;
    const showError = text => { document.getElementById('debtPaymentError').textContent = text; };
    const amountText = document.getElementById('debtPaymentAmount').value.trim();
    const validAmount = payment.requestId ? /^\d{1,10}(?:[.,]\d{1,2})?$/ : /^\d{1,10}$/;
    const amount = validAmount.test(amountText) ? Number(amountText.replace(',', '.')) : 0;
    const paymentMethod = document.getElementById('debtPaymentMethod').value;
    const date = document.getElementById('debtPaymentDate').value;
    if (amount <= 0) return showError(payment.requestId
        ? 'Введіть додатну суму з точністю до копійок.' : 'Вкажіть суму цілим числом гривень.');
    if (amount > payment.debtAmount) return showError(`Сума більша за борг (${formatMoney(payment.debtAmount)}).`);
    if (!paymentMethod) return showError('Виберіть, як отримали гроші.');
    if (!date || date > financeToday()) return showError('Вкажіть день, коли отримали гроші. Він не може бути в майбутньому.');
    if (payment.scope !== financeActorBusinessKey()) return showError('Бізнес або користувач змінився. Закрийте вікно й оновіть список.');

    const submit = document.getElementById('debtPaymentSubmit');
    showError('');
    payment.busy = true;
    submit.disabled = true;
    let finished = false;
    try {
        const saved = await apiRequest('POST', `/api/finance/debts/${encodeURIComponent(payment.bookingId)}/mark-paid`,
            { amount, paymentMethod, date, expectedDebt: payment.debtAmount, requestId: payment.requestId });
        if (!saved) return;
        showNotification(`Оплату ${formatMoney(amount)} записано`);
        finished = true;
    } catch (err) {
        const text = financeErrorText(err, 'Не вдалося підтвердити оплату. Оновіть список боргів, перш ніж повторювати.');
        // A changed debt makes this form wrong, so the person starts again from a fresh list.
        if (err?.status === 409) { showNotification(text, 'error'); finished = true; }
        else showError(text);
    } finally {
        payment.busy = false;
        submit.disabled = false;
    }
    if (finished) {
        closeDebtPayment();
        await loadDebts();
    }
}

// ==========================================
// v30.6: ADVANCED DASHBOARD
// ==========================================

let advancedRequestGeneration = 0;
async function loadAdvancedDashboard() {
    const container = document.getElementById('advancedContent');
    if (!container) return;
    const generation = ++advancedRequestGeneration;
    const business = financeActorBusinessKey();
    const current = () => generation === advancedRequestGeneration && business === financeActorBusinessKey();
    container.innerHTML = '<p role="status">Завантаження фінансової панелі…</p>';
    try {
        const data = await apiRequest('GET', '/api/finance/advanced-dashboard');
        if (!current()) return;

        const m = data.metrics;
        let html = `<div class="fin-stats">
            <div class="fin-stat-card fin-stat-income">
                <div class="fin-stat-value">${formatMoney(m.monthIncome)}</div>
                <div class="fin-stat-label">Проведено (цей місяць)</div>
            </div>
            <div class="fin-stat-card fin-stat-bookings">
                <div class="fin-stat-value">${formatMoney(m.monthReceived || 0)}</div>
                <div class="fin-stat-label">Отримано (цей місяць)</div>
            </div>
            <div class="fin-stat-card fin-stat-expense">
                <div class="fin-stat-value">${formatMoney(m.monthExpense)}</div>
                <div class="fin-stat-label">Витрати</div>
            </div>
            <div class="fin-stat-card fin-stat-profit">
                <div class="fin-stat-value">${formatMoney(m.monthProfit)}</div>
                <div class="fin-stat-label">Проведено мінус витрати (маржа ${m.margin}%)</div>
            </div>
            <div class="fin-stat-card fin-stat-bookings">
                <div class="fin-stat-value">${formatMoney(m.avgBookingPrice)}</div>
                <div class="fin-stat-label">Середній чек (${m.bookingsCount} брон.)</div>
            </div>
        </div>`;

        // Debt alert
        if (data.debt && data.debt.total_debt > 0) {
            html += `<div class="fin-stat-card fin-debt-alert">
                <span><strong>Борги:</strong> ${formatMoney(data.debt.total_debt)} (${data.debt.count} бронювань)</span>
                <button type="button" class="btn-page-secondary" onclick="switchTab('debts')">Переглянути</button>
            </div>`;
        }

        // Revenue trend chart
        if (data.revenueTrend && data.revenueTrend.length > 0) {
            const maxTrend = Math.max(...data.revenueTrend.map(r => Math.max(r.income, r.expense)), 1);
            html += `<div class="fin-chart"><h4>Проведено й витрати (6 місяців)</h4>
                <div class="fin-bar-chart">${data.revenueTrend.map(r => {
                    const incH = Math.max((r.income / maxTrend) * 140, 2);
                    const expH = Math.max((r.expense / maxTrend) * 140, 2);
                    return `<div class="fin-bar-group">
                        <div class="fin-bar-pair">
                            <div class="fin-bar income" style="height:${incH}px" title="Проведено: ${formatMoney(r.income)}"></div>
                            <div class="fin-bar expense" style="height:${expH}px" title="Витрати: ${formatMoney(r.expense)}"></div>
                        </div>
                        <div class="fin-bar-label">${formatMonthShort(r.month)}</div>
                    </div>`;
                }).join('')}</div></div>`;
        }

        // Cash flow
        if (data.cashFlow && data.cashFlow.length > 0) {
            const maxFlow = Math.max(...data.cashFlow.map(r => Math.max(r.inflow, r.outflow)), 1);
            html += `<div class="fin-chart"><h4>Отримано й витрачено (8 тижнів, з понеділка)</h4>
                <div class="fin-bar-chart">${data.cashFlow.map(r => {
                    const inH = Math.max((r.inflow / maxFlow) * 140, 2);
                    const outH = Math.max((r.outflow / maxFlow) * 140, 2);
                    const weekLabel = r.week ? new Date(r.week).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' }) : '';
                    return `<div class="fin-bar-group">
                        <div class="fin-bar-pair">
                            <div class="fin-bar received" style="height:${inH}px" title="Отримано: ${formatMoney(r.inflow)}"></div>
                            <div class="fin-bar expense" style="height:${outH}px" title="Відтік: ${formatMoney(r.outflow)}"></div>
                        </div>
                        <div class="fin-bar-label">${weekLabel}</div>
                    </div>`;
                }).join('')}</div></div>`;
        }

        // Top expenses + Payment distribution side by side
        html += '<div class="fin-categories">';

        // Top expenses
        html += '<div class="fin-cat-section"><h4 style="color:#EF4444">Топ-5 витрат (місяць)</h4>';
        if (data.topExpenses && data.topExpenses.length > 0) {
            html += data.topExpenses.map(e => `<div class="fin-cat-row">
                <span class="fin-cat-icon">${e.icon || '💰'}</span>
                <span class="fin-cat-name">${escapeHtml(e.description || e.category || '—')}</span>
                <span class="fin-cat-amount" style="color:#EF4444">${formatMoney(e.amount)}</span>
            </div>`).join('');
        } else {
            html += '<div style="color:var(--gray-400);font-size:13px;padding:8px">Немає даних</div>';
        }
        html += '</div>';

        // Payment distribution
        html += '<div class="fin-cat-section"><h4 style="color:#6366F1">Способи оплати</h4>';
        if (data.paymentDistribution && data.paymentDistribution.length > 0) {
            const maxPay = Math.max(...data.paymentDistribution.map(p => p.total), 1);
            html += data.paymentDistribution.map(p => `<div class="fin-cat-row">
                <span class="fin-cat-name">${escapeHtml(PAYMENT_LABELS[p.payment_method] || p.payment_method || 'Спосіб не вказано')}</span>
                <div class="fin-cat-bar"><div class="fin-cat-bar-fill" style="width:${Math.max(0, Math.round(p.total / maxPay * 100))}%;background:#6366F1"></div></div>
                <span class="fin-cat-amount" style="color:#6366F1">${formatMoney(p.total)} (${p.count})</span>
            </div>`).join('');
        } else {
            html += '<div style="color:var(--gray-400);font-size:13px;padding:8px">Немає даних</div>';
        }
        html += '</div></div>';

        container.innerHTML = html;
    } catch (err) {
        if (!current()) return;
        console.error('Failed to load advanced dashboard', err);
        container.innerHTML = '<div class="fin-chart fin-load-error" role="alert"><p>Не вдалося завантажити фінансову панель. Дані недоступні.</p><button type="button" class="fin-load-retry">Спробувати ще раз</button></div>';
        container.querySelector('button').addEventListener('click', loadAdvancedDashboard);
    }
}

// ==========================================
// v30.6: CURRENCY CONVERTER
// ==========================================

const FINANCE_CURRENCY_ORDER = ['USD', 'EUR', 'GBP', 'PLN', 'CZK'];

function formatCurrencyRate(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) return 'н/д';
    return amount.toLocaleString('uk-UA', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function formatCurrencyUpdatedAt(value) {
    if (!value) return 'оновлення не вказано';
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(String(value))) return String(value);
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return String(value);
    return parsed.toLocaleString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

let currencyRatesRequestGeneration = 0;
async function loadCurrencyRatesModal() {
    const generation = ++currencyRatesRequestGeneration;
    const business = financeActorBusinessKey();
    const current = () => generation === currencyRatesRequestGeneration && business === financeActorBusinessKey();
    const grid = document.getElementById('currencyRatesGrid');
    const meta = document.getElementById('currencyRatesMeta');
    if (grid) grid.innerHTML = '<div class="currency-rates-note" style="grid-column:1/-1">Завантажую курси...</div>';
    if (meta) meta.textContent = 'Оновлюю курси...';
    try {
        const data = await apiRequest('GET', '/api/dashboard/widgets/currency');
        if (!current()) return;
        if (!data || data.error) throw new Error('Курси НБУ тимчасово недоступні');
        const rates = data?.rates || {};
        const available = FINANCE_CURRENCY_ORDER.filter(code => rates[code] != null && Number.isFinite(Number(rates[code])) && Number(rates[code]) > 0);
        if (!available.length) throw new Error('Курси НБУ тимчасово недоступні');
        const cards = available.map(code => {
            const value = rates[code];
            return `<article class="currency-rate-card">
                <div class="currency-rate-code">${escapeHtml(code)}</div>
                <div class="currency-rate-value">₴${escapeHtml(formatCurrencyRate(value))}</div>
                <div class="currency-rate-caption">за 1 ${escapeHtml(code)}</div>
            </article>`;
        }).join('');
        if (grid) grid.innerHTML = cards || '<div class="currency-rates-error" style="grid-column:1/-1">Курси тимчасово недоступні.</div>';
        if (meta) meta.textContent = `НБУ · База: ${data?.base || 'UAH'} · Дата курсу: ${formatCurrencyUpdatedAt(data?.date)}`;
    } catch (err) {
        if (!current()) return;
        if (grid) grid.innerHTML = `<div class="currency-rates-error" style="grid-column:1/-1">${escapeHtml(err.message || 'Не вдалося завантажити курси валют')}</div>`;
        if (meta) meta.textContent = 'Курси тимчасово недоступні';
    }
}

// The costing forms keep an unfinished draft, so they reset only when the business or the person really changes.
let costingDataScope = '';
function loadCostingWorkspace() {
    costingDataScope = financeActorBusinessKey();
    window.CostingWorkspace?.load();
}

function invalidateCostingContext() {
    if (!costingDataScope || costingDataScope === financeActorBusinessKey()) return;
    costingDataScope = '';
    window.CostingWorkspace?.reset();
    if (FinState.currentTab === 'costing') loadCostingWorkspace();
}

function invalidateFinanceReportingContext() {
    // A permission lifecycle event can invalidate data without changing actor ID.
    forecastRequestGeneration++;
    pnlRequestGeneration++;
    currencyRatesRequestGeneration++;
    debtsRequestGeneration++;
    debtRows = [];
    advancedRequestGeneration++;
    invalidateCostingContext();
    for (const [id, reload] of [['forecastContent', loadForecast], ['pnlContent', loadPnlReport],
        ['debtsContent', loadDebts], ['advancedContent', loadAdvancedDashboard]]) {
        const container = document.getElementById(id);
        if (!container) continue;
        container.innerHTML = '<p role="status">Дані потрібно оновити після зміни бізнесу або доступу.</p>'
            + '<button type="button" class="fin-load-retry">Оновити дані</button>';
        container.querySelector('button').addEventListener('click', reload);
    }
    const grid = document.getElementById('currencyRatesGrid');
    if (grid) grid.innerHTML = '<div class="currency-rates-note" role="status" style="grid-column:1/-1">'
        + 'Бізнес або доступ змінився. Натисніть «Оновити», щоб завантажити курси.</div>';
    const meta = document.getElementById('currencyRatesMeta');
    if (meta) meta.textContent = 'Курси потребують оновлення';
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessContextHydrated',
    'crmBusinessProfileChanged', 'permissions:lifecycle', 'workingRoleChanged', 'rolePreviewChanged']) {
    window.addEventListener(eventName, invalidateFinanceReportingContext);
}

function openCurrencyRatesModal(options = {}) {
    const modal = document.getElementById('currencyRatesModal');
    if (!modal) return;
    const launcher = document.getElementById('openCurrencyRatesBtn');
    const trigger = launcher?.closest('details:not([open])')?.querySelector('summary') || launcher;
    if (typeof openModal === 'function') openModal(modal, trigger);
    else modal.classList.remove('hidden');
    if (options.updateUrl) {
        try {
            const url = new URL(window.location.href);
            url.searchParams.set('currency', 'rates');
            window.history.replaceState({}, '', url.toString());
        } catch {}
    }
    loadCurrencyRatesModal();
}

// ==========================================
// FINANCE ACCOUNTS (v33.5)
// ==========================================

function canEditFinanceAccounts() {
    return financeCanManageTransactions()
        && financeCanUsePayrollAction('finance.accounts.manage')
        && (typeof canWriteCrmBusinessScope !== 'function' || canWriteCrmBusinessScope());
}

function renderFinanceAccounts() {
    const container = document.getElementById('accountsList');
    if (!container) return;
    const canEdit = canEditFinanceAccounts();
    const addButton = document.getElementById('addFinanceAccountBtn');
    if (addButton) addButton.hidden = !canEdit;
    if (accountDataScope !== financeActorBusinessKey()) {
        container.replaceChildren();
        return;
    }
    if (!financeAccounts.length) {
        container.innerHTML = '<p class="fin-category-note" role="status">Рахунків ще немає</p>';
        return;
    }
    container.innerHTML = financeAccounts.map(account => {
        const id = Number(account.id);
        const typeLabel = { cash: 'Готівка', card: 'Карта', bank: 'Банк', personal: 'Особистий' }[account.type] || account.type;
        const disabled = pendingAccountChanges.has(`${accountDataScope}:${id}`) ? ' disabled' : '';
        return `<article class="fin-stat-card fin-account-card">
            <span class="fin-account-icon" aria-hidden="true">${escapeHtml(account.emoji || '💳')}</span>
            <div class="fin-account-details">
                <strong>${escapeHtml(account.name)}</strong>
                <p class="fin-category-note">${escapeHtml(typeLabel)}${account.description ? ' · ' + escapeHtml(account.description) : ''}</p>
            </div>
            ${canEdit && Number.isSafeInteger(id) ? `<div class="fin-account-actions">
                <button type="button" class="btn-page-ghost" onclick="openEditAccountModal(${id}, this)" aria-label="Редагувати рахунок ${escapeHtml(account.name)}"${disabled}>Редагувати</button>
                <button type="button" class="btn-page-ghost" onclick="toggleAccount(${id}, false)" aria-label="Архівувати рахунок ${escapeHtml(account.name)}"${disabled}>Архівувати</button>
            </div>` : ''}
        </article>`;
    }).join('');
}

function invalidateFinanceAccountContext() {
    // Permission lifecycle changes can invalidate reads without changing actor ID.
    financeAccounts = [];
    accountDataScope = '';
    accountRequestGeneration++;
    renderFinanceAccounts();
    if (FinState.currentTab === 'accounts') void loadAccounts();
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessContextHydrated',
    'crmBusinessProfileChanged', 'permissions:lifecycle', 'workingRoleChanged', 'rolePreviewChanged']) {
    window.addEventListener(eventName, invalidateFinanceAccountContext);
}

async function loadAccounts() {
    const container = document.getElementById('accountsList');
    if (!container) return;
    const generation = ++accountRequestGeneration;
    const scope = financeActorBusinessKey();
    accountDataScope = scope;
    financeAccounts = [];
    renderFinanceAccounts();
    container.innerHTML = '<p class="fin-category-note" role="status">Завантаження рахунків…</p>';
    try {
        const data = await apiRequest('GET', '/api/finance/accounts');
        if (generation !== accountRequestGeneration || scope !== financeActorBusinessKey()) return;
        if (!Array.isArray(data?.accounts)) throw new Error('Invalid account list');
        financeAccounts = data.accounts;
        renderFinanceAccounts();
    } catch (err) {
        if (generation !== accountRequestGeneration || scope !== financeActorBusinessKey()) return;
        container.innerHTML = '<p class="fin-category-error" role="alert">Не вдалося завантажити рахунки. <button type="button" class="btn-page-ghost" onclick="loadAccounts()">Спробувати ще раз</button></p>';
    }
}

function openAddAccountModal(id = null, trigger = document.activeElement) {
    if (accountEditor.busy || !canEditFinanceAccounts()) return;
    const scope = financeActorBusinessKey();
    const account = id === null ? null : financeAccounts.find(item => Number(item.id) === Number(id));
    if (id !== null && (!account || accountDataScope !== scope || pendingAccountChanges.has(`${scope}:${Number(id)}`))) return;
    accountEditor = { scope, busy: false, id: account?.id || null };
    const modal = document.getElementById('addAccountModal');
    document.getElementById('financeAccountTitle').textContent = account ? 'Редагувати рахунок' : 'Новий рахунок';
    document.getElementById('financeAccountNote').hidden = !account;
    document.getElementById('accName').value = account?.name || '';
    const emojiSelect = document.getElementById('accEmoji');
    const emoji = account?.emoji || '💳';
    if (![...emojiSelect.options].some(option => option.value === emoji)) emojiSelect.add(new Option(emoji, emoji));
    emojiSelect.value = emoji;
    const typeSelect = document.getElementById('accType');
    [...typeSelect.options].filter(option => !['cash', 'card', 'bank'].includes(option.value)).forEach(option => option.remove());
    const type = account?.type || 'cash';
    if (![...typeSelect.options].some(option => option.value === type)) typeSelect.add(new Option(type, type));
    typeSelect.value = type;
    typeSelect.disabled = Boolean(account);
    document.getElementById('accDescription').value = account?.description || '';
    _accountModalInitialState = getAccountModalState();
    if (typeof openModal === 'function') openModal(modal, trigger, {
        initialFocus: '#accName', onRequestClose: () => closeAddAccountModal(false)
    });
    else { modal?.classList.remove('hidden'); document.getElementById('accName').focus(); }
    if (window.UnsafeDismissGuard && modal) window.UnsafeDismissGuard.remember(modal);
}

function openEditAccountModal(id, trigger) {
    openAddAccountModal(id, trigger);
}

async function closeAddAccountModal(force = false) {
    if (accountEditor.busy) return false;
    const modal = document.getElementById('addAccountModal');
    if (!modal) return true;

    const closeNow = () => {
        if (typeof closeModal === 'function') closeModal(modal, { force: true });
        else modal.classList.add('hidden');
        _accountModalInitialState = getAccountModalState();
    };

    if (window.UnsafeDismissGuard) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, closeNow, {
            force,
            isDirty: isAccountModalDirty,
            message: 'Є незбережені зміни в рахунку. Закрити без збереження?',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
    }

    if (!force && isAccountModalDirty() && typeof confirmModal === 'function') {
        const confirmed = await confirmModal('Є незбережені зміни в рахунку. Закрити без збереження?', {
            type: 'warning',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
        if (!confirmed) return false;
    }

    closeNow();
    return true;
}

async function saveAccount() {
    if (accountEditor.busy || !canEditFinanceAccounts()) return;
    if (accountEditor.scope !== financeActorBusinessKey()) {
        showNotification('Бізнес або користувач змінився. Закрийте форму й відкрийте її заново.', 'error'); return;
    }
    const name = document.getElementById('accName')?.value?.trim();
    if (!name) { showNotification('Введи назву', 'error'); return; }
    const editor = accountEditor;
    const modal = document.getElementById('addAccountModal');
    const focusBeforeRequest = document.activeElement;
    const controls = [...modal.querySelectorAll('button, input, select')].map(control => [control, control.disabled]);
    editor.busy = true;
    controls.forEach(([control]) => { control.disabled = true; });
    let saved = false;
    try {
        const body = {
            name,
            emoji: document.getElementById('accEmoji')?.value || '💳',
            description: document.getElementById('accDescription')?.value?.trim() || null
        };
        if (!editor.id) body.type = document.getElementById('accType')?.value;
        const result = await apiRequest(editor.id ? 'PATCH' : 'POST', `/api/finance/accounts${editor.id ? `/${editor.id}` : ''}`, body);
        if (!result?.success || !result.account?.id || (editor.id && Number(result.account.id) !== Number(editor.id))) {
            throw new Error('Сервер не підтвердив збереження рахунку. Перевірте список рахунків перед повтором.');
        }
        if (editor !== accountEditor || editor.scope !== financeActorBusinessKey()) {
            showNotification('Результат стосується попереднього бізнесу або користувача. Чернетку збережено.', 'error'); return;
        }
        if (window.UnsafeDismissGuard && modal) window.UnsafeDismissGuard.markClean(modal);
        saved = true;
    } catch (err) {
        showNotification(err.message || 'Помилка', 'error');
    } finally {
        editor.busy = false;
        controls.forEach(([control, disabled]) => { control.disabled = disabled; });
        if (!modal.contains(document.activeElement) && modal.contains(focusBeforeRequest) && !focusBeforeRequest.disabled) focusBeforeRequest.focus();
    }
    if (saved) {
        await closeAddAccountModal(true);
        showNotification(editor.id ? 'Рахунок оновлено' : 'Рахунок додано!');
        loadAccounts();
        if (manualMoneyWorkspace) void manualMoneyWorkspace.refresh();
    }
}

async function toggleAccount(id, active) {
    const scope = financeActorBusinessKey();
    const account = financeAccounts.find(item => Number(item.id) === Number(id));
    const pendingKey = `${scope}:${Number(id)}`;
    if (!account || accountDataScope !== scope || !canEditFinanceAccounts() || pendingAccountChanges.has(pendingKey)) return;
    pendingAccountChanges.add(pendingKey);
    renderFinanceAccounts();
    try {
        if (!active && !await confirmModal(`Архівувати рахунок «${account.name}»? Історія операцій збережеться.`, { type: 'warning' })) return;
        if (scope !== financeActorBusinessKey() || accountDataScope !== scope || !canEditFinanceAccounts()) return;
        const result = await apiRequest('PATCH', `/api/finance/accounts/${Number(id)}`, { isActive: active });
        if (!result?.success || Number(result.account?.id) !== Number(id)) throw new Error('Сервер не підтвердив зміну рахунку. Оновіть список перед повтором.');
        if (scope !== financeActorBusinessKey()) return;
        showNotification(active ? 'Рахунок активовано' : 'Рахунок деактивовано');
        await loadAccounts();
        if (manualMoneyWorkspace) void manualMoneyWorkspace.refresh();
    } catch (err) {
        if (scope === financeActorBusinessKey()) showNotification(err.message || 'Помилка', 'error');
    } finally {
        pendingAccountChanges.delete(pendingKey);
        if (scope === financeActorBusinessKey() && financeAccounts.length) renderFinanceAccounts();
    }
}
