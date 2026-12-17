/**
 * js/hr-team/card-history.js — Staff profile card, "Історія" tab: change history rendering.
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 *
 * Stream D (TEAM-023, TEAM-020): human event names for every hr_audit_log action
 * that can carry a staff_id (map collected read-only from routes/ and services/),
 * events grouped by day, «було → стало» with human field names, no inner scroll,
 * and «Показати ще». GET /api/hr/staff/:id/history returns pages of
 * STAFF_HISTORY_PAGE_SIZE with `hasMore` / `nextBefore`; «Показати ще» asks for
 * the next page with `before=<nextBefore>` and appends it, without an upper cap.
 */

const STAFF_HISTORY_ACTION_LABELS = {
    // Profile and status
    staff_update: 'Оновлення профілю',
    staff_rehire: 'Повернення в команду',
    pool_status_update: 'Переміщення між списками',
    status_change: 'Зміна активності',
    staff_offboarding_complete: 'Співпрацю завершено',
    staff_role_assignments_update: 'Оновлено професії та допуски',
    staff_payroll_scheme_update: 'Оновлено умови оплати',
    staff_profession_checklist_update: 'Чекліст професії',
    staff_profession_conditions_update: 'Оновлено умови змін професії',
    staff_shift_preferences_update: 'Оновлено типові зміни',
    account_onboarding_created: 'Створено акаунт у CRM',
    education_teacher_assign: 'Призначено викладачем',
    // Documents, medical book, resources
    staff_document_upload: 'Документ додано',
    staff_document_archive: 'Документ перенесено в архів',
    staff_document_restore: 'Документ відновлено',
    medical_book_create: 'Медкнижку додано',
    medical_book_update: 'Медкнижку оновлено',
    medical_book_revoke: 'Запис медкнижки відкликано',
    staff_resource_issue: 'Ресурс видано',
    staff_resource_return: 'Ресурс повернуто',
    staff_resource_returned: 'Ресурс повернуто',
    staff_resource_lost: 'Ресурс позначено втраченим',
    staff_resource_written_off: 'Ресурс списано',
    // Shifts and schedule
    shift_create: 'Додано зміну',
    shift_update: 'Оновлено зміну',
    shift_replace: 'Підміна зміни',
    shift_delete: 'Видалено зміну',
    shift_plan_stale_rejected: 'Зміну не збережено: графік уже змінили',
    staff_schedule_update: 'Оновлено графік',
    staff_schedule_freelance_cancelled: 'Скасовано зміну фрилансера',
    staff_schedule_bulk_update: 'Оновлено графік на кілька днів',
    staff_schedule_hermes_apply: 'Графік імпортовано з Гермеса',
    staff_schedule_copy_week: 'Графік скопійовано з іншого тижня',
    staff_schedule_replacement_set: 'Призначено підміну зміни',
    staff_schedule_replacement_removed: 'Зміну передано на підміну',
    staff_schedule_replacement_clear_removed: 'Знято підміну зі зміни',
    staff_schedule_replacement_restored: 'Зміну повернуто після підміни',
    staff_schedule_stale_rejected: 'Графік не збережено: його вже змінили',
    paid_role_assigned: 'Додано оплачувану роль у зміні',
    paid_role_removed: 'Знято оплачувану роль у зміні',
    // Attendance
    clock_in: 'Початок зміни',
    clock_in_cancelled: 'Початок зміни скасовано',
    clock_out: 'Кінець зміни',
    clock_out_cancelled: 'Кінець зміни скасовано',
    auto_close: 'Зміну закрито автоматично',
    no_show: 'Не зʼявився на зміну',
    mark_absent: 'Позначено відсутність',
    attendance_break: 'Перерва',
    attendance_hermes_apply: 'Прихід імпортовано з Гермеса',
    correction: 'Корекція часу',
    compensation_snapshot_created: 'Зафіксовано умови оплати',
    compensation_snapshot_corrected: 'Виправлено зафіксовані умови оплати',
    // Leave, rating, certificates, pay
    leave_request_create: 'Запит на відпустку або вихідний',
    leave_request_review: 'Розглянуто запит на відпустку',
    rating_add: 'Додано оцінку',
    certification_add: 'Додано сертифікат',
    salary_adjustment: 'Премія або штраф',
    salary_adjustment_void: 'Премію або штраф скасовано',
    staff_qualification_change: 'Змінено кваліфікацію',
    staff_qualification_review: 'Перевірено кваліфікацію',
    payroll_component_input: 'Додано складову оплати',
    vacancy_compensation_apply: 'Застосовано умови оплати з вакансії',
    payroll_monthly_review_approve: 'Підтверджено місячну перевірку оплати',
    payroll_profile_create: 'Створено профіль оплати',
    payroll_profile_clone: 'Скопійовано профіль оплати',
    payroll_profile_version_create: 'Нова версія профілю оплати',
    payroll_profile_draft_update: 'Оновлено чернетку профілю оплати',
    payroll_profile_activate: 'Профіль оплати введено в дію',
    payroll_profile_sync_from_base: 'Профіль оплати оновлено з базового',
    payroll_profile_archive: 'Профіль оплати в архіві',
    staff_payroll_profile_assignments_update: 'Оновлено профілі оплати працівника',
    payroll_generation_blocked: 'Розрахунок оплати зупинено',
    payroll_additional_line_generated: 'Нараховано додаткові ролі',
    payroll_advance_cancelled: 'Аванс скасовано',
    payroll_installment_schedule_changed: 'Змінено дату виплати',
    // Hiring and onboarding
    application_hired_new_staff: 'Прийнято з вакансії',
    application_hired_existing_staff_profession: 'Додано професію з вакансії',
    profession_onboarding_started: 'Почато адаптацію за професією',
    profession_onboarding_responsible_reassigned: 'Змінено відповідального за адаптацію',
    profession_onboarding_confirmed: 'Підтверджено адаптацію',
    profession_onboarding_completed: 'Адаптацію завершено',
    profession_onboarding_reopened: 'Адаптацію відкрито знову',
    onboarding_responsible_assigned: 'Призначено відповідального за адаптацію',
    onboarding_responsible_reassigned: 'Змінено відповідального за адаптацію',
    // Service records
    live_multi_segment_qa_attendance_create: 'Тестовий запис відвідування',
    live_multi_segment_qa_cleanup: 'Тестові записи прибрано',
    attendance_historical_grace_data_fix: 'Виправлено старий запис відвідування',
    attendance_historical_grace_data_fix_rollback: 'Скасовано виправлення запису відвідування'
};

