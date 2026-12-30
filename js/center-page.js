/**
 * center-page.js — Center (Boss) management page
 * v19.9.0: + Goals, Briefing, Workload, Catalog, CrossSell, Reconciliation, PerfMatrix, Heatmap, Clients, EventLog
 */

// Page name constant — easy to rename
let centerData = null;
let pricesData = [];
let tasksData = [];
let currentPeriod = 'today';
// Price editing right: center.prices.manage + view_revenue (routes/center.js requireCenterPrices).
let isAdminUser = false;
let canOpenCenterPage = false;
let chartsInstances = {};
let loyaltyTiers = [];
let discountCodes = [];
let proposals = [];
let catalogProducts = [];
let catalogFilter = 'all';
let pricePositionsData = [];
let operationsData = null;
let operationsLoading = false;
let admissionTicketCatalog = null;
let admissionTicketCatalogLoading = false;
let admissionTicketTariffSaving = false;
let canEditAdmissionTicketTariffs = false;
let canViewCenterRevenue = false;
let canManageCenterSettings = false;
const CENTER_FINANCIAL_ONLY_SECTIONS = new Set([
    'moneySection', 'chartsSection', 'conversionSection', 'goalsSection', 'pricesSection',
    'discountsSection', 'proposalsSection', 'reconciliationSection'
]);

function syncCenterRevenueUi() {
    document.querySelectorAll('.center-section').forEach(section => {
        if (CENTER_FINANCIAL_ONLY_SECTIONS.has(section.id)) section.hidden = !canViewCenterRevenue;
    });
    const loyaltyRecalculate = document.querySelector('[data-revenue-action="recalculate-loyalty"]');
    if (loyaltyRecalculate) loyaltyRecalculate.hidden = !canViewCenterRevenue;
}

function scrubCenterFinancialFragments() {
    if (canViewCenterRevenue) return;

    document.querySelectorAll('#kpiGrid .kpi-card').forEach(card => {
        const label = card.querySelector('.kpi-card-label')?.textContent.trim();
        if (card.querySelector('.kpi-card-value.revenue') || label === 'Сер. чек') card.remove();
    });
    document.querySelectorAll('#centerTruthStrip .center-truth-card').forEach(card => {
        if (card.querySelector('small')?.textContent.includes('підтверджених')) card.remove();
    });
    document.querySelectorAll([
        '.briefing-day-count',
        '.addon-row-revenue',
        '.client-card .revenue',
        '.client-booking-price'
    ].join(',')).forEach(element => element.remove());

    const briefingSummary = document.querySelector('#briefingContent .briefing-card:first-child > div:nth-child(2)');
    if (briefingSummary?.lastElementChild?.textContent.trim() === '\u2014') briefingSummary.lastElementChild.remove();
    const performanceTable = document.querySelector('#perfContent table');
    const financialColumns = [...(performanceTable?.querySelectorAll('thead th') || [])]
        .map((header, index) => ({ index, label: header.textContent.trim() }))
        .filter(column => ['Виручка', 'Сер. чек'].includes(column.label))
        .map(column => column.index)
        .sort((a, b) => b - a);
    performanceTable?.querySelectorAll('tr').forEach(row => {
        financialColumns.forEach(index => row.children[index]?.remove());
    });
    document.querySelectorAll('#clientBookingsContent .client-profile-stat').forEach(stat => {
        if (stat.querySelector('.client-profile-stat-label')?.textContent.trim() === 'Витрачено') stat.remove();
    });
}
const centerSectionState = new Map();

const BANQUET_TERMS_PRICE_RULES = Object.freeze([
    {
        code: 'banquet_own_cake_fee',
        label: 'Плата за свій торт',
        description: 'Сума, яка підставляється в умови банкету для власного торта.',
        unit: 'грн'
    },
    {
        code: 'banquet_cork_fee',
        label: 'Свої напої (Cork Fee)',
        description: 'Плата за власні напої у стандартних умовах банкету.',
        unit: 'грн'
    },
    {
        code: 'banquet_menu_correction_deadline_days',
        label: 'Меню можна коригувати за',
        description: 'Крайній строк коригування меню до дати банкету.',
        unit: 'доби'
    },
    {
        code: 'banquet_date_change_deadline_days',
        label: 'Дату можна змінити за',
        description: 'Крайній строк зміни дати до дати банкету.',
        unit: 'діб'
    }
]);

// ==========================================
// NOTIFICATIONS
// ==========================================


// ==========================================
// API CALLS — existing
// ==========================================

function centerScopedApiUrl(path) {
    const apiUrl = window.CrmBusinessContext?.apiUrl;
    return typeof apiUrl === 'function' ? apiUrl(path) : path;
}

function centerApiFailure(errorOrPayload = {}, fallbackMessage = 'API error') {
    if (typeof normalizeApiErrorResult === 'function') {
        return normalizeApiErrorResult(errorOrPayload, fallbackMessage);
    }
    if (errorOrPayload?.success) return errorOrPayload;
    const payload = errorOrPayload instanceof Error
        ? { error: errorOrPayload.message, offline: true }
        : (errorOrPayload || {});
    return {
        ...payload,
        success: false,
        error: payload.error || payload.message || fallbackMessage,
        offline: Boolean(payload.offline),
        status: payload.status || null,
        requestId: payload.requestId || payload.request_id || null
    };
}

async function centerMutationJson(response, fallbackMessage = 'API error') {
    if (typeof handleAuthError === 'function' && handleAuthError(response)) {
        return centerApiFailure({ status: response?.status || 401 }, fallbackMessage);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.success === false) {
        return centerApiFailure({ ...body, status: response.status }, fallbackMessage);
    }
    if (body && typeof body === 'object' && !Array.isArray(body) && body.success !== true) {
        return { success: true, ...body };
    }
    return body;
}

function centerBookingIsBanquet(booking = {}) {
    const category = String(booking.category || booking.bookingCategory || '').toLowerCase();
    return category === 'banquet'
        || Boolean(booking.banquetGuests || booking.banquet_guests)
        || Boolean(booking.banquetAdults || booking.banquet_adults)
        || Boolean(booking.banquetTables || booking.banquet_tables)
        || Boolean(booking.banquetMenu || booking.banquet_menu);
}

function centerBookingDateTimeText(booking = {}) {
    const dateText = booking.date ? new Date(booking.date).toLocaleDateString('uk-UA') : '';
    const timeText = booking.time || '';
    const arrivalText = centerBookingIsBanquet(booking) && timeText ? `Прихід гостей: ${timeText}` : timeText;
    return [dateText, arrivalText].filter(Boolean).join(' ');
}

async function apiCenterOverview() {
    try {
        const response = await fetch(`${API_BASE}/center/overview`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API center overview error:', err);
        return null;
    }
}

async function apiCenterPrices() {
    try {
        const response = await fetch(`${API_BASE}/center/prices`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API center prices error:', err);
        return null;
    }
}

async function apiCenterPricePositions() {
    try {
        const response = await fetch(`${API_BASE}/center/prices/positions`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API center price positions error:', err);
        return null;
    }
}

async function apiUpdatePrice(code, data) {
    try {
        const response = await fetch(`${API_BASE}/center/prices/${code}`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        return await centerMutationJson(response, 'Не вдалося оновити ціну');
    } catch (err) {
        console.error('API update price error:', err);
        return centerApiFailure(err, 'Не вдалося оновити ціну');
    }
}

async function apiCreatePrice(data) {
    try {
        const response = await fetch(`${API_BASE}/center/prices`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        return await centerMutationJson(response, 'Не вдалося створити ціну');
    } catch (err) {
        console.error('API create price error:', err);
        return centerApiFailure(err, 'Не вдалося створити ціну');
    }
}

async function apiDeletePrice(code) {
    try {
        const response = await fetch(`${API_BASE}/center/prices/${code}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        return await centerMutationJson(response, 'Не вдалося видалити ціну');
    } catch (err) {
        console.error('API delete price error:', err);
        return centerApiFailure(err, 'Не вдалося видалити ціну');
    }
}

async function apiCenterTasks() {
    try {
        const response = await fetch(`${API_BASE}/center/tasks`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API center tasks error:', err);
        return null;
    }
}

async function apiCenterReport() {
    try {
        const response = await fetch(`${API_BASE}/center/report`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API center report error:', err);
        return null;
    }
}

// ==========================================
// API CALLS — Loyalty & Discounts (v19.7)
// ==========================================

async function apiCenterOperationsToday() {
    try {
        const response = await fetch(`${API_BASE}/center/operations/today`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API center operations error:', err);
        return null;
    }
}

async function apiLoyaltyTiers() {
    try {
        const response = await fetch(`${API_BASE}/loyalty/tiers`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API loyalty tiers error:', err);
        return null;
    }
}

async function apiLoyaltyCustomers(segment) {
    try {
        const url = segment ? `${API_BASE}/loyalty/customers?segment=${segment}&limit=100` : `${API_BASE}/loyalty/customers?limit=100`;
        const response = await fetch(url, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API loyalty customers error:', err);
        return null;
    }
}

async function apiRecalculateLoyalty() {
    try {
        const response = await fetch(`${API_BASE}/loyalty/recalculate`, {
            method: 'POST',
            headers: getAuthHeaders()
        });
        return await centerMutationJson(response, 'Не вдалося перерахувати лояльність');
    } catch (err) {
        console.error('API recalculate loyalty error:', err);
        return centerApiFailure(err, 'Не вдалося перерахувати лояльність');
    }
}

async function apiGetDiscounts() {
    try {
        const response = await fetch(`${API_BASE}/loyalty/discounts`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API get discounts error:', err);
        return null;
    }
}

async function apiGetProposals() {
    try {
        const response = await fetch(`${API_BASE}/loyalty/proposals`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API get proposals error:', err);
        return null;
    }
}

async function apiCreateProposal(data) {
    try {
        const response = await fetch(`${API_BASE}/loyalty/proposals`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        return await centerMutationJson(response, 'Не вдалося створити пропозицію');
    } catch (err) {
        console.error('API create proposal error:', err);
        return centerApiFailure(err, 'Не вдалося створити пропозицію');
    }
}

async function apiDeleteProposal(id) {
    try {
        const response = await fetch(`${API_BASE}/loyalty/proposals/${id}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        return await centerMutationJson(response, 'Не вдалося видалити пропозицію');
    } catch (err) {
        console.error('API delete proposal error:', err);
        return centerApiFailure(err, 'Не вдалося видалити пропозицію');
    }
}

// ==========================================
// API CALLS — Charts (v19.8)
// ==========================================

// Seven Kyiv days ending today, as YYYY-MM-DD strings.
function centerLastSevenDays(now = new Date()) {
    const today = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
    return Array.from({ length: 7 }, (_, index) => {
        const day = new Date(`${today}T12:00:00Z`);
        day.setUTCDate(day.getUTCDate() - (6 - index));
        return day.toISOString().slice(0, 10);
    });
}

// Days without bookings are absent in the response; on a chart they must be zero, not a gap.
function centerFillDays(days, rows) {
    const byDate = new Map((rows || []).map(row => [String(row.date || '').slice(0, 10), row]));
    return days.map(date => byDate.get(date) || { date, count: 0, revenue: 0, confirmedRevenue: 0 });
}

async function apiChartsData() {
    try {
        const days = centerLastSevenDays();
        const from = days[0];
        const to = days[days.length - 1];

        const [revenueResp, programsResp] = await Promise.all([
            fetch(`${API_BASE}/stats/revenue?from=${from}&to=${to}`, { headers: getAuthHeaders(false) }),
            fetch(`${API_BASE}/stats/programs?from=${from}&to=${to}`, { headers: getAuthHeaders(false) })
        ]);

        if (!revenueResp.ok || !programsResp.ok) throw new Error('API error');
        const revenue = await revenueResp.json();
        const programs = await programsResp.json();

        return {
            daily: centerFillDays(days, revenue.daily),
            programs: (programs.byCount || []).map(p => ({ name: p.programName, count: p.count }))
        };
    } catch (err) {
        console.error('API charts data error:', err);
        return null;
    }
}

// ==========================================
// TIME HELPERS
// ==========================================

// Ukrainian plural: 1 бронювання, 2 бронювання, 5 бронювань.
function centerPlural(count, one, few, many) {
    const n = Math.abs(Math.trunc(Number(count) || 0));
    const tens = n % 100;
    const units = n % 10;
    if (tens > 10 && tens < 20) return many;
    if (units === 1) return one;
    return units >= 2 && units <= 4 ? few : many;
}

function centerCount(count, one, few, many) {
    return `${Number(count) || 0} ${centerPlural(count, one, few, many)}`;
}

function timeAgo(dateStr) {
    if (!dateStr) return 'невідомо';
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'щойно';
    if (mins < 60) return `${mins} хв тому`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} год тому`;
    const days = Math.floor(hours / 24);
    return `${days} д. тому`;
}

// Whole hryvnias stay short, a sum with kopecks always shows both digits: 4 320 ₴, 90,90 ₴.
function formatPrice(amount) {
    if (!canViewCenterRevenue) return '\u2014';
    if (amount === null || amount === undefined) return '0 ₴';
    const value = Number(amount);
    return value.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

function formatCatalogPrice(amount) {
    if (amount === null || amount === undefined) return '0 ₴';
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount)) return '0 ₴';
    return numericAmount.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(numericAmount) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatDateShort(value) {
    if (!value) return '—';
    return new Date(`${value}T12:00:00`).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
}

function formatPeriod(from, to) {
    return from === to ? formatDateShort(from) : `${formatDateShort(from)}–${formatDateShort(to)}`;
}

function formatDateTime(value) {
    if (!value) return '—';
    return new Date(value).toLocaleString('uk-UA', {
        timeZone: 'Europe/Kyiv',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function centerStateHtml(title, detail = '', type = 'empty') {
    const typeClass = type === 'error' ? ' is-error' : '';
    return `<div class="center-state${typeClass}"><strong>${escapeHtml(title)}</strong>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}</div>`;
}

function setContainerState(id, title, detail = '', type = 'empty') {
    const el = document.getElementById(id);
    if (el) el.innerHTML = centerStateHtml(title, detail, type);
}

function setContainerLoading(id, label = 'Завантаження актуальних даних...') {
    setContainerState(id, label, 'Зачекайте, дані завантажуються.', 'loading');
}

function setBadgeCount(id, count) {
    const badge = document.getElementById(id);
    if (!badge) return;
    const visible = parseInt(count, 10) > 0;
    badge.textContent = visible ? String(count) : '';
    badge.style.display = visible ? '' : 'none';
}

function renderCenterFreshness(data) {
    const el = document.getElementById('centerFreshness');
    if (!el) return;
    if (!data?.generatedAt) {
        el.innerHTML = '<span class="center-hero-status-dot"></span>Дані ще оновлюються';
        return;
    }
    el.innerHTML = `<span class="center-hero-status-dot"></span>Оновлено ${formatDateTime(data.generatedAt)}`;
}

function renderCenterTruth(data) {
    const strip = document.getElementById('centerTruthStrip');
    if (!strip || !data?.kpi) return;
    const periodMeta = data.periods?.[currentPeriod];
    const current = data.kpi[currentPeriod] || data.kpi.today || {};
    const tasks = data.tasks || {};
    const overdue = Number(tasks.overdue || 0);
    const dueToday = Number(tasks.dueToday || 0);
    const taskClass = overdue > 0 ? ' is-danger' : dueToday > 0 ? ' is-warning' : '';
    const periodText = periodMeta
        ? `${periodMeta.label}: ${formatPeriod(periodMeta.from, periodMeta.to)}`
        : 'Обраний період';

    strip.innerHTML = `
        <div class="center-truth-card">
            <span>Пораховано</span>
            <strong>${data.generatedAt ? formatDateTime(data.generatedAt) : 'оновлюється'}</strong>
            <small>${escapeHtml(data.source?.bookings || 'Дані CRM')}</small>
        </div>
        <div class="center-truth-card${taskClass}">
            <span>Відкриті задачі</span>
            <strong>${centerCount(tasks.open, 'відкрита', 'відкриті', 'відкритих')}</strong>
            <small>${centerCount(overdue, 'прострочена', 'прострочені', 'прострочених')} · ${dueToday} на сьогодні</small>
        </div>
        <div class="center-truth-card">
            <span>${escapeHtml(periodText)}</span>
            <strong>${formatPrice(current.revenue || 0)}</strong>
            <small>${centerCount(current.confirmedBookings, 'підтверджене', 'підтверджені', 'підтверджених')} · ${centerCount(current.preliminaryBookings, 'попереднє', 'попередні', 'попередніх')}</small>
        </div>
    `;
}

function setInitialLoadingStates() {
    [
        ['kpiGrid', 'Рахуємо показники...'],
        ['workersGrid', 'Перевіряємо цифрових помічників...'],
        ['pricesContent', 'Оновлюємо ціни...'],
        ['tasksList', 'Оновлюємо відкриті задачі...'],
        ['reportContent', 'Перевіряємо щоденний звіт...'],
        ['goalsContent', 'Перевіряємо цілі...'],
        ['briefingContent', 'Готуємо тижневий брифінг...'],
        ['workloadContent', 'Рахуємо навантаження...'],
        ['perfContent', 'Рахуємо ефективність програм...'],
        ['heatmapContent', 'Будуємо сезонну карту...'],
        ['crossSellContent', 'Перевіряємо, що замовляють разом...'],
        ['catalogContent', 'Оновлюємо каталог...'],
        ['reconciliationContent', 'Звіряємо фінанси...'],
        ['eventLogContent', 'Оновлюємо стрічку подій...'],
        ['hotLeadsList', 'Перевіряємо гарячі ліди...'],
        ['conversionGrid', 'Рахуємо ефективність менеджерів...']
    ].forEach(([id, label]) => setContainerLoading(id, label));
}

// ==========================================
// RENDER: WORKERS
// ==========================================

function renderWorkers(workers) {
    const grid = document.getElementById('workersGrid');
    if (!grid) return;

    if (!workers || workers.length === 0) {
        grid.innerHTML = '<div class="center-empty">Немає цифрових помічників</div>';
        return;
    }

    grid.innerHTML = workers.map(w => {
        const workerEmoji = w.name === 'kleshnya' ? '🤖' :
                           w.name === 'svitlana' ? '📋' :
                           w.name === 'warehouse_bot' ? '📦' : '🤖';
        return `
        <div class="worker-card" data-worker-id="${w.id}" onclick="toggleWorkerDetails(this)">
            <div class="worker-card-header">
                <div class="worker-card-name">${workerEmoji} ${escapeHtml(w.displayName)}</div>
                <div class="worker-card-status">${w.emoji} ${escapeHtml(w.label)}</div>
            </div>
            <div class="worker-card-purpose">${w.purpose ? escapeHtml(w.purpose.substring(0, 60)) + (w.purpose.length > 60 ? '...' : '') : ''}</div>
            <div class="worker-card-activity">Остання дія: ${timeAgo(w.lastActivity)}</div>
            <div class="worker-card-details">
                <div class="worker-detail-row">
                    <span class="worker-detail-label">Тип</span>
                    <span class="worker-detail-value">${!w.type || w.type === 'bot' ? 'Бот' : escapeHtml(w.type)}</span>
                </div>
                <div class="worker-detail-row">
                    <span class="worker-detail-label">Статус</span>
                    <span class="worker-detail-value">${w.isActive ? 'Активний' : 'Вимкнений'}</span>
                </div>
                <div class="worker-detail-row">
                    <span class="worker-detail-label">Призначення</span>
                    <span class="worker-detail-value" style="text-align:right;max-width:60%">${escapeHtml(w.purpose || '—')}</span>
                </div>
            </div>
        </div>`;
    }).join('');
}

function toggleWorkerDetails(card) {
    card.classList.toggle('expanded');
}

// ==========================================
// RENDER: KPI
// ==========================================

function renderKPI(kpi, period) {
    const grid = document.getElementById('kpiGrid');
    if (!grid || !kpi) return;

    const data = kpi[period];
    if (!data) {
        grid.innerHTML = centerStateHtml('Немає показників', 'Для цього періоду ще немає бронювань.');
        return;
    }
    const periodMeta = centerData?.periods?.[period];
    const periodText = periodMeta ? formatPeriod(periodMeta.from, periodMeta.to) : '';
    const projectedNote = Number(data.projectedRevenue || 0) > Number(data.revenue || 0)
        ? `Планово з попередніми: ${formatPrice(data.projectedRevenue)}`
        : 'Тільки підтверджені бронювання';

    grid.innerHTML = `
        <div class="kpi-card">
            <div class="kpi-card-label">Підтверджена виручка</div>
            <div class="kpi-card-value revenue">${formatPrice(data.revenue)}</div>
            <div class="kpi-card-meta">${escapeHtml(projectedNote)}</div>
        </div>
        <div class="kpi-card">
            <div class="kpi-card-label">Бронювань у періоді</div>
            <div class="kpi-card-value">${data.bookings}</div>
            <div class="kpi-card-meta">${centerCount(data.confirmedBookings, 'підтверджене', 'підтверджені', 'підтверджених')} · ${centerCount(data.preliminaryBookings, 'попереднє', 'попередні', 'попередніх')}</div>
        </div>
        <div class="kpi-card">
            <div class="kpi-card-label">Середній чек</div>
            <div class="kpi-card-value">${data.avgCheck > 0 ? formatPrice(data.avgCheck) : '—'}</div>
            <div class="kpi-card-meta">За підтвердженими бронюваннями</div>
        </div>
        <div class="kpi-card">
            <div class="kpi-card-label">Найчастіша програма</div>
            <div class="kpi-card-value" style="font-size:13px">${escapeHtml(data.topProgram)}</div>
            <div class="kpi-card-meta">${periodText || 'Поточний період'} · без дублів для другого ведучого</div>
        </div>
    `;
    renderCenterTruth(centerData);
    scrubCenterFinancialFragments();
}

// ==========================================
// RENDER: PRICES
// ==========================================

function renderPrices(prices) {
    const container = document.getElementById('pricesContent');
    if (!container) return;

    if (!prices || prices.length === 0) {
        container.innerHTML = `${renderBanquetTermsPriceBlock([])}<div class="center-empty">Правил ціни ще немає</div>`;
        appendPriceAddRow(container);
        return;
    }

    let html = `<table class="prices-table">
        <thead>
            <tr>
                <th>Назва</th>
                <th>Категорія</th>
                <th>Ціна</th>
                <th>З дати</th>
                <th>Програма</th>
                <th>Оновлено</th>
                ${isAdminUser ? '<th>Дії</th>' : ''}
            </tr>
        </thead>
        <tbody>`;

    for (const p of prices) {
        const updatedInfo = centerPriceUpdatedInfo(p);
        const linkedBadge = p.product_id
            ? `<span class="price-linked-badge" title="Ціна змінюється разом із програмою в каталозі">🔗 Прив'язано</span>`
            : (isAdminUser ? `<button class="price-link-btn" onclick="linkPriceToProduct('${escapeHtml(p.code)}')" title="Прив'язати до програми">🔗 Прив'язати</button>` : `<span class="price-unlinked-badge">—</span>`);
        const effectiveDate = p.effective_from
            ? new Date(p.effective_from).toLocaleDateString('uk-UA')
            : 'зараз';

        html += `<tr data-code="${escapeHtml(p.code)}">
            <td>
                <div style="font-weight:700">${escapeHtml(p.name)}</div>
            </td>
            <td><span class="price-category-badge">${escapeHtml(p.category) || '—'}</span></td>
            <td>
                ${isAdminUser
                    ? `<div class="price-inline-wrap">
                        <input type="number" class="price-inline-input" value="${p.value}" data-code="${escapeHtml(p.code)}" data-original="${p.value}" data-product-id="${p.product_id || ''}"
                            onkeydown="if(event.key==='Enter')confirmPriceChange(this)"
                            oninput="this.parentElement.querySelector('.price-save-btn').classList.toggle('changed', this.value!=this.dataset.original)">
                        <span class="price-unit">${escapeHtml(p.unit) || ''}</span>
                        <button class="price-save-btn" onclick="confirmPriceChange(this.parentElement.querySelector('.price-inline-input'))" title="Зберегти">✓</button>
                       </div>`
                    : `<span class="price-value-cell">${p.value}</span><span class="price-unit">${escapeHtml(p.unit) || ''}</span>`
                }
            </td>
            <td><span class="price-effective">${effectiveDate}</span></td>
            <td>${linkedBadge}</td>
            <td><span class="price-updated">${updatedInfo}</span></td>
            ${isAdminUser ? `<td class="price-actions">
                <button class="btn-price-delete" onclick="deletePrice('${escapeHtml(p.code)}')" title="Видалити">✕</button>
            </td>` : ''}
        </tr>`;
    }

    html += '</tbody></table>';
    container.innerHTML = `${renderBanquetTermsPriceBlock(prices)}${html}`;

    if (isAdminUser) {
        appendPriceAddRow(container);
    }
}

// Rows seeded by a database migration carry its technical name instead of a person.
function centerPriceUpdatedInfo(rule) {
    if (!rule?.updated_by) return '';
    const author = String(rule.updated_by).trim();
    const technical = /migration|seed|system|^\d+_/i.test(author);
    const date = rule.updated_at ? new Date(rule.updated_at).toLocaleDateString('uk-UA') : '';
    return [technical ? 'початкове значення' : escapeHtml(author), date].filter(Boolean).join(', ');
}

function priceRuleByCode(prices = []) {
    return new Map((Array.isArray(prices) ? prices : [])
        .map(price => [String(price?.code || '').trim(), price])
        .filter(([code]) => code));
}

function formatBanquetRuleValue(rule, fallbackUnit = '') {
    if (!rule) return '—';
    const value = rule.value === null || rule.value === undefined || rule.value === ''
        ? '—'
        : Number(rule.value).toLocaleString('uk-UA');
    const unit = rule.unit || fallbackUnit;
    return `${value}${unit ? ` ${unit}` : ''}`;
}

function renderBanquetTermsPriceInput(rule, config) {
    if (!rule) {
        return `<span class="banquet-terms-price-missing">Не знайдено</span>`;
    }
    const unit = rule.unit || config.unit || '';
    if (isAdminUser) {
        return `<div class="price-inline-wrap banquet-terms-price-inline">
            <input type="number" class="price-inline-input" value="${rule.value}" data-code="${escapeHtml(rule.code)}" data-original="${rule.value}" data-product-id="${rule.product_id || ''}"
                onkeydown="if(event.key==='Enter')confirmPriceChange(this)"
                oninput="this.parentElement.querySelector('.price-save-btn').classList.toggle('changed', this.value!=this.dataset.original)">
            <span class="price-unit">${escapeHtml(unit)}</span>
            <button class="price-save-btn" onclick="confirmPriceChange(this.parentElement.querySelector('.price-inline-input'))" title="Зберегти">✓</button>
        </div>`;
    }
    return `<span class="price-value-cell">${escapeHtml(formatBanquetRuleValue(rule, config.unit))}</span>`;
}

function renderBanquetTermsPriceBlock(prices = []) {
    const byCode = priceRuleByCode(prices);
    const missing = [];
    const rows = BANQUET_TERMS_PRICE_RULES.map(config => {
        const rule = byCode.get(config.code);
        if (!rule) missing.push(config.label);
        const updatedInfo = centerPriceUpdatedInfo(rule);
        return `
            <div class="banquet-terms-price-row ${rule ? '' : 'is-missing'}">
                <div class="banquet-terms-price-main">
                    <strong>${escapeHtml(config.label)}</strong>
                    <span>${escapeHtml(config.description)}</span>
                </div>
                <div class="banquet-terms-price-control">
                    ${renderBanquetTermsPriceInput(rule, config)}
                    ${updatedInfo ? `<small>${updatedInfo}</small>` : ''}
                </div>
            </div>
        `;
    }).join('');

    return `
        <section class="banquet-terms-price-panel" aria-label="Умови банкету">
            <div class="banquet-terms-price-header">
                <div>
                    <strong>Умови банкету</strong>
                    <span>Ці значення автоматично потрапляють у банкетний лист.</span>
                </div>
            </div>
            ${missing.length ? `<div class="banquet-terms-price-warning">Не знайдено правила: ${missing.map(label => escapeHtml(label)).join(', ')}. У банкетному листі ці рядки будуть порожні.</div>` : ''}
            <div class="banquet-terms-price-grid">
                ${rows}
            </div>
        </section>
    `;
}

function appendPriceAddRow(container) {
    const addHtml = `
    <div class="price-add-row" id="priceAddRow">
        <input type="text" id="newPriceCode" placeholder="Код (напр. balloon_pack)">
        <input type="text" id="newPriceName" placeholder="Назва">
        <input type="number" id="newPriceValue" placeholder="Ціна">
        <input type="text" id="newPriceUnit" placeholder="грн" style="width:60px">
        <input type="text" id="newPriceCategory" placeholder="Категорія">
        <button onclick="addNewPrice()">+ Додати</button>
    </div>`;
    container.insertAdjacentHTML('beforeend', addHtml);
}

function appendPricePositionsPanel(container) {
    if (!container || !Array.isArray(pricePositionsData) || pricePositionsData.length === 0) return;

    const unlinked = pricePositionsData.filter(p => !p.priceCode);
    const linkedCount = pricePositionsData.length - unlinked.length;
    const visibleUnlinked = unlinked.slice(0, 12);
    const rows = visibleUnlinked.map(p => `
        <div class="price-position-row">
            <div class="price-position-main">
                <div class="price-position-name">${escapeHtml(p.productName || p.productLabel || p.productId)}</div>
                <div class="price-position-meta">${escapeHtml(p.productCategory || '—')} · ${escapeHtml(p.productId)} · ${formatPrice(p.productPrice || 0)}</div>
            </div>
            ${isAdminUser ? `<button type="button" class="price-link-btn" onclick="createPriceForProduct('${escapeHtml(p.productId)}')">Створити правило</button>` : '<span class="price-unlinked-badge">немає правила</span>'}
        </div>
    `).join('');
    const hiddenCount = Math.max(0, unlinked.length - visibleUnlinked.length);

    container.insertAdjacentHTML('beforeend', `
        <div class="price-position-panel">
            <div class="price-position-header">
                <strong>Позиції каталогу</strong>
                <span>${linkedCount}/${pricePositionsData.length} мають правило ціни</span>
            </div>
            ${unlinked.length
                ? `<div class="price-position-note">Для цих програм ціна береться з каталогу: окремого правила ще немає.</div>${rows}${hiddenCount ? `<div class="price-position-note">+${hiddenCount} позицій не показано в короткому списку.</div>` : ''}`
                : '<div class="price-position-note">Усі активні позиції каталогу мають правило ціни.</div>'
            }
        </div>
    `);
}

async function createPriceForProduct(productId) {
    const product = pricePositionsData.find(p => p.productId === productId);
    if (!product) return;

    const result = await apiCreatePrice({
        code: product.productId,
        name: product.productName || product.productLabel || product.productId,
        value: Number(product.productPrice || 0),
        unit: 'грн',
        category: product.productCategory || 'program',
        description: 'Створено з каталогу програм для централізованого price linkage'
    });
    if (!result.success) {
        showNotification(result.error || 'Не вдалося створити правило ціни', 'error');
        return;
    }

    const linkResult = await apiUpdatePrice(product.productId, { productId });
    if (!linkResult.success) {
        showNotification(linkResult.error || 'Правило створено, але привʼязка не вдалася', 'error');
        return;
    }

    showNotification(`Правило ціни для ${product.productName || productId} створено і привʼязано`, 'success');
    await loadPrices();
}

// v20.9.25: Price change with confirmation dialog
function readCenterWhole(input, goal = false) {
    const raw = input.value.trim();
    const value = Number(raw);
    if (!input.validity?.badInput && ((goal && !raw) || /^\d+$/.test(raw)) &&
        Number.isSafeInteger(value) && (goal || value <= 2147483647)) return value;
    input.focus();
    showNotification(goal ? 'Ціль має бути цілим невід’ємним числом.' : 'Вкажіть цілу ціну від 0 до 2147483647 грн.', 'error');
    return null;
}

function confirmPriceChange(input) {
    const code = input.dataset.code;
    const newValue = readCenterWhole(input);
    if (newValue === null) return;
    const original = parseInt(input.dataset.original);
    const productId = input.dataset.productId;

    if (isNaN(newValue) || newValue === original) return;

    const diff = newValue - original;
    const diffText = diff > 0 ? `+${diff}` : `${diff}`;
    const linkedText = productId ? `\n\nЦіна автоматично оновиться в каталозі програм (${productId}).` : '\n\n⚠ Ціна НЕ прив\'язана до програми — бронювання не зміниться.';

    // Build confirmation dialog
    const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    const overlay = document.createElement('div');
    overlay.className = 'price-confirm-overlay';
    overlay.innerHTML = `
        <div class="price-confirm-dialog">
            <h3>Підтвердження зміни ціни</h3>
            <p><b>${code}</b>: ${original} → ${newValue} ₴ (${diffText} ₴)</p>
            <p style="font-size:12px;color:var(--gray-500)">${linkedText.replace(/\n/g, '<br>')}</p>
            <div class="price-confirm-date">
                <label>Коли вступає в дію:</label>
                <div class="price-date-options">
                    <button class="price-date-btn active" data-date="now">Прямо зараз</button>
                    <button class="price-date-btn" data-date="custom">З певної дати</button>
                </div>
                <div class="price-date-custom" style="display:none">
                    <div class="price-date-fields">
                        <input type="date" class="price-date-input" value="${todayStr}" min="${todayStr}">
                        <input type="time" class="price-time-input" value="08:00">
                    </div>
                    <span class="price-date-hint">Мінімум — сьогодні. Заднім числом не можна.</span>
                </div>
            </div>
            <div class="price-confirm-actions">
                <button class="btn-confirm-cancel">Скасувати</button>
                <button class="btn-confirm-save">Зберегти</button>
            </div>
        </div>
    `;

    openCenterPriceDialog(overlay, () => { input.value = original; overlay.remove(); });

    const dateInput = overlay.querySelector('.price-date-input');
    const timeInput = overlay.querySelector('.price-time-input');
    const customBlock = overlay.querySelector('.price-date-custom');
    const dateBtns = overlay.querySelectorAll('.price-date-btn');
    let useCustomDate = false;

    dateBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            dateBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            useCustomDate = btn.dataset.date === 'custom';
            customBlock.style.display = useCustomDate ? '' : 'none';
        });
    });

    overlay.querySelector('.btn-confirm-cancel').addEventListener('click', () => {
        input.value = original;
        overlay.remove();
    });
    overlay.querySelector('.btn-confirm-save').addEventListener('click', async () => {
        let effectiveFrom = undefined;
        if (useCustomDate) {
            const dateVal = dateInput.value;
            const timeVal = timeInput.value || '08:00';
            if (!dateVal) {
                showNotification('Оберіть дату введення в дію', 'error');
                return;
            }
            // Validate not in the past
            const chosen = new Date(`${dateVal}T${timeVal}`);
            if (chosen < new Date()) {
                showNotification('Дата не може бути в минулому', 'error');
                return;
            }
            effectiveFrom = `${dateVal}T${timeVal}`;
        }

        overlay.querySelector('.btn-confirm-save').disabled = true;
        overlay.querySelector('.btn-confirm-save').textContent = 'Збереження...';
        const result = await apiUpdatePrice(code, { value: newValue, effectiveFrom });
        overlay.remove();
        if (result.success) {
            input.dataset.original = newValue;
            input.style.borderColor = '#2E7D32';
            setTimeout(() => { input.style.borderColor = ''; }, 1500);
            const syncMsg = result.productSynced ? ' (ціна в каталозі оновлена!)' : '';
            const dateMsg = effectiveFrom ? ` з ${new Date(effectiveFrom).toLocaleString('uk-UA')}` : '';
            showNotification(`Ціну ${code} оновлено: ${newValue} ₴${dateMsg}${syncMsg}`, 'success');
            if (result.productSynced && typeof loadCatalog === 'function') {
                loadCatalog();
            }
        } else {
            input.value = original;
            showNotification(result.error || 'Помилка оновлення', 'error');
        }
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) { input.value = original; overlay.remove(); }
    });
}

