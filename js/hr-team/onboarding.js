/**
 * js/hr-team/onboarding.js — Team onboarding: staff onboarding assignment dialog and scope editor.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function staffOnboardingAssignment(staff = {}) {
    const assignment = staff.onboarding_assignment || staff.onboardingAssignment || null;
    if (!assignment || typeof assignment !== 'object') return null;
    const taskSummary = assignment.task_summary || assignment.taskSummary || {};
    const total = Number(assignment.total_items || assignment.totalItems || 0);
    const completed = Number(assignment.completed_items || assignment.completedItems || 0);
    const percent = total > 0
        ? Math.max(0, Math.min(100, Number(assignment.percent || Math.round((completed / total) * 100))))
        : 0;
    return {
        ...assignment,
        responsibleUserId: Number(assignment.responsible_user_id || assignment.responsibleUserId || 0) || null,
        responsibleName: assignment.responsible_name
            || assignment.responsibleName
            || assignment.responsible?.name
            || assignment.responsible_username
            || assignment.responsible?.username
            || null,
        trainingStatus: assignment.training_status || assignment.trainingStatus || assignment.status || 'in_progress',
        total,
        completed,
        percent,
        taskSummary: {
            total: Number(taskSummary.total || assignment.generated_task_count || 0),
            active: Number(taskSummary.active || assignment.active_task_count || 0),
            completed: Number(taskSummary.completed || assignment.completed_task_count || 0)
        }
    };
}

function staffProfessionOnboardingSummary(staff = {}) {
    const summary = staff.profession_onboarding_summary || staff.professionOnboardingSummary || {};
    return {
        activeCount: Math.max(0, Number(summary.active_count ?? summary.activeCount ?? 0) || 0)
    };
}

function activeProfessionOnboardingLabel(count = 0) {
    const value = Math.max(0, Number(count) || 0);
    return `Професійні процеси: ${value} ${value === 1 ? 'активний' : 'активних'}`;
}

let staffOnboardingDialogState = null;
let staffOnboardingReturnFocus = null;
let staffOnboardingRequestSeq = 0;

function onboardingAdmissionLabel(value) {
    const labels = {
        pending: 'Допуск очікує',
        approved: 'Допущено',
        blocked: 'Допуск заблоковано',
        rejected: 'Допуск відхилено',
        suspended: 'Допуск призупинено'
    };
    return labels[value] || 'Допуск не задано';
}

function onboardingInternshipLabel(value) {
    const labels = {
        none: 'Без стажування',
        planned: 'Стажування заплановано',
        in_progress: 'Стажування триває',
        completed: 'Стажування завершено',
        failed: 'Стажування не пройдено'
    };
    return labels[value] || 'Стажування не задано';
}

function staffProfessionChecklistReadiness(staff = {}, professionKey = '') {
    const entry = staffTrainingReadiness(staff).professions.find(item => normalizeProfessionKey(item.key) === normalizeProfessionKey(professionKey));
    const checklist = Array.isArray(entry?.checklist) ? entry.checklist : [];
    const completed = checklist.filter(item => item.completed_at).length;
    return {
        completed,
        total: checklist.length,
        percent: checklist.length ? Math.round((completed / checklist.length) * 100) : 0
    };
}

function renderStaffOnboardingScopeCard(staff, assignment = null, process = null) {
    const professionKey = normalizeProfessionKey(assignment?.profession_key || process?.profession_key);
    const isGeneral = !professionKey;
    const readiness = isGeneral
        ? {
            completed: Number(process?.completed_items || 0),
            total: Number(process?.total_items || 0),
            percent: Number(process?.percent || 0)
        }
        : (process?.readiness || staffProfessionChecklistReadiness(staff, professionKey));
    const percent = Math.max(0, Math.min(100, Number(readiness.percent || 0)));
    const responsible = process?.responsible_name || process?.responsible_username || (process?.responsible_restricted ? 'Дані обмежені' : 'Відповідального не призначено');
    const tasks = process?.task_summary || {};
    const cancelled = process?.status === 'cancelled';
    const status = process ? onboardingStatusLabel(cancelled ? process.status : (process.training_status || process.status)) : 'не стартував';
    const completed = process?.status === 'completed' || process?.training_status === 'completed';
    const assignmentActive = isGeneral || assignment?.status === 'active';
    const title = isGeneral
        ? 'Загальний корпоративний онбординг'
        : (assignment?.profession_title || process?.profession_title || professionTitle(professionKey));
    const roleType = isGeneral ? 'Загальний онбординг' : (assignment?.is_primary ? 'Основна професія' : 'Додаткова професія');
    const { id: substitutionId, state: substitutionState } = process?.substitution || {};
    const substitution = substitutionId && ['active', 'completed'].includes(substitutionState)
        ? `<span>Підміна №${escapeHtml(substitutionId)} · ${substitutionState === 'active' ? 'погоджено' : 'завершено'}</span>` : '';
    const actionLabel = cancelled ? 'Процес скасовано' : completed ? 'Процес завершено' : (process ? 'Змінити відповідального' : (isGeneral ? 'Запустити загальний онбординг' : 'Запустити онбординг професії'));
    const canAct = canManage && !staffOnboardingDialogState?.readOnly && assignmentActive && !completed && !cancelled;
    const professionArg = professionKey ? `'${escapeJsString(professionKey)}'` : "''";
    return `<article class="hr-onboarding-scope-card ${completed ? 'is-completed' : ''} ${process && !cancelled ? 'is-active' : 'is-empty'}">
        <div class="hr-onboarding-scope-head">
            <div>
                <span class="hr-onboarding-scope-kicker">${escapeHtml(roleType)}</span>
                <h4>${escapeHtml(title)}</h4>
            </div>
            <strong>${percent}%</strong>
        </div>
        <div class="hr-onboarding-scope-meta">
            <span>${escapeHtml(status)}</span>
            <span>Відповідальний: ${escapeHtml(responsible)}</span>
            ${substitution}
            <span>Чекліст: ${Number(readiness.completed || 0)}/${Number(readiness.total || 0)}</span>
            ${isGeneral ? '' : `<span>${escapeHtml(onboardingInternshipLabel(assignment?.internship_status || process?.internship_status))}</span>
                <span>${escapeHtml(onboardingAdmissionLabel(assignment?.admission_status || process?.admission_status))}</span>`}
            <span>Задачі: ${Number(tasks.active || 0)} активні · ${Number(tasks.completed || 0)} виконано</span>
        </div>
        <div class="hr-onboarding-scope-meter" role="progressbar" aria-label="${escapeHtml(title)}: ${percent}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
        <button type="button" class="btn-secondary hr-onboarding-scope-action" onclick="editStaffOnboardingScope(${Number(staff.id)}, ${professionArg}, this)" ${canAct ? '' : 'disabled aria-disabled="true"'}>
            ${escapeHtml(assignmentActive ? actionLabel : 'Професія неактивна')}
        </button>
    </article>`;
}

function closeStaffOnboardingDialog() {
    staffOnboardingRequestSeq += 1;
    document.getElementById('staffOnboardingScopeOverlay')?.remove();
    const focusTarget = staffOnboardingReturnFocus;
    staffOnboardingDialogState = null;
    staffOnboardingReturnFocus = null;
    if (focusTarget?.isConnected && typeof focusTarget.focus === 'function') focusTarget.focus();
}

function renderStaffOnboardingDialog() {
    const root = document.getElementById('staffOnboardingScopeBody');
    const state = staffOnboardingDialogState;
    if (!root || !state) return;
    const { staff, processes, assignments } = state;
    const professionProcesses = new Map((processes.professions || []).map(item => [normalizeProfessionKey(item.profession_key), item]));
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = `
        <div class="hr-onboarding-scope-explainer" role="note">
            ${state.readOnly ? 'Лише перегляд: змінювати відповідальних і запускати процеси не можна. ' : ''}Загальний онбординг не впливає на допуск до професії. Кожна професія має свій чекліст і відповідального.
        </div>
        <div class="hr-onboarding-scope-grid">
            ${renderStaffOnboardingScopeCard(staff, null, processes.general || processes.history?.[0] || null)}
            ${assignments.length
                ? assignments.map(assignment => renderStaffOnboardingScopeCard(staff, assignment, professionProcesses.get(normalizeProfessionKey(assignment.profession_key)) || null)).join('')
                : '<div class="hr-onboarding-scope-empty">Працівнику ще не призначено жодної професії.</div>'}
        </div>`;
}

async function refreshStaffOnboardingDialog(staffId) {
    const sequence = ++staffOnboardingRequestSeq;
    const context = salaryAccessContext();
    if (professionReadContext === null) professionReadContext = context;
    const root = document.getElementById('staffOnboardingScopeBody');
    if (root) {
        root.setAttribute('aria-busy', 'true');
        root.innerHTML = '<div class="hr-onboarding-scope-empty">Завантаження процесів онбордингу...</div>';
    }
    const processesResponse = await hrFetch(`/staff/${staffId}/onboarding-processes`).catch(() => null);
    if (sequence !== staffOnboardingRequestSeq || context !== salaryAccessContext() || !root?.isConnected) return;
    const assignmentsResponse = Array.isArray(processesResponse?.assignments)
        ? { success: true, data: processesResponse.assignments }
        : processesResponse?.success
            ? await hrFetch(`/staff/${staffId}/role-assignments`).catch(() => null) : null;
    if (sequence !== staffOnboardingRequestSeq || context !== salaryAccessContext() || !root?.isConnected) return;
    if (!processesResponse?.success || !assignmentsResponse?.success) {
        if (root) {
            root.setAttribute('aria-busy', 'false');
            const denied = processesResponse?.status === 403 || assignmentsResponse?.status === 403;
            const message = denied ? 'Онбординг працівника недоступний для цього бізнесу або вашої ролі.'
                : processesResponse?.error || assignmentsResponse?.error || 'Не вдалося завантажити онбординг.';
            root.innerHTML = `<div class="hr-onboarding-scope-empty is-error" role="alert">${escapeHtml(message)}<button type="button" class="btn-secondary" onclick="refreshStaffOnboardingDialog(${Number(staffId)})">Повторити</button></div>`;
        }
        return;
    }
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId)) || processesResponse.staff || { id: staffId };
    staffOnboardingDialogState = {
        staff,
        readOnly: processesResponse.onboardingAccess?.readOnly === true,
        processes: processesResponse.data || { general: null, professions: [] },
        assignments: Array.isArray(assignmentsResponse.data) ? assignmentsResponse.data : []
    };
    renderStaffOnboardingDialog();
}

async function ensureOnboardingResponsibleCandidates(force = false) {
    const context = salaryAccessContext();
    if (Array.isArray(onboardingResponsibleCandidates) && onboardingCandidatesContext === context && !force) {
        return onboardingResponsibleCandidates;
    }
    const requestSeq = ++onboardingCandidatesRequestSeq;
    onboardingResponsibleCandidates = null;
    onboardingCandidatesContext = null;
    const data = await hrFetch('/onboarding/responsible-candidates');
    if (requestSeq !== onboardingCandidatesRequestSeq || context !== salaryAccessContext()) {
        throw new Error('Бізнес або доступ змінився. Оновіть список відповідальних.');
    }
    if (!data?.success || !Array.isArray(data.data)) {
        onboardingResponsibleCandidates = null;
        onboardingCandidatesContext = null;
        throw new Error(data?.status === 403
            ? 'Список відповідальних недоступний для цього бізнесу або вашої ролі.'
            : data?.error || 'Не вдалося завантажити список відповідальних. Повторіть спробу.');
    }
    onboardingResponsibleCandidates = data.data;
    onboardingCandidatesContext = context;
    return onboardingResponsibleCandidates;
}

function responsibleCandidateOptions(currentId = null) {
    const current = currentId ? String(currentId) : '';
    return (onboardingResponsibleCandidates || []).map(user => ({
        value: String(user.id),
        label: `${user.label || user.name || user.username || `User #${user.id}`}${user.role ? ` · ${ROLE_LABELS[user.role] || user.role}` : ''}`,
        selected: current && String(user.id) === current
    }));
}

window.openStaffOnboardingAssignment = async function(staffId) {
    if (typeof canAccess !== 'function' || !canAccess('hr.staff.view')) {
        showNotification('Призначати відповідальних можуть тільки HR/керівники', 'error');
        return;
    }
    const id = Number(staffId);
    const staff = teamStaff.find(item => Number(item.id) === id) || { id, name: 'Працівник' };
    closeStaffOnboardingDialog();
    staffOnboardingReturnFocus = document.activeElement;
    const overlay = document.createElement('div');
    overlay.id = 'staffOnboardingScopeOverlay';
    overlay.className = 'candidate-detail-overlay';
    overlay.innerHTML = `<div class="candidate-detail-modal hr-onboarding-scope-modal" role="dialog" aria-modal="true" aria-labelledby="staffOnboardingScopeTitle">
        <div class="candidate-detail-head">
            <div>
                <div class="candidate-detail-kicker">${window.HrTeamUi?.icon('target') || ''}<span>Онбординг і готовність до професій</span></div>
                <h3 id="staffOnboardingScopeTitle">${escapeHtml(staff.name || 'Працівник')}</h3>
                <p>Кожен процес має свій відсоток.</p>
            </div>
            <button type="button" class="candidate-detail-close" onclick="closeStaffOnboardingDialog()" aria-label="Закрити">${window.HrTeamUi?.icon('close') || '×'}</button>
        </div>
        <div id="staffOnboardingScopeBody" class="hr-onboarding-scope-body" aria-live="polite" aria-busy="true">
            <div class="hr-onboarding-scope-empty">Завантаження процесів онбордингу...</div>
        </div>
    </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', event => { if (event.target === overlay) closeStaffOnboardingDialog(); });
    overlay.addEventListener('keydown', event => { if (event.key === 'Escape') closeStaffOnboardingDialog(); });
    overlay.querySelector('.candidate-detail-close')?.focus();
    try {
        await refreshStaffOnboardingDialog(id);
    } catch (error) {
        console.error('Onboarding dialog error', error);
        const root = document.getElementById('staffOnboardingScopeBody');
        if (root) root.innerHTML = `<div class="hr-onboarding-scope-empty is-error" role="alert">${escapeHtml(error.message || 'Не вдалося завантажити онбординг.')}<button type="button" class="btn-secondary" onclick="openStaffOnboardingAssignment(${id})">Повторити</button></div>`;
    }
};

window.closeStaffOnboardingDialog = closeStaffOnboardingDialog;
window.refreshStaffOnboardingDialog = refreshStaffOnboardingDialog;

window.editStaffOnboardingScope = async function(staffId, professionKey = '', button = null) {
    if (!canManage || staffOnboardingDialogState?.readOnly) return;
    const state = staffOnboardingDialogState;
    const key = normalizeProfessionKey(professionKey);
    const process = key
        ? state?.processes?.professions?.find(item => normalizeProfessionKey(item.profession_key) === key)
        : (state?.processes?.general || state?.processes?.history?.[0] || null);
    if (button) button.disabled = true;
    try {
        const candidates = await ensureOnboardingResponsibleCandidates();
        if (!candidates.length) {
            showNotification('Немає активних користувачів, яких можна призначити відповідальними', 'warning');
            return;
        }
        const currentId = process?.responsible_user_id || candidates[0]?.id;
        const result = await formModal(`${process ? 'Відповідальний' : 'Запустити онбординг'} · ${key ? professionTitle(key) : 'загальний онбординг'}`, [{
            key: 'responsibleUserId',
            label: 'Відповідальний',
            type: 'select',
            options: responsibleCandidateOptions(currentId),
            defaultValue: String(currentId || ''),
            required: true,
            hint: 'Повторне збереження синхронізує той самий процес і не створить дубль.'
        }], { icon: window.HrTeamUi?.icon(key ? 'cap' : 'target') || '', okText: process ? 'Зберегти' : 'Запустити', type: 'info' });
        if (!result) return;
        const payload = { responsible_user_id: Number(result.responsibleUserId) };
        if (key) payload.profession_key = key;
        const saved = await hrFetch(`/staff/${Number(staffId)}/onboarding-assignment`, 'PUT', payload);
        if (!saved?.success) {
            showNotification(saved?.error || 'Не вдалося запустити онбординг', 'error');
            return;
        }
        showNotification(saved.action === 'reassigned' ? 'Відповідального оновлено' : 'Онбординг синхронізовано', 'success');
        await Promise.all([loadTeam(), refreshStaffOnboardingDialog(staffId)]);
        if (document.getElementById('onboardingList')) loadOnboarding();
    } catch (error) {
        console.error('Scoped onboarding assignment error', error);
        showNotification(error.message || 'Не вдалося оновити онбординг', 'error');
    } finally {
        if (button?.isConnected) button.disabled = false;
    }
};
