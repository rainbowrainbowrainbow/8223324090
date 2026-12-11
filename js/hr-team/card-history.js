/**
 * js/hr-team/card-history.js — Staff profile card, "Історія" tab: change history rendering.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

const STAFF_HISTORY_ACTION_LABELS = {
    staff_update: 'Оновлення профілю',
    pool_status_update: 'Переміщення між списками',
    status_change: 'Зміна активності',
    staff_profession_checklist_update: 'Чек-лист професії',
    staff_document_upload: 'Документ додано',
    staff_document_archive: 'Документ архівовано',
    staff_document_restore: 'Документ відновлено',
    medical_book_create: 'Медкнижку додано',
    medical_book_update: 'Медкнижку оновлено',
    medical_book_revoke: 'Запис медкнижки відкликано',
    staff_resource_issue: 'Ресурс видано',
    staff_resource_return: 'Ресурс повернуто',
    staff_offboarding_complete: 'Співпрацю завершено',
    shift_create: 'Додано зміну',
    shift_update: 'Оновлено зміну',
    shift_replace: 'Підміна зміни',
    shift_delete: 'Видалено зміну',
    staff_schedule_replacement_set: 'Призначено підміну зміни',
    staff_schedule_replacement_clear_removed: 'Знято підміну зі зміни',
    correction: 'Корекція часу'
};

const STAFF_HISTORY_FIELD_LABELS = {
    name: 'ПІБ',
    role_type: 'основна професія',
    secondary_professions: 'додаткові професії',
    profession_rates: 'ставки по професіях',
    company_structure_node_id: 'вузол структури',
    hr_pool_status: 'HR-статус',
    blacklist_reason: 'чорний список',
    hourly_rate: 'ставка',
    rate_unit: 'тип ставки',
    phone: 'телефон',
    note: 'примітка',
    status: 'статус зміни',
    shiftStart: 'початок зміни',
    shift_start: 'початок зміни',
    shiftEnd: 'кінець зміни',
    shift_end: 'кінець зміни',
    professionKey: 'професія',
    profession_key: 'професія',
    originalStaffId: 'основний працівник',
    original_staff_id: 'основний працівник',
    replacementReason: 'причина підміни',
    replacement_reason: 'причина підміни',
    emergency_contact: 'екстрений контакт',
    emergency_phone: 'телефон екстр. контакту',
    telegram_id: 'Telegram ID',
    telegram_username: 'Telegram нік',
    contract_type: 'тип контракту',
    skills: 'навички',
    address: 'адреса',
    notes: 'нотатки',
    birth_date: 'дата народження'
};

function formatStaffHistoryTime(value) {
    if (!value) return 'без дати';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function staffHistoryChangedFields(details = {}) {
    const changes = details?.changes && typeof details.changes === 'object' ? details.changes : null;
    const fields = changes ? Object.keys(changes) : (Array.isArray(details?.changed_fields) ? details.changed_fields : []);
    return fields.map(field => STAFF_HISTORY_FIELD_LABELS[field] || field).slice(0, 8);
}

function staffHistoryValueText(value, field = '') {
    if (value == null || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Так' : 'Ні';
    const normalizedField = String(field || '');
    if (normalizedField === 'role_type' || normalizedField === 'professionKey' || normalizedField === 'profession_key') {
        return professionTitle(value) || String(value);
    }
    if (normalizedField === 'secondary_professions' && Array.isArray(value)) {
        return value.map(item => professionTitle(item) || String(item)).join(', ') || '—';
    }
    if (normalizedField === 'profession_rates' && Array.isArray(value)) {
        return value.map(item => {
            const key = item?.profession_key || item?.professionKey || '';
            const rate = Number(item?.hourly_rate ?? item?.hourlyRate);
            const label = professionTitle(key) || key || 'Професія';
            return `${label}: ${Number.isFinite(rate) ? `${rate.toLocaleString('uk-UA')} ₴` : '—'}`;
        }).join(', ') || '—';
    }
    if (normalizedField === 'rate_unit') return payrollProfileRateUnitLabel(value);
    if ((normalizedField === 'hourly_rate' || normalizedField.endsWith('_rate')) && Number.isFinite(Number(value))) {
        return `${Number(value).toLocaleString('uk-UA')} ₴`;
    }
    if (Array.isArray(value)) {
        const text = value.map(item => staffHistoryValueText(item)).join(', ');
        return text || '—';
    }
    if (typeof value === 'object') {
        let text = '';
        try {
            text = JSON.stringify(value);
        } catch {
            text = String(value);
        }
        return text.length > 180 ? `${text.slice(0, 177)}…` : text;
    }
    const text = String(value);
    return text.length > 180 ? `${text.slice(0, 177)}…` : text;
}

function staffHistoryChangeEntries(details = {}) {
    const changes = details?.changes && typeof details.changes === 'object' && !Array.isArray(details.changes)
        ? details.changes
        : null;
    if (!changes) return [];
    return Object.entries(changes).map(([field, change]) => {
        const hasShape = change && typeof change === 'object' && !Array.isArray(change)
            && (Object.prototype.hasOwnProperty.call(change, 'from') || Object.prototype.hasOwnProperty.call(change, 'to'));
        return {
            field,
            label: STAFF_HISTORY_FIELD_LABELS[field] || field,
            from: hasShape ? change.from : null,
            to: hasShape ? change.to : change
        };
    });
}

function renderStaffHistoryChanges(details = {}) {
    const entries = staffHistoryChangeEntries(details);
    if (!entries.length) {
        const fields = staffHistoryChangedFields(details);
        return fields.length
            ? `<div class="hr-staff-history-fields">${fields.map(field => `<i>${escapeHtml(field)}</i>`).join('')}</div>`
            : '';
    }
    const visibleEntries = entries.slice(0, 8);
    const remainder = Math.max(0, entries.length - visibleEntries.length);
    return `<div class="hr-staff-history-changes">
        ${visibleEntries.map(entry => `<div class="hr-staff-history-change">
            <strong>${escapeHtml(entry.label)}</strong>
            <span><em>Було:</em> ${escapeHtml(staffHistoryValueText(entry.from, entry.field))}</span>
            <span><em>Стало:</em> ${escapeHtml(staffHistoryValueText(entry.to, entry.field))}</span>
        </div>`).join('')}
        ${remainder ? `<small>Ще змін: ${remainder}</small>` : ''}
    </div>`;
}

function renderStaffHistoryRows(rows = []) {
    if (!rows.length) return '<div class="hr-staff-history-empty">Змін профілю ще немає.</div>';
    return rows.map(row => {
        const details = row.details || {};
        const dismissal = row.action === 'staff_offboarding_complete' && details.effective_date
            ? `<span>Дата звільнення: ${escapeHtml(formatStaffDateValue(details.effective_date))} · ${escapeHtml(staffOffboardingDestinationLabel(details.target_pool_status))}</span>`
            : '';
        return `<article class="hr-staff-history-item">
            <b>${escapeHtml(STAFF_HISTORY_ACTION_LABELS[row.action] || row.action || 'Подія')}</b>
            <span>${escapeHtml(formatStaffHistoryTime(row.created_at))} · Хто: ${escapeHtml(row.performed_by || 'система')}</span>
            ${dismissal}
            ${renderStaffHistoryChanges(details)}
        </article>`;
    }).join('');
}

async function loadStaffProfileHistory(staffId) {
    const root = document.getElementById('editStaffHistory');
    const numericStaffId = Number(staffId);
    if (!root || !Number.isFinite(numericStaffId) || numericStaffId <= 0) return;
    const seq = ++staffProfileHistoryLoadSeq;
    root.innerHTML = 'Історія завантажується...';
    const data = await hrFetch(`/staff/${numericStaffId}/history?limit=30`).catch(() => null);
    if (seq !== staffProfileHistoryLoadSeq || !isActiveStaffEditLoad(numericStaffId)) return { success: false, stale: true };
    if (!data?.success) {
        root.innerHTML = '<div class="hr-staff-history-empty">Не вдалося завантажити історію.</div>';
        return data;
    }
    root.innerHTML = renderStaffHistoryRows(data.data || []);
    return data;
}