// Price dialogs: announced as a dialog, focus goes inside, Escape cancels, focus returns.
function openCenterPriceDialog(overlay, cancel) {
    const trigger = document.activeElement;
    const dialog = overlay.querySelector('.price-confirm-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', dialog.querySelector('h3').textContent);
    document.body.appendChild(overlay);
    const onKey = event => {
        if (!overlay.isConnected) return document.removeEventListener('keydown', onKey);
        if (event.key === 'Escape') {
            event.preventDefault();
            cancel();
            document.removeEventListener('keydown', onKey);
            trigger?.focus?.();
            return;
        }
        if (event.key !== 'Tab') return;
        const items = [...dialog.querySelectorAll('button, input, select')].filter(item => item.offsetParent && !item.disabled);
        const edge = event.shiftKey ? items[0] : items[items.length - 1];
        if (document.activeElement === edge) {
            event.preventDefault();
            (event.shiftKey ? items[items.length - 1] : items[0]).focus();
        }
    };
    document.addEventListener('keydown', onKey);
    dialog.querySelector('button, input, select')?.focus();
}

// v20.9.25: Link price_rule to a product
async function linkPriceToProduct(code) {
    try {
        const resp = await fetch(`${API_BASE}/products?active=true`, { headers: getAuthHeaders() });
        if (!resp.ok) throw new Error('Помилка завантаження програм');
        const data = await resp.json();
        const products = data.products || data || [];
        if (!products.length) { showNotification('Немає програм для прив\'язки', 'error'); return; }

        const select = products.map(p => `<option value="${p.id}">${escapeHtml(p.name)} (${p.id}) — ${p.price} ₴</option>`).join('');
        const overlay = document.createElement('div');
        overlay.className = 'price-confirm-overlay';
        overlay.innerHTML = `
            <div class="price-confirm-dialog">
                <h3>Прив'язати до програми</h3>
                <p>Ціна <b>${code}</b> буде автоматично оновлюватись у каталозі.</p>
                <select id="linkProductSelect" style="width:100%;padding:8px 12px;border:1.5px solid var(--gray-200);border-radius:8px;font-family:inherit;font-size:14px;min-height:44px">
                    <option value="">— Оберіть програму —</option>
                    ${select}
                </select>
                <div class="price-confirm-actions">
                    <button class="btn-confirm-cancel">Скасувати</button>
                    <button class="btn-confirm-save">Прив'язати</button>
                </div>
            </div>
        `;
        openCenterPriceDialog(overlay, () => overlay.remove());

        overlay.querySelector('.btn-confirm-cancel').addEventListener('click', () => overlay.remove());
        overlay.querySelector('.btn-confirm-save').addEventListener('click', async () => {
            const productId = document.getElementById('linkProductSelect').value;
            if (!productId) { showNotification('Оберіть програму', 'error'); return; }
            const result = await apiUpdatePrice(code, { productId });
            overlay.remove();
            if (result.success) {
                showNotification(`Ціну ${code} прив'язано до ${productId}`, 'success');
                loadPrices();
            } else {
                showNotification(result.error || 'Помилка', 'error');
            }
        });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function addNewPrice() {
    const code = document.getElementById('newPriceCode').value.trim();
    const name = document.getElementById('newPriceName').value.trim();
    const value = readCenterWhole(document.getElementById('newPriceValue'));
    if (value === null) return;
    const unit = document.getElementById('newPriceUnit').value.trim();
    const category = document.getElementById('newPriceCategory').value.trim();

    if (!code || !name || isNaN(value)) {
        showNotification("Заповніть код, назву і ціну", 'error');
        return;
    }

    const result = await apiCreatePrice({ code, name, value, unit, category });
    if (result.success) {
        showNotification(`Ціну "${name}" створено`, 'success');
        loadPrices();
    } else {
        showNotification(result.error || 'Помилка створення', 'error');
    }
}

async function deletePrice(code) {
    if (!await confirmModal(`Видалити ціну "${code}"?`, { type: 'danger', okText: 'Видалити' })) return;
    const result = await apiDeletePrice(code);
    if (result.success) {
        showNotification(`Ціну ${code} видалено`, 'success');
        loadPrices();
    } else {
        showNotification(result.error || 'Помилка видалення', 'error');
    }
}

// ==========================================
// RENDER: TASKS
// ==========================================

const CENTER_TASK_STATUS = Object.freeze({ todo: 'очікує', in_progress: 'в роботі', done: 'виконано' });
const CENTER_TASK_ROW_LIMIT = 30;

function centerTaskHref(task) {
    if (typeof TaskLinks !== 'undefined' && TaskLinks.taskUrl) {
        return TaskLinks.taskUrl(task.id, { businessContext: task.business_context });
    }
    return '/tasks';
}

function renderTasks(tasks, total) {
    const container = document.getElementById('tasksList');
    if (!container) return;

    if (!tasks || tasks.length === 0) {
        container.innerHTML = centerStateHtml('Немає активних задач', 'Тут з’являються відкриті задачі, які ви бачите в розділі задач. Виконані й архівні сюди не потрапляють.');
        return;
    }

    const visible = tasks.slice(0, CENTER_TASK_ROW_LIMIT);
    const all = Math.max(Number(total) || 0, tasks.length);
    const more = all > visible.length
        ? `<a class="center-task-more" href="/tasks">Показано ${visible.length} з ${all}. Відкрити всі задачі →</a>`
        : '';
    container.innerHTML = visible.map(t => {
        const urgent = ['critical', 'urgent', 'high'].includes(String(t.priority || '').toLowerCase());
        const priorityClass = urgent ? ' center-task-priority-high' : '';
        const overdueClass = t.is_overdue ? ' is-overdue' : '';
        const owner = t.owner_name || t.assigned_to;
        return `
        <div class="center-task-row${priorityClass}${overdueClass}">
            <div class="center-task-status ${escapeHtml(t.status)}"></div>
            <a class="center-task-title" href="${escapeHtml(centerTaskHref(t))}">${escapeHtml(t.title || 'Задача без назви')}</a>
            <span class="center-task-assignee">${escapeHtml(owner || 'без відповідального')}</span>
            ${t.is_overdue ? '<span class="center-task-overdue">прострочено</span>' : ''}
            <span class="center-task-state">${CENTER_TASK_STATUS[t.status] || 'відкрита'}</span>
        </div>`;
    }).join('') + more;
}

// ==========================================
// RENDER: REPORT
// ==========================================

function renderReport(report) {
    const container = document.getElementById('reportContent');
    if (!container) return;

    if (!report) {
        container.innerHTML = '<div class="center-empty">Звіт ще не згенеровано</div>';
        return;
    }

    const date = report.date ? new Date(report.date).toLocaleString('uk-UA', {
        timeZone: 'Europe/Kyiv',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
    }) : '';

    container.innerHTML = `
        <div class="report-content">${escapeHtml(report.text)}</div>
        <div class="report-meta">${report.author ? `Автор: ${escapeHtml(report.author)}` : ''} ${date ? `| ${date}` : ''}</div>
    `;
}

// ==========================================
// RENDER: CHARTS (v19.8)
// ==========================================

// The canvases stay in the page, so the charts can be drawn again after «Повторити».
function setChartsError(title, detail) {
    const grid = document.getElementById('chartsSection')?.querySelector('.charts-grid');
    if (!grid) return;
    grid.parentElement.querySelector('.charts-error')?.remove();
    grid.style.display = title ? 'none' : '';
    if (title) grid.insertAdjacentHTML('beforebegin', `<div class="charts-error">${centerStateHtml(title, detail, 'error')}</div>`);
}

function renderCharts(statsData) {
    if (!statsData || typeof Chart === 'undefined') {
        setChartsError('Графіки не завантажились', 'Перевірте зв’язок і натисніть «Повторити».');
        return;
    }
    setChartsError('');

    const isDark = document.body.classList.contains('dark-mode');
    const textColor = isDark ? '#9CA3AF' : '#6B7280';
    const gridColor = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';

    const defaultOptions = {
        responsive: true,
        maintainAspectRatio: true,
        aspectRatio: 1.8,
        plugins: {
            legend: { display: false }
        },
        scales: {
            x: { ticks: { color: textColor, font: { size: 10 } }, grid: { color: gridColor } },
            y: { ticks: { color: textColor, font: { size: 10 } }, grid: { color: gridColor }, beginAtZero: true }
        }
    };

    // Prepare data from stats
    const dailyData = statsData.daily || [];
    const labels = dailyData.map(d => formatDateShort(String(d.date).slice(0, 10)));
    const revenues = dailyData.map(d => d.confirmedRevenue || 0);
    const bookingCounts = dailyData.map(d => d.count || 0);

    // 1. Revenue chart
    if (chartsInstances.revenue) chartsInstances.revenue.destroy();
    const revenueCtx = document.getElementById('revenueChart');
    if (revenueCtx) {
        chartsInstances.revenue = new Chart(revenueCtx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    data: revenues,
                    backgroundColor: 'rgba(16, 185, 129, 0.6)',
                    borderColor: '#10B981',
                    borderWidth: 1,
                    borderRadius: 6
                }]
            },
            options: {
                ...defaultOptions,
                scales: {
                    ...defaultOptions.scales,
                    y: { ...defaultOptions.scales.y, ticks: { ...defaultOptions.scales.y.ticks, callback: v => v.toLocaleString() + ' ₴' } }
                }
            }
        });
    }

    // 2. Bookings chart
    if (chartsInstances.bookings) chartsInstances.bookings.destroy();
    const bookingsCtx = document.getElementById('bookingsChart');
    if (bookingsCtx) {
        chartsInstances.bookings = new Chart(bookingsCtx, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    data: bookingCounts,
                    borderColor: '#3B82F6',
                    backgroundColor: 'rgba(59, 130, 246, 0.1)',
                    fill: true,
                    tension: 0.3,
                    pointRadius: 4,
                    pointBackgroundColor: '#3B82F6'
                }]
            },
            options: defaultOptions
        });
    }

    // 3. Top programs chart
    if (chartsInstances.programs) chartsInstances.programs.destroy();
    const programsCtx = document.getElementById('programsChart');
    if (programsCtx) {
        const programs = statsData.programs || [];
        const topPrograms = programs.slice(0, 6);
        const programColors = ['#10B981', '#3B82F6', '#8B5CF6', '#F59E0B', '#EF4444', '#EC4899'];

        chartsInstances.programs = new Chart(programsCtx, {
            type: 'doughnut',
            data: {
                labels: topPrograms.map(p => p.name || 'Інше'),
                datasets: [{
                    data: topPrograms.map(p => p.count || 0),
                    backgroundColor: programColors.slice(0, topPrograms.length),
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: true,
                aspectRatio: 1.8,
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: { color: textColor, font: { size: 10 }, padding: 6, boxWidth: 12 }
                    }
                }
            }
        });
    }

    // 4. Load by day of week
    if (chartsInstances.load) chartsInstances.load.destroy();
    const loadCtx = document.getElementById('loadChart');
    if (loadCtx) {
        const dayNames = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
        const loadByDay = new Array(7).fill(0);
        for (const d of dailyData) {
            const date = new Date(`${String(d.date).slice(0, 10)}T12:00:00Z`);
            const dayIdx = (date.getUTCDay() + 6) % 7; // Monday=0
            loadByDay[dayIdx] += d.count || 0;
        }

        chartsInstances.load = new Chart(loadCtx, {
            type: 'bar',
            data: {
                labels: dayNames,
                datasets: [{
                    data: loadByDay,
                    backgroundColor: dayNames.map((_, i) => i >= 5 ? 'rgba(245, 158, 11, 0.6)' : 'rgba(59, 130, 246, 0.5)'),
                    borderRadius: 6
                }]
            },
            options: defaultOptions
        });
    }
}