const STAFF_HISTORY_FIELD_LABELS = {
    name: 'ПІБ',
    position: 'посада в документах',
    role_type: 'основна професія',
    secondary_professions: 'додаткові професії',
    profession_rates: 'ставки по професіях',
    company_structure_node_id: 'підрозділ',
    hr_pool_status: 'список',
    blacklist_reason: 'причина чорного списку',
    blacklisted_at: 'дата чорного списку',
    hourly_rate: 'ставка',
    rate_unit: 'тип ставки',
    phone: 'телефон',
    photo_url: 'фото',
    note: 'примітка',
    status: 'статус зміни',
    shiftStart: 'початок зміни',
    shift_start: 'початок зміни',
    shiftEnd: 'кінець зміни',
    shift_end: 'кінець зміни',
    professionKey: 'професія',
    profession_key: 'професія',
    primaryProfessionKey: 'основна професія зміни',
    originalStaffId: 'основний працівник',
    original_staff_id: 'основний працівник',
    replacementReason: 'причина підміни',
    replacement_reason: 'причина підміни',
    dayPlan: 'план дня',
    segments: 'частини зміни',
    segmentTimes: 'час частин зміни',
    segmentProfessions: 'професії частин зміни',
    segmentAdditionalRoles: 'додаткові ролі',
    segmentAdditionalRoleCompensation: 'оплата додаткових ролей',
    segmentBreaks: 'перерви',
    emergency_contact: 'екстрений контакт',
    emergency_phone: 'телефон екстр. контакту',
    telegram_id: 'Telegram ID',
    telegram_username: 'Telegram нік',
    show_in_schedule: 'показ у графіку',
    contract_type: 'тип контракту',
    skills: 'навички',
    address: 'адреса',
    notes: 'нотатки',
    birth_date: 'дата народження',
    hire_date: 'дата прийому'
};

