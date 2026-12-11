/**
 * js/hr-team/card-lifecycle.js — Staff card header strip «Готовність» (TEAM-011, TEAM-012)
 * and the «Навчання професій» summary in «Робота».
 *
 * The strip reads the derived lifecycle checklist (GET /staff/:id/lifecycle-checklist)
 * and shows only what is still open for the person's current status: onboarding steps
 * for active people, closing steps for people whose cooperation has ended. Everything
 * that is done or not applicable stays out of view.
 *
 * Classic script. It shares the global scope with js/hr-page.js and the other
 * js/hr-team/*.js files and must be loaded after js/hr-page.js in the order listed
 * in hr.html.
 */

// Next-step wording for an open checklist item. Unknown keys fall back to the
// server label; raw keys are never shown.
const LIFECYCLE_NEXT_STEP_LABELS = {
    candidate_approved: 'Погодити кандидата',
    hr_card_created: 'Заповнити картку',
    department_set: 'Вказати підрозділ',
    role_type_set: 'Вказати основну професію',
    professions_set: 'Вказати професії',
    account_linked: 'Привʼязати акаунт у CRM',
    face_descriptor_added: 'Налаштувати Face ID на камері',
    documents_checked: 'Перевірити документи',
    readiness_approved: 'Підтвердити навчання',
    first_shift_scheduled: 'Запланувати першу зміну',
    manager_assigned: 'Призначити відповідального за онбординг',
    removed_from_future_schedule: 'Прибрати з майбутнього графіка',
    active_shifts_closed: 'Закрити активні зміни',
    payroll_closed: 'Закрити оплату',
    account_disabled_or_unlinked: 'Вимкнути акаунт у CRM',
    access_removed: 'Прибрати доступи',
    hr_status_changed: 'Змінити статус',
    final_note_added: 'Додати фінальну нотатку',
    documents_archived_if_applicable: 'Архівувати документи'
};

const STAFF_READINESS_VISIBLE_ITEMS = 3;

let staffCardLifecycle = null;
let staffReadinessExpanded = false;

function lifecycleItemApplicable(item = {}) {
    return item.applicable !== false && item.status !== 'not_applicable';
}

function lifecycleItemComplete(item = {}) {
    return item.complete === true || item.status === 'done';
}

function lifecycleItemIncomplete(item = {}) {
    return lifecycleItemApplicable(item) && !lifecycleItemComplete(item);
}

function lifecycleItemIsBlocker(item = {}) {
    // A missing CRM account is a setup step, not a blocker, unless a business rule says so.
    if (item.key === 'account_linked') return false;
    return item.severity === 'critical' || item.status === 'blocked';
}

function staffCardCooperationEnded(payload = {}) {
    const staff = payload.staff || teamStaff.find(item => Number(item.id) === Number(activeEditStaffId())) || {};
    return staff.is_active === false || payload.summary?.offboarding_started === true
        || staffOffboardingCompleted === true;
}

// Open items for the person's current status, blockers first.
function staffReadinessItems(payload = {}) {
    const sections = Array.isArray(payload.sections) ? payload.sections : [];
    const sectionKey = staffCardCooperationEnded(payload) ? 'offboarding' : 'onboarding';
    const items = sections
        .filter(section => (section.key === 'offboarding') === (sectionKey === 'offboarding'))
        .flatMap(section => (Array.isArray(section.items) ? section.items : []))
        .filter(lifecycleItemIncomplete)
        .map(item => ({
            key: String(item.key || ''),
            action: String(item.action || ''),
            label: LIFECYCLE_NEXT_STEP_LABELS[item.key] || String(item.label || '').trim(),
            blocker: lifecycleItemIsBlocker(item)
        }))
        .filter(item => item.label);
    return [...items.filter(item => item.blocker), ...items.filter(item => !item.blocker)];
}

function staffReadinessActionAvailable(item = {}) {
    const action = item.action;
    if (!action || action === 'face') return false;
    if (['role_type_set', 'professions_set', 'department_set'].includes(item.key)) return true;
    if (action === 'onboarding') return typeof canAccess === 'function' && canAccess('hr.staff.view');
    if (action === 'offboarding') return staffCardCanOffboard();
    return ['profile', 'documents', 'training', 'account', 'schedule', 'attendance', 'payroll'].includes(action);
}

function renderStaffReadinessItem(item) {
    const icon = item.blocker && window.HrTeamUi ? window.HrTeamUi.icon('warning', { label: 'Блокер' }) : '';
    const text = escapeHtml(item.label);
    if (!staffReadinessActionAvailable(item)) {
        return `<li class="hr-staff-readiness-item${item.blocker ? ' is-blocker' : ''}" data-readiness-item="${escapeHtml(item.key)}">${icon}<span>${text}</span></li>`;
    }
    if (item.action === 'schedule' || item.action === 'attendance') {
        return `<li class="hr-staff-readiness-item${item.blocker ? ' is-blocker' : ''}" data-readiness-item="${escapeHtml(item.key)}">${icon}<a class="hr-staff-readiness-link" href="/staff">${text}</a></li>`;
    }
    if (item.action === 'payroll') {
        return `<li class="hr-staff-readiness-item${item.blocker ? ' is-blocker' : ''}" data-readiness-item="${escapeHtml(item.key)}">${icon}<a class="hr-staff-readiness-link" href="/hr#salary">${text}</a></li>`;
    }
    return `<li class="hr-staff-readiness-item${item.blocker ? ' is-blocker' : ''}" data-readiness-item="${escapeHtml(item.key)}">${icon}<button type="button" class="hr-staff-readiness-link" data-readiness-action="${escapeHtml(item.action)}" data-readiness-key="${escapeHtml(item.key)}">${text}</button></li>`;
}