// ==========================================
// RENDER: LOYALTY (v19.7)
// ==========================================

function renderLoyaltyTiers(tiers, customerCounts, totalCustomers) {
    const grid = document.getElementById('loyaltyTiersGrid');
    if (!grid) return;

    if (!tiers || tiers.length === 0) {
        grid.innerHTML = '<div class="center-empty">Немає рівнів лояльності</div>';
        return;
    }

    grid.innerHTML = tiers.map(t => {
        const bookingsNeeded = centerCount(t.min_bookings, 'бронювання', 'бронювань', 'бронювань');
        const financialDetails = canViewCenterRevenue
            ? `<div class="loyalty-tier-discount" style="color: ${t.color}">${t.discount_percent}%</div>
            <div class="loyalty-tier-reqs">від ${bookingsNeeded} / ${formatPrice(t.min_spent)}</div>`
            : `<div class="loyalty-tier-reqs">від ${bookingsNeeded}</div>`;
        return `
        <div class="loyalty-tier-card" style="background: ${t.color}15; border-color: ${t.color}40">
            <div class="loyalty-tier-name" style="color: ${t.color}">${escapeHtml(t.name)}</div>
            ${financialDetails}
            ${customerCounts ? `<div class="loyalty-tier-count">${centerCount(customerCounts[t.name], 'клієнт', 'клієнти', 'клієнтів')}</div>` : ''}
        </div>`;
    }).join('');

    // Stats
    const statsEl = document.getElementById('loyaltyStats');
    if (statsEl) {
        statsEl.innerHTML = Number.isFinite(totalCustomers)
            ? `<span>Усього клієнтів: <strong>${totalCustomers}</strong></span>`
            : '<span>Кількість клієнтів зараз недоступна</span>';
    }
}

async function recalculateLoyalty() {
    if (!canViewCenterRevenue) return;
    showNotification('Перерахунок лояльності...', '');
    const result = await apiRecalculateLoyalty();
    if (result.success) {
        showNotification(`Оновлено: ${centerCount(result.updated, 'клієнт', 'клієнти', 'клієнтів')}`, 'success');
        loadLoyalty();
    } else {
        showNotification(result.error || 'Помилка перерахунку', 'error');
    }
}

// ==========================================
// RENDER: DISCOUNTS (v19.7)
// ==========================================

function renderProposals(items) {
    const container = document.getElementById('proposalsList');
    if (!container) return;

    if (!items || items.length === 0) {
        container.innerHTML = '<div class="center-empty">Немає пропозицій зі знижками</div>';
        return;
    }

    const segmentLabels = {
        all: 'Всі',
        new: 'Нові клієнти',
        loyal: 'Постійні',
        at_risk: 'Під ризиком',
        birthday: 'Іменинники',
        vip: 'VIP'
    };

    container.innerHTML = items.map(p => {
        const isActive = p.is_active !== false;
        const now = new Date();
        const isExpired = p.end_date && new Date(p.end_date) < now;

        let dateRange = '';
        if (p.start_date || p.end_date) {
            const from = p.start_date ? new Date(p.start_date).toLocaleDateString('uk-UA') : '...';
            const to = p.end_date ? new Date(p.end_date).toLocaleDateString('uk-UA') : '...';
            dateRange = `${from} — ${to}`;
        }

        const discountInfo = p.discount_code
            ? `Промокод: ${p.discount_code} (${promoSizeText(p.discount_type, p.discount_value)})`
            : '';

        return `
        <div class="proposal-card" style="border-color: ${p.banner_color || '#10B981'}; background: ${p.banner_color || '#10B981'}08; ${isExpired ? 'opacity:0.5' : ''}">
            <div class="proposal-card-header">
                <div class="proposal-card-title">${escapeHtml(p.title)}</div>
                <span class="proposal-card-segment">${segmentLabels[p.target_segment] || p.target_segment || 'Всі'}</span>
            </div>
            ${p.description ? `<div class="proposal-card-desc">${escapeHtml(p.description)}</div>` : ''}
            <div class="proposal-card-meta">
                ${discountInfo ? `<span>${discountInfo}</span>` : ''}
                ${dateRange ? `<span>${dateRange}</span>` : ''}
                <span>${isExpired ? 'Закінчилась' : isActive ? 'Активна' : 'Неактивна'}</span>
            </div>
            <div class="proposal-card-actions" ${canAccess('promos.manage')?'':'hidden'}>
                <button class="btn-price-delete" onclick="deleteProposal(${p.id})" title="Видалити">✕</button>
            </div>
        </div>`;
    }).join('');
}

function showAddProposalForm() {
    const container = document.getElementById('proposalsList');
    if (!container) return;

    // Check if form already exists
    if (document.getElementById('proposalFormInline')) {
        document.getElementById('proposalFormInline')?.remove();
        return;
    }

    // Build options for discount codes select
    const codeOptions = discountCodes
        .filter(d => d.is_active)
        .map(d => `<option value="${d.id}">${escapeHtml(d.code)} — ${escapeHtml(d.name)}</option>`)
        .join('');

    const formHtml = `
    <div id="proposalFormInline" class="discount-add-form" style="margin-bottom:10px">
        <div class="discount-form-grid">
            <input type="text" id="propTitle" placeholder="Назва пропозиції">
            <input type="text" id="propDesc" placeholder="Опис (необ.)">
            <select id="propCodeId">
                <option value="">Без промокоду</option>
                ${codeOptions}
            </select>
            <select id="propSegment">
                <option value="all">Всі клієнти</option>
                <option value="new">Нові клієнти</option>
                <option value="loyal">Постійні</option>
                <option value="vip">VIP</option>
                <option value="at_risk">Під ризиком</option>
                <option value="birthday">Іменинники</option>
            </select>
            <input type="date" id="propStart" placeholder="Початок">
            <input type="date" id="propEnd" placeholder="Кінець">
            <input type="color" id="propColor" value="#10B981" style="height:38px">
        </div>
        <div class="discount-form-actions">
            <button onclick="submitNewProposal()" style="background:var(--primary);color:#fff">Створити</button>
            <button onclick="document.getElementById('proposalFormInline')?.remove()" style="background:var(--gray-100);color:var(--gray-600)">Скасувати</button>
        </div>
    </div>`;

    container.insertAdjacentHTML('beforebegin', formHtml);
}

let _submitProposalBusy = false;
async function submitNewProposal() {
    if (_submitProposalBusy) return;
    const title = document.getElementById('propTitle').value.trim();
    const description = document.getElementById('propDesc').value.trim() || null;
    const discount_code_id = parseInt(document.getElementById('propCodeId').value) || null;
    const target_segment = document.getElementById('propSegment').value;
    const start_date = document.getElementById('propStart').value || null;
    const end_date = document.getElementById('propEnd').value || null;
    const banner_color = document.getElementById('propColor').value;

    if (!title) {
        showNotification('Введіть назву пропозиції', 'error');
        return;
    }

    _submitProposalBusy = true;
    try {
        const result = await apiCreateProposal({ title, description, discount_code_id, target_segment, start_date, end_date, banner_color });
        if (result.id) {
            showNotification('Пропозицію створено', 'success');
            const form = document.getElementById('proposalFormInline');
            if (form) form.remove();
            loadProposals();
        } else {
            showNotification(result.error || 'Помилка створення', 'error');
        }
    } finally {
        _submitProposalBusy = false;
    }
}

async function deleteProposal(id) {
    if (!await confirmModal('Видалити цю пропозицію?', { type: 'danger', okText: 'Видалити' })) return;
    const result = await apiDeleteProposal(id);
    if (result.success) {
        showNotification('Пропозицію видалено', 'success');
        loadProposals();
    } else {
        showNotification(result.error || 'Помилка', 'error');
    }
}

// ==========================================
// API CALLS — New features (v19.9)
// ==========================================