const STAFF_HISTORY_VALUE_LABELS = {
    hr_pool_status: { core: 'Працівники', reserve: 'Архів', blacklisted: 'Чорний список' },
    contract_type: { parttime: 'Часткова зайнятість', fulltime: 'Повна зайнятість', freelance: 'Фріланс' },
    status: {
        working: 'Робоча зміна', work: 'Робоча зміна', scheduled: 'Заплановано', planned: 'Заплановано',
        day_off: 'Вихідний', vacation: 'Відпустка', sick: 'Лікарняний', off: 'Вихідний',
        cancelled: 'Скасовано', replaced: 'Підміна'
    }
};

const STAFF_HISTORY_PAGE_SIZE = 30;
let staffProfileHistoryRows = [];
let staffProfileHistoryNextBefore = null;
let staffProfileHistoryStaffId = 0;

const STAFF_HISTORY_ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:$|T)/;
const STAFF_HISTORY_TIME_ZONE = 'Europe/Kyiv';

function staffHistoryDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function staffHistoryDayKey(date) {
    return date.toLocaleDateString('en-CA', { timeZone: STAFF_HISTORY_TIME_ZONE });
}

function staffHistoryDayTitle(date) {
    if (!date) return 'Без дати';
    const key = staffHistoryDayKey(date);
    const now = new Date();
    if (key === staffHistoryDayKey(now)) return 'Сьогодні';
    if (key === staffHistoryDayKey(new Date(now.getTime() - 86400000))) return 'Вчора';
    return date.toLocaleDateString('uk-UA', { timeZone: STAFF_HISTORY_TIME_ZONE, day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*р\.$/, '');
}

// Date and time; also used by the payroll audit list in card-payroll.js.
function formatStaffHistoryTime(value) {
    if (!value) return 'без дати';
    const date = staffHistoryDate(value);
    if (!date) return String(value);
    return date.toLocaleString('uk-UA', { timeZone: STAFF_HISTORY_TIME_ZONE, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function formatStaffHistoryClock(value) {
    const date = staffHistoryDate(value);
    if (!date) return '';
    return date.toLocaleTimeString('uk-UA', { timeZone: STAFF_HISTORY_TIME_ZONE, hour: '2-digit', minute: '2-digit' });
}

function staffHistoryDateText(value) {
    const text = String(value || '');
    if (!STAFF_HISTORY_ISO_DATE.test(text)) return text;
    const [year, month, day] = text.slice(0, 10).split('-');
    return `${day}.${month}.${year}`;
}

function staffHistoryActionLabel(action) {
    return STAFF_HISTORY_ACTION_LABELS[action] || 'Інша подія';
}

function staffHistoryFieldLabel(field) {
    return STAFF_HISTORY_FIELD_LABELS[field] || 'інше поле';
}

function staffHistoryActorText(value) {
    const actor = String(value || '').trim();
    if (!actor || actor === 'system' || /^hr_/.test(actor)) return 'система';
    return actor;
}

function staffHistoryChangedFields(details = {}) {
    const changes = details?.changes && typeof details.changes === 'object' ? details.changes : null;
    const fields = changes ? Object.keys(changes) : (Array.isArray(details?.changed_fields) ? details.changed_fields : []);
    return [...new Set(fields.map(staffHistoryFieldLabel))].slice(0, 8);
}

function staffHistoryValueText(value, field = '') {
    if (value == null || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Так' : 'Ні';
    const normalizedField = String(field || '');
    if (['role_type', 'professionKey', 'profession_key', 'primaryProfessionKey'].includes(normalizedField)) {
        return professionTitle(value) || String(value);
    }
    if (normalizedField === 'secondary_professions' && Array.isArray(value)) {
        return value.map(item => professionTitle(item) || String(item)).join(', ') || '—';
    }
    if (normalizedField === 'profession_rates' && Array.isArray(value)) {
        return value.map(item => {
            const key = item?.profession_key || item?.professionKey || '';
            const rate = Number(item?.hourly_rate ?? item?.hourlyRate);
            const label = professionTitle(key) || 'Професія';
            return `${label}: ${Number.isFinite(rate) ? `${rate.toLocaleString('uk-UA')} ₴` : '—'}`;
        }).join(', ') || '—';
    }
    if (normalizedField === 'rate_unit') return payrollProfileRateUnitLabel(value);
    if (normalizedField === 'company_structure_node_id') {
        return (typeof companyStructureNodeTitle === 'function' && companyStructureNodeTitle(value)) || String(value);
    }
    if (['originalStaffId', 'original_staff_id'].includes(normalizedField)) {
        const staff = (typeof teamStaff !== 'undefined' ? teamStaff : []).find(item => Number(item.id) === Number(value));
        return staff?.name || `працівник № ${value}`;
    }
    if (normalizedField === 'photo_url') return 'оновлено';
    const known = STAFF_HISTORY_VALUE_LABELS[normalizedField]?.[value];
    if (known) return known;
    if ((normalizedField === 'hourly_rate' || normalizedField.endsWith('_rate')) && Number.isFinite(Number(value))) {
        return `${Number(value).toLocaleString('uk-UA')} ₴`;
    }
    if (Array.isArray(value)) {
        if (value.some(item => item && typeof item === 'object')) return `${value.length} шт.`;
        const text = value.map(item => staffHistoryValueText(item)).join(', ');
        return text || '—';
    }
    if (typeof value === 'object') return 'змінено';
    const text = staffHistoryDateText(value);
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
            label: staffHistoryFieldLabel(field),
            from: hasShape ? change.from : null,
            to: hasShape ? change.to : change
        };
    });
}

function renderStaffHistoryChanges(details = {}) {
    const entries = staffHistoryChangeEntries(details);
    if (!entries.length) {
        const fields = staffHistoryChangedFields(details);
        return fields.length ? `<span class="ht-history-meta">Змінено: ${escapeHtml(fields.join(', '))}</span>` : '';
    }
    const visibleEntries = entries.slice(0, 8);
    const remainder = Math.max(0, entries.length - visibleEntries.length);
    return `<dl class="ht-history-changes">
        ${visibleEntries.map(entry => `<div class="ht-history-change">
            <dt>${escapeHtml(entry.label)}</dt>
            <dd><em>Було:</em> <span class="ht-history-was">${escapeHtml(staffHistoryValueText(entry.from, entry.field))}</span> → <em>Стало:</em> ${escapeHtml(staffHistoryValueText(entry.to, entry.field))}</dd>
        </div>`).join('')}
        ${remainder ? `<div class="ht-history-change"><dt>Ще змін</dt><dd>${remainder}</dd></div>` : ''}
    </dl>`;
}

// One short line with the facts that matter for the event (no raw ids or codes).
function staffHistorySummary(row = {}) {
    const d = row.details || {};
    const date = value => staffHistoryDateText(value);
    const time = value => {
        const parsed = staffHistoryDate(value);
        return parsed && /T/.test(String(value)) ? formatStaffHistoryClock(value) : String(value || '');
    };
    const join = parts => parts.filter(Boolean).join(' · ');
    switch (row.action) {
    case 'staff_offboarding_complete':
        return d.effective_date
            ? `Дата завершення співпраці: ${date(d.effective_date)} · ${staffOffboardingDestinationLabel(d.target_pool_status)}`
            : '';
    case 'pool_status_update':
        return join([STAFF_HISTORY_VALUE_LABELS.hr_pool_status[d.status] || '', d.reason || '']);
    case 'staff_document_upload':
    case 'staff_document_archive':
    case 'staff_document_restore':
        return join([d.title || d.original_name || '', STAFF_DOCUMENT_TYPE_LABELS[d.document_type] || '']);
    case 'medical_book_create':
    case 'medical_book_update':
        return join([d.issued_at ? `видано ${date(d.issued_at)}` : '', d.expires_at ? `діє до ${date(d.expires_at)}` : '']);
    case 'staff_resource_issue':
    case 'staff_resource_return':
    case 'staff_resource_returned':
    case 'staff_resource_lost':
    case 'staff_resource_written_off':
        return join([d.title || '', d.quantity ? `${d.quantity} шт.` : '', d.due_return_at ? `повернути до ${date(d.due_return_at)}` : '']);
    case 'staff_profession_checklist_update':
        return join([d.profession_key ? professionTitle(d.profession_key) : '', d.title || '', d.after === true || d.completed === true ? 'виконано' : d.after === false ? 'знято позначку' : '']);
    case 'shift_create':
    case 'shift_update':
    case 'shift_delete':
    case 'shift_replace':
        return join([d.shift_date ? date(d.shift_date) : '', d.planned_start && d.planned_end ? `${time(d.planned_start)}–${time(d.planned_end)}` : '', d.reason || '']);
    case 'clock_in':
    case 'clock_in_cancelled':
        return join([d.record_date ? date(d.record_date) : '', d.clock_in ? `прихід ${time(d.clock_in)}` : '', Number(d.late_minutes) > 0 ? `запізнення ${hrLatenessText(d.late_minutes)}` : '']);
    case 'clock_out':
    case 'clock_out_cancelled':
        return join([d.record_date ? date(d.record_date) : '', d.clock_out ? `вихід ${time(d.clock_out)}` : '', Number(d.total_worked_minutes) > 0 ? `відпрацьовано ${Math.round(d.total_worked_minutes / 6) / 10} год` : '']);
    case 'auto_close':
        return join([d.record_date ? date(d.record_date) : '', d.review_required ? 'потрібна перевірка' : '']);
    case 'no_show':
        return d.planned_start ? `план: ${time(d.planned_start)}` : '';
    case 'mark_absent':
        return join([(typeof STATUS_LABELS !== 'undefined' && STATUS_LABELS[d.status]) || '', d.notes || '']);
    case 'correction':
        return join([d.correction_reason || '', d.new_clock_in ? `прихід ${time(d.new_clock_in)}` : '', d.new_clock_out ? `вихід ${time(d.new_clock_out)}` : '']);
    case 'compensation_snapshot_created':
    case 'compensation_snapshot_corrected':
        return d.recordDate ? `зміна ${date(d.recordDate)}` : '';
    case 'attendance_break':
        return { start: 'Початок перерви', finish: 'Кінець перерви', confirm: 'Перерву підтверджено' }[d.action] || '';
    case 'leave_request_create':
        return d.date_from ? `${date(d.date_from)}${d.date_to ? ` – ${date(d.date_to)}` : ''}` : '';
    case 'leave_request_review':
        return join([{ approved: 'погоджено', rejected: 'відхилено' }[d.status] || '', d.comment || '']);
    case 'rating_add':
        return join([d.score != null ? `оцінка ${d.score}` : '', d.comment || '']);
    case 'certification_add':
        return d.name || '';
    case 'salary_adjustment':
    case 'salary_adjustment_void':
        return join([d.reason || '', d.month ? staffHistoryDateText(String(d.month)) : '']);
    case 'staff_rehire':
    case 'status_change':
        return d.is_active === true ? 'Активний' : d.is_active === false ? 'Неактивний' : '';
    case 'staff_role_assignments_update':
        return Array.isArray(d.secondary_professions) || d.primary_role
            ? join([d.primary_role ? professionTitle(d.primary_role) : '', ...(d.secondary_professions || []).map(key => professionTitle(key))])
            : '';
    case 'application_hired_new_staff':
    case 'application_hired_existing_staff_profession':
    case 'profession_onboarding_started':
    case 'profession_onboarding_completed':
    case 'profession_onboarding_reopened':
    case 'profession_onboarding_confirmed':
        return d.profession_title || (d.profession_key ? professionTitle(d.profession_key) : '');
    default:
        return '';
    }
}

function renderStaffHistoryItem(row = {}) {
    const details = row.details || {};
    const summary = staffHistorySummary(row);
    const time = formatStaffHistoryClock(row.created_at);
    return `<li class="ht-history-item">
            <span class="ht-history-time">${escapeHtml(time)}</span>
            <div class="ht-history-body">
                <span class="ht-history-title">${escapeHtml(staffHistoryActionLabel(row.action))}</span>
                <span class="ht-history-meta">${summary ? escapeHtml(summary) : ''}${summary ? ' · Хто: ' : 'Хто: '}${escapeHtml(staffHistoryActorText(row.performed_by))}</span>
                ${renderStaffHistoryChanges(details)}
            </div>
        </li>`;
}

function renderStaffHistoryRows(rows = []) {
    if (!rows.length) return '<div class="ht-history-empty">Змін ще немає.</div>';
    const groups = [];
    rows.forEach(row => {
        const date = staffHistoryDate(row.created_at);
        const key = date ? staffHistoryDayKey(date) : 'none';
        let group = groups[groups.length - 1];
        if (!group || group.key !== key) {
            group = { key, title: staffHistoryDayTitle(date), rows: [] };
            groups.push(group);
        }
        group.rows.push(row);
    });
    return groups.map((group, index) => `<section class="ht-history-day" aria-labelledby="staffHistoryDay${index}">
        <h4 class="ht-history-day-title" id="staffHistoryDay${index}">${escapeHtml(group.title)}</h4>
        <ol class="ht-history-day-list">${group.rows.map(renderStaffHistoryItem).join('')}</ol>
    </section>`).join('');
}

function syncStaffHistoryMore(hasMore) {
    const wrap = document.querySelector('[data-staff-history-more]');
    if (!wrap) return;
    const status = document.getElementById('editHistoryMoreStatus');
    const button = document.getElementById('editHistoryMore');
    wrap.hidden = !hasMore;
    if (button) button.hidden = !hasMore;
    if (status) status.textContent = '';
}

function staffHistoryHasMore(data) {
    // Only the cursor contract (TEAM-020) can page; without it there is no next page.
    return data?.hasMore === true && data?.nextBefore != null;
}

async function loadStaffProfileHistory(staffId, options = {}) {
    const root = document.getElementById('editStaffHistory');
    const numericStaffId = Number(staffId);
    if (!root || !Number.isFinite(numericStaffId) || numericStaffId <= 0) return;
    const more = Boolean(options.more) && numericStaffId === staffProfileHistoryStaffId && staffProfileHistoryNextBefore != null;
    if (!more) {
        staffProfileHistoryStaffId = numericStaffId;
        staffProfileHistoryRows = [];
        staffProfileHistoryNextBefore = null;
    }
    const seq = ++staffProfileHistoryLoadSeq;
    if (!more) {
        root.innerHTML = '<div class="ht-history-empty" role="status">Історія завантажується…</div>';
        syncStaffHistoryMore(false);
    }
    const query = more
        ? `limit=${STAFF_HISTORY_PAGE_SIZE}&before=${encodeURIComponent(staffProfileHistoryNextBefore)}`
        : `limit=${STAFF_HISTORY_PAGE_SIZE}`;
    const data = await hrFetch(`/staff/${numericStaffId}/history?${query}`).catch(() => null);
    if (seq !== staffProfileHistoryLoadSeq || !isActiveStaffEditLoad(numericStaffId)) return { success: false, stale: true };
    if (!data?.success) {
        if (!more) {
            root.innerHTML = '<div class="ht-history-empty" data-state="error" role="alert">Не вдалося завантажити історію.</div>';
            syncStaffHistoryMore(false);
        } else {
            const status = document.getElementById('editHistoryMoreStatus');
            if (status) status.textContent = 'Не вдалося завантажити старіші події. Спробуйте ще раз.';
        }
        return data;
    }
    const page = Array.isArray(data.data) ? data.data : [];
    const known = new Set(staffProfileHistoryRows.map(row => row?.id));
    staffProfileHistoryRows = staffProfileHistoryRows.concat(page.filter(row => !known.has(row?.id)));
    const hasMore = staffHistoryHasMore(data);
    staffProfileHistoryNextBefore = hasMore ? data.nextBefore : null;
    root.innerHTML = renderStaffHistoryRows(staffProfileHistoryRows);
    syncStaffHistoryMore(hasMore);
    return data;
}

async function loadMoreStaffProfileHistory(button = null) {
    const staffId = Number(activeEditStaffId());
    if (!staffId) return { success: false, error: 'missing_staff_id' };
    if (staffId !== staffProfileHistoryStaffId || staffProfileHistoryNextBefore == null) {
        return { success: false, error: 'history_no_more' };
    }
    const run = () => loadStaffProfileHistory(staffId, { more: true }).then(result => (
        result?.success ? result : { success: false, error: result?.error || 'history_more_failed' }
    ));
    if (typeof runStaffProfileAction !== 'function') return run();
    return runStaffProfileAction(button, {
        loadingLabel: 'Завантаження…',
        successLabel: 'Показати ще',
        errorLabel: 'Помилка'
    }, run);
}