function renderStaffReadinessStrip(payload = staffCardLifecycle) {
    const strip = document.getElementById('staffReadinessStrip');
    const list = document.getElementById('staffReadinessItems');
    const more = document.getElementById('staffReadinessMore');
    if (!strip || !list) return;
    const items = payload ? staffReadinessItems(payload) : [];
    strip.hidden = items.length === 0;
    strip.dataset.blockers = String(items.filter(item => item.blocker).length);
    if (!items.length) {
        list.replaceChildren();
        if (more) more.hidden = true;
        return;
    }
    const visible = staffReadinessExpanded ? items : items.slice(0, STAFF_READINESS_VISIBLE_ITEMS);
    list.innerHTML = visible.map(renderStaffReadinessItem).join('');
    if (more) {
        const hiddenCount = items.length - STAFF_READINESS_VISIBLE_ITEMS;
        more.hidden = hiddenCount <= 0;
        more.setAttribute('aria-expanded', staffReadinessExpanded ? 'true' : 'false');
        more.textContent = staffReadinessExpanded ? 'Згорнути' : `Ще ${hiddenCount}`;
    }
}

function resetStaffReadinessStrip() {
    staffLifecycleLoadSeq += 1;
    staffCardLifecycle = null;
    staffReadinessExpanded = false;
    renderStaffReadinessStrip(null);
}

async function focusStaffCardField(tab, fieldId) {
    await activateStaffProfileTab(tab);
    const field = document.getElementById(fieldId);
    field?.scrollIntoView?.({ block: 'center' });
    field?.focus?.({ preventScroll: true });
}

async function runStaffReadinessAction(button) {
    const staffId = Number(activeEditStaffId());
    if (!Number.isFinite(staffId) || staffId <= 0) return;
    const action = button.dataset.readinessAction;
    const key = button.dataset.readinessKey;
    if (key === 'department_set') return focusStaffCardField('work', 'editCompanyStructureNode');
    if (key === 'role_type_set' || key === 'professions_set') return focusStaffCardField('work', 'editRoleType');
    if (action === 'profile') {
        return focusStaffCardField('main', staffProfileHasNameParts() ? 'editStaffFamilyName' : 'editStaffName');
    }
    if (action === 'account') {
        await activateStaffProfileTab('main');
        const access = document.getElementById('staffAccountAccess');
        if (access && !access.hidden) {
            access.scrollIntoView?.({ block: 'start' });
            (access.querySelector('button, a[href]') || document.getElementById('staffAccountAccessTitle'))?.focus?.({ preventScroll: true });
        }
        return;
    }
    if (action === 'documents') return focusStaffDocumentsPanel();
    if (action === 'training') return openStaffTrainingReadiness(staffId);
    if (action === 'onboarding') return openStaffOnboardingAssignment(staffId);
    if (action === 'offboarding') return openStaffOffboardingDialog(button);
}

function bindStaffReadinessStrip(modal) {
    const strip = modal?.querySelector('#staffReadinessStrip');
    if (!strip || strip.dataset.bound === 'true') return;
    strip.dataset.bound = 'true';
    strip.addEventListener('click', event => {
        const more = event.target.closest('#staffReadinessMore');
        if (more) {
            staffReadinessExpanded = !staffReadinessExpanded;
            renderStaffReadinessStrip();
            more.focus();
            return;
        }
        const button = event.target.closest('[data-readiness-action]');
        if (button) void runStaffReadinessAction(button);
    });
}

function renderStaffTrainingSummary(staffId = activeEditStaffId()) {
    const summary = document.getElementById('staffTrainingSummary');
    const open = document.getElementById('editOpenTraining');
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (!summary) return;
    if (!staff || typeof staffTrainingReadiness !== 'function') {
        summary.textContent = '';
        if (open) open.disabled = !staff;
        return;
    }
    const readiness = staffTrainingReadiness(staff);
    summary.textContent = readiness.total
        ? `Пройдено ${readiness.completed} з ${readiness.total} · ${readiness.percent}%`
        : 'Для професій ще немає чекліста.';
    if (open) open.disabled = false;
}

async function loadStaffLifecycleChecklist(staffId, options = {}) {
    const id = Number(staffId);
    if (!Number.isFinite(id) || id <= 0) return { success: false, error: 'missing_staff_id' };
    if (!canManage) {
        resetStaffReadinessStrip();
        return { success: false, error: 'restricted' };
    }
    if (!options.force && staffCardLifecycle && Number(staffCardLifecycle.staff?.id) === id) {
        renderStaffReadinessStrip();
        return { success: true, cached: true, data: staffCardLifecycle };
    }
    const seq = ++staffLifecycleLoadSeq;
    const data = await hrFetch(`/staff/${id}/lifecycle-checklist`).catch(() => null);
    if (seq !== staffLifecycleLoadSeq || !isActiveStaffEditLoad(id)) return { success: false, stale: true };
    staffCardLifecycle = data?.success ? { ...(data.data || {}), staff: { id, ...(data.data?.staff || {}) } } : null;
    renderStaffReadinessStrip();
    return data || { success: false };
}
