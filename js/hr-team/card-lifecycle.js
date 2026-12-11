/**
 * js/hr-team/card-lifecycle.js — Staff profile card: onboarding/offboarding lifecycle checklist.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

const LIFECYCLE_SECTION_LABELS_UK = {
    onboarding: 'Готовність онбордингу',
    offboarding: 'Закриття співпраці'
};

const LIFECYCLE_ITEM_LABELS_UK = {
    candidate_approved: 'Кандидат погоджений',
    hr_card_created: 'HR-картка створена',
    department_set: 'Відділ заданий',
    role_type_set: 'Основна роль задана',
    professions_set: 'Професії задані',
    account_linked: 'CRM-акаунт привʼязаний',
    face_descriptor_added: 'Камера / Face ID налаштована',
    documents_checked: 'Документи перевірені',
    readiness_approved: 'Готовність навчання підтверджена',
    first_shift_scheduled: 'Перша зміна запланована',
    manager_assigned: 'Відповідальний за онбординг призначений',
    removed_from_future_schedule: 'Прибрано з майбутнього графіка',
    active_shifts_closed: 'Активні зміни закриті',
    payroll_closed: 'Зарплата закрита',
    account_disabled_or_unlinked: 'CRM-акаунт вимкнений або відвʼязаний',
    access_removed: 'Доступи прибрані',
    hr_status_changed: 'HR-статус змінений',
    final_note_added: 'Фінальна нотатка додана',
    documents_archived_if_applicable: 'Документи архівовані за потреби'
};

function lifecycleUiText(value = '') {
    return String(value || '')
        .replace(/Lifecycle checklist/g, 'Чекліст життєвого циклу')
        .replace(/Onboarding readiness/g, 'Готовність онбордингу')
        .replace(/Offboarding closure/g, 'Закриття співпраці')
        .replace(/Face descriptor/g, 'Face ID')
        .replace(/Readiness/g, 'Готовність навчання')
        .replace(/Future shifts/g, 'Майбутні зміни')
        .replace(/Payroll open/g, 'Незакрита зарплата')
        .replace(/Payroll/g, 'Зарплата')
        .replace(/Account/g, 'CRM-акаунт')
        .replace(/warnings/g, 'попередження')
        .replace(/warning/g, 'попередження')
        .replace(/checklist\/training/g, 'чеклістів/навчання')
        .replace(/Linked CRM account/g, 'Привʼязаний CRM-акаунт')
        .replace(/linked account/g, 'привʼязаний акаунт')
        .replace(/active linked account/gi, 'активний привʼязаний акаунт')
        .replace(/time records/g, 'тайм-рекордів')
        .replace(/payroll reports/g, 'зарплатних звітів');
}

function lifecycleUiItem(item = {}) {
    if (item.__uiNormalized) return item;
    const view = {
        ...item,
        __uiNormalized: true,
        label: LIFECYCLE_ITEM_LABELS_UK[item.key] || lifecycleUiText(item.label || item.key || 'Пункт чекліста'),
        detail: lifecycleUiText(item.detail || '')
    };
    if (view.key === 'account_linked' && !view.complete && view.status !== 'done') {
        view.severity = 'warning';
        if (view.status === 'blocked') view.status = 'missing';
        const note = 'CRM-акаунт показано як setup-пункт, не як критичний блокер без окремого бізнес-правила.';
        view.detail = view.detail ? `${view.detail} ${note}` : note;
    }
    return view;
}

function lifecycleItemApplicable(item = {}) {
    return item.applicable !== false && item.status !== 'not_applicable';
}

function lifecycleItemComplete(item = {}) {
    return item.complete === true || item.status === 'done';
}

function lifecycleItemIncomplete(item = {}) {
    return lifecycleItemApplicable(item) && !lifecycleItemComplete(item);
}

function lifecycleUiIssueCounts(items = []) {
    const applicable = items.filter(lifecycleItemApplicable);
    const incomplete = applicable.filter(lifecycleItemIncomplete);
    const blocked = incomplete.filter(item => item.severity === 'critical' || item.status === 'blocked').length;
    const warning = incomplete.filter(item => item.severity !== 'critical' && item.status !== 'blocked').length;
    return {
        total: applicable.length,
        done: applicable.filter(lifecycleItemComplete).length,
        blocked,
        warning,
        percent: applicable.length ? Math.round((applicable.filter(lifecycleItemComplete).length / applicable.length) * 100) : 100
    };
}

function lifecycleStatusLabel(status = '') {
    return {
        done: 'Готово',
        blocked: 'Блокер',
        missing: 'Потрібно',
        unknown: 'Немає даних',
        not_applicable: 'Не актуально'
    }[status] || 'Потрібно';
}

function lifecycleStatusTone(item = {}) {
    if (item.status === 'done') return 'is-ok';
    if (item.status === 'blocked' || item.severity === 'critical') return 'is-critical';
    if (item.status === 'unknown') return 'is-unknown';
    if (item.status === 'not_applicable') return 'is-muted';
    return 'is-warning';
}

function lifecycleSummaryLabel(value) {
    return value ? 'Так' : 'Ні';
}

function lifecycleActionNode(action, staffId, item = {}) {
    const id = Number(staffId);
    if (!action || !Number.isFinite(id) || id <= 0 || item.complete || item.status === 'not_applicable') return '';
    const button = (label, handler) => `<button type="button" class="hr-lifecycle-action" onclick="${handler}">${escapeHtml(label)}</button>`;
    if (action === 'profile') return button('Профіль', "activateStaffProfileTab('main').then(() => document.getElementById(staffProfileHasNameParts() ? 'editStaffFamilyName' : 'editStaffName')?.focus())");
    if (action === 'documents') return button('Документи', 'focusStaffDocumentsPanel()');
    if (action === 'training') return button('Готовність навчання', `openStaffTrainingReadiness(${id})`);
    if (action === 'onboarding' && canAccess('hr.staff.view')) return button('Онбординг', `openStaffOnboardingAssignment(${id})`);
    if (action === 'account' && canLinkAccounts()) {
        const handler = item.key === 'account_linked'
            ? `openAccountLinkForStaff(${id}, this)`
            : `openAccountForStaff(${id}, this)`;
        return button('Акаунт', handler);
    }
    if (action === 'face') return button('Налаштувати Face ID', "showNotification('Face ID реєструється через модуль Камера / check-in.', 'info')");
    if (action === 'schedule' || action === 'attendance') return '<a class="hr-lifecycle-action" href="/staff">Графік</a>';
    if (action === 'payroll') return '<a class="hr-lifecycle-action" href="/hr#salary">Зарплата</a>';
    if (action === 'offboarding') return button('Завершення', "activateStaffProfileTab('offboarding').then(() => document.getElementById('editOffboardingReason')?.focus())");
    return '';
}

function renderLifecycleItem(item = {}, staffId) {
    const viewItem = lifecycleUiItem(item);
    const tone = lifecycleStatusTone(viewItem);
    const detail = viewItem.detail ? `<small>${escapeHtml(viewItem.detail)}</small>` : '';
    const count = viewItem.count !== null && viewItem.count !== undefined ? `<i>${escapeHtml(String(viewItem.count))}</i>` : '';
    const action = lifecycleActionNode(viewItem.action, staffId, viewItem);
    return `<article class="hr-lifecycle-item ${tone}" data-lifecycle-item="${escapeHtml(viewItem.key || '')}">
        <div class="hr-lifecycle-item-main">
            <span class="hr-lifecycle-dot" aria-hidden="true"></span>
            <div>
                <b>${escapeHtml(viewItem.label || viewItem.key || 'Пункт чекліста')}</b>
                ${detail}
            </div>
        </div>
        <div class="hr-lifecycle-item-side">
            ${count}
            <span>${escapeHtml(lifecycleStatusLabel(viewItem.status))}</span>
            ${action}
        </div>
    </article>`;
}

function renderLifecycleSection(section = {}, staffId) {
    const items = (Array.isArray(section.items) ? section.items : []).map(lifecycleUiItem);
    const counts = lifecycleUiIssueCounts(items);
    const sectionTone = counts.blocked ? 'is-critical' : counts.warning ? 'is-warning' : counts.total ? 'is-ok' : 'is-muted';
    const sectionLabel = LIFECYCLE_SECTION_LABELS_UK[section.key] || lifecycleUiText(section.label || section.key || 'Lifecycle');
    return `<section class="hr-lifecycle-section ${sectionTone}">
        <div class="hr-lifecycle-section-head">
            <div>
                <strong>${escapeHtml(sectionLabel)}</strong>
                <span>${counts.done}/${counts.total} · ${counts.percent}%</span>
            </div>
            <em>${counts.blocked ? `${counts.blocked} блок.` : counts.warning ? `${counts.warning} увага` : counts.total ? 'ok' : 'не актуально'}</em>
        </div>
        <div class="hr-lifecycle-items">${items.map(item => renderLifecycleItem(item, staffId)).join('')}</div>
    </section>`;
}

function renderStaffLifecycleChecklist(payload = {}) {
    const staffId = Number(payload.staff?.id || activeEditStaffId() || 0);
    const summary = payload.summary || {};
    const metrics = payload.metrics || {};
    const sections = Array.isArray(payload.sections) ? payload.sections : [];
    const uiSections = sections.map(section => ({
        ...section,
        items: (Array.isArray(section.items) ? section.items : []).map(lifecycleUiItem)
    }));
    const uiItems = uiSections.flatMap(section => section.items);
    const uiCounts = lifecycleUiIssueCounts(uiItems);
    const scheduleBlockingItems = uiSections
        .filter(section => section.key !== 'offboarding')
        .flatMap(section => section.items)
        .filter(item => lifecycleItemIncomplete(item) && (item.severity === 'critical' || item.status === 'blocked'));
    const readyForSchedule = summary.ready_for_schedule === true || scheduleBlockingItems.length === 0;
    const offboardingStarted = summary.offboarding_started === true || payload.staff?.is_active === false || Boolean(payload.staff?.termination_date);
    const findingHtml = (payload.findings || []).map(finding =>
        `<div class="hr-lifecycle-finding">${escapeHtml(lifecycleUiText(finding.message || finding.key || ''))}</div>`
    ).join('');
    return `<div class="hr-lifecycle-summary">
        <div class="hr-lifecycle-summary-card ${uiCounts.blocked ? 'is-critical' : uiCounts.warning ? 'is-warning' : 'is-ok'}" title="Блокер життєвого циклу — критична операційна перешкода. CRM без окремого правила тут не рахується як блокер.">
            <b>${Number(uiCounts.blocked || 0)}</b>
            <span>блокери</span>
        </div>
        <div class="hr-lifecycle-summary-card">
            <b>${Number(uiCounts.warning || 0)}</b>
            <span>попередження</span>
        </div>
        <div class="hr-lifecycle-summary-card ${readyForSchedule ? 'is-ok' : 'is-warning'}" title="Готовність до графіка рахується окремо від заповнення профілю і прогресу навчання.">
            <b>${escapeHtml(lifecycleSummaryLabel(readyForSchedule))}</b>
            <span>готовий до графіка</span>
        </div>
        <div class="hr-lifecycle-summary-card ${offboardingStarted ? (summary.ready_for_offboarding ? 'is-ok' : 'is-warning') : 'is-muted'}" title="Для активного працівника без запущеного завершення співпраці це не поточна проблема.">
            <b>${offboardingStarted ? escapeHtml(lifecycleSummaryLabel(summary.ready_for_offboarding)) : 'Не актуально'}</b>
            <span>${offboardingStarted ? 'закриття співпраці' : 'завершення не почато'}</span>
        </div>
    </div>
    <div class="hr-lifecycle-metrics">
        <span title="Активні CRM-акаунти, привʼязані до працівника.">CRM-акаунти: ${Number(metrics.active_account_count || 0)}</span>
        <span title="Камера / Face ID: записи у staff_face_descriptors.">Face ID: ${Number(metrics.face_descriptor_count || 0)}</span>
        <span title="Готовність навчання: прогрес професійних чеклістів.">Навчання: ${Number(metrics.readiness_percent || 0)}%</span>
        <span title="Майбутні записи у staff_schedule/hr_shifts.">Майбутні зміни: ${Number(metrics.future_schedule_count || 0)}</span>
        <span title="Незакриті payroll reports.">Незакрита зарплата: ${Number(metrics.open_payroll_count || 0)}</span>
    </div>
    <details class="hr-lifecycle-metrics-help">
        <summary>Пояснення метрик готовності</summary>
        <p><b>Заповнення профілю</b> — базові поля картки. <b>Навчання</b> — відсоток чеклістів. <b>Життєвий цикл</b> — операційні кроки процесу: графік, документи, доступи, зарплата і завершення співпраці.</p>
    </details>
    <div class="hr-lifecycle-sections">${uiSections.map(section => renderLifecycleSection(section, staffId)).join('')}</div>
    ${findingHtml ? `<div class="hr-lifecycle-findings">${findingHtml}</div>` : ''}`;
}

async function loadStaffLifecycleChecklist(staffId, options = {}) {
    const root = document.getElementById('editStaffLifecycleChecklist');
    const id = Number(staffId);
    if (!root || !Number.isFinite(id) || id <= 0) return { success: false, error: 'missing_staff_id' };
    if (!canManage) {
        root.innerHTML = renderStaffFoundationEmpty('Чекліст життєвого циклу доступний тільки HR/керівнику.');
        return { success: false, error: 'restricted' };
    }
    const seq = ++staffLifecycleLoadSeq;
    root.innerHTML = 'Чекліст життєвого циклу завантажується...';
    const data = await hrFetch(`/staff/${id}/lifecycle-checklist`).catch(() => null);
    if (seq !== staffLifecycleLoadSeq || !isActiveStaffEditLoad(id)) return { success: false, stale: true };
    root.innerHTML = data?.success
        ? renderStaffLifecycleChecklist(data.data || {})
        : renderStaffFoundationEmpty(data?.error || 'Не вдалося завантажити чекліст життєвого циклу.');
    return data || { success: false };
}