async function apiCenterGoals() {
    try {
        const r = await fetch(`${API_BASE}/center/goals`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API goals error:', err); return { success: false }; }
}

async function apiSaveGoals(data) {
    try {
        const r = await fetch(`${API_BASE}/center/goals`, { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(data) });
        return await centerMutationJson(r, 'Не вдалося зберегти цілі');
    } catch (err) { console.error('API save goals error:', err); return centerApiFailure(err, 'Не вдалося зберегти цілі'); }
}

async function apiCenterBriefing() {
    try {
        const r = await fetch(`${API_BASE}/center/briefing`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API briefing error:', err); return { success: false }; }
}

async function apiAnimatorWorkload() {
    try {
        const r = await fetch(`${API_BASE}/stats/load?period=month`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API workload error:', err); return null; }
}

async function apiProgramPerformance() {
    try {
        const r = await fetch(`${API_BASE}/center/program-performance`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API program-performance error:', err); return { success: false }; }
}

async function apiSeasonalHeatmap() {
    try {
        const r = await fetch(`${API_BASE}/center/heatmap?months=6`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API heatmap error:', err); return { success: false }; }
}

async function apiSearchClients(search) {
    try {
        const url = search ? `${API_BASE}/center/clients?search=${encodeURIComponent(search)}` : `${API_BASE}/center/clients`;
        const r = await fetch(url, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API clients error:', err); return { success: false, clients: [] }; }
}

async function apiClientBookings(clientId) {
    try {
        const r = await fetch(`${API_BASE}/center/clients/${clientId}/bookings`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API client bookings error:', err); return { success: false, bookings: [] }; }
}

async function apiCrossSell() {
    try {
        const r = await fetch(`${API_BASE}/center/cross-sell`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API cross-sell error:', err); return { success: false }; }
}

async function apiProducts() {
    try {
        const r = await fetch(`${API_BASE}/products?active=true`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        const data = await r.json();
        return Array.isArray(data) ? data : (data.products || data.data || []);
    } catch (err) { console.error('API products error:', err); return null; }
}

async function apiReconciliation() {
    try {
        const r = await fetch(`${API_BASE}/center/reconciliation`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API reconciliation error:', err); return { success: false }; }
}

async function apiEventLog() {
    try {
        const r = await fetch(`${API_BASE}/center/event-log?limit=50`, { headers: getAuthHeaders(false) });
        if (!r.ok) throw new Error('API error');
        return await r.json();
    } catch (err) { console.error('API event-log error:', err); return { success: false, events: [] }; }
}

// ==========================================
// RENDER: REVENUE GOALS (v19.9)
// ==========================================

let centerGoals = null;

function renderGoals(goals, kpi) {
    const el = document.getElementById('goalsContent');
    if (!el) return;
    centerGoals = goals || null;

    const hasGoals = ['weeklyRevenue', 'weeklyBookings', 'monthlyRevenue', 'monthlyBookings']
        .some(key => Number(goals?.[key]) > 0);
    if (!hasGoals) {
        el.innerHTML = centerStateHtml('Цілі не задано', canManageCenterSettings
            ? 'Натисніть «Налаштувати», щоб поставити план на тиждень і місяць.'
            : 'План на тиждень і місяць задає керівник.');
        return;
    }

    const weekData = kpi ? kpi.week : { revenue: 0, bookings: 0 };
    const monthData = kpi ? kpi.month : { revenue: 0, bookings: 0 };

    const items = [
        { label: 'Виручка за тиждень', current: weekData.revenue, target: goals.weeklyRevenue, format: 'money' },
        { label: 'Бронювань за тиждень', current: weekData.bookings, target: goals.weeklyBookings, format: 'count' },
        { label: 'Виручка за місяць', current: monthData.revenue, target: goals.monthlyRevenue, format: 'money' },
        { label: 'Бронювань за місяць', current: monthData.bookings, target: goals.monthlyBookings, format: 'count' }
    ];

    el.innerHTML = '<div class="goals-grid">' + items.map(item => {
        if (!item.target || item.target <= 0) return '';
        const pct = Math.round((Number(item.current) || 0) / item.target * 100);
        const color = pct >= 80 ? 'green' : pct >= 50 ? 'yellow' : 'red';
        const currentFmt = item.format === 'money' ? formatPrice(item.current) : item.current;
        const targetFmt = item.format === 'money' ? formatPrice(item.target) : item.target;
        return `
        <div class="goal-card">
            <div class="goal-card-label">${item.label}</div>
            <div class="goal-progress-bar">
                <div class="goal-progress-fill ${color}" style="width:${Math.min(pct, 100)}%"></div>
                <div class="goal-progress-text">${pct}%</div>
            </div>
            <div class="goal-values"><span>${currentFmt}</span><strong>${targetFmt}</strong></div>
        </div>`;
    }).filter(Boolean).join('') + '</div>';
}

async function showGoalsForm() {
    const el = document.getElementById('goalsContent');
    if (!el || !canManageCenterSettings) return;
    // Ensure section is expanded so the form is visible
    const section = el.closest('.center-section');
    if (section && section.classList.contains('collapsed')) {
        section.classList.remove('collapsed');
    }
    if (document.getElementById('goalsFormInline')) {
        document.getElementById('goalsFormInline')?.remove();
        return;
    }
    // Loading replaces the block, so the stored goals must arrive before the form is drawn.
    await loadCenterSection('goalsSection');
    if (document.getElementById('goalsFormInline')) return;
    if (el.querySelector('.center-state.is-error')) return;
    const stored = key => Number(centerGoals?.[key]) > 0 ? Number(centerGoals[key]) : '';
    const html = `
    <div id="goalsFormInline" class="goals-form" style="margin-top:12px">
        <label>Виручка за тиждень, ₴<input type="number" min="0" id="goalWeekRev" value="${stored('weeklyRevenue')}"></label>
        <label>Бронювань за тиждень<input type="number" min="0" id="goalWeekBook" value="${stored('weeklyBookings')}"></label>
        <label>Виручка за місяць, ₴<input type="number" min="0" id="goalMonthRev" value="${stored('monthlyRevenue')}"></label>
        <label>Бронювань за місяць<input type="number" min="0" id="goalMonthBook" value="${stored('monthlyBookings')}"></label>
        <div class="goals-form-actions">
            <button onclick="saveGoals()" style="background:var(--primary);color:#fff">Зберегти</button>
            <button onclick="document.getElementById('goalsFormInline')?.remove()" style="background:var(--gray-100);color:var(--gray-600)">Скасувати</button>
        </div>
    </div>`;
    el.insertAdjacentHTML('beforeend', html);
}

async function saveGoals() {
    const data = {
        weeklyRevenue: readCenterWhole(document.getElementById('goalWeekRev'), true),
        weeklyBookings: readCenterWhole(document.getElementById('goalWeekBook'), true),
        monthlyRevenue: readCenterWhole(document.getElementById('goalMonthRev'), true),
        monthlyBookings: readCenterWhole(document.getElementById('goalMonthBook'), true)
    };
    if (Object.values(data).includes(null)) return;
    const result = await apiSaveGoals(data);
    if (result.success) {
        showNotification('Цілі збережено', 'success');
        document.getElementById('goalsFormInline')?.remove();
        loadGoals();
    } else {
        showNotification(result.error || 'Помилка збереження', 'error');
    }
}

// ==========================================
// RENDER: WEEKLY BRIEFING (v19.9)
// ==========================================

function renderBriefing(briefing) {
    const el = document.getElementById('briefingContent');
    if (!el) return;

    if (!briefing) {
        el.innerHTML = '<div class="center-empty">Немає даних для брифінгу</div>';
        return;
    }

    const dayNames = { 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 0: 'Нд' };
    const b = briefing.bookings;
    const t = briefing.tasks;

    // Schedule by day
    let scheduleHtml = '';
    if (b.byDay) {
        for (const [date, bookings] of Object.entries(b.byDay)) {
            const d = new Date(date + 'T12:00:00');
            const dayName = dayNames[d.getDay()] || '';
            const dayNum = d.getDate();
            const rev = bookings.filter(x => x.status === 'confirmed').reduce((s, x) => s + Math.round(Number(x.price || 0) * 100), 0) / 100;
            scheduleHtml += `
            <div class="briefing-day-row">
                <span class="briefing-day-name">${dayName} ${dayNum}</span>
                <span>${centerCount(bookings.length, 'бронювання', 'бронювання', 'бронювань')}</span>
                <span class="briefing-day-count">${formatPrice(rev)}</span>
            </div>`;
        }
    }

    // Alerts
    let alertsHtml = '';
    if (t.highPriority && t.highPriority.length > 0) {
        alertsHtml += `<div class="briefing-alert warning">&#9888; ${centerCount(t.highPriority.length, 'термінова задача', 'термінові задачі', 'термінових задач')}</div>`;
    }
    if (briefing.expiringDiscounts && briefing.expiringDiscounts.length > 0) {
        alertsHtml += `<div class="briefing-alert info">&#128276; ${centerCount(briefing.expiringDiscounts.length, 'промокод закінчується', 'промокоди закінчуються', 'промокодів закінчуються')} цього тижня</div>`;
    }
    if (b.preliminary > 0) {
        alertsHtml += `<div class="briefing-alert warning">&#128221; ${centerCount(b.preliminary, 'попереднє бронювання очікує', 'попередні бронювання очікують', 'попередніх бронювань очікують')} підтвердження</div>`;
    }

    // Staff schedule
    let staffHtml = '';
    if (briefing.staff && briefing.staff.length > 0) {
        const staffByDay = {};
        for (const s of briefing.staff) {
            const d = typeof s.date === 'string' ? s.date : s.date?.toISOString().split('T')[0];
            if (!staffByDay[d]) staffByDay[d] = [];
            staffByDay[d].push(s);
        }
        for (const [date, staff] of Object.entries(staffByDay).slice(0, 7)) {
            const d = new Date(date + 'T12:00:00');
            const dayName = dayNames[d.getDay()];
            staffHtml += `<div class="briefing-staff-row">
                <span style="font-weight:700">${dayName} ${d.getDate()}</span>
                <span>${staff.map(s => escapeHtml(s.name)).join(', ')}</span>
            </div>`;
        }
    }

    el.innerHTML = `
    <div class="briefing-grid">
        <div class="briefing-card">
            <div class="briefing-card-title">Бронювання тижня</div>
            <div style="display:flex;gap:16px;margin-bottom:8px;font-size:13px">
                <span><strong style="font-size:18px;color:#2E7D32">${b.total}</strong> ${centerPlural(b.total, 'бронювання', 'бронювання', 'бронювань')}</span>
                <span><strong style="font-size:18px;color:#2E7D32">${formatPrice(b.revenue)}</strong></span>
            </div>
            ${scheduleHtml || '<div style="color:var(--gray-400);font-size:12px">Немає бронювань</div>'}
        </div>
        <div class="briefing-card">
            <div class="briefing-card-title">Сповіщення</div>
            ${alertsHtml || '<div style="color:var(--gray-400);font-size:12px">Нічого термінового</div>'}
            <div style="margin-top:10px;font-size:12px;color:var(--gray-500)">
                Задачі команди на тиждень: відкритих <strong>${t.open}</strong> з <strong>${t.total}</strong>
            </div>
        </div>
        ${staffHtml ? `<div class="briefing-card">
            <div class="briefing-card-title">Аніматори на тижні</div>
            ${staffHtml}
        </div>` : ''}
    </div>`;
}

// ==========================================
// RENDER: ANIMATOR WORKLOAD (v19.9)
// ==========================================

function renderWorkload(loadData) {
    const el = document.getElementById('workloadContent');
    if (!el) return;

    if (!loadData) {
        el.innerHTML = centerStateHtml('Навантаження не завантажилось', 'Перевірте зв’язок і натисніть «Повторити».', 'error');
        return;
    }

    const animators = loadData?.animatorWorkload || [];
    if (!animators.length) {
        el.innerHTML = centerStateHtml('Немає даних про навантаження', 'За поточний місяць не знайдено підтверджених бронювань з аніматорами.');
        return;
    }

    const maxMins = Math.max(...animators.map(a => a.totalMinutes), 1);

    el.innerHTML = '<p class="center-block-note">За весь поточний місяць, разом із запланованими бронюваннями. Смужка порівнює з найзавантаженішим аніматором.</p><div class="workload-grid">' + animators.map(a => {
        const hours = Math.round(a.totalMinutes / 60 * 10) / 10;
        const pct = Math.round(a.totalMinutes / maxMins * 100);
        const color = '#3B82F6';
        return `
        <div class="workload-card" style="border-left-color:${color}">
            <div class="workload-card-name">${escapeHtml(a.animatorName)}</div>
            <div class="workload-card-stats">
                <div><strong>${a.bookingCount}</strong> ${centerPlural(a.bookingCount, 'бронювання', 'бронювання', 'бронювань')}</div>
                <div><strong>${hours.toLocaleString('uk-UA')}</strong> год</div>
            </div>
            <div class="workload-bar">
                <div class="workload-bar-fill" style="width:${pct}%;background:${color}"></div>
            </div>
        </div>`;
    }).join('') + '</div>';
}

// ==========================================
// ROOM AND ANIMATOR LOAD (current week)
// ==========================================

function centerLoadHours(minutes) {
    return (minutes / 60).toLocaleString('uk-UA', { maximumFractionDigits: 1 });
}

function centerLoadCard(title, note, rows, emptyText) {
    const bars = rows.map(row => `<div>
            <dt>${escapeHtml(row.name)}</dt>
            <dd><span class="center-load-track" aria-hidden="true"><i style="width:${Math.min(row.busyMinutes / row.availableMinutes * 100, 100).toFixed(1)}%"></i></span><b>${row.percent} %</b><small>${centerLoadHours(row.busyMinutes)} з ${centerLoadHours(row.availableMinutes)} год</small></dd>
        </div>`).join('');
    return `<div class="chart-card center-load-card">
        <h3>${escapeHtml(title)}</h3>
        <p class="center-block-note">${escapeHtml(note)}</p>
        ${rows.length ? `<dl class="center-load-bars">${bars}</dl>` : centerStateHtml(emptyText)}
    </div>`;
}

function renderWeekLoad(data) {
    const { rooms, animators } = data;
    const subtitle = [
        centerMoneyBusinessLabel({ activeContext: data.businessContext }),
        'уся команда',
        `пн–нд, ${centerMoneyDays(data)}, разом із майбутніми бронями`
    ].filter(Boolean).join(' · ');
    const notes = ['Рахуємо підтверджені й попередні броні, без скасованих.'];
    if (rooms.unlisted) notes.push(`Не враховано в кімнатах: ${rooms.unlisted} ${centerPlural(rooms.unlisted, 'бронь', 'броні', 'броней')}, бо кімнати немає в списку.`);
    if (animators.withoutShift) notes.push(`Не враховано в аніматорах: ${animators.withoutShift} ${centerPlural(animators.withoutShift, 'програма', 'програми', 'програм')}, бо в цей день у ведучого немає зміни аніматора.`);
    return `<p class="center-block-note">${escapeHtml(subtitle)}</p>
        <div class="center-load-grid">
            ${centerLoadCard('Кімнати й столи', 'Частка годин роботи парку, коли місце зайняте', rooms.rows, 'У списку немає кімнат')}
            ${centerLoadCard('Аніматори', 'Частка годин зміни, коли людина веде програму', animators.rows, 'На цей тиждень немає змін аніматорів')}
        </div>
        <p class="center-block-note">${escapeHtml(notes.join(' '))}</p>`;
}

async function loadWeekLoad() {
    const container = document.getElementById('weekLoadContent');
    if (!container) return;
    setContainerLoading('weekLoadContent', 'Рахуємо завантаження...');
    try {
        const response = await fetch(centerScopedApiUrl('/api/center/week-load'), { headers: getAuthHeaders(false) });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(`HTTP ${response.status}`);
        if (!data.available) {
            container.innerHTML = data.reason === 'visibility'
                ? centerStateHtml('Завантаження вам не показуємо', 'Вам видно лише частину броней, тому цифри були б неправильні.')
                : centerStateHtml('Завантаження рахуємо лише для парку', 'Для вибраного бізнесу в CRM немає годин роботи кімнат і змін аніматорів.');
            return;
        }
        container.innerHTML = renderWeekLoad(data);
    } catch (err) {
        console.error('Center week load failed', err);
        setContainerState('weekLoadContent', 'Завантаження кімнат і людей не відкрилось', 'Перевірте зв’язок і натисніть «Повторити».', 'error');
    }
}

// ==========================================
// RENDER: PROGRAM PERFORMANCE (v19.9)
// ==========================================

function renderProgramPerformance(data) {
    const el = document.getElementById('perfContent');
    if (!el) return;

    const programs = data?.programs || [];
    if (!programs.length) {
        el.innerHTML = centerStateHtml('Немає бронювань', 'З початку місяця ще не було бронювань із програмами.');
        return;
    }

    const catNames = { quest: 'Квест', animation: 'Анімація', show: 'Шоу', photo: 'Фото', masterclass: 'МК', pinata: 'Піньята', cake: 'Торт', menu: 'Меню', custom: 'Інше' };

    el.innerHTML = `<table class="perf-table">
        <thead><tr>
            <th>Програма</th>
            <th>Категорія</th>
            <th>Бронювань</th>
            <th>Виручка</th>
            <th>Середній чек</th>
            <th>Дітей у середньому</th>
            <th>Підтверджено</th>
            <th>Скасовано</th>
        </tr></thead>
        <tbody>${programs.map(p => {
            const conversionPct = p.total > 0 ? Math.round(p.confirmed / p.total * 100) : 0;
            const convClass = conversionPct >= 80 ? 'high' : conversionPct >= 50 ? 'medium' : 'low';
            return `<tr>
                <td style="font-weight:700">${escapeHtml(p.program_name)}</td>
                <td><span class="price-category-badge">${catNames[p.category] || escapeHtml(p.category) || '—'}</span></td>
                <td>${p.total} <span style="font-size:10px;color:var(--gray-400)">(${p.confirmed}✓)</span></td>
                <td style="font-weight:800;color:#2E7D32">${formatPrice(p.revenue)}</td>
                <td>${formatPrice(p.avg_price)}</td>
                <td>${p.avg_kids || '—'}</td>
                <td><span class="perf-conversion ${convClass}">${p.total > 0 ? `${conversionPct}%` : '—'}</span></td>
                <td>${Number(p.cancelled) || 0}</td>
            </tr>`;
        }).join('')}</tbody>
    </table>`;
}

// ==========================================
// RENDER: SEASONAL HEATMAP (v19.9)
// ==========================================

function renderHeatmap(data) {
    const el = document.getElementById('heatmapContent');
    if (!el) return;

    const entries = data?.heatmap || [];
    if (!entries.length) {
        el.innerHTML = centerStateHtml('Немає бронювань', 'За цей період бронювань ще не було.');
        return;
    }

    // Build a map of date -> count
    const countMap = {};
    let maxCount = 0;
    for (const e of entries) {
        const d = typeof e.date === 'string' ? e.date : e.date?.toISOString().split('T')[0];
        countMap[d] = e.count;
        if (e.count > maxCount) maxCount = e.count;
    }

    // Generate weeks grid covering the period
    const from = new Date(data.period.from + 'T12:00:00');
    const to = new Date(data.period.to + 'T12:00:00');

    // Start from Monday of the first week
    const startDate = new Date(from);
    const dow = startDate.getDay() || 7;
    startDate.setDate(startDate.getDate() - (dow - 1));

    const weeks = [];
    let currentWeek = [];
    const d = new Date(startDate);
    const monthLabels = [];
    let lastMonth = -1;

    while (d <= to || currentWeek.length > 0) {
        if (currentWeek.length === 7) {
            weeks.push(currentWeek);
            currentWeek = [];
        }
        if (d > to && currentWeek.length === 0) break;

        const dateStr = d.toISOString().split('T')[0];
        const count = countMap[dateStr] || 0;
        const level = count === 0 ? 0 : count <= maxCount * 0.25 ? 1 : count <= maxCount * 0.5 ? 2 : count <= maxCount * 0.75 ? 3 : 4;

        // Track month labels
        if (d.getMonth() !== lastMonth && d <= to) {
            monthLabels.push({ weekIdx: weeks.length, name: d.toLocaleString('uk-UA', { month: 'short' }) });
            lastMonth = d.getMonth();
        }

        const inRange = d >= from && d <= to;
        const rev = entries.find(e => {
            const ed = typeof e.date === 'string' ? e.date : e.date?.toISOString().split('T')[0];
            return ed === dateStr;
        });
        const revStr = canViewCenterRevenue && rev ? ` | ${formatPrice(rev.revenue)}` : '';

        currentWeek.push(inRange
            ? `<div class="heatmap-cell level-${level}" title="${formatDateShort(dateStr)}: ${centerCount(count, 'бронювання', 'бронювання', 'бронювань')}${revStr}"></div>`
            : `<div class="heatmap-cell" style="opacity:0.15"></div>`
        );
        d.setDate(d.getDate() + 1);
    }
    if (currentWeek.length > 0) {
        while (currentWeek.length < 7) currentWeek.push('<div class="heatmap-cell" style="opacity:0.15"></div>');
        weeks.push(currentWeek);
    }

    // Month labels row
    let monthHtml = '<div class="heatmap-months">';
    let labelPositions = monthLabels.map((ml, i) => {
        const nextIdx = i + 1 < monthLabels.length ? monthLabels[i + 1].weekIdx : weeks.length;
        const span = nextIdx - ml.weekIdx;
        return `<span class="heatmap-month-label" style="width:${span * 16}px">${ml.name}</span>`;
    });
    monthHtml += labelPositions.join('') + '</div>';

    el.innerHTML = `
    <div class="heatmap-container">
        ${monthHtml}
        <div class="heatmap-grid">
            ${weeks.map(w => `<div class="heatmap-week">${w.join('')}</div>`).join('')}
        </div>
    </div>
    <div class="heatmap-legend">
        <span>Менше</span>
        <div class="heatmap-legend-cell" style="background:var(--gray-100)"></div>
        <div class="heatmap-legend-cell" style="background:#D1FAE5"></div>
        <div class="heatmap-legend-cell" style="background:#6EE7B7"></div>
        <div class="heatmap-legend-cell" style="background:#10B981"></div>
        <div class="heatmap-legend-cell" style="background:#047857"></div>
        <span>Більше</span>
    </div>`;
}

// ==========================================
// RENDER: CLIENTS + HISTORY (v19.9)
// ==========================================

let centerClientLookupEnabled = false;
let centerClientRequest = 0;
let centerClientRows = [];

function initCenterClientLookup() {
    const sync = event => {
        centerClientRequest++;
        centerClientRows = [];
        const input = document.getElementById('clientSearchInput');
        if (input) input.value = '';
        document.getElementById('clientsContent')?.replaceChildren();
        const profile = document.getElementById('clientBookingsContent');
        profile?.replaceChildren();
        profile?.classList.add('hidden');

        const ready = event?.type !== 'crm:auth-cleared' && getPermissionLifecycle().status === 'ready';
        const useDirectory = ready && canOpenWorkspacePage('/customers');
        centerClientLookupEnabled = ready && !useDirectory && canOpenWorkspacePage('/center');
        document.getElementById('centerCustomersLink')?.classList.toggle('hidden', !useDirectory);
        document.getElementById('centerClientLookup')?.classList.toggle('hidden', !centerClientLookupEnabled);
    };
    for (const event of ['permissions:lifecycle', 'roleSwitched', 'crmBusinessProfileChanged',
        'crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crm:auth-cleared']) {
        window.addEventListener(event, sync);
    }
    sync();
}

function renderClients(clients, query = '') {
    const el = document.getElementById('clientsContent');
    if (!el) return;

    if (!clients || !clients.length) {
        el.innerHTML = query
            ? centerStateHtml('Нікого не знайдено', 'Перевірте ім’я або спробуйте частину номера телефону.')
            : '<div class="center-empty" style="padding:20px">Введіть ім\'я або телефон для пошуку</div>';
        return;
    }

    el.innerHTML = clients.map(c => {
        const initials = (c.name || '?').substring(0, 2).toUpperCase();
        const lastVisit = c.last_visit ? new Date(c.last_visit).toLocaleDateString('uk-UA') : '—';
        return `
        <div class="client-card" onclick="showClientProfile(${c.id})">
            <div class="client-card-avatar">${escapeHtml(initials)}</div>
            <div class="client-card-info">
                <div class="client-card-name">${escapeHtml(c.name || '—')}</div>
                <div class="client-card-meta">${escapeHtml(c.phone || '')} ${c.child_name ? '| Дитина: ' + escapeHtml(c.child_name) : ''}</div>
            </div>
            <div class="client-card-stats">
                ${canAccess('view_revenue') ? `<div class="revenue">${formatPrice(c.total_spent)}</div>` : ''}
                <div>${centerCount(c.total_bookings, 'бронювання', 'бронювання', 'бронювань')}</div>
                <div style="font-size:10px;color:var(--gray-400)">Останній візит: ${lastVisit}</div>
            </div>
        </div>`;
    }).join('');
}

async function searchClients() {
    if (!centerClientLookupEnabled) return;
    const request = ++centerClientRequest;
    centerClientRows = [];
    document.getElementById('clientsContent')?.replaceChildren();
    const profile = document.getElementById('clientBookingsContent');
    profile?.replaceChildren();
    profile?.classList.add('hidden');
    const query = document.getElementById('clientSearchInput')?.value.trim() || '';
    const data = await apiSearchClients(query);
    if (request !== centerClientRequest) return;
    if (!data || data.success === false) {
        setContainerState('clientsContent', 'Пошук не спрацював', 'Перевірте зв’язок і натисніть «Знайти» ще раз.', 'error');
        return;
    }
    centerClientRows = data.clients || [];
    renderClients(centerClientRows, query);
}

async function showClientProfile(clientId) {
    const client = centerClientRows.find(row => row.id === clientId);
    const el = document.getElementById('clientBookingsContent');
    if (!centerClientLookupEnabled || !client || !el) return;
    const request = ++centerClientRequest;
    el.classList.remove('hidden');
    el.innerHTML = '<div class="center-loading">Завантаження...</div>';
    const bookingsData = await apiClientBookings(clientId);
    if (request !== centerClientRequest) return;
    const bookingsFailed = !bookingsData || bookingsData.success === false;
    const bookings = bookingsData?.bookings || [];
    const viewRevenue = canAccess('view_revenue');

    const tierColor = { 'VIP': '#8B5CF6', 'Premium': '#F59E0B', 'Standard': '#3B82F6' };
    const tc = tierColor[client.loyalty_tier] || '#6B7280';

    let html = `
    <div class="client-profile">
        <div class="client-profile-header">
            <div class="client-profile-name">${escapeHtml(client.name)}</div>
            ${client.loyalty_tier ? `<span class="client-profile-tier" style="background:${tc}15;color:${tc}">${escapeHtml(client.loyalty_tier)}</span>` : ''}
        </div>
        <div class="client-profile-grid">
            <div class="client-profile-stat">
                <div class="client-profile-stat-label">Телефон</div>
                <div class="client-profile-stat-value">${escapeHtml(client.phone || '—')}</div>
            </div>
            <div class="client-profile-stat">
                <div class="client-profile-stat-label">Дитина</div>
                <div class="client-profile-stat-value">${escapeHtml(client.child_name || '—')}</div>
            </div>
            <div class="client-profile-stat">
                <div class="client-profile-stat-label">Бронювань</div>
                <div class="client-profile-stat-value">${client.total_bookings || 0}</div>
            </div>
            ${viewRevenue ? `<div class="client-profile-stat">
                <div class="client-profile-stat-label">Витрачено</div>
                <div class="client-profile-stat-value" style="color:#2E7D32">${formatPrice(client.total_spent)}</div>
            </div>` : ''}
            <div class="client-profile-stat">
                <div class="client-profile-stat-label">Перший візит</div>
                <div class="client-profile-stat-value">${client.first_visit ? new Date(client.first_visit).toLocaleDateString('uk-UA') : '—'}</div>
            </div>
            <div class="client-profile-stat">
                <div class="client-profile-stat-label">Останній візит</div>
                <div class="client-profile-stat-value">${client.last_visit ? new Date(client.last_visit).toLocaleDateString('uk-UA') : '—'}</div>
            </div>
        </div>
    </div>`;

    if (bookings.length > 0) {
        html += '<div style="font-size:12px;font-weight:700;margin-bottom:6px;color:var(--gray-600)">Історія бронювань</div>';
        html += bookings.map(b => {
            const dateTimeText = centerBookingDateTimeText(b);
            return `
            <div class="client-booking-row">
                <span class="client-booking-date">${escapeHtml(dateTimeText)}</span>
                <span class="client-booking-program">${escapeHtml(b.program_name)}</span>
                ${viewRevenue ? `<span class="client-booking-price">${formatPrice(b.price)}</span>` : ''}
                <span class="client-booking-status ${escapeHtml(b.status)}">${escapeHtml(centerBookingStatusLabel(b.status))}</span>
            </div>`;
        }).join('');
    } else if (bookingsFailed) {
        html += centerStateHtml('Історія бронювань не завантажилась', 'Натисніть на клієнта ще раз.', 'error');
    } else {
        html += '<div class="center-empty" style="padding:12px">Немає бронювань</div>';
    }

    el.innerHTML = html;
}

// ==========================================
// RENDER: CROSS-SELL (v19.9)
// ==========================================

function renderCrossSell(data) {
    const el = document.getElementById('crossSellContent');
    if (!el) return;

    const combos = data?.combos || [];

    if (!combos.length) {
        el.innerHTML = centerStateHtml('Пар поки немає', 'Блок з’явиться, коли клієнти замовлять кілька програм на один день.');
        return;
    }

    let html = '<div class="cross-sell-grid">';

    if (combos.length) {
        html += '<div><div style="font-size:12px;font-weight:700;margin-bottom:8px;color:var(--gray-600)">Популярні комбінації</div>';
        html += combos.slice(0, 8).map(c => `
        <div class="combo-card">
            <div class="combo-count">${c.combo_count}</div>
            <div class="combo-programs">
                <span style="font-weight:700">${escapeHtml(c.program_a)}</span>
                <span class="combo-plus">+</span>
                <span style="font-weight:700">${escapeHtml(c.program_b)}</span>
            </div>
        </div>`).join('');
        html += '</div>';
    }

    html += '</div>';
    el.innerHTML = html;
}

// ==========================================
// RENDER: FULL CATALOG (v19.9)
// ==========================================

function renderCatalog(products) {
    const el = document.getElementById('catalogContent');
    const tabsEl = document.getElementById('catalogTabs');
    if (!el) return;

    catalogProducts = products || [];
    if (!catalogProducts.length) {
        el.innerHTML = '<div class="center-empty">Немає активних програм</div>';
        return;
    }

    // Build category tabs
    const categories = [...new Set(catalogProducts.map(p => p.category))].filter(Boolean);
    const catNames = { quest: 'Квести', animation: 'Анімація', show: 'Шоу', photo: 'Фото', masterclass: 'Майстер-класи', pinata: 'Піньяти', cake: 'Торти', menu: 'Меню', custom: 'Інше' };

    if (tabsEl) {
        tabsEl.innerHTML = `
            <button class="catalog-filter-tab ${catalogFilter === 'all' ? 'active' : ''}" onclick="filterCatalog('all')">Всі</button>
            ${categories.map(c => `<button class="catalog-filter-tab ${catalogFilter === c ? 'active' : ''}" onclick="filterCatalog('${c}')">${catNames[c] || escapeHtml(c)}</button>`).join('')}
        `;
    }

    const filtered = catalogFilter === 'all' ? catalogProducts : catalogProducts.filter(p => p.category === catalogFilter);

    el.innerHTML = '<div class="catalog-grid">' + filtered.map(p => {
        const icon = p.icon || (catNames[p.category] ? '' : '');
        const dur = p.duration ? `${p.duration} хв` : '';
        const hosts = p.hosts ? `${p.hosts} анім.` : '';
        const kids = p.kidsCapacity || p.kids_capacity || '';
        const age = p.ageRange || p.age_range || '';
        const meta = [dur, hosts, kids, age].filter(Boolean).join(' | ');
        const priceVal = p.isPerChild || p.is_per_child ? `${formatCatalogPrice(p.price)}/дит` : formatCatalogPrice(p.price);
        return `
        <div class="catalog-card">
            <div class="catalog-card-icon">${icon}</div>
            <div class="catalog-card-info">
                <div class="catalog-card-name">${escapeHtml(p.name)}</div>
                <div class="catalog-card-meta">${meta}</div>
            </div>
            <div class="catalog-card-price">${priceVal}</div>
        </div>`;
    }).join('') + '</div>';
}

function filterCatalog(cat) {
    catalogFilter = cat;
    renderCatalog(catalogProducts);
}

// ==========================================
// RENDER: FINANCIAL RECONCILIATION (v19.9)
// ==========================================

function renderReconciliation(data) {
    const el = document.getElementById('reconciliationContent');
    if (!el) return;

    if (data?.available === false && data.reason === 'visibility') {
        el.textContent = 'Звірка потребує доступу до всіх бронювань вибраного бізнесу.';
        return;
    }
    if (!data || !data.reconciliation) {
        el.innerHTML = '<div class="center-empty">Немає даних для звірки</div>';
        return;
    }

    const r = data.reconciliation;
    const b = r.bookings || {};
    const p = r.payments || {};
    const visibleNumber = value => {
        if (!canViewCenterRevenue) return null;
        const number = typeof value === 'string' && value.trim() ? Number(value) : value;
        return Number.isFinite(number) ? number : null;
    };
    const price = value => value === null ? '—' : formatPrice(value);
    const revenue = visibleNumber(b.confirmed_revenue);
    const received = visibleNumber(p.total_income);
    const gap = revenue === null || received === null ? null : visibleNumber(r.gap);
    const percent = visibleNumber(r.gapPercent);
    let gapClass = '';
    let gapText = '<span>Різниця: <strong>—</strong></span>';
    if (gap !== null) {
        if (gap === 0) gapClass = 'ok';
        else if (percent !== null) gapClass = Math.abs(percent) <= 20 ? 'warn' : 'danger';
        const icon = { ok: '&#10004;', warn: '&#9888;', danger: '&#10060;' }[gapClass] || '';
        const ratio = revenue > 0 && percent !== null ? ` (${percent}%)` : '';
        const direction = gap > 0 ? 'Вартість бронювань вища' : gap < 0 ? 'Надходження вищі' : 'Збігається';
        gapText = `<span>${icon} Різниця: <strong>${formatPrice(Math.abs(gap))}</strong>${ratio}</span>
            <span style="font-size:11px">${direction}</span>`;
    }

    el.innerHTML = `
    <div class="recon-grid">
        <div class="recon-card">
            <div class="recon-card-label">Бронювання (підтверджені)</div>
            <div class="recon-card-value positive">${price(revenue)}</div>
            <div class="recon-card-sub">підтверджено ${b.confirmed} з ${b.total_bookings}</div>
        </div>
        <div class="recon-card">
            <div class="recon-card-label">Фактичні надходження</div>
            <div class="recon-card-value positive">${price(received)}</div>
            <div class="recon-card-sub">${centerCount(p.income_count, 'операція', 'операції', 'операцій')}</div>
        </div>
        <div class="recon-card">
            <div class="recon-card-label">Витрати</div>
            <div class="recon-card-value negative">${price(visibleNumber(p.total_expense))}</div>
            <div class="recon-card-sub">${centerCount(p.expense_count, 'операція', 'операції', 'операцій')}</div>
        </div>
    </div>
    <div class="recon-gap-bar ${gapClass}">${gapText}</div>
    <p class="recon-card-sub">Бронювання враховано за датою події, кошти — за датою надходження або повернення. Різниця може включати передоплати й інші доходи.</p>`;
}

// ==========================================
// RENDER: EVENT TIMELINE (v19.9)
// ==========================================

function centerBookingStatusLabel(status) {
    return { confirmed: 'підтверджено', preliminary: 'попереднє', cancelled: 'скасовано' }[status] || 'статус невідомий';
}

const CENTER_EVENT_LABELS = Object.freeze({
        create: '📅 Створено бронювання', edit: '✏️ Змінено бронювання',
        delete: '🗑️ Видалено', permanent_delete: '💥 Видалено назавжди',
        shift: '🔄 Перенесено', status_change: '📊 Статус змінено',
        undo_create: '↩️ Скасовано створення', undo_delete: '↩️ Відновлено',
        undo_edit: '↩️ Скасовано зміну', undo_shift: '↩️ Скасовано перенос',
        afisha_create: '🎭 Афіша створена', afisha_edit: '🎭 Афіша змінена',
        afisha_move: '🎭 Афіша перенесена', afisha_delete: '🎭 Афіша видалена',
        tasks_generated: '📋 Завдання створені', automation_triggered: '🤖 Автоматизація',
        certificate_create: '📄 Сертифікат видано', certificate_batch: '📦 Пакет сертифікатів',
        certificate_used: '✅ Сертифікат використано', certificate_revoked: '❌ Сертифікат анульовано',
        certificate_edit: '✏️ Сертифікат змінено', certificate_deleted: '🗑️ Сертифікат видалено',
        certificate_delete: '🗑️ Сертифікат видалено', certificate_blocked: '🔒 Сертифікат заблоковано',
        certificate_expired: '⏰ Сертифікат прострочено',
        contractor_response: '🤝 Відповідь підрядника',
        line_create: '➕ Аніматор доданий', line_delete: '➖ Аніматор видалений',
        line_rename: '✏️ Аніматор перейменований',
        afisha_import: '🎭 Афіша завантажена списком', afisha_birthday_slot: '🎂 Слот привітання в афіші',
        afisha_month_cleanup: '🎭 Афіша місяця очищена', afisha_move_line: '🎭 Подія афіші на іншому ведучому',
        afisha_tl_update: '🎭 Подія афіші змінена на таймлайні',
        afisha_material_create: '🎭 Матеріал афіші додано', afisha_material_upload: '🎭 Файл афіші завантажено',
        afisha_material_delete: '🎭 Матеріал афіші видалено',
        booking_substitution_assigned: '👥 Призначено заміну ведучого', booking_substitution_restored: '👥 Повернуто основного ведучого',
        inbox_substitution_assigned: '💬 Призначено заміну у вхідних', inbox_substitution_restored: '💬 Заміну у вхідних завершено',
        timeline_promotion_create: '🏷️ Акцію створено', timeline_promotion_edit: '🏷️ Акцію змінено'
});

// An action without a translation is still readable: no raw code is shown as if it were a name.
function centerEventLabel(action) {
    const code = String(action || '');
    if (CENTER_EVENT_LABELS[code]) return CENTER_EVENT_LABELS[code];
    if (/delete|remove/.test(code)) return '🗑️ Запис видалено';
    if (/create|add|upload/.test(code)) return '➕ Запис створено';
    if (/edit|update|change|move/.test(code)) return '✏️ Запис змінено';
    return 'Інша дія в CRM';
}

function renderEventLog(data) {
    const el = document.getElementById('eventLogContent');
    if (!el) return;

    const events = data?.events || [];
    if (!events.length) {
        el.innerHTML = centerStateHtml('Записів немає', 'Тут з’являються дії працівників у CRM.');
        return;
    }
    const actionClasses = {
        create: 'create', edit: 'edit', delete: 'delete', permanent_delete: 'delete',
        shift: 'edit', status_change: 'edit',
        undo_create: 'edit', undo_delete: 'create', undo_edit: 'edit', undo_shift: 'edit',
        afisha_create: 'create', afisha_edit: 'edit', afisha_move: 'edit', afisha_delete: 'delete',
        certificate_create: 'create', certificate_used: 'create',
        certificate_revoked: 'delete', certificate_deleted: 'delete', certificate_delete: 'delete'
    };

    el.innerHTML = '<div class="event-timeline">' + events.slice(0, 50).map(e => {
        const label = centerEventLabel(e.action);
        const cls = actionClasses[e.action] || 'edit';
        const time = e.timestamp ? new Date(e.timestamp).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

        const details = buildEventDetails(e);

        return `
        <div class="event-row">
            <div class="event-dot ${cls}"></div>
            <div class="event-info">
                <div class="event-info-action">${label} <span style="font-weight:400;opacity:0.7">— ${escapeHtml(!e.user || e.user === 'system' ? 'система' : e.user)}</span></div>
                ${details ? `<div class="event-info-details">${details}</div>` : ''}
            </div>
            <div class="event-time">${time}</div>
        </div>`;
    }).join('') + '</div>';
}

function buildEventDetails(e) {
    const d = e.data || {};
    const action = String(e.action || '');

    // Booking actions
    if (['create', 'edit', 'delete', 'permanent_delete', 'shift', 'status_change',
         'undo_create', 'undo_delete', 'undo_edit', 'undo_shift'].includes(action)) {
        const parts = [];
        const name = d.label || d.programName || d.program_name || d.programCode || '';
        if (d.id) parts.push(`<b>${escapeHtml(d.id)}</b>`);
        if (name) parts.push(escapeHtml(name));
        if (d.room) parts.push(escapeHtml(d.room));
        if (d.date && d.time) parts.push(escapeHtml(`${d.date} ${d.time}`));
        else if (d.date) parts.push(escapeHtml(d.date));
        if (action === 'status_change' && d.status) parts.push(`→ ${centerBookingStatusLabel(d.status)}`);
        if (action === 'shift' && d.newDate) parts.push(escapeHtml(`→ ${d.newDate} ${d.newTime || ''}`));
        return parts.join(' · ');
    }

    // Afisha actions
    if (action.startsWith('afisha_')) {
        const parts = [];
        if (d.title) parts.push(`<b>${escapeHtml(d.title)}</b>`);
        const type = { event: 'подія', birthday: 'день народження', regular: 'регулярна подія' }[d.type];
        if (type) parts.push(type);
        if (d.date && d.time) parts.push(escapeHtml(`${d.date} ${d.time}`));
        else if (d.date) parts.push(escapeHtml(d.date));
        if (action === 'afisha_move' && d.from && d.to) {
            parts.push(`${escapeHtml(d.from)} → ${escapeHtml(d.to)}`);
        }
        return parts.join(' · ');
    }

    // Certificate actions
    if (action.startsWith('certificate_')) {
        const parts = [];
        if (d.certCode) parts.push(`<b>${escapeHtml(d.certCode)}</b>`);
        if (d.displayValue) parts.push(escapeHtml(d.displayValue));
        if (d.typeText) parts.push(escapeHtml(d.typeText));
        if (action === 'certificate_batch' && d.quantity) parts.push(`${d.quantity} шт.`);
        return parts.join(' · ');
    }

    // Automation/tasks
    if (action === 'automation_triggered') {
        return `${escapeHtml(d.rule_name || '')} → ${escapeHtml(d.booking_id || '')}`;
    }
    if (action === 'tasks_generated') {
        return `${escapeHtml(d.title || '')} — ${centerCount(d.count, 'завдання', 'завдання', 'завдань')}`;
    }

    // Fallback — show all meaningful fields
    const parts = [];
    if (d.id) parts.push(`#${d.id}`);
    if (d.label || d.title || d.name) parts.push(escapeHtml(d.label || d.title || d.name));
    if (d.room) parts.push(d.room);
    if (d.date) parts.push(d.date);
    return parts.join(' · ');
}

// ==========================================
// SEND REPORT TO TELEGRAM (v19.8)
// ==========================================

async function sendReportToTelegram() {
    try {
        showNotification('Надсилання звіту в Telegram...', '');
        const response = await fetch(`${API_BASE}/shifts/daily-digest`, { headers: getAuthHeaders(false) });
        const data = await response.json();
        const { bookings, tasks } = data.delivery || {};
        if (data.partial === true) {
            const detail = bookings === 'sent'
                ? 'Бронювання надіслано. Доставку задач не підтверджено.'
                : 'Задачі надіслано. Доставку бронювань не підтверджено.';
            showNotification('Звіт надіслано частково. ' + detail, 'warning');
        } else if (response.ok && data.success === true && bookings === 'sent'
            && (tasks === 'sent' || tasks === 'not_required')) {
            showNotification(`Звіт надіслано! Бронювань: ${data.bookings}, задач: ${data.tasks}`, 'success');
        } else if (bookings === 'no_chat' || tasks === 'no_chat') {
            showNotification('Чат Telegram не налаштовано. Перевірте налаштування звіту.', 'error');
        } else {
            showNotification('Telegram не підтвердив доставку звіту. Перевірте чат.', 'error');
        }
    } catch (err) {
        console.error('Send report error:', err);
        showNotification('Помилка надсилання звіту', 'error');
    }
}

// ==========================================
// RENDER: OPERATIONS CENTER
// ==========================================

function opsItems(value) {
    return Array.isArray(value) ? value : [];
}

function opsText(value, fallback = '—') {
    const text = String(value || '').trim();
    return text || fallback;
}

function opsMoney(value) {
    const amount = Number(value || 0);
    return amount.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 }) + ' грн';
}

function opsBadge(label, tone = 'info') {
    return `<span class="center-ops-badge is-${escapeHtml(tone)}">${escapeHtml(label || '—')}</span>`;
}

function opsRowMeta(parts) {
    const safe = (parts || []).map(part => opsText(part, '')).filter(Boolean);
    return safe.length ? `<div class="center-ops-row-meta">${safe.map(escapeHtml).join(' · ')}</div>` : '';
}

function renderOpsEmpty(title, detail = '') {
    return `<div class="center-ops-empty"><strong>${escapeHtml(title)}</strong>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}</div>`;
}

function renderOpsSummaryTile(label, value, detail = '', tone = 'info') {
    return `<div class="center-ops-summary-item is-${escapeHtml(tone)}">
        <span>${escapeHtml(label)}</span>
        <strong>${Number(value || 0)}</strong>
        ${detail ? `<small>${escapeHtml(detail)}</small>` : ''}
    </div>`;
}

function opsBookingHref(bookingId) {
    return `/?open=booking-details&booking=${encodeURIComponent(bookingId)}`;
}

const OPS_REPORT_STATUS = Object.freeze({
    new: 'новий', draft: 'чернетка', submitted: 'подано', in_review: 'на перевірці', processed: 'опрацьовано',
    approved: 'погоджено', rejected: 'відхилено', pending: 'чекає рішення', none: 'без рішення', archived: 'в архіві'
});
const OPS_TASK_PRIORITY = Object.freeze({ critical: 'критична', urgent: 'термінова', high: 'важлива' });

function renderOpsIssue(issue = {}) {
    const ref = issue.ref || {};
    const action = ref.staffId
        ? `<a href="/hr?employee=${encodeURIComponent(ref.staffId)}" class="center-ops-link">HR</a>`
        : ref.reportId
            ? `<a href="/reports?reportId=${encodeURIComponent(ref.reportId)}" class="center-ops-link">Звіт</a>`
            : ref.bookingId
                ? `<a href="${opsBookingHref(ref.bookingId)}" class="center-ops-link">Бронювання</a>`
                : ref.taskId
                    ? `<a href="${TaskLinks.taskUrl(ref.taskId, ref)}" class="center-ops-link">Задача</a>`
                    : '';
    return `<div class="center-ops-row center-ops-row--issue is-${escapeHtml(issue.severity || 'info')}">
        <div class="center-ops-row-main">
            <strong>${escapeHtml(issue.title || 'Питання без назви')}</strong>
            ${opsRowMeta([issue.detail])}
        </div>
        ${action}
    </div>`;
}

function renderOpsBooking(booking = {}) {
    const isPreliminary = booking.status === 'preliminary';
    const paymentTone = canViewCenterRevenue && Number(booking.debtAmount || 0) > 0 ? 'warning' : 'ok';
    const paymentLabel = canViewCenterRevenue ? (Number(booking.debtAmount || 0) > 0 ? `борг ${opsMoney(booking.debtAmount)}` : 'оплачено') : null;
    return `<div class="center-ops-row">
        <div class="center-ops-time">${escapeHtml(booking.time || '—')}</div>
        <div class="center-ops-row-main">
            <strong>${escapeHtml(booking.programName || booking.label || booking.id)}</strong>
            ${opsRowMeta([booking.room, booking.clientName])}
        </div>
        <div class="center-ops-row-tags">
            ${paymentLabel ? opsBadge(paymentLabel, paymentTone) : ''}
            ${isPreliminary ? opsBadge('не підтверджено', 'warning') : opsBadge('підтверджено', 'ok')}
        </div>
        <div class="center-ops-actions">
            ${booking.customerPhone ? `<a href="tel:${escapeHtml(booking.customerPhone)}" class="center-ops-link">Дзвінок</a>` : ''}
            ${isPreliminary ? `<button type="button" class="center-ops-link center-ops-link--button" onclick="confirmOperationsBooking('${escapeHtml(booking.id)}', this)">Підтвердити</button>` : ''}
            <a href="/staff?scheduleDate=${encodeURIComponent(booking.date || '')}" class="center-ops-link">Графік</a>
        </div>
    </div>`;
}

function renderOpsShift(shift = {}) {
    const attendance = shift.attendance || {};
    const actual = [shift.actualArrival, shift.actualLeave].filter(Boolean).join('-');
    return `<div class="center-ops-row">
        <div class="center-ops-avatar">${escapeHtml(String(shift.name || '?').slice(0, 2).toUpperCase())}</div>
        <div class="center-ops-row-main">
            <strong>${escapeHtml(shift.name || 'Працівник')}</strong>
            ${opsRowMeta([shift.position || shift.roleType, `${shift.plannedStart || '—'}-${shift.plannedEnd || '—'}`, actual ? `факт ${actual}` : 'факт ще не зафіксовано'])}
        </div>
        <div class="center-ops-row-tags">
            ${opsBadge(attendance.label || 'заплановано', attendance.severity || 'info')}
        </div>
        <a href="/hr?employee=${encodeURIComponent(shift.staffId || '')}" class="center-ops-link">HR</a>
    </div>`;
}

function renderOpsTask(task = {}) {
    return `<div class="center-ops-row ${task.isOverdue ? 'is-critical' : ''}">
        <div class="center-ops-row-main">
            <strong>${escapeHtml(task.title || 'Задача')}</strong>
            ${opsRowMeta([OPS_TASK_PRIORITY[task.priority], task.assignedTo || 'без відповідального', task.deadline ? formatDateTime(task.deadline) : (task.date ? formatDateShort(task.date) : '')])}
        </div>
        ${opsBadge(task.isOverdue ? 'прострочена' : (CENTER_TASK_STATUS[task.status] || 'відкрита'), task.isOverdue ? 'critical' : 'info')}
        <a href="${TaskLinks.taskUrl(task.id, { businessContext: task.businessContext || task.business_context })}" class="center-ops-link">Відкрити</a>
    </div>`;
}

function renderOpsReport(report = {}) {
    const tone = report.approvalStatus === 'rejected' ? 'critical' : report.approvalStatus === 'approved' ? 'ok' : 'warning';
    return `<div class="center-ops-row">
        <div class="center-ops-row-main">
            <strong>Звіт #${escapeHtml(report.id || '')}</strong>
            ${opsRowMeta([report.category || report.type, report.submittedBy, report.createdAt ? formatDateTime(report.createdAt) : ''])}
        </div>
        <div class="center-ops-row-tags">
            ${opsBadge(OPS_REPORT_STATUS[report.status || 'new'] || 'в роботі', 'info')}
            ${opsBadge(OPS_REPORT_STATUS[report.approvalStatus || 'none'] || 'без рішення', tone)}
        </div>
        <a href="/reports?reportId=${encodeURIComponent(report.id || '')}" class="center-ops-link">Звіт</a>
    </div>`;
}

function renderOpsTimelineEvent(event = {}) {
    const isHistory = event.type === 'history';
    const title = isHistory ? centerEventLabel(event.title) : (event.title || 'Подія');
    const detail = isHistory && event.detail === 'system' ? 'система' : event.detail;
    return `<div class="center-ops-row center-ops-row--timeline">
        <div class="center-ops-time">${escapeHtml(event.time || '—')}</div>
        <div class="center-ops-row-main">
            <strong>${escapeHtml(title)}</strong>
            ${opsRowMeta([detail, isHistory ? '' : centerBookingStatusLabel(event.status)])}
        </div>
        ${event.bookingId ? `<a href="${opsBookingHref(event.bookingId)}" class="center-ops-link">Бронювання</a>` : ''}
    </div>`;
}

function renderOpsNotes(notes = []) {
    if (!notes.length) return renderOpsEmpty('Нотаток передачі зміни немає');
    return notes.map(note => `<div class="center-ops-note">
        <strong>${escapeHtml(note.author || note.by || 'Зміна')}</strong>
        <span>${escapeHtml(note.text || note.note || '')}</span>
        ${note.createdAt ? `<small>${escapeHtml(formatDateTime(note.createdAt))}</small>` : ''}
    </div>`).join('');
}

function renderOpsList(items, renderer, emptyTitle, emptyDetail = '') {
    const list = opsItems(items);
    return list.length ? list.map(renderer).join('') : renderOpsEmpty(emptyTitle, emptyDetail);
}

// A quiet morning can list a no-show for the whole team: keep the rest of the shift on screen.
const CENTER_OPS_VISIBLE_ISSUES = 8;

function renderOpsIssues(items) {
    const list = opsItems(items);
    if (list.length <= CENTER_OPS_VISIBLE_ISSUES + 2) return renderOpsList(list, renderOpsIssue, 'Критичних питань немає');
    const rest = list.slice(CENTER_OPS_VISIBLE_ISSUES);
    return `${list.slice(0, CENTER_OPS_VISIBLE_ISSUES).map(renderOpsIssue).join('')}
        <details class="center-ops-more">
            <summary>Показати ще ${rest.length}</summary>
            ${rest.map(renderOpsIssue).join('')}
        </details>`;
}

function renderOperationsCenter(data) {
    const container = document.getElementById('operationsCenter');
    if (!container) return;
    if (!data?.success) {
        setContainerState('operationsCenter', 'Не вдалося завантажити зміну', 'Перевірте зв’язок і натисніть «Повторити».', 'error');
        return;
    }
    const counts = data.counts || {};
    const incidents = opsItems(data.incidents);
    const blockerTone = Number(counts.incidents || 0) > 0 ? 'warning' : 'ok';
    const generated = data.generatedAt ? formatDateTime(data.generatedAt) : '—';

    container.innerHTML = `<div class="center-ops-shell">
        <div class="center-ops-head">
            <div>
                <h2>Зміна сьогодні</h2>
                <p>${escapeHtml(data.date ? formatDateShort(data.date) : '')} · оновлено ${escapeHtml(generated)}</p>
            </div>
            <div class="center-ops-head-actions">
                <a href="/staff" class="center-ops-link">Графік</a>
                <a href="${window.CrmTaskEntry?.href?.('/tasks?source=center-ops') || '/tasks?source=center-ops'}" class="center-ops-link">Інцидент</a>
                <a href="/reports" class="center-ops-link">Фінзвіти команди</a>
                <button type="button" class="center-ops-link center-ops-link--button" onclick="loadOperationsCenter({ force: true })">Оновити</button>
            </div>
        </div>

        <div class="center-ops-summary">
            ${renderOpsSummaryTile('Бронювання', counts.bookings, 'сьогодні', 'info')}
            ${renderOpsSummaryTile('На зміні', counts.onShiftNow, `${counts.activeShifts || 0} заплановано`, 'ok')}
            ${renderOpsSummaryTile('Запізнення', counts.lateStaff, 'потрібна реакція', counts.lateStaff ? 'warning' : 'ok')}
            ${renderOpsSummaryTile('Невихід', counts.noShowStaff, 'критично', counts.noShowStaff ? 'critical' : 'ok')}
            ${renderOpsSummaryTile('Оплати', counts.pendingPayments, 'до контролю', counts.pendingPayments ? 'warning' : 'ok')}
            ${renderOpsSummaryTile('Потребує уваги', counts.incidents, 'критичні питання', blockerTone)}
        </div>

        <div class="center-ops-grid">
            <section class="center-ops-panel center-ops-panel--wide">
                <div class="center-ops-panel-title">
                    <strong>Критичні питання</strong>
                    ${opsBadge(`${incidents.length}`, blockerTone)}
                </div>
                <div class="center-ops-list">${renderOpsIssues(incidents)}</div>
            </section>

            <section class="center-ops-panel">
                <div class="center-ops-panel-title"><strong>Хто зараз на зміні</strong></div>
                <div class="center-ops-list">${renderOpsList(data.onShiftNow, renderOpsShift, 'Зараз немає активної зміни')}</div>
            </section>

            <section class="center-ops-panel">
                <div class="center-ops-panel-title"><strong>Бронювання</strong></div>
                <div class="center-ops-list">${renderOpsList(data.bookings, renderOpsBooking, 'Бронювань на сьогодні немає')}</div>
            </section>

            <section class="center-ops-panel">
                <div class="center-ops-panel-title"><strong>Що відбувалося сьогодні</strong></div>
                <div class="center-ops-list">${renderOpsList(data.timelineEvents, renderOpsTimelineEvent, 'Подій ще немає')}</div>
            </section>

            <section class="center-ops-panel">
                <div class="center-ops-panel-title"><strong>Відкриті задачі</strong></div>
                <div class="center-ops-list">${renderOpsList(data.openTasks, renderOpsTask, 'Операційних задач немає')}</div>
            </section>

            <section class="center-ops-panel">
                <div class="center-ops-panel-title"><strong>Звіти на перевірку</strong></div>
                <div class="center-ops-list">${renderOpsList(data.pendingReports, renderOpsReport, 'Немає звітів на перевірку')}</div>
            </section>

            <section class="center-ops-panel center-ops-panel--wide">
                <div class="center-ops-panel-title">
                    <strong>Передача зміни</strong>
                    <a href="${window.CrmTaskEntry?.href?.('/tasks?source=center-ops&kind=handover') || '/tasks?source=center-ops&kind=handover'}" class="center-ops-link">Нова нотатка</a>
                </div>
                <div class="center-ops-notes">${renderOpsNotes(opsItems(data.handoverNotes))}</div>
            </section>
        </div>
    </div>`;
}

async function loadOperationsCenter(options = {}) {
    const container = document.getElementById('operationsCenter');
    if (!container) return;
    if (operationsLoading) return;
    if (operationsData && !options.force) {
        renderOperationsCenter(operationsData);
        return;
    }
    operationsLoading = true;
    setContainerLoading('operationsCenter', 'Оновлюємо стан зміни...');
    const data = await apiCenterOperationsToday();
    operationsLoading = false;
    if (!data || !data.success) {
        setContainerState('operationsCenter', 'Не вдалося завантажити зміну', 'Перевірте зв’язок і натисніть «Повторити».', 'error');
        container.insertAdjacentHTML('beforeend', '<button type="button" class="btn-center-action" onclick="loadOperationsCenter({ force: true })">Повторити</button>');
        return;
    }
    operationsData = data;
    renderOperationsCenter(data);
}

async function confirmOperationsBooking(id, button) {
    if (!id) return;
    const oldText = button?.textContent;
    if (button) {
        button.disabled = true;
        button.textContent = '...';
    }
    try {
        const response = await fetch(`${API_BASE}/bookings/${encodeURIComponent(id)}/confirm`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ source: 'center_operations' })
        });
        const result = await centerMutationJson(response, 'Не вдалося підтвердити бронювання');
        if (!result.success) throw new Error(result.error || 'confirm failed');
        if (typeof showNotification === 'function') showNotification('Бронювання підтверджено', 'success');
        await loadOperationsCenter({ force: true });
    } catch (err) {
        console.error('Operations confirm booking error:', err);
        if (typeof showNotification === 'function') showNotification('Не вдалося підтвердити бронювання', 'error');
        if (button) {
            button.disabled = false;
            button.textContent = oldText || 'Підтвердити';
        }
    }
}

window.loadOperationsCenter = loadOperationsCenter;
window.confirmOperationsBooking = confirmOperationsBooking;
window.addEventListener('center:tab-change', event => {
    if (event.detail?.tab === 'operations') loadOperationsCenter();
    // Opened straight on another tab, the overview was hidden at start and never loaded.
    if (event.detail?.tab === 'overview' && canOpenCenterPage) void loadInitiallyVisibleCenterSections();
});

// ==========================================
// DATA LOADING
// ==========================================

async function loadOverview() {
    setContainerLoading('kpiGrid', 'Рахуємо показники...');
    const data = await apiCenterOverview();
    if (!data || !data.success) {
        setContainerState('kpiGrid', 'Показники не завантажились', 'Натисніть «Повторити».', 'error');
        renderCenterFreshness(null);
        return;
    }
    centerData = data;
    renderCenterFreshness(data);
    renderCenterTruth(data);
    renderKPI(data.kpi, currentPeriod);
}

async function loadWorkers() {
    setContainerLoading('workersGrid', 'Перевіряємо цифрових помічників...');
    try {
        const response = await fetch(`${API_BASE}/center/workers`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return;
        if (!response.ok) throw new Error('API error');
        const data = await response.json();
        if (data.success) {
            renderWorkers(data.workers);
        } else {
            setContainerState('workersGrid', 'Помічники не завантажились', 'Натисніть «Повторити».', 'error');
        }
    } catch (err) {
        console.error('Load workers error:', err);
        setContainerState('workersGrid', 'Помічники не завантажились', 'Натисніть «Повторити».', 'error');
    }
}

async function loadPrices() {
    setContainerLoading('pricesContent', 'Оновлюємо ціни...');
    const [data, positionsData] = await Promise.all([
        apiCenterPrices(),
        apiCenterPricePositions()
    ]);
    if (!data || !data.success) {
        setContainerState('pricesContent', 'Ціни не завантажились', 'Натисніть «Повторити».', 'error');
        return;
    }
    pricesData = data.prices || [];
    pricePositionsData = positionsData?.success ? (positionsData.positions || []) : [];
    renderPrices(pricesData);
    appendPricePositionsPanel(document.getElementById('pricesContent'));
}

async function loadTasks() {
    setContainerLoading('tasksList', 'Оновлюємо відкриті задачі...');
    const data = await apiCenterTasks();
    if (!data || !data.success) {
        setContainerState('tasksList', 'Задачі не завантажились', 'Натисніть «Повторити».', 'error');
        return;
    }
    tasksData = data.tasks || [];
    renderTasks(tasksData, data.total);
}

async function loadReport() {
    setContainerLoading('reportContent', 'Перевіряємо щоденний звіт...');
    const data = await apiCenterReport();
    if (!data || !data.success) {
        setContainerState('reportContent', 'Звіт не завантажився', 'Натисніть «Повторити».', 'error');
        return;
    }
    renderReport(data.report);
}

// ==========================================
// MONEY: confirmed bookings against the same days of the previous period
// ==========================================

const CENTER_WEEKDAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const CENTER_MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень',
    'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
const CENTER_MONTHS_GENITIVE = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
    'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
let centerMoneyPeriod = 'week';
let centerMoneyData = null;

function centerMoneyDate(value) {
    return new Date(`${value}T12:00:00Z`);
}

function centerMoneyIso(year, month, day) {
    return new Date(Date.UTC(year, month, day, 12)).toISOString().slice(0, 10);
}

// All ranges end no later than today; the previous range has the same number of days.
function centerMoneyRanges(now = new Date()) {
    const today = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
    const date = centerMoneyDate(today);
    const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
    const sinceMonday = (date.getUTCDay() + 6) % 7;
    const previousMonthEnd = centerMoneyIso(year, month, 0);
    const previousMonthDays = Number(previousMonthEnd.slice(8));
    const previousMonthStart = centerMoneyIso(year, month - 1, 1);
    return {
        today,
        week: {
            current: { from: centerMoneyIso(year, month, day - sinceMonday), to: today },
            previous: { from: centerMoneyIso(year, month, day - sinceMonday - 7), to: centerMoneyIso(year, month, day - 7) }
        },
        month: {
            current: { from: centerMoneyIso(year, month, 1), to: today },
            previous: { from: previousMonthStart, to: centerMoneyIso(year, month - 1, Math.min(day, previousMonthDays)) }
        },
        previousMonth: { from: previousMonthStart, to: previousMonthEnd }
    };
}

function centerMoneySum(daily, { from, to }) {
    let [kopecks, count, hasKopecks] = [0, 0, false];
    for (const row of daily) {
        const date = String(row.date || '').slice(0, 10);
        if (date < from || date > to) continue;
        kopecks += Math.round((Number(row.confirmedRevenue) || 0) * 100);
        count += Number(row.confirmedCount) || 0;
        hasKopecks ||= row.confirmedHasKopecks === true;
    }
    const value = kopecks / 100;
    // The rule of every report: the average stays whole until one of the prices has kopecks.
    const average = hasKopecks ? Math.round(kopecks / count) / 100 : Math.round(value / count);
    return { value, count, average: count ? average : null };
}

// Running total for every day of the range, index 0 = first day.
function centerMoneyCumulative(daily, { from, to }) {
    const byDate = new Map(daily.map(row => [String(row.date || '').slice(0, 10), Number(row.confirmedRevenue) || 0]));
    const totals = [];
    let total = 0;
    for (const day = centerMoneyDate(from); day.toISOString().slice(0, 10) <= to; day.setUTCDate(day.getUTCDate() + 1)) {
        total += byDate.get(day.toISOString().slice(0, 10)) || 0;
        totals.push(total);
    }
    return totals;
}

function centerMoneyDays({ from, to }) {
    const [start, end] = [centerMoneyDate(from), centerMoneyDate(to)];
    const last = `${end.getUTCDate()} ${CENTER_MONTHS_GENITIVE[end.getUTCMonth()]}`;
    if (from === to) return last;
    if (start.getUTCMonth() === end.getUTCMonth()) return `${start.getUTCDate()}–${last}`;
    return `${start.getUTCDate()} ${CENTER_MONTHS_GENITIVE[start.getUTCMonth()]} – ${last}`;
}

function centerMoneyWeekdays({ from, to }) {
    const [start, end] = [from, to].map(value => CENTER_WEEKDAYS[centerMoneyDate(value).getUTCDay()]);
    return start === end ? start : `${start}–${end}`;
}

function centerMoneyBusinessLabel(scope) {
    if (scope?.mode === 'all') return 'Усі бізнеси';
    const keys = scope?.selectedContexts?.length ? scope.selectedContexts : [scope?.activeContext];
    return keys.filter(Boolean)
        .map(key => (typeof CRM_BUSINESS_CONTEXTS !== 'undefined' && CRM_BUSINESS_CONTEXTS[key]?.label) || key)
        .join(', ');
}

function centerMoneySubtitle(data, period) {
    const { current, previous } = data.ranges[period];
    const parts = [centerMoneyBusinessLabel(data.businessScope), data.visibility === 'own' ? 'лише мої броні' : 'уся команда'];
    parts.push(period === 'week'
        ? `${centerMoneyWeekdays(current)}, ${centerMoneyDays(current)}, порівняно з ${centerMoneyDays(previous)}`
        : `${centerMoneyDays(current)}, порівняно з ${centerMoneyDays(previous)}`);
    return parts.filter(Boolean).join(' · ');
}

// No percentage when there is nothing to divide by.
function centerMoneyDelta(current, previous, { percent = true, format = formatPrice } = {}) {
    if (current === null) return { tone: 'flat', text: previous === null ? 'не було і раніше' : `було ${format(previous)}` };
    if (previous === null) return { tone: 'flat', text: 'раніше не було з чим порівняти' };
    const difference = current - previous;
    if (!difference) return { tone: 'flat', text: `без змін (було ${format(previous)})` };
    const tone = difference > 0 ? 'up' : 'down';
    const sign = difference > 0 ? '+' : '−';
    if (percent && !previous) return { tone, text: `було ${format(previous)}` };
    const share = Math.round(Math.abs(difference) / Math.abs(previous || 1) * 100);
    if (percent && share < 1) return { tone, text: `майже без змін (було ${format(previous)})` };
    const change = percent ? `${share} %` : String(Math.abs(difference));
    return { tone, text: `${sign}${change} (було ${format(previous)})` };
}

function centerMoneyCard(label, value, delta, note) {
    return `<div class="kpi-card center-money-card">
        <div class="kpi-card-label">${escapeHtml(label)}</div>
        <div class="kpi-card-value">${escapeHtml(value)}</div>
        <div class="center-money-delta is-${delta.tone}">${escapeHtml(delta.text)}</div>
        <div class="kpi-card-meta">${escapeHtml(note)}</div>
    </div>`;
}

function centerMoneyScale(max) {
    if (!(max > 0)) return { top: 1, ticks: [0] };
    const rough = max / 4;
    const base = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * base).find(value => value >= rough);
    const count = Math.ceil(max / step);
    return { top: count * step, ticks: Array.from({ length: count + 1 }, (_, index) => index * step) };
}

function centerMoneyShort(value) {
    if (value >= 1000000) return `${(value / 1000000).toLocaleString('uk-UA', { maximumFractionDigits: 2 })} млн`;
    if (value >= 1000) return `${(value / 1000).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} тис.`;
    return Math.round(value).toLocaleString('uk-UA');
}

function centerMoneyChartModel(data, width) {
    const current = centerMoneyCumulative(data.daily, data.ranges.month.current);
    const previous = centerMoneyCumulative(data.daily, data.ranges.previousMonth);
    const box = { left: 62, right: Math.max(width - 14, 120), top: 16, bottom: 198, width, height: 226 };
    const days = Math.max(31, current.length, previous.length);
    const scale = centerMoneyScale(Math.max(current.at(-1) || 0, previous.at(-1) || 0));
    const x = day => box.left + (day - 1) * (box.right - box.left) / (days - 1);
    const y = value => box.bottom - value / scale.top * (box.bottom - box.top);
    return { current, previous, box, scale, days, x, y };
}

function centerMoneyChartSvg(data, width) {
    const { current, previous, box, scale, x, y } = centerMoneyChartModel(data, width);
    const path = values => values.map((value, index) => `${index ? 'L' : 'M'}${x(index + 1).toFixed(1)} ${y(value).toFixed(1)}`).join('');
    const dot = (values, name) => `<circle class="center-money-dot is-${name}" cx="${x(values.length).toFixed(1)}" cy="${y(values.at(-1)).toFixed(1)}" r="5"/>`;
    const grid = scale.ticks.map(value => `<line x1="${box.left}" x2="${box.right}" y1="${y(value)}" y2="${y(value)}"/>
        <text x="${box.left - 8}" y="${y(value) + 4}" text-anchor="end">${centerMoneyShort(value)}</text>`).join('');
    const days = [1, 8, 15, 22, 29].map(day => `<text x="${x(day)}" y="${box.bottom + 20}" text-anchor="middle">${day}</text>`).join('');
    return `<svg viewBox="0 0 ${box.width} ${box.height}" width="${box.width}" height="${box.height}" aria-hidden="true">
        <g class="center-money-grid">${grid}${days}</g>
        <path class="center-money-line is-previous" d="${path(previous)}"/>
        <path class="center-money-line is-current" d="${path(current)}"/>
        ${dot(previous, 'previous')}${dot(current, 'current')}
        <line class="center-money-cursor" y1="${box.top}" y2="${box.bottom}" visibility="hidden"/>
    </svg>`;
}

function centerMoneyChartHtml(data) {
    const { month, previousMonth } = data.ranges;
    const current = centerMoneyCumulative(data.daily, month.current);
    const previous = centerMoneyCumulative(data.daily, previousMonth);
    const name = CENTER_MONTHS[centerMoneyDate(month.current.from).getUTCMonth()];
    const previousName = CENTER_MONTHS[centerMoneyDate(previousMonth.from).getUTCMonth()];
    const rows = Array.from({ length: Math.max(current.length, previous.length) }, (_, index) => `<tr><th scope="row">${index + 1}</th>
        <td>${index in current ? formatPrice(current[index]) : '—'}</td><td>${index in previous ? formatPrice(previous[index]) : '—'}</td></tr>`).join('');
    return `<div class="chart-card center-money-chart">
        <h3>Місяць проти минулого місяця</h3>
        <p class="center-block-note">Вартість підтверджених броней наростаючим підсумком, за днем місяця, ₴</p>
        <div class="center-money-legend">
            <span><i class="is-current"></i>${name}, ${current.length}-й день: <b>${formatPrice(current.at(-1))}</b></span>
            <span><i class="is-previous"></i>${previousName}, весь місяць: <b>${formatPrice(previous.at(-1))}</b></span>
        </div>
        <div class="center-money-plot" tabindex="0" role="group" aria-label="Графік за днями місяця. Стрілки ліворуч і праворуч показують суму на день.">
            <div class="center-money-canvas"></div>
            <div class="center-money-tip" role="status" hidden></div>
        </div>
        <details class="center-money-table"><summary>Показати числа таблицею</summary>
            <div><table><thead><tr><th scope="col">День</th><th scope="col">${name}</th><th scope="col">${previousName}</th></tr></thead><tbody>${rows}</tbody></table></div>
        </details>
    </div>`;
}

function mountCenterMoneyChart(container, data) {
    const plot = container.querySelector('.center-money-plot');
    const canvas = plot?.querySelector('.center-money-canvas');
    const tip = plot?.querySelector('.center-money-tip');
    if (!plot || !canvas || !tip) return;
    const names = [data.ranges.month.current, data.ranges.previousMonth].map(range => CENTER_MONTHS[centerMoneyDate(range.from).getUTCMonth()]);
    let model = null;
    let activeDay = null;

    const hide = () => {
        activeDay = null;
        tip.hidden = true;
        canvas.querySelector('.center-money-cursor')?.setAttribute('visibility', 'hidden');
    };
    const show = day => {
        activeDay = Math.min(Math.max(day, 1), Math.max(model.current.length, model.previous.length));
        const x = model.x(activeDay);
        const cursor = canvas.querySelector('.center-money-cursor');
        cursor.setAttribute('x1', x);
        cursor.setAttribute('x2', x);
        cursor.setAttribute('visibility', 'visible');
        const line = (values, name) => values.length >= activeDay ? `<div>${name}: <b>${formatPrice(values[activeDay - 1])}</b></div>` : '';
        tip.innerHTML = `<div>${activeDay}-й день</div>${line(model.current, names[0])}${line(model.previous, names[1])}`;
        tip.hidden = false;
        tip.style.left = `${Math.min(Math.max(x - tip.offsetWidth / 2, 0), Math.max(model.box.width - tip.offsetWidth, 0))}px`;
    };
    const draw = () => {
        const width = Math.floor(plot.clientWidth);
        if (!width || model?.box.width === width) return;
        model = centerMoneyChartModel(data, width);
        canvas.innerHTML = centerMoneyChartSvg(data, width);
        hide();
    };
    draw();
    // The section can be collapsed (zero width) or resized after the data arrives.
    if (typeof ResizeObserver === 'function') new ResizeObserver(draw).observe(plot);
    const onPointer = event => {
        if (!model) return;
        const { box, days } = model;
        const offset = event.clientX - plot.getBoundingClientRect().left;
        show(Math.round((offset - box.left) / (box.right - box.left) * (days - 1)) + 1);
    };
    plot.addEventListener('pointermove', onPointer);
    plot.addEventListener('pointerdown', onPointer);
    plot.addEventListener('pointerleave', hide);
    plot.addEventListener('blur', hide);
    plot.addEventListener('keydown', event => {
        if (!model) return;
        if (event.key === 'Escape') return hide();
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        show(activeDay === null ? model.current.length : activeDay + step);
    });
}

function renderMoneySummary() {
    const container = document.getElementById('moneySummary');
    if (!container || !centerMoneyData) return;
    const data = centerMoneyData;
    const { current, previous } = data.ranges[centerMoneyPeriod];
    const now = centerMoneySum(data.daily, current);
    const before = centerMoneySum(data.daily, previous);
    const price = value => value === null ? '—' : formatPrice(value);
    container.innerHTML = `<p class="center-block-note">${escapeHtml(centerMoneySubtitle(data, centerMoneyPeriod))}</p>
        <div class="center-money-cards">
            ${centerMoneyCard('Вартість підтверджених броней', price(now.value), centerMoneyDelta(now.value, before.value), 'Сума цін, це ще не гроші в касі')}
            ${centerMoneyCard('Підтверджених броней', String(now.count), centerMoneyDelta(now.count, before.count, { percent: false, format: String }), 'За датою свята')}
            ${centerMoneyCard('Середня бронь', price(now.average), centerMoneyDelta(now.average, before.average), 'Вартість ÷ кількість')}
        </div>`;
}

function renderMoney() {
    const container = document.getElementById('moneyContent');
    if (!container || !centerMoneyData) return;
    const data = centerMoneyData;
    container.innerHTML = `<div id="moneySummary" aria-live="polite"></div>
        ${data.daily.some(row => Number(row.confirmedCount) > 0) ? centerMoneyChartHtml(data) : centerStateHtml('Порівнювати ще нічого', 'Цього й минулого місяця немає підтверджених броней.')}`;
    renderMoneySummary();
    mountCenterMoneyChart(container, data);
}

async function loadMoney() {
    centerMoneyData = null;
    setContainerLoading('moneyContent', 'Рахуємо гроші...');
    const ranges = centerMoneyRanges();
    try {
        const response = await fetch(`${API_BASE}/stats/revenue?from=${ranges.previousMonth.from}&to=${ranges.today}`, { headers: getAuthHeaders(false) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { daily, businessScope, visibility } = await response.json();
        if (!Array.isArray(daily)) throw new Error('Unexpected revenue response');
        centerMoneyData = { ranges, daily, businessScope, visibility };
    } catch (err) {
        console.error('Center money load failed', err);
        setContainerState('moneyContent', 'Гроші не завантажились', 'Перевірте зв’язок і натисніть «Повторити».', 'error');
        return;
    }
    renderMoney();
}

function bindCenterMoney() {
    const tabs = [...document.querySelectorAll('[data-money-period]')];
    tabs.forEach(tab => tab.addEventListener('click', () => {
        centerMoneyPeriod = tab.dataset.moneyPeriod;
        tabs.forEach(item => {
            item.classList.toggle('active', item === tab);
            item.setAttribute('aria-pressed', String(item === tab));
        });
        renderMoneySummary();
    }));
}

// ==========================================
// FROM A LEAD TO A BOOKING (last 30 days)
// ==========================================

function centerLeadMinutes(minutes) {
    if (minutes < 1) return 'до 1 хв';
    if (minutes < 60) return `${Math.round(minutes)} хв`;
    if (minutes < 1440) {
        const hours = Math.floor(minutes / 60);
        const rest = Math.round(minutes % 60);
        return rest ? `${hours} год ${rest} хв` : `${hours} год`;
    }
    return `${(minutes / 1440).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} дн.`;
}

function centerLeadRateDelta(current, previous) {
    if (current === null || previous === null) return { tone: 'flat', text: 'немає з чим порівняти' };
    const difference = current - previous;
    if (!difference) return { tone: 'flat', text: `без змін (було ${previous} %)` };
    return { tone: difference > 0 ? 'up' : 'down', text: `${difference > 0 ? '+' : '−'}${Math.abs(difference)} в. п. (було ${previous} %)` };
}

function centerLeadResponseDelta(current, previous) {
    if (current === null || previous === null) return { tone: 'flat', text: 'немає з чим порівняти' };
    const difference = current - previous;
    if (!difference) return { tone: 'flat', text: `без змін (було ${centerLeadMinutes(previous)})` };
    return {
        tone: difference < 0 ? 'up' : 'down',
        text: `на ${centerLeadMinutes(Math.abs(difference))} ${difference < 0 ? 'швидше' : 'довше'} (було ${centerLeadMinutes(previous)})`
    };
}

function centerLeadBars(title, note, rows) {
    const max = Math.max(...rows.map(row => row.value), 1);
    return `<div class="chart-card center-lead-chart">
        <h3>${escapeHtml(title)}</h3>
        <p class="center-block-note">${escapeHtml(note)}</p>
        <dl class="center-lead-bars">${rows.map(row => `<div>
            <dt>${escapeHtml(row.label)}</dt>
            <dd><span class="center-lead-track" aria-hidden="true"><i style="width:${(row.value / max * 100).toFixed(1)}%"></i></span><b>${row.value}</b><small>${escapeHtml(row.share)}</small></dd>
        </div>`).join('')}</dl>
    </div>`;
}

function renderLeadPath(data) {
    const { current, previous, waiting, days } = data;
    const share = (value, total) => (total ? `${Math.round(value / total * 100)} %` : '');
    const subtitle = [
        centerMoneyBusinessLabel(data.businessScope),
        'уся команда',
        `ліди, створені за останні ${days} днів, порівняно з попередніми ${days} днями`
    ].filter(Boolean).join(' · ');
    const steps = [['Створено', current.created], ['Відповіли', current.answered],
        ['Надіслали пропозицію', current.offered], ['Забронювали', current.booked]];
    const speeds = [['до 15 хв', 'upTo15m'], ['15–60 хв', 'upTo1h'], ['1–4 год', 'upTo4h'], ['4–24 год', 'upTo24h'], ['понад добу', 'over24h']];
    const waitingCard = centerMoneyCard('Ще без відповіді', String(waiting.total),
        { tone: waiting.overDay ? 'down' : 'flat', text: waiting.overDay ? `${waiting.overDay} з них довше доби` : 'довше доби ніхто не чекає' },
        'Усі ліди на етапі «Новий», за весь час');
    return `<p class="center-block-note">${escapeHtml(subtitle)}</p>
        <div class="center-money-cards">
            ${centerMoneyCard('Лідів стало бронями', current.rate === null ? '—' : `${current.rate} %`, centerLeadRateDelta(current.rate, previous.rate), `${current.booked} з ${current.created}`)}
            ${centerMoneyCard('Перша відповідь', current.medianMinutes === null ? '—' : centerLeadMinutes(current.medianMinutes), centerLeadResponseDelta(current.medianMinutes, previous.medianMinutes), current.timed ? 'Половина лідів чекала менше' : 'Немає записаних відповідей')}
            <a class="center-lead-link" href="/sales-funnel?pipeline_stage=new">${waitingCard}<span>Відкрити список</span></a>
        </div>
        <div class="center-lead-charts">
            ${centerLeadBars('Де губляться ліди', 'Скільки лідів дійшло до кожного кроку', steps.map(([label, value]) => ({ label, value, share: share(value, current.created) })))}
            ${centerLeadBars('Як швидко відповідаємо', `Лідів із записаним часом відповіді: ${current.timed} з ${current.created}`, speeds.map(([label, key]) => ({ label, value: current.buckets[key], share: share(current.buckets[key], current.timed) })))}
        </div>
        <p class="center-block-note">Бронь видно, лише якщо її прив’язали до ліда. Час відповіді — це перший записаний дзвінок, повідомлення з CRM або перехід на етап після «Нового». Попередній період показано таким, яким він був ${days} днів тому.</p>`;
}

async function loadLeadPath() {
    const container = document.getElementById('leadPathContent');
    if (!container) return;
    setContainerLoading('leadPathContent', 'Рахуємо ліди...');
    try {
        const response = await fetch(centerScopedApiUrl('/api/leads/path-stats'), { headers: getAuthHeaders(false) });
        if (response.status === 403) {
            container.innerHTML = centerStateHtml('Ліди вам не відкриті', 'Цей блок бачать ті, хто має доступ до сторінки «Ліди».');
            return;
        }
        const data = await response.json();
        if (!response.ok || !data.success || !data.current || !data.previous || !data.waiting) throw new Error(`HTTP ${response.status}`);
        container.innerHTML = data.current.created || data.previous.created || data.waiting.total
            ? renderLeadPath(data)
            : centerStateHtml('Лідів поки немає', 'За останні 60 днів не створили жодного ліда.');
    } catch (err) {
        console.error('Center lead path load failed', err);
        setContainerState('leadPathContent', 'Статистика лідів не завантажилась', 'Перевірте зв’язок і натисніть «Повторити».', 'error');
    }
}

async function loadCharts() {
    renderCharts(await apiChartsData());
}

async function loadLoyalty() {
    const [tiers, customersData] = await Promise.all([
        apiLoyaltyTiers(),
        apiLoyaltyCustomers()
    ]);

    if (!tiers) {
        setContainerState('loyaltyTiersGrid', 'Рівні лояльності не завантажились', 'Натисніть «Повторити».', 'error');
        return;
    }
    loyaltyTiers = tiers;

    // The list is capped at 100 customers: a per-tier count is shown only when the list is complete.
    const items = customersData?.items || null;
    const total = customersData ? Number(customersData.total ?? items?.length) : NaN;
    let customerCounts = null;
    if (items && items.length >= total) {
        customerCounts = {};
        for (const c of items) {
            const tierName = c.tier_name || 'Без рівня';
            customerCounts[tierName] = (customerCounts[tierName] || 0) + 1;
        }
    }

    renderLoyaltyTiers(loyaltyTiers, customerCounts, total);
}

async function loadDiscounts() {
    const codes = await apiGetDiscounts();
    if (!codes) {
        setContainerState('discountsList', 'Промокоди не завантажились', 'Натисніть «Повторити».', 'error');
        return;
    }
    discountCodes = codes;
    return discountCodes;
}

async function loadProposals() {
    if (canAccess('promos.manage')) await loadDiscounts();
    const loaded = await apiGetProposals();
    if (!loaded) {
        setContainerState('proposalsList', 'Пропозиції не завантажились', 'Натисніть «Повторити».', 'error');
        return;
    }
    proposals = loaded;
    renderProposals(proposals);
}

// ==========================================
// DATA LOADING — New features (v19.9)
// ==========================================

async function loadGoals() {
    setContainerLoading('goalsContent', 'Перевіряємо цілі...');
    const data = await apiCenterGoals();
    if (data.success) {
        renderGoals(data.goals, centerData?.kpi);
    } else {
        setContainerState('goalsContent', 'Цілі не завантажились', 'Натисніть «Повторити».', 'error');
    }
}

async function loadBriefing() {
    setContainerLoading('briefingContent', 'Готуємо тижневий брифінг...');
    const data = await apiCenterBriefing();
    if (data.success) {
        renderBriefing(data.briefing);
    } else {
        setContainerState('briefingContent', 'Огляд тижня не завантажився', 'Натисніть «Повторити».', 'error');
    }
}

async function loadWorkload() {
    setContainerLoading('workloadContent', 'Рахуємо навантаження аніматорів...');
    const data = await apiAnimatorWorkload();
    renderWorkload(data);
}

async function loadProgramPerformance() {
    setContainerLoading('perfContent', 'Рахуємо ефективність програм...');
    const data = await apiProgramPerformance();
    if (data.success) {
        renderProgramPerformance(data);
    } else {
        setContainerState('perfContent', 'Дані про програми не завантажились', 'Натисніть «Повторити».', 'error');
    }
}

async function loadHeatmap() {
    setContainerLoading('heatmapContent', 'Будуємо сезонну карту...');
    const data = await apiSeasonalHeatmap();
    if (data.success) {
        renderHeatmap(data);
    } else {
        setContainerState('heatmapContent', 'Сезонна карта не завантажилась', 'Натисніть «Повторити».', 'error');
    }
}

async function loadCrossSell() {
    setContainerLoading('crossSellContent', 'Перевіряємо, що замовляють разом...');
    const data = await apiCrossSell();
    if (data.success) {
        renderCrossSell(data);
    } else {
        setContainerState('crossSellContent', 'Дані про пари програм не завантажились', 'Натисніть «Повторити».', 'error');
    }
}

async function loadCatalog() {
    setContainerLoading('catalogContent', 'Оновлюємо каталог програм...');
    const data = await apiProducts();
    if (!data) {
        setContainerState('catalogContent', 'Каталог не завантажився', 'Натисніть «Повторити».', 'error');
        return;
    }
    renderCatalog(data);
}

async function loadReconciliation() {
    setContainerLoading('reconciliationContent', 'Звіряємо фінансові дані...');
    const data = await apiReconciliation();
    if (!data?.success) {
        setContainerState('reconciliationContent', 'Звірка не завантажилась', 'Натисніть «Повторити».', 'error');
        return;
    }
    renderReconciliation(data);
}

async function loadEventLog() {
    setContainerLoading('eventLogContent', 'Оновлюємо стрічку подій...');
    const data = await apiEventLog();
    if (!data?.success) {
        setContainerState('eventLogContent', 'Журнал дій не завантажився', 'Натисніть «Повторити».', 'error');
        return;
    }
    renderEventLog(data);
}

// ==========================================
// v20.7.0: HOT LEADS
// ==========================================

// Lead fields reach this block from public forms, so nothing from a lead is
// trusted as HTML: ids and counters are coerced to numbers, the phone is
// reduced to "+" and digits for the tel: link, and text is escaped.
function hotLeadWaitingText(hours) {
    if (hours < 1) return 'менше години';
    if (hours <= 48) return centerCount(hours, 'година', 'години', 'годин');
    return centerCount(Math.floor(hours / 24), 'день', 'дні', 'днів');
}

function hotLeadCardHtml(l) {
    const lead = l || {};
    const leadId = Number(lead.id) || 0;
    const childrenCount = Number(lead.children_count) || 0;
    const hoursWaiting = Math.round(Number(lead.hours_waiting)) || 0;
    const phoneTel = String(lead.phone || '').replace(/[^+\d]/g, '');
    const createdAt = new Date(lead.created_at).toLocaleString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `
            <div class="hot-lead-card" data-id="${leadId}">
                <div class="hot-lead-info">
                    <strong>${escapeHtml(lead.client_name || 'Без імені')}</strong>
                    ${lead.program_name ? ' • ' + escapeHtml(lead.program_name) : ''}
                    ${childrenCount > 0 ? ' • ' + centerCount(childrenCount, 'дитина', 'дитини', 'дітей') : ''}
                    <div class="hot-lead-meta">
                        Запит: ${escapeHtml(createdAt)}
                        • Без відповіді ${hotLeadWaitingText(hoursWaiting)}
                    </div>
                </div>
                <div class="hot-lead-actions">
                    ${phoneTel ? `<a href="tel:${escapeHtml(phoneTel)}" class="btn-lead-action" title="Подзвонити" aria-label="Подзвонити клієнту">📞</a>` : ''}
                    <button type="button" class="btn-lead-action" onclick="updateLeadStatus(${leadId}, 'contacted')" title="Зв'язались" aria-label="Позначити: з клієнтом зв'язались">✅</button>
                    <button type="button" class="btn-lead-action" onclick="closeHotLeadAsLost(${leadId})" title="Закрити як втрачений" aria-label="Закрити лід як втрачений">✖</button>
                </div>
            </div>
        `;
}

async function loadHotLeads() {
    const container = document.getElementById('hotLeadsList');
    if (!container) return;
    setContainerLoading('hotLeadsList', 'Перевіряємо гарячі ліди...');
    setBadgeCount('hotLeadsCount', 0);
    try {
        const resp = await fetch(centerScopedApiUrl('/api/leads/hot'), { headers: getAuthHeaders(false) });
        const data = await resp.json();
        if (!resp.ok || !data.success || !Array.isArray(data.leads)) throw new Error('Hot leads are unavailable');
        if (!data.leads.length) {
            container.innerHTML = centerStateHtml('Немає гарячих лідів', 'Усім новим клієнтам уже відповіли.');
            return;
        }
        // The server returns at most 50 rows, so a full page means "50 or more".
        setBadgeCount('hotLeadsCount', data.leads.length >= 50 ? '50+' : data.leads.length);

        container.innerHTML = data.leads.map(hotLeadCardHtml).join('');
    } catch {
        container.innerHTML = centerStateHtml('Ліди не завантажились', 'Натисніть «Повторити».', 'error');
    }
}

async function updateLeadStatus(id, status, extra = {}) {
    try {
        const resp = await fetch(centerScopedApiUrl('/api/leads/' + id), {
            method: 'PATCH',
            headers: getAuthHeaders(),
            body: JSON.stringify({ pipeline_stage: status, ...extra })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.success === false) {
            if (typeof showNotification === 'function') showNotification(data.error || 'Не вдалося оновити лід', 'error');
            return false;
        }
        loadHotLeads();
        return true;
    } catch {
        if (typeof showNotification === 'function') showNotification('Не вдалося оновити лід. Перевірте звʼязок.', 'error');
        return false;
    }
}

// X-16: the same loss reasons and the same rule as on the leads page
// (js/leads-page.js LOSS_REASONS): a lead closes as lost only with a reason.
const CENTER_LEAD_LOSS_REASONS = [
    'Вибрали конкурента',
    'Дорого',
    'Не відповідає',
    'Не підходить дата',
    'Інше'
];

async function closeHotLeadAsLost(id) {
    const leadId = Number(id);
    if (!Number.isInteger(leadId) || leadId <= 0 || typeof formModal !== 'function') return false;
    const result = await formModal('Причина втрати', [
        {
            key: 'reason',
            label: 'Причина',
            type: 'select',
            required: true,
            options: [{ value: '', label: '— оберіть причину —' }, ...CENTER_LEAD_LOSS_REASONS.map(reason => ({ value: reason, label: reason }))]
        },
        { key: 'notes', label: 'Додатково', type: 'textarea', placeholder: 'Що саме сказав клієнт' }
    ], {
        okText: 'Зберегти', cancelText: 'Скасувати', type: 'warning', icon: '✖',
        reviewUrl: '/leads',
        save: async values => {
            const reason = values.reason.trim();
            const notes = values.notes.trim();
            const response = await fetch(centerScopedApiUrl('/api/leads/' + leadId), {
                method: 'PATCH', headers: getAuthHeaders(),
                body: JSON.stringify({ pipeline_stage: 'lost', lost_reason: notes ? reason + ': ' + notes : reason }),
                signal: AbortSignal.timeout(15000)
            });
            return centerLeadResult(response);
        }
    });
    if (!result) return false;
    showNotification('Лід закрито як втрачений', 'success');
    await loadHotLeads();
    return true;
}
window.closeHotLeadAsLost = closeHotLeadAsLost;

// Add Lead modal
function initAddLeadBtn() {
    const btn = document.getElementById('addLeadBtn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
        const saved = await formModal('Новий лід', [
            { key: 'name', label: "Ім'я клієнта", required: true, placeholder: 'Іван Петренко' },
            { key: 'phone', label: 'Телефон', placeholder: '+380...' }
        ], {
            icon: '👤', reviewUrl: '/leads',
            save: async values => {
                const response = await fetch(centerScopedApiUrl('/api/leads'), {
                    method: 'POST', headers: getAuthHeaders(),
                    body: JSON.stringify({ client_name: values.name, phone: values.phone || null }),
                    signal: AbortSignal.timeout(15000)
                });
                return centerLeadResult(response);
            }
        });
        if (!saved) return;
        showNotification('Лід додано', 'success');
        await loadCenterSection('hotLeadsSection', { force: true });
    });
}

async function centerLeadResult(response) {
    if (typeof handleAuthError === 'function' && handleAuthError(response)) return null;
    const data = await response.json().catch(() => null);
    return response.ok && data?.success === true ? data
        : { success: false, status: response.status, error: data?.error || 'Не вдалося зберегти лід.' };
}

// ==========================================
// v20.7.0: MANAGER CONVERSION
// ==========================================

async function loadConversion() {
    const container = document.getElementById('conversionGrid');
    if (!container) return;
    setContainerLoading('conversionGrid', 'Рахуємо ефективність менеджерів...');
    try {
        const [year, month] = centerLastSevenDays()[6].split('-').map(Number);
        const resp = await fetch(`/api/analytics/conversion?period=month&year=${year}&month=${month}`, {
            headers: getAuthHeaders(false)
        });
        const data = await resp.json();
        if (!resp.ok || !data.success || !Array.isArray(data.managers)) throw new Error('Conversion is unavailable');
        if (!data.managers.length) {
            container.innerHTML = centerStateHtml('Немає даних за цей місяць', 'Таблиця рахується з бронювань поточного місяця.');
            return;
        }
        container.innerHTML = `
            <table class="conversion-table">
                <thead><tr>
                    <th>Менеджер</th><th>Бронювань</th><th>Підтверджено</th><th>Частка підтверджених</th><th>Середній чек</th><th>Виручка</th>
                </tr></thead>
                <tbody>${data.managers.map(m => `
                    <tr>
                        <td><strong>${escapeHtml(m.name)}</strong></td>
                        <td>${m.total_bookings}</td>
                        <td>${m.booked}</td>
                        <td>
                            <div class="conversion-bar-wrap">
                                <div class="conversion-bar" style="width:${m.conversion}%;background:${m.conversion >= 70 ? '#38A169' : m.conversion >= 50 ? '#D69E2E' : '#E53E3E'}"></div>
                                <span>${m.conversion}%</span>
                            </div>
                        </td>
                        <td>${m.avg_check.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(m.avg_check) ? 0 : 2, maximumFractionDigits: 2 })} ₴</td>
                        <td><strong>${m.revenue.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(m.revenue) ? 0 : 2, maximumFractionDigits: 2 })} ₴</strong></td>
                    </tr>
                `).join('')}</tbody>
            </table>`;
    } catch {
        container.innerHTML = centerStateHtml('Дані про менеджерів не завантажились', 'Натисніть «Повторити».', 'error');
    }
}

// ==========================================
// AUTH
// ==========================================

async function initAuth() {
    const hasStoredSession = typeof apiHasStoredAuthSession === 'function'
        ? apiHasStoredAuthSession()
        : Boolean(localStorage.getItem('pzp_token'));
    if (!hasStoredSession) {
        document.getElementById('loginOverlay')?.classList.remove('hidden');
        return false;
    }

    // Verify token
    const user = await apiVerifyToken();
    if (!user) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'main-content' })) {
            return false;
        }
        document.getElementById('loginOverlay')?.classList.remove('hidden');
        return false;
    }

    AppState.currentUser = user;
    if (window.location.pathname !== '/promos') initCenterClientLookup();
    if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
    else if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();
    // AC-22/AC-26: page and price editing follow the same registry rights as routes/center.js.
    canOpenCenterPage = typeof canAccessPage === 'function' && canAccessPage('/center');
    canViewCenterRevenue = typeof canAccess === 'function' && canAccess('view_revenue');
    canManageCenterSettings = typeof canAccess === 'function' && canAccess('manage_settings');
    document.getElementById('goalsSetupBtn')?.classList.toggle('hidden', !canManageCenterSettings);
    isAdminUser = canViewCenterRevenue && typeof canAccess === 'function' && canAccess('center.prices.manage');
    canEditAdmissionTicketTariffs = isAdminUser;

    // Set username
    const userEl = document.getElementById('currentUser');
    if (userEl) userEl.textContent = user.name;

    if (typeof bindLogoutButton === 'function') bindLogoutButton();

    return true;
}

const ADMISSION_TARIFF_COLUMNS = Object.freeze([
    { context: 'standard', dayType: 'weekday', label: 'Стандарт · будні' },
    { context: 'standard', dayType: 'weekend', label: 'Стандарт · вихідні' },
    { context: 'reserved_table_room', dayType: 'weekday', label: 'Бронювання · будні' },
    { context: 'reserved_table_room', dayType: 'weekend', label: 'Бронювання · вихідні' }
]);

function admissionTicketLocalizedMessage(value, fallback) {
    const message = String(value || '').trim();
    return /[А-Яа-яІіЇїЄєҐґ]/u.test(message) ? message : fallback;
}

function admissionTicketTariffFor(type, context, dayType) {
    return (Array.isArray(type?.currentTariffs) ? type.currentTariffs : []).find(tariff => (
        tariff.admissionContext === context && tariff.dayType === dayType
    )) || null;
}

function admissionTicketLatestTariffFor(type, context, dayType) {
    const history = Array.isArray(type?.tariffHistory) ? type.tariffHistory : [];
    const matching = history.filter(tariff => (
        tariff.admissionContext === context && tariff.dayType === dayType
    ));
    if (matching.length) {
        return matching.reduce((latest, tariff) => (
            Number(tariff.revision || 0) > Number(latest.revision || 0) ? tariff : latest
        ));
    }
    return (Array.isArray(type?.headTariffs) ? type.headTariffs : []).find(tariff => (
        tariff.admissionContext === context && tariff.dayType === dayType
    )) || admissionTicketTariffFor(type, context, dayType);
}

function admissionTicketDateLabel(value) {
    if (!value) return '—';
    const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
    return Number.isNaN(date.getTime())
        ? escapeHtml(String(value))
        : date.toLocaleDateString('uk-UA');
}

function admissionTicketTodayDateOnly() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function admissionTicketMoneyLabel(value) {
    const amount = Number(value);
    return Number.isFinite(amount)
        ? `${amount.toLocaleString('uk-UA', { maximumFractionDigits: 2 })} грн`
        : '—';
}

function renderAdmissionTicketTariffCell(type, column) {
    const tariff = admissionTicketTariffFor(type, column.context, column.dayType);
    const unavailable = tariff?.availability === 'unavailable';
    const price = tariff
        ? (unavailable ? 'Недоступний' : admissionTicketMoneyLabel(tariff.amountUah))
        : 'Немає конфігурації';
    const action = canEditAdmissionTicketTariffs
        ? `<button type="button" class="btn btn-secondary ticket-tariff-edit"
                data-ticket-code="${escapeHtml(type.code)}"
                data-admission-context="${escapeHtml(column.context)}"
                data-day-type="${escapeHtml(column.dayType)}">
                Нова ревізія
           </button>`
        : '';
    return `
        <td>
            <div class="ticket-tariff-cell">
                <strong class="${unavailable ? 'ticket-tariff-unavailable' : ''}">${escapeHtml(price)}</strong>
                <small>Діє з ${admissionTicketDateLabel(tariff?.effectiveFrom)}</small>
                <small>Ревізія ${tariff?.revision ?? '—'}</small>
                ${action}
            </div>
        </td>`;
}

function renderAdmissionTicketHistory(type) {
    const history = Array.isArray(type?.tariffHistory) ? type.tariffHistory : [];
    if (!history.length) return '';
    return `
        <details class="ticket-history">
            <summary>Історія тарифів (${history.length})</summary>
            <ul>
                ${history.map(item => `
                    <li>
                        ${escapeHtml(item.admissionContext)} · ${escapeHtml(item.dayType)} ·
                        ${item.availability === 'unavailable' ? 'недоступний' : escapeHtml(admissionTicketMoneyLabel(item.amountUah))} ·
                        з ${admissionTicketDateLabel(item.effectiveFrom)} · rev ${escapeHtml(String(item.revision))}
                        ${item.changeNote ? ` — ${escapeHtml(item.changeNote)}` : ''}
                    </li>`).join('')}
            </ul>
        </details>`;
}

function renderAdmissionTicketCatalog() {
    const container = document.getElementById('ticketCatalogMatrix');
    const state = document.getElementById('ticketCatalogState');
    if (!container || !state) return;
    const types = Array.isArray(admissionTicketCatalog?.ticketTypes)
        ? admissionTicketCatalog.ticketTypes
        : [];
    state.classList.add('hidden');
    if (!types.length) {
        container.innerHTML = centerStateHtml(
            'Каталог порожній',
            'Для поточного business context не знайдено типів квитків.'
        );
        return;
    }
    container.innerHTML = `
        <div class="ticket-matrix-wrap">
            <table class="ticket-matrix">
                <thead>
                    <tr>
                        <th>Тип квитка</th>
                        ${ADMISSION_TARIFF_COLUMNS.map(column => `<th>${escapeHtml(column.label)}</th>`).join('')}
                    </tr>
                </thead>
                <tbody>
                    ${types.map(type => `
                        <tr>
                            <td>
                                <div class="ticket-type-meta">
                                    <strong>${escapeHtml(type.name)}</strong>
                                    <code>${escapeHtml(type.code)}</code>
                                    <span class="ticket-system-chip">
                                        ${type.audience === 'adult' ? 'Дорослий' : 'Дитячий'} ·
                                        ${type.allocationStrategy === 'remainder' ? 'автоматичний залишок' : 'ручна кількість'}
                                    </span>
                                    ${type.requirementText ? `<span class="ticket-requirement">${escapeHtml(type.requirementText)}</span>` : ''}
                                    ${renderAdmissionTicketHistory(type)}
                                </div>
                            </td>
                            ${ADMISSION_TARIFF_COLUMNS.map(column => renderAdmissionTicketTariffCell(type, column)).join('')}
                        </tr>`).join('')}
                </tbody>
            </table>
        </div>`;
    scrubCenterFinancialFragments();
}

async function loadAdmissionTicketCatalog({ force = false } = {}) {
    if (admissionTicketCatalogLoading) return;
    if (admissionTicketCatalog && !force) {
        renderAdmissionTicketCatalog();
        return;
    }
    const state = document.getElementById('ticketCatalogState');
    const container = document.getElementById('ticketCatalogMatrix');
    if (state) {
        state.classList.remove('hidden', 'is-error');
        state.innerHTML = '<strong>Завантаження тарифів…</strong><small>Читаємо актуальні ревізії для поточного business context.</small>';
    }
    if (container) container.innerHTML = '';
    admissionTicketCatalogLoading = true;
    try {
        const result = await apiGetAdmissionTicketCatalog();
        if (!result?.success) {
            throw new Error(admissionTicketLocalizedMessage(
                result?.error,
                'Не вдалося завантажити каталог квитків.'
            ));
        }
        admissionTicketCatalog = result;
        renderAdmissionTicketCatalog();
    } catch (error) {
        if (state) {
            state.classList.remove('hidden');
            state.classList.add('is-error');
            state.innerHTML = centerStateHtml(
                'Помилка завантаження тарифів',
                error?.message || 'Повторіть спробу.',
                'error'
            );
        }
    } finally {
        admissionTicketCatalogLoading = false;
    }
}

function syncAdmissionTicketTariffAmountInput(availability) {
    const amount = document.getElementById('ticketTariffAmount');
    if (!amount) return;
    const unavailable = availability === 'unavailable';
    amount.disabled = unavailable;
    amount.required = !unavailable;
    amount.setAttribute('aria-required', unavailable ? 'false' : 'true');
    if (unavailable) {
        amount.value = '';
        amount.setAttribute('aria-invalid', 'false');
    }
}

function openAdmissionTicketTariffDialog({ code, context, dayType, errorMessage = '' } = {}) {
    if (!canEditAdmissionTicketTariffs) return;
    const type = admissionTicketCatalog?.ticketTypes?.find(item => item.code === code);
    const tariff = admissionTicketTariffFor(type, context, dayType);
    const latestTariff = admissionTicketLatestTariffFor(type, context, dayType);
    const column = ADMISSION_TARIFF_COLUMNS.find(item => item.context === context && item.dayType === dayType);
    const dialog = document.getElementById('ticketTariffDialog');
    if (!type || !dialog) return;
    document.getElementById('ticketTariffDialogTitle').textContent = `Нова ревізія: ${type.name}`;
    document.getElementById('ticketTariffDialogMeta').textContent = `${column?.label || context} · поточна ревізія ${tariff?.revision ?? 0} · остання ${latestTariff?.revision ?? 0}`;
    document.getElementById('ticketTariffCode').value = code;
    document.getElementById('ticketTariffContext').value = context;
    document.getElementById('ticketTariffDay').value = dayType;
    document.getElementById('ticketTariffExpectedRevision').value = String(latestTariff?.revision ?? 0);
    document.getElementById('ticketTariffAvailability').value = tariff?.availability || 'available';
    const amountInput = document.getElementById('ticketTariffAmount');
    amountInput.value = tariff?.amountUah ?? '';
    amountInput.setAttribute('aria-invalid', 'false');
    syncAdmissionTicketTariffAmountInput(tariff?.availability || 'available');
    document.getElementById('ticketTariffEffectiveFrom').value = admissionTicketTodayDateOnly();
    document.getElementById('ticketTariffChangeNote').value = '';
    const error = document.getElementById('ticketTariffError');
    error.textContent = errorMessage;
    error.classList.toggle('hidden', !errorMessage);
    dialog.showModal();
}

async function saveAdmissionTicketTariffRevision(event) {
    event.preventDefault();
    if (!canEditAdmissionTicketTariffs || admissionTicketTariffSaving) return;
    const code = document.getElementById('ticketTariffCode').value;
    const admissionContext = document.getElementById('ticketTariffContext').value;
    const dayType = document.getElementById('ticketTariffDay').value;
    const availability = document.getElementById('ticketTariffAvailability').value;
    const saveButton = document.getElementById('ticketTariffSave');
    const error = document.getElementById('ticketTariffError');
    const amountInput = document.getElementById('ticketTariffAmount');
    const amountRaw = String(amountInput?.value || '').trim();
    const amountUah = Number(amountRaw);
    error.classList.add('hidden');
    amountInput?.setAttribute('aria-invalid', 'false');
    if (
        availability === 'available'
        && (
            !amountRaw
            || !Number.isSafeInteger(amountUah)
            || amountUah < 0
            || amountUah > 2147483647
        )
    ) {
        error.textContent = 'Вкажіть суму цілими гривнями від 0 до 2 147 483 647.';
        error.classList.remove('hidden');
        amountInput?.setAttribute('aria-invalid', 'true');
        amountInput?.focus();
        return;
    }
    admissionTicketTariffSaving = true;
    saveButton.disabled = true;
    saveButton.textContent = 'Збереження…';
    const result = await apiCreateAdmissionTicketTariffRevision(code, {
        admissionContext,
        dayType,
        availability,
        amountUah: availability === 'available'
            ? amountUah
            : null,
        effectiveFrom: document.getElementById('ticketTariffEffectiveFrom').value,
        expectedRevision: Number(document.getElementById('ticketTariffExpectedRevision').value),
        changeNote: document.getElementById('ticketTariffChangeNote').value.trim() || null
    });
    admissionTicketTariffSaving = false;
    saveButton.disabled = false;
    saveButton.textContent = 'Зберегти ревізію';
    if (result?.success) {
        document.getElementById('ticketTariffDialog').close();
        admissionTicketCatalog = null;
        await loadAdmissionTicketCatalog({ force: true });
        return;
    }
    if (result?.status === 409) {
        document.getElementById('ticketTariffDialog').close();
        admissionTicketCatalog = null;
        await loadAdmissionTicketCatalog({ force: true });
        openAdmissionTicketTariffDialog({
            code,
            context: admissionContext,
            dayType,
            errorMessage: 'Тариф уже змінив інший керівник. Показано актуальну ревізію — перевірте значення і повторіть зміну.'
        });
        return;
    }
    error.textContent = admissionTicketLocalizedMessage(
        result?.error,
        'Не вдалося зберегти тариф. Перевірте дані та повторіть спробу.'
    );
    error.classList.remove('hidden');
}

function bindAdmissionTicketCatalogUi() {
    const matrix = document.getElementById('ticketCatalogMatrix');
    if (!matrix || matrix.dataset.bound === 'true') return;
    matrix.dataset.bound = 'true';
    matrix.addEventListener('click', event => {
        const button = event.target.closest('.ticket-tariff-edit');
        if (!button) return;
        openAdmissionTicketTariffDialog({
            code: button.dataset.ticketCode,
            context: button.dataset.admissionContext,
            dayType: button.dataset.dayType
        });
    });
    document.getElementById('ticketCatalogRefresh')?.addEventListener('click', () => {
        admissionTicketCatalog = null;
        void loadAdmissionTicketCatalog({ force: true });
    });
    document.getElementById('ticketTariffCancel')?.addEventListener('click', () => {
        if (!admissionTicketTariffSaving) document.getElementById('ticketTariffDialog')?.close();
    });
    document.getElementById('ticketTariffAvailability')?.addEventListener('change', event => {
        syncAdmissionTicketTariffAmountInput(event.target.value);
    });
    document.getElementById('ticketTariffForm')?.addEventListener('submit', saveAdmissionTicketTariffRevision);
}

// ==========================================
// INIT
// ==========================================

async function initCenterPage() {
    // Dark mode
    if (typeof initDarkMode === 'function') initDarkMode();

    const authed = await initAuth();
    if (!authed) return;

    const showPromos = canViewCenterRevenue && canAccess('promos.report') && canAccessPage('/promos');
    document.getElementById('promoSettingsLink')?.classList.toggle('hidden',!showPromos);
    if (window.location.pathname === '/promos' || new URLSearchParams(window.location.search).get('tab') === 'promos') {
        const root = document.getElementById('promoApp');
        if (!showPromos) root.textContent = 'Для перегляду звіту потрібне право «Бачити промокоди».';
        else await openPromoDirectory(root);
        return;
    }
    // Page access comes from the /center page capability (same guard as the API).
    if (!canOpenCenterPage) {
        document.querySelector('.center-page').innerHTML = `
            <div class="center-empty" style="padding:60px">
                <span style="font-size:48px">🔒</span>
                <h2>Доступ обмежено</h2>
                <p>Ця сторінка доступна тільки адміністраторам</p>
                <a href="/" style="color:var(--primary);font-weight:700">← Повернутись на таймлайн</a>
            </div>`;
        return;
    }

    if (await initFormerTabLinks()) return;
    bindAdmissionTicketCatalogUi();
    syncCenterRevenueUi();
    const proposalSection = document.getElementById('proposalsSection');
    if (proposalSection) {
        proposalSection.hidden = !showPromos;
        proposalSection.querySelector('button')?.classList.toggle('hidden',!canAccess('promos.manage'));
    }
    if (new URLSearchParams(window.location.search).get('tab') === 'tickets') {
        void loadAdmissionTicketCatalog();
    }
    setInitialLoadingStates();

    enhanceCenterSectionHeaders();
    // Restore collapsed sections from localStorage
    restoreCollapsedState();

    // KPI period tabs
    document.querySelectorAll('#kpiTabs .kpi-period-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('#kpiTabs .kpi-period-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            currentPeriod = tab.dataset.period;
            if (centerData) renderKPI(centerData.kpi, currentPeriod);
        });
    });

    bindCenterMoney();
    bindCenterSectionLoading();
    await loadInitiallyVisibleCenterSections();
    initAddLeadBtn();

    // Profile handler
    if (typeof initProfileHandler === 'function') initProfileHandler();
}

window.addEventListener('center:tab-change', event => {
    if (event.detail?.tab === 'tickets') void loadAdmissionTicketCatalog();
});

// ==========================================
// COLLAPSIBLE SECTIONS
// ==========================================

function toggleSection(titleEl) {
    const section = titleEl.closest('.center-section');
    if (!section) return;
    section.classList.toggle('collapsed');
    const expanded = !section.classList.contains('collapsed');
    const toggle = section.querySelector('.center-section-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    // Save state
    const sectionId = section.id;
    if (sectionId) {
        const collapsed = JSON.parse(localStorage.getItem('center_collapsed') || '{}');
        collapsed[sectionId] = section.classList.contains('collapsed');
        localStorage.setItem('center_collapsed', JSON.stringify(collapsed));
    }
    if (expanded) {
        void loadCenterSection(sectionId);
        window.dispatchEvent(new CustomEvent('center:section-open', { detail: { sectionId } }));
    }
}

function restoreCollapsedState() {
    const saved = JSON.parse(localStorage.getItem('center_collapsed') || '{}');
    // Keep the first screen focused on KPI and money. Sections explicitly left open by a
    // user are restored and loaded once during startup below.
    const defaultOpen = ['kpiSection', 'moneySection'];
    document.querySelectorAll('.center-section').forEach(section => {
        const id = section.id;
        if (!id) return;
        const collapsed = id in saved ? Boolean(saved[id]) : !defaultOpen.includes(id);
        section.classList.toggle('collapsed', collapsed);
        const toggle = section.querySelector('.center-section-toggle');
        if (toggle) toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
}

function enhanceCenterSectionHeaders() {
    document.querySelectorAll('.center-section').forEach(section => {
        const title = section.querySelector(':scope > .center-section-title');
        const body = section.querySelector(':scope > .section-body');
        if (!title || !body || title.dataset.centerSectionEnhanced === 'true') return;
        const bodyId = body.id || `${section.id || 'center'}Body`;
        body.id = bodyId;
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'center-section-toggle';
        toggle.setAttribute('aria-controls', bodyId);
        toggle.setAttribute('aria-expanded', section.classList.contains('collapsed') ? 'false' : 'true');
        Array.from(title.childNodes).forEach(node => {
            if (node.nodeType === Node.ELEMENT_NODE && node.matches('.btn-center-action')) return;
            toggle.appendChild(node);
        });
        title.removeAttribute('onclick');
        title.prepend(toggle);
        toggle.addEventListener('click', () => toggleSection(toggle));
        title.dataset.centerSectionEnhanced = 'true';
    });
}

function centerSectionLoader(sectionId) {
    if (!canViewCenterRevenue && CENTER_FINANCIAL_ONLY_SECTIONS.has(sectionId)) return null;
    const loaders = {
        kpiSection: loadOverview,
        moneySection: loadMoney,
        leadPathSection: loadLeadPath,
        hotLeadsSection: loadHotLeads,
        conversionSection: loadConversion,
        chartsSection: loadCharts,
        goalsSection: loadGoals,
        briefingSection: loadBriefing,
        workersSection: loadWorkers,
        weekLoadSection: loadWeekLoad,
        workloadSection: loadWorkload,
        tasksSection: loadTasks,
        perfSection: loadProgramPerformance,
        heatmapSection: loadHeatmap,
        crossSellSection: loadCrossSell,
        loyaltySection: loadLoyalty,
        proposalsSection: loadProposals,
        pricesSection: loadPrices,
        catalogSection: loadCatalog,
        reconciliationSection: loadReconciliation,
        eventLogSection: loadEventLog,
        reportSection: loadReport
    };
    return loaders[sectionId] || null;
}

function centerSectionRetry(section) {
    const body = section?.querySelector('.section-body');
    if (!body || body.querySelector('[data-center-section-retry]')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-center-action';
    button.dataset.centerSectionRetry = section.id;
    button.textContent = 'Повторити';
    body.appendChild(button);
}

function clearCenterSectionRetry(section) {
    section?.querySelectorAll('[data-center-section-retry]').forEach(button => button.remove());
}

function isInitiallyVisibleCenterSection(section) {
    if (!section?.id || section.classList.contains('collapsed')) return false;
    if (section.hidden || section.style.display === 'none') return false;
    return !section.closest('[hidden], .hidden');
}

async function loadInitiallyVisibleCenterSections() {
    const sections = [...document.querySelectorAll('.center-section')]
        .filter(isInitiallyVisibleCenterSection)
        .filter(section => typeof centerSectionLoader(section.id) === 'function');
    await Promise.all(sections.map(section => loadCenterSection(section.id)));
}

async function loadCenterSection(sectionId, { force = false } = {}) {
    const loader = centerSectionLoader(sectionId);
    if (!loader) return;
    const previous = centerSectionState.get(sectionId);
    if (previous?.status === 'loading') return previous.promise;
    if (!force && previous?.status === 'loaded') return previous.promise;
    const section = document.getElementById(sectionId);
    clearCenterSectionRetry(section);
    const promise = Promise.resolve()
        .then(loader)
        .then(() => {
            scrubCenterFinancialFragments();
            const failed = Boolean(section?.querySelector('.center-state.is-error, .center-state--error, .center-error'));
            centerSectionState.set(sectionId, { status: failed ? 'error' : 'loaded', promise: null });
            if (failed) centerSectionRetry(section);
            else clearCenterSectionRetry(section);
        })
        .catch(err => {
            console.error(`Center section ${sectionId} load failed`, err);
            centerSectionState.set(sectionId, { status: 'error', promise: null });
            centerSectionRetry(section);
        });
    centerSectionState.set(sectionId, { status: 'loading', promise });
    return promise;
}

function bindCenterSectionLoading() {
    if (bindCenterSectionLoading.bound) return;
    bindCenterSectionLoading.bound = true;
    document.addEventListener('click', event => {
        const retry = event.target.closest('[data-center-section-retry]');
        if (!retry) return;
        event.preventDefault();
        void loadCenterSection(retry.dataset.centerSectionRetry, { force: true });
    });
}

document.addEventListener('DOMContentLoaded', initCenterPage);

function promoSizeText(type, value) {
    return value == null ? 'розмір приховано' : type === 'percent' ? String(value).replace('.', ',') + '%' : formatPrice(value);
}

async function openPromoDirectory(root) {
    const categories = { all:'Усі послуги', workshop:'Майстер-класи', party:'Свята', tickets:'Квитки', catalog:'Каса' };
    const esc = text => escapeHtml(String(text ?? ''));
    const cost = formatPrice;
    const format = day => day ? day.slice(0,10).split('-').reverse().join('.') : '';
    const period = item => item.valid_from || item.valid_until ? (format(item.valid_from)||'…')+' — '+(format(item.valid_until)||'…') : 'Безстроково';
    const rate = item => (Number(item.value) ? '−' : '')+promoSizeText(item.type,item.value);
    const label = item => categories[item.category || 'all'] || item.category;
    const uses = item => item.usage_count+' / '+(item.max_uses || '∞');
    const pair = (key,value) => `<div class="pc-pair"><span>${esc(key)}</span><b>${esc(value)}</b></div>`;
    const button = (key,text,primary=false) => `<button type="button" data-pc="${key}" class="${primary?'pc-primary':''}">${esc(text)}</button>`;
    const centerLink = canOpenCenterPage ? '<a href="/center">Центр керування</a>　 /　 ' : '';
    const header = '<div class="pc-nav">'+centerLink+'Клієнти й продажі</div>';
    const back = button('list','← Усі коди');
    const focus = () => { root.querySelector('h1')?.focus(); };
    const message = text => {
        let box=root.querySelector('[role="alert"]');
        if (!box) { box=document.createElement('p');box.setAttribute('role','alert');root.prepend(box); }
        box.textContent=text;
        if (text) box.scrollIntoView({block:'nearest'});
    };
    const request = async (path,method='GET',body) => {
        const fallback = method === 'GET' ? 'Не вдалося завантажити промокоди.' : 'Не вдалося зберегти зміни.';
        const response = await fetch('/api/loyalty/'+path, {
            method, headers:getAuthHeaders(!!body), body:body ? JSON.stringify(body) : undefined, cache:'no-store'
        });
        const result = await centerMutationJson(response, fallback);
        if (!result || result.success === false) throw result || centerApiFailure({}, fallback);
        return result;
    };
    let codes=[],settings={},current,query='',filter='',busy=false;
    function state(item) {
        if (item.valid_until && item.valid_until<settings.today) return 'Завершено';
        if (!item.is_active) return 'Пауза';
        if (item.valid_from && item.valid_from>settings.today) return 'Заплановано';
        if (item.max_uses && Number(item.usage_count)+Number(item.holds)>=item.max_uses) return 'Вичерпано';
        return 'Активний';
    }
    const chip = item => `<span class="pc-status pc-${state(item).toLowerCase()}">${state(item)}</span>`;
    function drawRows() {
        const rows=codes.filter(d=>(!filter || filter===state(d)) && (d.name+' '+d.code).toLowerCase().includes(query.trim().toLowerCase()));
        root.querySelector('#pcRows').innerHTML=rows.length ? rows.map(d=>`<button type="button" class="pc-row" data-pc="detail" data-id="${d.id}">
            <span><b>${esc(d.code)}</b><small>${esc(d.name)}</small></span>
            <span>${esc(rate(d))} · ${esc(label(d))}</span><span>${esc(period(d))}</span>
            <span class="pc-count">${esc(uses(d))}${d.holds?'<small>Резервів '+Number(d.holds)+'</small>':''}</span>${chip(d)}</button>`).join('') :
            '<p style="padding:24px 4px">'+(codes.length?'За цими умовами кодів немає.':'Промокодів ще немає.')+'</p>';
    }
    function audit(history) {
        const describe = d => d.cap_percent ? 'Межа '+d.cap_percent+'%'+(d.exact_discounts===undefined ? '' : ' · копійки '+(d.exact_discounts?'увімкнено':'вимкнено')) :
            [d.public_code || d.code,d.name,rate(d),label(d),period(d),'від '+cost(d.min_order || 0),
             'ліміт '+(d.max_uses||'∞')+', на клієнта '+(d.per_customer||'∞'),d.is_active?'увімкнено':'пауза'].join(' · ');
        return history.map(h=>`<div class="pc-pair"><span><strong>${esc(h.actor)} · ${esc(new Date(h.changed_at).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv'}))}</strong>
            ${h.previous?'<small>Було · '+esc(describe(h.previous))+'</small>':''}<small>Стало · ${esc(describe(h.current_value))}</small></span></div>`).join('') || '<p>Змін поки немає.</p>';
    }
    async function list() {
        [settings,codes]=await Promise.all([request('promos'),request('discounts')]);
        current=null;
        root.innerHTML=header+`<div class="pc-top"><h1 tabindex="-1">Промокоди</h1>${settings.canManage?button('new','＋ Новий код',true):''}</div>
        <div class="pc-grid"><label>Пошук<input type="search" id="pcQuery" value="${esc(query)}" placeholder="Код або назва"></label>
        <label>Стан<select id="pcFilter"><option value="">Усі · ${codes.length}</option>${['Активний','Заплановано','Пауза','Вичерпано','Завершено'].map(k=>`<option ${k===filter?'selected':''} value="${k}">${k} · ${codes.filter(d=>state(d)===k).length}</option>`).join('')}</select></label></div>
        <div class="pc-row pc-head" style="margin-top:20px"><span>Код і назва</span><span>Знижка</span><span>Строк</span><span>Використано</span><span style="justify-self:end">Стан</span></div>
        <div id="pcRows"></div><details><summary>Максимальна знижка · ${settings.capPercent}%</summary>
        <p>Для придатних позицій діє одна найвигідніша знижка. Пільгові квитки не входять.</p>
        ${settings.canManage?`<form id="pcCap" class="pc-top"><label>Межа, %<input name="cap" type="number" value="${settings.capPercent}" min="1" max="99" required></label><button>Зберегти межу</button></form>`:''}
        ${exactSwitch()}${audit(settings.history)}</details>`;
        drawRows();
        focus();
    }
    // Absent until the database can store kopecks, then an explicit choice of one business.
    function exactSwitch() {
        if (settings.exactDiscounts===null || settings.exactDiscounts===undefined) return '';
        const on=settings.exactDiscounts;
        return `<div class="pc-top pc-exact"><div><b>Копійки у відсотках · ${on?'увімкнено':'вимкнено'}</b>
            <small>${on?'101 ₴ зі знижкою 12,5% = 88,38 ₴.':'Зараз сума округлюється до гривні: 101 ₴ зі знижкою 12,5% = 88 ₴.'} Збережені бронювання не перераховуються.${settings.canSwitchExact?'':' Змінює власник або директор.'}</small></div>
            ${settings.canSwitchExact?button('exact',on?'Вимкнути копійки':'Увімкнути копійки'):''}</div>`;
    }
    // The size of a code in hundredths, or the reason why it cannot be saved. The server repeats the same checks.
    function promoSize(text, percent) {
        const units = parseHundredths(text);
        const kept = percent && current?.type==='percent' && units===parseHundredths(current.value);
        if (percent && settings.exactDiscounts) return units!==null && units<=10000 ? { units }
            : { error:'Введіть від 0 до 100%, не більше двох знаків після коми, наприклад 12,55.' };
        if (units!==null && (kept || (units%100===0 && units>=100 && units<=(percent?10000:1000000000)))) return { units };
        return { error:percent ? 'Введіть цілий відсоток від 1 до 100.' : 'Введіть цілу суму від 1 до 10 000 000 ₴.' };
    }
    function edit(item={}) {
        if (item.value!=null) item={...item,value:String(item.value).replace('.',',')};
        const field = (name,text,type='text',attrs='')=>`<label>${text}<input name="${name}" type="${type}" ${attrs} value="${esc(item[name]??'')}"></label>`;
        root.innerHTML=header+back+`<form id="pcEditor"><div class="pc-top"><h1 tabindex="-1">${item.id?'Редагування коду':'Новий код'}</h1>
        <button class="pc-primary">${item.id?'Зберегти зміни':'Створити код'}</button></div><div role="alert"></div>
        <div class="pc-grid"><div class="pc-grid">
        ${field('name','Назва','text','required maxlength="200"')}${field('code','Код','text','required maxlength="40" autocomplete="off"')}
        <label>Тип знижки<select name="type"><option value="percent">Відсоток</option><option value="fixed" ${item.type==='fixed'?'selected':''}>Сума у ₴</option></select></label>
        ${field('value',settings.exactDiscounts?'Розмір (% до сотих або цілі ₴)':'Розмір (ціле число)','text',`inputmode="${settings.exactDiscounts?'decimal':'numeric'}" autocomplete="off" required`)}
        <label>Послуги<select name="category">${Object.entries(categories).map(([k,v])=>`<option value="${k}" ${k===item.category?'selected':''}>${v}</option>`).join('')}</select></label>
        ${field('min_order','Мінімальна сума, ₴','number','min="0" placeholder="0"')}
        ${field('valid_from','Початок за Києвом','date')}${field('valid_until','До кінця дня','date')}
        ${field('max_uses','Використань усього','number','min="1" placeholder="Без обмежень"')}
        ${field('per_customer','На одного клієнта','number','min="1" placeholder="Без обмежень"')}
        </div><aside class="pc-preview"><h2>Як зміниться ціна</h2><label>Приклад замовлення, ₴<input type="text" inputmode="decimal" name="sample" value="4320"></label>
        <div id="pcExample"></div><small>Знижки не додаються. Межа — ${settings.capPercent}%. Система обирає найвигіднішу пропозицію.</small></aside></div></form>`;
        preview();
        focus();
    }
    function preview() {
        const editor = root.querySelector('#pcEditor');
        const field = editor.elements.namedItem('value');
        const percent = editor.elements.namedItem('type').value === 'percent';
        // A number input can silently turn a typed decimal comma into a different integer.
        const { units, error } = promoSize(field.value, percent);
        field.setCustomValidity(error && field.value ? error : '');
        if (error) {
            root.querySelector('#pcExample').textContent = field.value ? error : 'Вкажіть розмір знижки.';
            return;
        }
        const data = new FormData(editor);
        const gross = parseHundredths(data.get('sample'));
        if (!gross) {
            root.querySelector('#pcExample').textContent = 'Введіть приклад суми, наприклад 101 або 101,50.';
            return;
        }
        const cap = settings.capPercent;
        // The server repeats this: an exact percent rounds the sum to pay once, half a kopeck up.
        const exact = percent && settings.exactDiscounts;
        const applied = exact ? Math.min(units, cap*100) : units;
        const requested = percent ? Math.round(gross*units/1000000)*100 : units;
        const saving = exact ? gross-Number((BigInt(gross)*BigInt(10000-applied)+5000n)/10000n)
            : Math.min(requested, Math.floor(gross*cap/10000)*100);
        const capped = exact ? units>applied : requested>saving;
        root.querySelector('#pcExample').innerHTML=gross<Number(data.get('min_order') || 0)*100?'<p>Менше мінімальної суми.</p>':
            pair(categories[data.get('category')],cost(gross/100))+pair(data.get('code')?.toUpperCase() || 'Знижка',(saving?'−':'')+cost(saving/100))+
            '<h3>'+pair('До оплати',cost((gross-saving)/100))+'</h3>'+(capped?'<p>Знижку обмежено до '+cap+'%.</p>':'');
    }
    async function detail(item) {
        const result=await request('promos/'+item.id+'/report');
        current=item;
        const sum=k=>result.sources.reduce((n,r)=>n+Number(r[k]),0);
        const net=(sum('gross')-sum('savings'))/100;
        const stats=[['Використано',uses(item)],['До знижки',cost(sum('gross')/100)],['Надано знижок',cost(sum('savings')/100)],['Після повернень',cost(net-sum('refunds')/100)]];
        root.innerHTML=header+`<div class="pc-top">${back}${settings.canManage?button('edit','Редагувати')+button('toggle',item.is_active?'Призупинити':'Увімкнути',true):''}</div>
         <h1 tabindex="-1">${esc(item.code)} / ${esc(item.name)}</h1><p>${chip(item)}　 ${esc(rate(item))} · ${esc(label(item))} · ${esc(period(item))}</p>
         <small>Від ${cost(item.min_order || 0)} · На одного клієнта ${item.per_customer || 'без обмежень'}</small>
         <div class="pc-stats">${stats.map(([k,v])=>`<div><small>${k}</small><b>${esc(v)}</b></div>`).join('')}</div>
         <div class="pc-grid"><div><h2>Звідки прийшли клієнти</h2>${result.sources.filter(r=>r.payments).map(r=>pair(r.source_name,r.payments)).join('') || 'Оплат ще немає.'}</div>
         <div><h2>Що враховано</h2>${pair('Оплачено',cost(net))}${pair('Повернено',cost(sum('refunds')/100))}${pair('Скасовано до оплати',sum('cancellations'))}${pair('Резервів зараз',sum('holds'))}</div></div>
         <details><summary>Журнал змін · час за Києвом</summary>${audit(result.history)}</details>`;
        focus();
    }
    async function run(action) {
        if (busy) return;
        busy=true;
        root.setAttribute('aria-busy','true');
        try { await action(); }
        catch (err) {
            const failure = err?.success === false ? err : centerApiFailure(err, 'Не вдалося оновити дані.');
            message(failure.offline ? 'Перевірте з’єднання і спробуйте ще раз.' : failure.error);
        }
        finally { busy=false;root.removeAttribute('aria-busy'); }
    }
    root.oninput=e=>{
        if (e.target.id==='pcQuery') {query=e.target.value;drawRows();}
        if (e.target.id==='pcFilter') {filter=e.target.value;drawRows();}
        if (e.target.closest('#pcEditor')) preview();
    };
    root.onclick=e=>{
        const btn=e.target.closest('button[data-pc]');
        if (!btn) return;
        run(async()=>{
            switch(btn.dataset.pc) {
            case 'new':current=null;return edit();
            case 'edit':return edit(current);
            case 'detail':return detail(codes.find(d=>String(d.id)===btn.dataset.id));
            case 'toggle': {
                if (!await confirmModal((current.is_active?'Призупинити ':'Увімкнути ')+current.code+'?')) return;
                await request('discounts/'+current.id,'PUT',{is_active:!current.is_active});
                return list();
            }
            case 'exact': {
                const enabled=!settings.exactDiscounts;
                if (!await confirmModal(enabled?'Рахувати відсоток нових знижок до копійки?':'Повернути округлення нових знижок до гривні?')) return;
                await request('promos/exact','PUT',{enabled});
                return list();
            }
            default:return list();
            }
        });
    };
    root.onsubmit=e=>{
        e.preventDefault();
        const f=e.target;
        run(async()=>{
            const form=Object.fromEntries(new FormData(f));
            if (f.id==='pcCap') await request('promos/cap','PUT',{capPercent:Number(form.cap)});
            else {
                delete form.sample;
                form.value=parseHundredths(form.value)/100;
                for (const key of ['min_order','max_uses','per_customer']) form[key]=form[key]?Number(form[key]):null;
                form.min_order ||= 0;
                form.valid_from ||= null;
                form.valid_until ||= null;
                await request(current?'discounts/'+current.id:'discounts',current?'PUT':'POST',form);
                query='';filter='';
            }
            await list();
        });
    };
    root.innerHTML='Завантаження промокодів… '+button('list','Повторити');
    await run(list);
}
