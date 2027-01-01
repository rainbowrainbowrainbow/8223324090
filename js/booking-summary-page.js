'use strict';

(function () {
    const API_BASE = '/api';
    let currentSummary = null;
    let currentSummaryRequest = {
        id: '',
        businessContext: 'event_genix',
        groupId: '',
        mode: 'client'
    };
    let arrivalSaveInFlight = false;
    let summaryLoadGeneration = 0;
    let summaryRealtimeRefreshTimer = null;

    const SUMMARY_ARRIVAL_EDIT_ROLES = new Set([
        'creator', 'director', 'vice_director', 'senior_manager', 'manager',
        'accountant', 'art_director', 'marketer', 'it_specialist', 'hr', 'admin', 'reception'
    ]);

    function qs() {
        return new URLSearchParams(window.location.search || '');
    }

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

    function storedToken() {
        try {
            return localStorage.getItem('pzp_token') || localStorage.getItem('pzp_access_token') || '';
        } catch {
            return '';
        }
    }

    function setState(message, type = 'info') {
        const state = el('bookingSummaryState');
        if (!state) return;
        state.hidden = !message;
        state.textContent = message || '';
        state.dataset.state = type;
    }

    function showToast(message) {
        const old = document.querySelector('.booking-summary-toast');
        if (old) old.remove();
        const toast = document.createElement('div');
        toast.className = 'booking-summary-toast';
        toast.textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 1600);
    }

    function storedSummaryUser() {
        try {
            const parsed = JSON.parse(localStorage.getItem('pzp_current_user') || '{}');
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }

    function summaryCanEditArrival() {
        try {
            if (typeof canAccess === 'function') return Boolean(canAccess('edit_booking'));
        } catch {}

        const user = storedSummaryUser();
        const permissions = user.permissions || {};
        if (permissions.actions && Object.prototype.hasOwnProperty.call(permissions.actions, 'edit_booking')) {
            return Boolean(permissions.actions.edit_booking);
        }
        const denylist = [...(user.actionDenylist || []), ...(user.action_denylist || []), ...(permissions.actionDenylist || [])];
        if (denylist.includes('edit_booking')) return false;
        const allowlist = [...(user.actionAllowlist || []), ...(user.action_allowlist || []), ...(permissions.actionAllowlist || [])];
        if (allowlist.includes('edit_booking')) return true;

        let previewRole = '';
        let workingRole = '';
        try {
            previewRole = sessionStorage.getItem('testRole') || localStorage.getItem('pzp_test_role') || '';
            workingRole = localStorage.getItem('pzp_working_role') || '';
        } catch {}
        const roles = previewRole
            ? [previewRole]
            : [workingRole, user.effectiveRole, user.workingRole, user.activeRole, user.role, ...(user.roles || []), ...(user.extraRoles || []), ...(user.extra_roles || [])];
        return roles.filter(Boolean).some(role => SUMMARY_ARRIVAL_EDIT_ROLES.has(String(role)));
    }
    function summaryCanExportPdf() {
        if (currentSummary?.modeContract?.showPrices === false) return false;
        try {
            return typeof canAccess === 'function'
                && canAccess('view_revenue')
                && canAccess('export_data');
        } catch {
            return false;
        }
    }

    function syncSummaryPdfAccess() {
        const button = el('bookingSummaryClientPdf');
        if (!button) return;
        button.hidden = !summaryCanExportPdf();
    }

    function syncSummaryShare() {
        const button = el('bookingSummaryShare');
        if (!button) return;
        const id = currentSummary?.bookingId || currentSummaryRequest.id;
        button.dataset.shareId = id || '';
        button.hidden = !currentSummary || !id || !window.ChatShare?.available(currentSummaryRequest.businessContext);
    }


    function summaryArrivalGroupId(summary = currentSummary) {
        return String(summary?.group?.id || currentSummaryRequest.groupId || '').trim();
    }

    function setArrivalEditorState(state = 'idle', message = '') {
        const section = el('bookingSummaryArrivalEditor');
        const form = el('bookingSummaryArrivalForm');
        const edit = el('bookingSummaryArrivalEdit');
        const input = el('bookingSummaryArrivalInput');
        const save = el('bookingSummaryArrivalSave');
        const cancel = el('bookingSummaryArrivalCancel');
        const status = el('bookingSummaryArrivalStatus');
        if (!section || !form || !input) return;
        const editing = ['editing', 'saving', 'validation_error', 'offline', 'forbidden', 'version_conflict'].includes(state);
        const locked = state === 'saving' || state === 'forbidden';
        section.dataset.state = state;
        form.hidden = !editing;
        if (edit) edit.hidden = editing;
        input.disabled = locked;
        input.setAttribute('aria-invalid', state === 'validation_error' ? 'true' : 'false');
        if (save) {
            save.disabled = locked || arrivalSaveInFlight;
            save.textContent = state === 'saving' ? 'Збереження…' : 'Зберегти';
        }
        if (cancel) cancel.disabled = state === 'saving';
        if (status) status.textContent = message;
    }

    function renderArrivalEditor(summary = currentSummary, options = {}) {
        const section = el('bookingSummaryArrivalEditor');
        const current = el('bookingSummaryArrivalCurrent');
        const input = el('bookingSummaryArrivalInput');
        if (!section || !current || !input) return;
        const groupId = summaryArrivalGroupId(summary);
        const groupStatus = String(summary?.group?.status || '').trim().toLowerCase();
        const visible = Boolean(groupId && (!groupStatus || groupStatus === 'active') && summaryCanEditArrival());
        section.hidden = !visible;
        if (!visible) return;
        const arrival = summaryArrival(summary);
        current.textContent = arrival.time || '—';
        input.value = arrival.time || '';
        setArrivalEditorState(options.edit === true ? 'editing' : 'idle');
        if (options.edit === true) {
            const focusInput = () => input.focus();
            if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(focusInput);
            else setTimeout(focusInput, 0);
        }
    }

    function applyArrivalUpdateToSummary(time, updatedAt) {
        if (!currentSummary) return;
        const nextArrival = {
            ...(currentSummary.arrival || currentSummary.banquetArrival || {}),
            time: time || null,
            updatedAt: updatedAt || null
        };
        currentSummary.arrival = nextArrival;
        currentSummary.banquetArrival = nextArrival;
        if (currentSummary.group) currentSummary.group.updatedAt = updatedAt || currentSummary.group.updatedAt || null;
        if (Array.isArray(currentSummary.schedule)) {
            currentSummary.schedule = currentSummary.schedule.map(item => item?.type === 'arrival'
                ? { ...item, time: time || null }
                : item);
        }
    }

    function startArrivalEditing() {
        if (!currentSummary) return;
        const input = el('bookingSummaryArrivalInput');
        input.value = summaryArrival(currentSummary).time || '';
        setArrivalEditorState('editing');
        input.focus();
    }

    function cancelArrivalEditing() {
        const input = el('bookingSummaryArrivalInput');
        input.value = summaryArrival(currentSummary).time || '';
        setArrivalEditorState('idle');
        el('bookingSummaryArrivalEdit')?.focus();
    }

    async function saveArrival(event) {
        event?.preventDefault?.();
        if (arrivalSaveInFlight || !currentSummary) return;
        const input = el('bookingSummaryArrivalInput');
        const guestArrivalTime = String(input?.value || '').trim();
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(guestArrivalTime)) {
            setArrivalEditorState('validation_error', 'Вкажіть коректний час у форматі HH:mm.');
            input?.focus();
            return;
        }
        const groupId = summaryArrivalGroupId();
        const updatedAt = currentSummary.arrival?.updatedAt || currentSummary.banquetArrival?.updatedAt || currentSummary.group?.updatedAt || '';
        if (!groupId || !updatedAt) {
            setArrivalEditorState('validation_error', 'Не вдалося визначити актуальну версію банкету. Оновіть сторінку.');
            return;
        }

        arrivalSaveInFlight = true;
        setArrivalEditorState('saving', 'Зберігаємо час приходу…');
        try {
            const result = typeof apiUpdateBanquetGuestArrival === 'function'
                ? await apiUpdateBanquetGuestArrival(groupId, guestArrivalTime, updatedAt, {
                    businessContext: currentSummaryRequest.businessContext
                })
                : { success: false, offline: true, error: 'API редагування недоступний.' };
            if (result?.success !== false) {
                applyArrivalUpdateToSummary(result?.arrival?.time || result?.guestArrivalTime || guestArrivalTime, result?.arrival?.updatedAt || result?.updatedAt);
                renderDocument(currentSummary);
                renderArrivalEditor(currentSummary);
                showToast('Час приходу гостей оновлено');
                return;
            }
            if (result.status === 409 && result.code === 'BANQUET_ARRIVAL_VERSION_CONFLICT') {
                applyArrivalUpdateToSummary(result.currentArrival, result.currentUpdatedAt);
                renderDocument(currentSummary);
                renderArrivalEditor(currentSummary, { edit: true });
                input.value = result.currentArrival || '';
                setArrivalEditorState('version_conflict', `Час уже змінено в іншій вкладці. Актуальне значення: ${result.currentArrival || 'не вказано'}.`);
                input.focus();
                return;
            }
            if (result.status === 401 || result.status === 403) {
                setArrivalEditorState('forbidden', 'Недостатньо прав для зміни часу приходу.');
                return;
            }
            if (result.offline || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
                setArrivalEditorState('offline', 'Немає зв’язку із сервером. Перевірте мережу та повторіть збереження.');
                return;
            }
            setArrivalEditorState('validation_error', result.error || 'Не вдалося зберегти час приходу.');
        } catch (err) {
            console.error('[booking-summary] arrival update failed', err);
            setArrivalEditorState('offline', 'Немає зв’язку із сервером. Перевірте мережу та повторіть збереження.');
        } finally {
            arrivalSaveInFlight = false;
            const save = el('bookingSummaryArrivalSave');
            const state = el('bookingSummaryArrivalEditor')?.dataset.state;
            if (save) save.disabled = state === 'saving' || state === 'forbidden';
        }
    }

    function formatDate(value) {
        if (!value) return '—';
        const text = String(value).slice(0, 10);
        const parts = text.split('-');
        if (parts.length === 3) return `${parts[2]}.${parts[1]}.${parts[0]}`;
        return text;
    }

    function formatBirthday(value) {
        if (!value) return '—';
        const text = String(value).trim();
        const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) return `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1]}`;
        const date = new Date(text);
        if (Number.isNaN(date.getTime())) return '—';
        return date.toLocaleDateString('uk-UA', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });
    }

    function summaryCelebrants(summary = {}) {
        const explicit = Array.isArray(summary.celebrants) ? summary.celebrants : [];
        const customerChildren = Array.isArray(summary.customer?.children) ? summary.customer.children : [];
        const fallback = summary.celebrant ? [summary.celebrant] : [];
        return [...explicit, ...customerChildren, ...fallback]
            .map(child => ({
                name: String(child?.name || child?.childName || child?.child_name || '').trim(),
                birthday: String(child?.birthday || child?.birthDate || child?.childBirthday || child?.child_birthday || '').trim()
            }))
            .filter(child => child.name || child.birthday)
            .filter((child, index, rows) => rows.findIndex(item =>
                item.name === child.name && item.birthday === child.birthday
            ) === index);
    }

    function summaryCelebrantsNames(summary = {}) {
        const names = summaryCelebrants(summary).map(child => child.name).filter(Boolean);
        return names.length ? names.join(', ') : null;
    }

    function summaryCelebrantsBirthdays(summary = {}) {
        const birthdays = summaryCelebrants(summary).map(child => child.birthday).filter(Boolean);
        return birthdays.length ? birthdays.map(formatBirthday).join(', ') : null;
    }

    function formatDateTime(value) {
        if (!value) return '—';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleString('uk-UA', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function formatCurrencyLabel(currency = 'UAH') {
        const normalized = String(currency || 'UAH').trim();
        return normalized.toUpperCase() === 'UAH' ? '₴' : normalized;
    }

    function formatMoney(value, currency = 'UAH') {
        const n = summaryMoneyAmount(value);
        if (!Number.isFinite(n)) return '—';
        return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n)} ${formatCurrencyLabel(currency)}`;
    }

    function summaryMoneyAmount(value) {
        if (value === undefined || value === null || value === '') return NaN;
        const normalized = typeof value === 'string'
            ? value.replace(/\s+/g, '').replace(',', '.').replace(/[^\d.-]/g, '')
            : value;
        if (typeof normalized === 'string' && !/[0-9]/.test(normalized)) return NaN;
        return Number(normalized);
    }

    function summaryMoney(value) {
        const n = summaryMoneyAmount(value);
        return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
    }

    function formatValue(value) {
        if (value === undefined || value === null || value === '') return '—';
        return String(value);
    }

    const SUMMARY_MENU_PORTION_UNITS = new Set(['порція', 'порції', 'порцій', 'порц', 'portion', 'portions']);
    const SUMMARY_MENU_ADDON_UNITS = new Set(['додаток', 'додатки', 'додатків']);

    function summaryMenuQuantityNumber(value) {
        const number = Number(String(value ?? '').replace(',', '.'));
        if (!Number.isFinite(number) || number <= 0) return '';
        return Number.isInteger(number)
            ? String(number)
            : new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 }).format(number);
    }

    function summaryMenuPortionWord(value) {
        const number = Number(String(value ?? '').replace(',', '.'));
        const absolute = Math.abs(number);
        const integer = Math.floor(absolute);
        if (!Number.isInteger(number)) return 'порції';
        const mod10 = integer % 10;
        const mod100 = integer % 100;
        if (mod10 === 1 && mod100 !== 11) return 'порція';
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'порції';
        return 'порцій';
    }

    function summaryMenuAddonWord(value) {
        const number = Number(String(value ?? '').replace(',', '.'));
        const absolute = Math.abs(number);
        const integer = Math.floor(absolute);
        if (!Number.isInteger(number)) return 'додатки';
        const mod10 = integer % 10;
        const mod100 = integer % 100;
        if (mod10 === 1 && mod100 !== 11) return 'додаток';
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'додатки';
        return 'додатків';
    }

    function normalizeSummaryMenuServingUnitDisplay(value) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        return raw
            .replace(/\s+/g, ' ')
            .replace(/^(\d+(?:[.,]\d+)?)\s*(г|гр|гр\.|грам|грами|грамів)$/i, '$1 г')
            .replace(/^(\d+(?:[.,]\d+)?)\s*(кг|kg)$/i, '$1 кг');
    }

    function isSummaryMenuPortionServingUnit(value) {
        const normalized = String(value || '').trim().toLowerCase();
        return !normalized || SUMMARY_MENU_PORTION_UNITS.has(normalized);
    }

    function isSummaryMenuAddonServingUnit(value) {
        const normalized = normalizeSummaryMenuServingUnitDisplay(value).toLowerCase().replace(/\.$/, '');
        return SUMMARY_MENU_ADDON_UNITS.has(normalized);
    }

    function isSummaryMenuPackServingUnit(value) {
        return /^\d+(?:[.,]\d+)?\s*(г|гр|гр\.|грам|грами|грамів|кг|kg)$/i.test(String(value || '').trim());
    }

    function summaryMenuQuantityLabel(row = {}) {
        const meta = row.meta || {};
        const quantity = summaryMenuQuantityNumber(row.quantity);
        if (!quantity) return formatValue(row.quantity);
        const rawUnit = meta.servingUnit || row.servingUnit || row.serving_unit || meta.priceUnit || row.priceUnit || row.price_unit || '';
        if (isSummaryMenuPortionServingUnit(rawUnit)) return `${quantity} ${summaryMenuPortionWord(row.quantity)}`;
        const unit = normalizeSummaryMenuServingUnitDisplay(rawUnit);
        if (isSummaryMenuAddonServingUnit(unit)) return `${quantity} ${summaryMenuAddonWord(row.quantity)}`;
        if (isSummaryMenuPackServingUnit(rawUnit) && unit) return `${quantity} ${summaryMenuPortionWord(row.quantity)} по ${unit}`;
        return unit ? `${quantity} ${unit}` : `${quantity} ${summaryMenuPortionWord(row.quantity)}`;
    }

    function summaryEntryQuantityLabel(row = {}) {
        const quantity = summaryMenuQuantityNumber(row.quantity);
        return quantity ? `${quantity} дітей` : formatValue(row.quantity);
    }

    function summaryOrderQuantityLabel(row = {}) {
        if (row?.type === 'ticket') {
            const quantity = summaryMenuQuantityNumber(row.quantity);
            return quantity
                ? `${quantity} ${row.meta?.audience === 'adult' ? 'дорослих' : 'дітей'}`
                : formatValue(row.quantity);
        }
        if (row?.type === 'entry') return summaryEntryQuantityLabel(row);
        if (['program', 'activity', 'service_event'].includes(row?.type)) return '—';
        return summaryMenuQuantityLabel(row);
    }

    function summaryDurationLabel(row = {}) {
        if (!['program', 'activity'].includes(row?.type)) return '—';
        const meta = row.meta || {};
        const raw = row.durationMinutes ?? row.duration_minutes ?? meta.durationMinutes ?? meta.duration_minutes ?? meta.duration;
        const duration = Number(raw);
        if (!Number.isFinite(duration) || duration <= 0) return '—';
        return `${Math.round(duration)} хв`;
    }

    function summaryEntryUnitAmountLabel(row = {}, currency = 'UAH') {
        const unitPrice = Number(row.unitPrice);
        const subtotal = row.subtotal;
        if (Number.isFinite(unitPrice) && unitPrice > 0) {
            return `× ${formatMoney(unitPrice, currency)} = ${formatMoney(subtotal, currency)}`;
        }
        return formatMoney(subtotal, currency);
    }

    function summaryEntryFullAmountLabel(row = {}, currency = 'UAH') {
        const quantityLabel = summaryEntryQuantityLabel(row);
        const unitPrice = Number(row.unitPrice);
        if (Number.isFinite(unitPrice) && unitPrice > 0) {
            return `${quantityLabel} × ${formatMoney(unitPrice, currency)} = ${formatMoney(row.subtotal, currency)}`;
        }
        return `${quantityLabel} = ${formatMoney(row.subtotal, currency)}`;
    }

    function briefItem(label, value) {
        return `
            <div class="summary-brief-item">
                <span class="summary-brief-label">${escapeHtml(label)}:</span>
                <span class="summary-brief-value">${escapeHtml(formatValue(value))}</span>
            </div>
        `;
    }

    function briefColumn(items = []) {
        return `
            <div class="summary-brief-column">
                ${items.filter(Boolean).join('')}
            </div>
        `;
    }

    function renderWarnings(warnings = []) {
        const box = el('bookingSummaryWarnings');
        if (!box) return;
        const items = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
        if (!items.length) {
            box.hidden = true;
            box.innerHTML = '';
            return;
        }
        box.hidden = false;
        box.innerHTML = `
            <h2>Попередження перед друком</h2>
            <ul>
                ${items.map(item => `<li>${escapeHtml(item.message || item.code || item)}</li>`).join('')}
            </ul>
        `;
    }

    const SUMMARY_MODES = new Set(['client', 'kitchen', 'staff']);
    const FALLBACK_SUMMARY_MODE_CONTRACTS = Object.freeze({
        client: Object.freeze({
            mode: 'client',
            sections: Object.freeze({
                header: true,
                brief: true,
                orderRows: true,
                schedule: true,
                finance: true,
                terms: true,
                comments: false,
                warnings: false,
                responsible: true
            }),
            orderRowTypes: Object.freeze(['program', 'activity', 'ticket', 'entry', 'menu']),
            scheduleSourceRowTypes: Object.freeze(['program', 'activity', 'entry', 'menu', 'service_event']),
            commentTypes: Object.freeze([]),
            showPrices: true,
            showInternalFields: false,
            showEmptyResponsible: false
        }),
        kitchen: Object.freeze({
            mode: 'kitchen',
            sections: Object.freeze({
                header: true,
                brief: true,
                orderRows: true,
                schedule: true,
                finance: false,
                terms: false,
                comments: true,
                warnings: false,
                responsible: true
            }),
            orderRowTypes: Object.freeze(['menu']),
            scheduleSourceRowTypes: Object.freeze(['menu', 'service_event']),
            commentTypes: Object.freeze(['kitchen']),
            showPrices: false,
            showInternalFields: false,
            showEmptyResponsible: true
        }),
        staff: Object.freeze({
            mode: 'staff',
            sections: Object.freeze({
                header: true,
                brief: true,
                orderRows: true,
                schedule: true,
                finance: true,
                terms: true,
                comments: true,
                warnings: true,
                responsible: true
            }),
            orderRowTypes: Object.freeze(['program', 'activity', 'ticket', 'entry', 'menu']),
            scheduleSourceRowTypes: Object.freeze(['program', 'activity', 'entry', 'menu', 'service_event']),
            commentTypes: Object.freeze(['activity', 'kitchen', 'internal']),
            showPrices: true,
            showInternalFields: true,
            showEmptyResponsible: true
        })
    });

    function normalizeSummaryMode(mode) {
        const normalized = String(mode || '').trim().toLowerCase();
        return SUMMARY_MODES.has(normalized) ? normalized : 'client';
    }

    function summaryMode(summary = currentSummary) {
        return normalizeSummaryMode(summary?.mode || qs().get('mode') || 'client');
    }

    function cloneSummaryModeContract(contract) {
        return {
            ...contract,
            sections: { ...(contract.sections || {}) },
            orderRowTypes: Array.isArray(contract.orderRowTypes) ? [...contract.orderRowTypes] : [],
            scheduleSourceRowTypes: Array.isArray(contract.scheduleSourceRowTypes) ? [...contract.scheduleSourceRowTypes] : [],
            commentTypes: Array.isArray(contract.commentTypes) ? [...contract.commentTypes] : []
        };
    }

    function summaryModeContract(summary = currentSummary, mode = summaryMode(summary)) {
        const normalizedMode = normalizeSummaryMode(mode);
        const contract = summary?.modeContract;
        if (contract && normalizeSummaryMode(contract.mode) === normalizedMode) {
            return cloneSummaryModeContract(contract);
        }
        return cloneSummaryModeContract(FALLBACK_SUMMARY_MODE_CONTRACTS[normalizedMode]);
    }

    function summaryModeSection(summary, section, mode = summaryMode(summary)) {
        return Boolean(summaryModeContract(summary, mode).sections?.[section]);
    }

    function summaryModeAllowsComment(summary, type, mode = summaryMode(summary)) {
        const contract = summaryModeContract(summary, mode);
        return Boolean(contract.sections?.comments && contract.commentTypes.includes(String(type || '').trim().toLowerCase()));
    }

    function orderRowComment(row = {}) {
        const meta = row.meta || {};
        const parts = [];
        if (row.type === 'service_event' && meta.time) parts.push(`Час ${meta.time}`);
        if (row.comment) parts.push(row.comment);
        return parts.join(' · ') || null;
    }

    function summaryOrderRows(summary, mode = summaryMode(summary)) {
        const rowTypes = new Set(summaryModeContract(summary, mode).orderRowTypes || []);
        return (Array.isArray(summary?.orderRows) ? summary.orderRows : [])
            .filter(row => row && rowTypes.has(row.type));
    }

    function summaryServiceEventRows(summary) {
        const explicit = Array.isArray(summary?.serviceEvents) ? summary.serviceEvents : [];
        const fromRows = (Array.isArray(summary?.orderRows) ? summary.orderRows : [])
            .filter(row => row?.type === 'service_event');
        return explicit.length ? explicit : fromRows;
    }

    function summaryScheduleTimeSort(item = {}) {
        const match = String(item.time || '').match(/^(\d{1,2}):(\d{2})/);
        if (!match) return 99999;
        return Number(match[1]) * 60 + Number(match[2]);
    }

    function summaryScheduleModes(item = {}) {
        return Array.isArray(item.modes) ? item.modes.map(mode => String(mode || '').trim().toLowerCase()) : [];
    }

    function summaryScheduleNoteModes(item = {}) {
        return Array.isArray(item.noteModes) ? item.noteModes.map(mode => String(mode || '').trim().toLowerCase()) : [];
    }

    function summaryScheduleNoteForMode(item = {}, mode = 'client') {
        const note = item.note || '';
        if (!note) return '';
        const noteModes = summaryScheduleNoteModes(item);
        return noteModes.length && !noteModes.includes(mode) ? '' : note;
    }

    function summaryArrival(summary = {}) {
        const event = summary?.event || {};
        const arrival = summary?.arrival || summary?.banquetArrival || {};
        return {
            date: arrival?.date || event.date || null,
            time: arrival?.time || null,
            room: arrival?.room || event.room || null
        };
    }

    function pushSummaryScheduleFallback(items, seen, time, title, note = '') {
        if (!time || !title) return;
        const key = `${time}|${title}|${note}`.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        items.push({ time, title, note });
    }

    function fallbackSummaryScheduleRows(summary, mode = summaryMode(summary)) {
        const items = [];
        const seen = new Set();
        const event = summary?.event || {};
        const arrival = summaryArrival(summary);
        const contract = summaryModeContract(summary, mode);
        const scheduleSourceTypes = new Set(contract.scheduleSourceRowTypes || contract.orderRowTypes || []);
        if (mode !== 'kitchen') {
            pushSummaryScheduleFallback(items, seen, arrival.time, 'Прихід гостей', arrival.room ? `Кімната: ${arrival.room}` : '');
        }
        (Array.isArray(summary?.orderRows) ? summary.orderRows : [])
            .filter(row => row && scheduleSourceTypes.has(row.type))
            .forEach(row => {
                if (row?.type === 'program' || row?.type === 'activity') {
                    pushSummaryScheduleFallback(items, seen, row.meta?.time || event.time, row.title || 'Активність');
                } else if (row?.type === 'menu') {
                    pushSummaryScheduleFallback(items, seen, row.meta?.servingTime || row.meta?.time, 'Видача меню');
                }
            });
        summaryServiceEventRows(summary).filter(row => row && scheduleSourceTypes.has(row.type)).forEach(row => {
            const meta = row.meta || {};
            pushSummaryScheduleFallback(items, seen, meta.time || meta.servingTime, row.title || 'Подія');
        });
        return items.sort((a, b) => summaryScheduleTimeSort(a) - summaryScheduleTimeSort(b));
    }

    function summaryScheduleRows(summary, mode = summaryMode(summary)) {
        const normalizedMode = normalizeSummaryMode(mode);
        const rows = Array.isArray(summary?.schedule) ? summary.schedule : null;
        if (!rows) return fallbackSummaryScheduleRows(summary, normalizedMode);
        return rows
            .map((item, index) => {
                const modes = summaryScheduleModes(item);
                if (modes.length && !modes.includes(normalizedMode)) return null;
                const time = item?.time || '';
                const title = item?.title || '';
                if (!time || !title) return null;
                return {
                    time,
                    title,
                    note: summaryScheduleNoteForMode(item, normalizedMode),
                    sortOrder: Number.isFinite(item?.sortOrder) ? item.sortOrder : index
                };
            })
            .filter(Boolean)
            .sort((a, b) => {
                const timeDiff = summaryScheduleTimeSort(a) - summaryScheduleTimeSort(b);
                if (timeDiff !== 0) return timeDiff;
                return (a.sortOrder || 0) - (b.sortOrder || 0);
            });
    }

    function summaryResponsibleRows(summary, mode = summaryMode(summary)) {
        const normalizedMode = normalizeSummaryMode(mode);
        const contract = summaryModeContract(summary, normalizedMode);
        const rows = Array.isArray(summary?.responsible?.rows) ? summary.responsible.rows : [];
        return rows
            .map(row => {
                const modes = Array.isArray(row?.modes) ? row.modes.map(item => String(item || '').trim().toLowerCase()).filter(Boolean) : [];
                if (modes.length && !modes.includes(normalizedMode)) return null;
                const label = row?.label || '';
                const name = row?.name || '';
                if (!label) return null;
                if (!name && (!contract.showEmptyResponsible || row?.showWhenEmpty !== true)) return null;
                return { label, name };
            })
            .filter(Boolean);
    }

    function summaryCommentRows(summary, mode = summaryMode(summary)) {
        return (Array.isArray(summary?.comments) ? summary.comments : [])
            .map(comment => ({
                type: comment?.type || '',
                label: comment?.type === 'activity' ? 'Коментар до активності' : (comment?.label || 'Примітка'),
                text: comment?.text || ''
            }))
            .filter(comment => comment.text && summaryModeAllowsComment(summary, comment.type, mode));
    }

    function summaryServingTime(row = {}) {
        const meta = row.meta || {};
        return meta.servingTime || meta.time || null;
    }

    function summaryOrderServingLabel(row = {}) {
        if (['program', 'activity', 'ticket', 'entry'].includes(row?.type)) return '—';
        return formatValue(summaryServingTime(row));
    }

    function summaryClientOrderQuantityLabel(row = {}) {
        return summaryOrderQuantityLabel(row);
    }

    function summaryClientOrderUnitPriceLabel(row = {}, currency = 'UAH') {
        return formatMoney(row.unitPrice, currency);
    }

    function summaryClientOrderSubtotalLabel(row = {}, currency = 'UAH') {
        return formatMoney(row.subtotal, currency);
    }

    function summaryClientOrderRowViewFromRow(row = {}, currency = 'UAH') {
        const duration = summaryDurationLabel(row);
        const serving = summaryOrderServingLabel(row);
        const comment = orderRowComment(row);
        const commentLabel = comment ? `Примітка: ${comment}` : null;
        const metaLines = [];
        if (duration !== '—') metaLines.push(`Тривалість: ${duration}`);
        if (serving !== '—') metaLines.push(`Видача: ${serving}`);
        if (commentLabel) metaLines.push(commentLabel);
        return {
            type: row?.type || 'item',
            title: row?.title || row?.name || (row?.type === 'entry' ? 'Вхід' : 'Позиція'),
            quantityLabel: summaryClientOrderQuantityLabel(row),
            unitPriceLabel: summaryClientOrderUnitPriceLabel(row, currency),
            subtotalLabel: summaryClientOrderSubtotalLabel(row, currency),
            metaLines,
            commentLabel
        };
    }

    function normalizeSummaryClientOrderRowView(row = {}) {
        return {
            type: String(row?.type || 'item'),
            title: formatValue(row?.title || row?.name || 'Позиція'),
            quantityLabel: formatValue(row?.quantityLabel),
            unitPriceLabel: summaryMoneyLabel(row?.unitPriceLabel),
            subtotalLabel: summaryMoneyLabel(row?.subtotalLabel),
            metaLines: (Array.isArray(row?.metaLines) ? row.metaLines : [])
                .map(item => String(item || '').trim())
                .filter(Boolean),
            commentLabel: String(row?.commentLabel || '').trim() || null
        };
    }

    function summaryMoneyLabel(value, currency = 'UAH') {
        if (value === undefined || value === null || value === '') return '—';
        const raw = String(value).trim();
        const amount = summaryMoney(raw);
        if (amount !== null) {
            const suffix = /\/\s*дит/i.test(raw) ? '/дит' : '';
            return `${formatMoney(amount, currency)}${suffix}`;
        }
        return raw.replace(/\bUAH\b/gi, formatCurrencyLabel(currency));
    }

    function summaryClientOrderRowViews(summary = {}, mode = summaryMode(summary)) {
        const normalizedMode = normalizeSummaryMode(mode);
        const explicit = summary?.orderRowViews?.[normalizedMode] || summary?.orderRowViewModels?.[normalizedMode];
        if (Array.isArray(explicit)) return explicit.map(normalizeSummaryClientOrderRowView);
        const currency = summary?.totals?.currency || 'UAH';
        return summaryOrderRows(summary, normalizedMode)
            .map(row => normalizeSummaryClientOrderRowView(summaryClientOrderRowViewFromRow(row, currency)));
    }

    function summaryClientOrderMetaHtml(viewModel = {}) {
        const items = Array.isArray(viewModel.metaLines) ? viewModel.metaLines : [];
        if (!items.length) return '';
        return `<div class="summary-order-meta">${items.map(item => `<span>${escapeHtml(item)}</span>`).join('')}</div>`;
    }

    function summaryClientOrderTextLines(rowViews = []) {
        return rowViews.flatMap((row, index) => {
            const lines = [
                `${index + 1}. ${row.title}`,
                `   К-сть: ${row.quantityLabel}`,
                `   Ціна: ${row.unitPriceLabel}`,
                `   Сума: ${row.subtotalLabel}`
            ];
            (Array.isArray(row.metaLines) ? row.metaLines : []).forEach(item => {
                lines.push(`   ${item}`);
            });
            return lines;
        });
    }

    function orderRowsHtml(summary, mode = summaryMode(summary)) {
        const rows = summaryOrderRows(summary, mode);
        const currency = summary?.totals?.currency || 'UAH';
        if (!rows.length) {
            return '<div class="summary-order-empty">Позиції замовлення відсутні.</div>';
        }
        if (normalizeSummaryMode(mode) === 'client') {
            const clientRows = summaryClientOrderRowViews(summary, mode);
            if (!clientRows.length) {
                return '<div class="summary-order-empty">Позиції замовлення відсутні.</div>';
            }
            return `
            <table class="summary-order-table summary-order-table--client">
                <colgroup>
                    <col>
                    <col style="width:118px">
                    <col style="width:116px">
                    <col style="width:122px">
                </colgroup>
                <thead>
                    <tr>
                        <th>Позиція</th>
                        <th class="qty">К-сть</th>
                        <th class="money">Ціна</th>
                        <th class="money">Сума</th>
                    </tr>
                </thead>
                <tbody>
                    ${clientRows.map(row => `
                        <tr>
                            <td class="name" data-label="Позиція">
                                <span>${escapeHtml(row.title)}</span>
                                ${summaryClientOrderMetaHtml(row)}
                            </td>
                            <td class="qty" data-label="К-сть">${escapeHtml(row.quantityLabel)}</td>
                            <td class="money" data-label="Ціна">${escapeHtml(row.unitPriceLabel)}</td>
                            <td class="money" data-label="Сума">${escapeHtml(row.subtotalLabel)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
        }
        return `
            <table class="summary-order-table">
                <colgroup>
                    <col style="width:42px">
                    <col>
                    <col style="width:86px">
                    <col style="width:118px">
                    <col style="width:112px">
                    <col style="width:150px">
                </colgroup>
                <thead>
                    <tr>
                        <th class="num">№</th>
                        <th>Назва</th>
                        <th class="duration">Тривалість</th>
                        <th class="qty">К-сть</th>
                        <th class="serving">Видача</th>
                        <th>Примітка</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.map((row, index) => {
                        const isPricedAdmission = row?.type === 'entry' || row?.type === 'ticket';
                        const entryAmount = isPricedAdmission ? summaryEntryUnitAmountLabel(row, currency) : null;
                        const comment = isPricedAdmission
                            ? [entryAmount, row.comment].filter(Boolean).join(' · ')
                            : orderRowComment(row);
                        return `
                            <tr>
                                <td class="num">${index + 1}</td>
                                <td class="name">${escapeHtml(row.title || row.name || 'Позиція')}</td>
                                <td class="duration">${escapeHtml(summaryDurationLabel(row))}</td>
                                <td class="qty">${escapeHtml(summaryOrderQuantityLabel(row))}</td>
                                <td class="serving">${escapeHtml(summaryOrderServingLabel(row))}</td>
                                <td>${escapeHtml(formatValue(comment))}</td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }

    function renderResponsible(summary, mode = summaryMode(summary)) {
        const rows = summaryResponsibleRows(summary, mode);
        if (!rows.length) return '';
        return `
            <div class="summary-responsible-list">
                ${rows.map(row => `
                    <div class="summary-responsible-item">
                        <strong>${escapeHtml(row.label)}</strong>
                        <span>${escapeHtml(formatValue(row.name))}</span>
                    </div>
                `).join('')}
            </div>
        `;
    }

    function renderSchedule(summary, mode = summaryMode(summary)) {
        const rows = summaryScheduleRows(summary, mode);
        if (!rows.length) return '';
        return `
            <div class="summary-schedule-list">
                ${rows.map(row => `
                    <div class="summary-schedule-item">
                        <time>${escapeHtml(row.time)}</time>
                        <div>
                            <strong>${escapeHtml(row.title)}</strong>
                            ${row.note ? `<small>${escapeHtml(row.note)}</small>` : ''}
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    function serviceEventsHtml(summary) {
        const rows = summaryServiceEventRows(summary);
        if (!rows.length) return '';
        return `
            <div class="summary-service-events">
                ${rows.map(row => {
                    const meta = row.meta || {};
                    const note = orderRowComment(row);
                    return `
                        <div class="summary-service-event">
                            <strong>${escapeHtml(row.title || 'Подія')}</strong>
                            <span>${escapeHtml(formatValue(meta.time || meta.servingTime))}</span>
                            ${note ? `<small>${escapeHtml(note)}</small>` : ''}
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function renderComments(summary, mode = summaryMode(summary)) {
        const comments = summaryCommentRows(summary, mode);
        if (!comments.length) return '';
        return `
            <div class="summary-note-block summary-comments">
                ${comments.map(comment => `
                    <div class="summary-comment-row">
                        <strong>${escapeHtml(comment.label)}</strong>
                        <span>${escapeHtml(comment.text)}</span>
                    </div>
                `).join('')}
            </div>
        `;
    }

    function addSummaryFinanceRow(rows, key, label, amount, currency, options = {}) {
        const value = summaryMoney(amount);
        if (value === null) return;
        if (options.hideZero !== false && value <= 0) return;
        rows.push({
            key,
            label,
            amount: value,
            currency,
            role: options.role || 'line'
        });
    }

    function formatGeneratedAtShort(value) {
        const date = value instanceof Date ? value : new Date(value || Date.now());
        if (Number.isNaN(date.getTime())) return '—';
        return date.toLocaleString('uk-UA', {
            year: '2-digit',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function fallbackSummaryFinanceRows(summary) {
        const totals = summary?.totals || {};
        const currency = totals.currency || 'UAH';
        const rows = [];
        const orderTotal = summaryMoney(totals.orderTotal);
        const bookingPrice = summaryMoney(totals.bookingPrice);
        addSummaryFinanceRow(rows, 'total', 'Загальна сума', orderTotal ?? bookingPrice, currency, { hideZero: false, role: 'total' });
        return rows;
    }

    function summaryFinanceRows(summary) {
        const rows = Array.isArray(summary?.finance?.rows) ? summary.finance.rows : [];
        const normalized = rows
            .map(row => ({
                key: row?.key || '',
                label: row?.label || '',
                amount: summaryMoney(row?.amount),
                currency: row?.currency || summary?.finance?.currency || summary?.totals?.currency || 'UAH',
                role: row?.role || 'line'
            }))
            .filter(row => row.label && row.amount !== null);
        const totalRow = normalized.find(row => row.key === 'total')
            || normalized.find(row => row.role === 'total');
        if (totalRow) {
            return normalized.map(row => row === totalRow ? {
                ...totalRow,
                key: 'total',
                label: 'Загальна сума',
                role: 'total'
            } : row);
        }
        return fallbackSummaryFinanceRows(summary);
    }

    function renderTotals(summary) {
        const rows = summaryFinanceRows(summary);
        if (!rows.length) return '<div class="summary-order-empty">Фінансові дані відсутні.</div>';
        return `
            <table class="summary-finance-table">
                <tbody>
                    ${rows.map(row => `
                        <tr class="summary-finance-row summary-finance-row--${escapeHtml(row.role)}" data-finance-row="${escapeHtml(row.key)}">
                            <th scope="row">${escapeHtml(row.label)}</th>
                            <td>${escapeHtml(formatMoney(row.amount, row.currency))}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }

    function renderTerms(summary) {
        const terms = summary?.terms || {};
        const items = Array.isArray(terms.items) ? terms.items.filter(Boolean) : [];
        const groups = Array.isArray(terms.groups) ? terms.groups.filter(group => group?.title && Array.isArray(group.items) && group.items.length) : [];
        return `
            <div class="summary-note-block summary-terms">
                ${groups.length
                    ? groups.map(group => `<div class="summary-terms-group"><h3>${escapeHtml(group.title)}</h3><ul>${group.items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>`).join('')
                    : items.length
                    ? `<ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
                    : '<span class="summary-muted">Умови банкету не заповнені.</span>'}
            </div>
        `;
    }

    function banquetPreorderWarningGroups(summary) {
        const status = summary?.banquetPreorderStatus || summary?.banquet_preorder_status || null;
        const warnings = Array.isArray(status?.warnings) ? status.warnings.filter(Boolean) : [];
        const workflow = summary?.menuWorkflow || summary?.menu_workflow || null;
        const groups = { menu: [], deposit: [], other: [] };
        warnings.forEach(warning => {
            const code = String(warning?.code || '').trim();
            if (code.startsWith('banquet_deposit_')) {
                groups.deposit.push(warning);
            } else if (code.startsWith('banquet_menu_') || code === 'banquet_place_type_unknown') {
                if (workflow?.mode !== 'actual') groups.menu.push(warning);
            } else {
                groups.other.push(warning);
            }
        });
        return groups;
    }

    function renderBanquetPreorderStatus(summary) {
        const groups = banquetPreorderWarningGroups(summary);
        return [
            ['menu', 'Передзамовлення'],
            ['deposit', 'Передоплата (аванс)'],
            ['other', 'Перевірка бронювання']
        ].map(([key, title]) => {
            const warnings = groups[key];
            if (!warnings.length) return '';
            return `
                <div class="summary-note-block summary-preorder-warning summary-preorder-warning--${key}">
                    <strong>${title}</strong>
                    <ul>${warnings.map(warning => `<li>${escapeHtml(warning.message || warning.code || warning)}</li>`).join('')}</ul>
                </div>
            `;
        }).join('');
    }

    function renderMenuWorkflowStatus(summary) {
        const workflow = summary?.menuWorkflow || summary?.menu_workflow || null;
        if (!workflow || workflow.mode !== 'actual') return '';
        const currency = summary?.totals?.currency || workflow.currency || 'UAH';
        const rows = [
            ['Статус', workflow.statusLabel || workflow.status_label || (workflow.status === 'finalized' ? 'Меню по факту · закрито' : 'Меню по факту · очікує закриття')],
            ['Мінімум меню', formatMoney(summaryMoney(workflow.minimumAmount ?? workflow.minimum_amount) ?? 0, currency)],
            ['Попередня сума', formatMoney(summaryMoney(workflow.positionsSubtotal ?? workflow.positions_subtotal) ?? 0, currency)],
            ['Різниця до мінімуму', formatMoney(summaryMoney(workflow.adjustmentAmount ?? workflow.adjustment_amount) ?? 0, currency)],
            ['Сума меню до оплати', formatMoney(summaryMoney(workflow.chargedSubtotal ?? workflow.charged_subtotal) ?? 0, currency)]
        ];
        const finalizedBy = workflow.finalizedBy || workflow.finalized_by;
        const finalizedAt = workflow.finalizedAt || workflow.finalized_at;
        if (workflow.status === 'finalized') {
            rows.push(['Закрито', [formatValue(finalizedBy?.name || finalizedBy?.username || finalizedBy), formatDateTime(finalizedAt)].filter(value => value && value !== '—').join(' · ') || 'Так']);
        }
        if (workflow.exceptionReason || workflow.exception_reason) {
            rows.push(['Причина винятку', workflow.exceptionReason || workflow.exception_reason]);
        }
        const taskSource = workflow.taskSource || workflow.task_source || null;
        if (taskSource?.sourceModule || taskSource?.source_module) {
            rows.push(['Контрольна задача', 'Закрити меню по факту']);
        }
        const rowHtml = rows.map(([label, value]) => '<li><b>' + escapeHtml(label) + ':</b> ' + escapeHtml(value) + '</li>').join('');
        return '\n            <div class="summary-note-block summary-menu-workflow' + (workflow.status === 'awaiting_actual' ? ' summary-menu-workflow--attention' : '') + '">\n                <strong>' + escapeHtml(workflow.status === 'awaiting_actual' ? 'Операційна увага' : 'Меню по факту') + '</strong>\n                <ul>' + rowHtml + '</ul>\n            </div>\n        ';
    }

    function renderDocument(summary) {
        const doc = el('bookingSummaryDocument');
        if (!doc) return;
        const printRoot = el('bookingSummaryPrintRoot');
        const venue = summary.venue || {};
        const event = summary.event || {};
        const arrival = summaryArrival(summary);
        const customer = summary.customer || {};
        const celebrant = summary.celebrant || {};
        const counts = summary.counts || {};
        const programLabel = event.hasRealProgram ? (event.programDisplayName || event.programName) : null;
        const mode = summaryMode(summary);
        const contract = summaryModeContract(summary, mode);
        const sections = contract.sections || {};
        const scheduleRows = sections.schedule ? summaryScheduleRows(summary, mode) : [];
        const responsibleRows = sections.responsible ? summaryResponsibleRows(summary, mode) : [];
        const commentRows = sections.comments ? summaryCommentRows(summary, mode) : [];
        const renderedAt = new Date();
        const manager = summary.document?.generatedBy || event.manager;
        const documentTitle = summary.document?.title || 'БАНКЕТНИЙ ЛИСТ';
        const celebrants = summaryCelebrants(summary);
        const celebrantsNameLabel = celebrants.length > 1 ? 'Діти клієнта' : 'Іменинник';
        const celebrantsBirthdayLabel = celebrants.length > 1 ? 'ДН дітей' : 'Дата народження';
        const celebrantsNameDisplay = summaryCelebrantsNames(summary) || celebrant.name;
        const celebrantsBirthdayDisplay = summaryCelebrantsBirthdays(summary)
            || (celebrant.birthday ? formatBirthday(celebrant.birthday) : null);

        if (printRoot) printRoot.hidden = false;
        doc.hidden = false;
        const company = window.CrmCompany;
        const logoSrc = company?.logo === 'first' ? 'images/banquet-logo.png' : company?.logoSrc;
        doc.innerHTML = `
            <header class="banquet-hero" aria-label="Шапка банкетного листа">
                <div class="brand-logo-frame" aria-hidden="true">
                    ${logoSrc ? `<img class="brand-logo" src="${escapeHtml(logoSrc)}" alt="${escapeHtml(venue.name || 'Event Genix')}" loading="eager">` : ''}
                    <span class="brand-mark"></span>
                </div>
                <div class="brand-copy">
                    <div class="generated-at">${escapeHtml(formatGeneratedAtShort(renderedAt))}</div>
                    <h1>${escapeHtml(venue.name || 'Заклад')}</h1>
                    ${venue.addressLine1 === '' ? '' : `<p>${escapeHtml(formatValue(venue.addressLine1))}</p>`}
                    ${venue.addressLine2 === '' ? '' : `<p>${escapeHtml(formatValue(venue.addressLine2))}</p>`}
                    ${venue.phone === '' ? '' : `<strong>${escapeHtml(formatValue(venue.phone))}</strong>`}
                </div>
                <aside class="booking-card" aria-label="Дані банкетного листа">
                    <h2>${escapeHtml(documentTitle)}</h2>
                    <div class="booking-id">${escapeHtml(summary.bookingId || '—')}</div>
                    <div class="booking-meta">
                        <div class="meta-row">
                            <span>Сформовано:</span>
                            <b>${escapeHtml(formatDateTime(renderedAt))}</b>
                        </div>
                        <div class="meta-row">
                            <span>Менеджер:</span>
                            <b>${escapeHtml(formatValue(manager))}</b>
                        </div>
                    </div>
                </aside>
            </header>

            <div class="banquet-content">
            ${sections.brief ? `<section class="summary-brief" aria-label="Коротка інформація по банкету">
                <div class="summary-brief-grid">
                    ${briefColumn([
                        briefItem('Клієнт', customer.name),
                        briefItem('Телефон', customer.phone),
                        event.offsite ? '' : briefItem('Кімната', arrival.room || event.room),
                        briefItem('Дата банкету', formatDate(arrival.date || event.date)),
                        briefItem('Прихід гостей', arrival.time)
                    ])}
                    ${briefColumn([
                        briefItem('Діти', counts.children),
                        programLabel ? briefItem('Програма', programLabel) : '',
                        briefItem(celebrantsNameLabel, celebrantsNameDisplay),
                        briefItem(celebrantsBirthdayLabel, celebrantsBirthdayDisplay),
                        briefItem('Бронь створено', formatDateTime(event.createdAt))
                    ])}
                </div>
            </section>` : ''}

            ${sections.responsible && responsibleRows.length ? `
                <section class="summary-section summary-section--responsible">
                    <h2>Відповідальні</h2>
                    ${renderResponsible(summary, mode)}
                </section>
            ` : ''}

            ${sections.schedule && scheduleRows.length ? `
                <section class="summary-section summary-section--schedule">
                    <h2>Розклад</h2>
                    ${renderSchedule(summary, mode)}
                </section>
            ` : ''}

            ${sections.orderRows ? `
                <section class="summary-section summary-section--orders">
                    <h2>${mode === 'kitchen' ? 'Кухня / видача' : 'Замовлення'}</h2>
                    ${orderRowsHtml(summary, mode)}
                </section>
            ` : ''}

            ${sections.schedule && !scheduleRows.length && summaryServiceEventRows(summary).length ? `
                <section class="summary-section summary-section--service-events">
                    <h2>Події видачі</h2>
                    ${serviceEventsHtml(summary)}
                </section>
            ` : ''}

            ${sections.comments && commentRows.length ? `
                <section class="summary-section summary-section--comments">
                    <h2>Примітки</h2>
                    ${renderComments(summary, mode)}
                </section>
            ` : ''}

            ${sections.finance ? `<section class="summary-section summary-section--finance">
                <h2>Фінанси</h2>
                ${renderMenuWorkflowStatus(summary)}
                ${renderBanquetPreorderStatus(summary)}
                ${renderTotals(summary)}
            </section>` : ''}

            ${sections.terms ? `<section class="summary-section summary-section--terms">
                <h2>${escapeHtml(summary.terms?.title || 'Умови банкету')}</h2>
                ${renderTerms(summary)}
            </section>` : ''}
            </div>
        `;
        const logo = doc.querySelector('.brand-logo');
        if (!logo) doc.querySelector('.brand-logo-frame').classList.add('is-logo-missing');
        if (logo) {
            logo.addEventListener('error', () => {
                logo.hidden = true;
                logo.closest('.brand-logo-frame')?.classList.add('is-logo-missing');
            }, { once: true });
        }
    }

    function summaryText(summary) {
        const event = summary.event || {};
        const arrival = summaryArrival(summary);
        const customer = summary.customer || {};
        const celebrant = summary.celebrant || {};
        const counts = summary.counts || {};
        const totals = summary.totals || {};
        const currency = totals.currency || 'UAH';
        const mode = summaryMode(summary);
        const contract = summaryModeContract(summary, mode);
        const sections = contract.sections || {};
        const rows = sections.orderRows ? summaryOrderRows(summary, mode) : [];
        const clientOrderRows = sections.orderRows && mode === 'client' ? summaryClientOrderRowViews(summary, mode) : [];
        const scheduleRows = sections.schedule ? summaryScheduleRows(summary, mode) : [];
        const serviceEvents = sections.schedule && !scheduleRows.length ? summaryServiceEventRows(summary) : [];
        const responsibleRows = sections.responsible ? summaryResponsibleRows(summary, mode) : [];
        const comments = sections.comments ? summaryCommentRows(summary, mode) : [];
        const financeRows = sections.finance ? summaryFinanceRows(summary) : [];
        const terms = sections.terms && Array.isArray(summary.terms?.items) ? summary.terms.items : [];
        const termGroups = sections.terms && Array.isArray(summary.terms?.groups) ? summary.terms.groups : [];
        const programLabel = event.hasRealProgram ? (event.programDisplayName || event.programName) : null;
        const celebrants = summaryCelebrants(summary);
        const celebrantsNameLabel = celebrants.length > 1 ? 'Діти клієнта' : 'Іменинник';
        const celebrantsBirthdayLabel = celebrants.length > 1 ? 'ДН дітей' : 'Дата народження';
        const celebrantsNameDisplay = summaryCelebrantsNames(summary) || celebrant.name;
        const celebrantsBirthdayDisplay = summaryCelebrantsBirthdays(summary)
            || (celebrant.birthday ? formatBirthday(celebrant.birthday) : null);

        return [
            summary.venue?.name || 'Банкетний лист',
            `Booking ID: ${summary.bookingId || '—'}`,
            '',
            `Дата банкету: ${formatDate(arrival.date || event.date)}`,
            `Прихід гостей: ${formatValue(arrival.time)}`,
            `Замовник: ${formatValue(customer.name)}`,
            `Телефон: ${formatValue(customer.phone)}`,
            `${celebrantsNameLabel}: ${formatValue(celebrantsNameDisplay)}`,
            `${celebrantsBirthdayLabel}: ${formatValue(celebrantsBirthdayDisplay)}`,
            ...(event.offsite ? [] : [`Кімната: ${formatValue(arrival.room || event.room)}`]),
            `Бронь створено: ${formatDateTime(event.createdAt)}`,
            `Менеджер: ${formatValue(event.manager)}`,
            `Дітей: ${formatValue(counts.children)}`,
            `Дорослих: ${formatValue(counts.adults)}`,
            ...(programLabel ? [`Програма: ${formatValue(programLabel)}`] : []),
            '',
            ...(responsibleRows.length ? [
                'Відповідальні:',
                ...responsibleRows.map(row => `${row.label}: ${formatValue(row.name)}`),
                ''
            ] : []),
            ...(scheduleRows.length ? [
                'Розклад:',
                ...scheduleRows.map(row => `${row.time} — ${row.title}${row.note ? ` (${row.note})` : ''}`),
                ''
            ] : []),
            ...(sections.orderRows ? [
                mode === 'kitchen' ? 'Кухня / видача:' : 'Замовлення:',
                ...(mode === 'client'
                    ? (clientOrderRows.length ? summaryClientOrderTextLines(clientOrderRows) : ['Позиції відсутні'])
                    : rows.length ? rows.map((row, index) => {
                const comment = orderRowComment(row);
                const servingTime = summaryServingTime(row);
                const quantityLabel = summaryOrderQuantityLabel(row);
                const durationLabel = summaryDurationLabel(row);
                if (row?.type === 'entry') {
                    const entryComment = row.comment ? ` (${row.comment})` : '';
                    return `${index + 1}. ${row.title || 'Вхід'} — ${summaryEntryFullAmountLabel(row, currency)}${entryComment}`;
                }
                if (row?.type === 'program' || row?.type === 'activity') {
                    return `${index + 1}. ${row.title || 'Активність'} — ${durationLabel} — ${formatMoney(row.subtotal, currency)}${comment ? ` (${comment})` : ''}`;
                }
                if (!contract.showPrices) {
                    return `${index + 1}. ${row.title || 'Позиція'} — ${formatValue(servingTime)} — ${quantityLabel}${comment ? ` (${comment})` : ''}`;
                }
                return `${index + 1}. ${row.title || 'Позиція'} — ${formatValue(servingTime)} — ${quantityLabel} × ${formatMoney(row.unitPrice, currency)} = ${formatMoney(row.subtotal, currency)}${comment ? ` (${comment})` : ''}`;
                }) : ['Позиції відсутні'])
            ] : []),
            ...(serviceEvents.length ? [
                '',
                'Події видачі:',
                ...serviceEvents.map((row, index) => {
                    const meta = row.meta || {};
                    const note = orderRowComment(row);
                    return `${index + 1}. ${row.title || 'Подія'} — ${formatValue(meta.time || meta.servingTime)}${note ? ` (${note})` : ''}`;
                })
            ] : []),
            ...(comments.length ? [
                '',
                'Примітки:',
                ...comments.map(comment => `- ${comment.label}: ${comment.text}`)
            ] : []),
            ...(sections.finance ? [
                '',
                'Фінанси:',
                ...(financeRows.length ? financeRows.map(row => `${row.label}: ${formatMoney(row.amount, row.currency || currency)}`) : ['—'])
            ] : []),
            ...(sections.terms ? [
                '',
                'Умови:',
                ...(termGroups.length
                    ? termGroups.flatMap(group => [group.title + ':', ...group.items.map(item => `- ${item}`), ''])
                    : terms.length ? terms.map(item => `- ${item}`) : ['—'])
            ] : [])
        ].join('\n');
    }

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'readonly');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
    }

    function closeSummaryDocument() {
        const fallback = el('bookingSummaryClose')?.dataset.returnUrl || '/';
        if (window.history.length > 1) {
            window.history.back();
            return;
        }
        window.location.assign(fallback || '/');
    }

    function printSummaryDocument() {
        const originalTitle = document.title;
        const printTitle = currentSummary?.bookingId
            ? `Банкетний лист ${currentSummary.bookingId}`
            : 'Банкетний лист';
        let restored = false;

        const restoreTitle = () => {
            if (restored) return;
            restored = true;
            document.title = originalTitle;
            window.removeEventListener('afterprint', restoreTitle);
        };

        window.addEventListener('afterprint', restoreTitle, { once: true });
        document.title = printTitle;
        window.print();
        setTimeout(restoreTitle, 1000);
    }

    function bookingSummaryPdfUrl(mode) {
        const normalizedMode = normalizeSummaryMode(mode);
        const requestParams = new URLSearchParams({
            businessContext: currentSummaryRequest.businessContext || 'event_genix',
            mode: normalizedMode
        });
        if (currentSummaryRequest.groupId) requestParams.set('groupId', currentSummaryRequest.groupId);
        return `${API_BASE}/bookings/${encodeURIComponent(currentSummaryRequest.id)}/banquet-summary.pdf?${requestParams.toString()}`;
    }

    function filenameFromDisposition(disposition, fallback) {
        const value = String(disposition || '');
        const utfMatch = value.match(/filename\*=UTF-8''([^;]+)/i);
        if (utfMatch) {
            try {
                return decodeURIComponent(utfMatch[1]);
            } catch {}
        }
        const plainMatch = value.match(/filename="?([^";]+)"?/i);
        return plainMatch?.[1] || fallback;
    }

    async function responseErrorMessage(response) {
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            const data = await response.json().catch(() => ({}));
            const base = data.error || data.message || `Не вдалося експортувати PDF (${response.status}).`;
            const details = Array.isArray(data.details)
                ? data.details
                    .map(item => item?.message || item?.code || item)
                    .filter(Boolean)
                : [];
            return details.length ? `${base}:\n- ${details.join('\n- ')}` : base;
        }
        return `Не вдалося експортувати PDF (${response.status}).`;
    }

    async function exportSummaryPdf(mode) {
        if (!currentSummary || !currentSummaryRequest.id) {
            showToast('Банкетний лист ще не завантажений');
            return;
        }
        if (!summaryCanExportPdf()) {
            showToast('Недостатньо прав для експорту PDF');
            return;
        }
        const token = storedToken();
        if (!token) {
            showToast('Потрібно увійти в CRM, щоб експортувати PDF');
            return;
        }

        const normalizedMode = normalizeSummaryMode(mode);
        const button = document.querySelector(`[data-booking-summary-pdf-mode="${normalizedMode}"]`);
        if (button) button.disabled = true;

        try {
            const response = await fetch(bookingSummaryPdfUrl(normalizedMode), {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: 'application/pdf'
                }
            });
            const contentType = response.headers.get('content-type') || '';
            if (!response.ok || !contentType.includes('application/pdf')) {
                throw new Error(await responseErrorMessage(response));
            }
            const blob = await response.blob();
            const filename = filenameFromDisposition(
                response.headers.get('content-disposition'),
                `banquet-sheet-${currentSummary.bookingId || currentSummaryRequest.id}-${normalizedMode}.pdf`
            );
            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = objectUrl;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
            showToast('PDF експортовано');
        } catch (err) {
            console.error('[booking-summary] pdf export failed', err);
            showToast(err?.message || 'Не вдалося експортувати PDF');
        } finally {
            if (button) button.disabled = false;
        }
    }

    async function loadSummary(options = {}) {
        const loadGeneration = ++summaryLoadGeneration;
        const params = qs();
        const id = params.get('id');
        const businessContext = params.get('businessContext') || 'event_genix';
        const groupId = params.get('groupId') || '';
        const mode = normalizeSummaryMode(params.get('mode') || 'client');
        const returnUrl = params.get('return') || '/';
        const close = el('bookingSummaryClose');
        if (close) close.dataset.returnUrl = returnUrl || '/';

        if (!id) {
            setState('Не передано booking id.', 'error');
            return;
        }

        currentSummaryRequest = { id, businessContext, groupId, mode };

        const token = storedToken();
        if (!token) {
            setState('Потрібно увійти в CRM, щоб відкрити банкетний лист.', 'error');
            return;
        }

        const requestParams = new URLSearchParams({ businessContext, mode });
        if (groupId) requestParams.set('groupId', groupId);
        if (options.fresh === true) requestParams.set('_fresh', String(Date.now()));
        const url = `${API_BASE}/bookings/${encodeURIComponent(id)}/banquet-summary?${requestParams.toString()}`;
        const response = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` },
            cache: options.fresh === true ? 'no-store' : 'default'
        });
        const data = await response.json().catch(() => ({}));
        if (loadGeneration !== summaryLoadGeneration) return;
        if (!response.ok || data.success === false) {
            setState(data.error || `Не вдалося завантажити банкетний лист (${response.status}).`, 'error');
            return;
        }

        currentSummary = data;
        syncSummaryPdfAccess();
        syncSummaryShare();
        renderWarnings(summaryModeSection(data, 'warnings', mode) ? data.warnings : []);
        renderDocument(data);
        renderArrivalEditor(data, { edit: params.get('editArrival') === '1' });
        if (businessContext === 'event_genix') window.EventFeedback?.show(el('bookingSummaryFeedback'), { booking: data.bookingId || id });
        setState('');
        const subscriptionDate = summaryArrival(data).date || data.event?.date || '';
        if (typeof ParkWS !== 'undefined') {
            ParkWS.setSubscribedDates(subscriptionDate ? [String(subscriptionDate).slice(0, 10)] : []);
            ParkWS.connect();
        }
    }

    function summaryRealtimePayloadMatches(payload = {}) {
        const eventGroupId = String(payload.groupId || payload.group_id || '').trim();
        const eventContext = String(payload.businessContext || payload.business_context || '').trim();
        return Boolean(
            currentSummary
            && eventGroupId
            && eventGroupId === summaryArrivalGroupId(currentSummary)
            && eventContext === String(currentSummaryRequest.businessContext || '').trim()
        );
    }

    function scheduleSummaryRealtimeRefresh(reason = 'websocket') {
        if (!currentSummary) return;
        if (summaryRealtimeRefreshTimer) clearTimeout(summaryRealtimeRefreshTimer);
        summaryRealtimeRefreshTimer = setTimeout(() => {
            summaryRealtimeRefreshTimer = null;
            loadSummary({ fresh: true, reason }).catch(err => {
                console.error('[booking-summary] realtime refresh failed', err);
                setState('Не вдалося синхронізувати оновлений час приходу. Оновіть сторінку.', 'error');
            });
        }, 100);
    }

    function bindActions() {
        el('bookingSummaryClose')?.addEventListener('click', closeSummaryDocument);
        el('bookingSummaryPrint')?.addEventListener('click', printSummaryDocument);
        el('bookingSummaryClientPdf')?.addEventListener('click', () => exportSummaryPdf('client'));
        el('bookingSummaryArrivalEdit')?.addEventListener('click', startArrivalEditing);
        el('bookingSummaryArrivalCancel')?.addEventListener('click', cancelArrivalEditing);
        el('bookingSummaryArrivalForm')?.addEventListener('submit', saveArrival);
        el('bookingSummaryCopy')?.addEventListener('click', async () => {
            if (!currentSummary) {
                showToast('Банкетний лист ще не завантажений');
                return;
            }
            try {
                await copyText(summaryText(currentSummary));
                showToast('Текст банкетного листа скопійовано');
            } catch {
                showToast('Не вдалося скопіювати текст');
            }
        });
        window.addEventListener('ws:banquet', event => {
            if (!summaryRealtimePayloadMatches(event?.detail?.payload || {})) return;
            scheduleSummaryRealtimeRefresh('banquet_arrival_updated');
        });
        window.addEventListener('ws:reconnected', event => {
            const context = String(event?.detail?.businessContext || '').trim();
            if (!currentSummary || context !== String(currentSummaryRequest.businessContext || '').trim()) return;
            scheduleSummaryRealtimeRefresh('websocket_reconnected');
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        syncSummaryPdfAccess();
        window.addEventListener('crm:authenticated-runtime-ready', syncSummaryPdfAccess, { once: true });
        window.addEventListener('crm:authenticated-runtime-ready', syncSummaryShare, { once: true });
        bindActions();
        loadSummary().catch(err => {
            console.error('[booking-summary] load failed', err);
            setState('Не вдалося завантажити банкетний лист.', 'error');
        });
    });
})();
