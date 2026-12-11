/**
 * js/hr-team/training.js — Team training readiness modal and profession checklist toggles.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function closeStaffTrainingReadinessModal() {
    const overlay = document.getElementById('staffTrainingReadinessOverlay');
    if (overlay) closeModal(overlay);
    overlay?.remove();
}

function trainingUiIcon(name) {
    return window.HrTeamUi?.icon ? window.HrTeamUi.icon(name) : '';
}

function renderStaffTrainingProfessionDetails(staffId, entry = {}) {
    const checklist = Array.isArray(entry.checklist) ? entry.checklist : [];
    const courses = Array.isArray(entry.courses) ? entry.courses : [];
    const canEdit = canEditProfessionCatalog();
    const checklistHtml = checklist.length
        ? checklist.map(item => {
            const done = !!item.completed_at;
            return `<button type="button" class="hr-training-check-item ${done ? 'is-done' : ''}"${canEdit ? '' : ' disabled title="Лише перегляд"'}
                    onclick="toggleStaffProfessionChecklist(${Number(staffId)}, '${escapeJsString(entry.key)}', '${escapeJsString(item.key)}', '${escapeJsString(item.title)}', ${done ? 'false' : 'true'}, this)">
                <span class="hr-training-check-box">${done ? trainingUiIcon('check') : ''}</span>
                <span>${escapeHtml(item.title)}</span>
            </button>`;
        }).join('')
        : '<div class="hr-training-empty">Для цієї професії ще немає пунктів чекліста.</div>';
    const courseHtml = courses.length
        ? courses.map(course => {
            const total = Number(course.total_lectures || 0);
            const completed = Number(course.completed_lectures || 0);
            const percent = total ? Math.round((completed / total) * 100) : 0;
            return `<div class="hr-training-course-row">
                <div>
                    <b>${escapeHtml(course.title || 'Курс')}</b>
                    <span>${completed}/${total} лекцій</span>
                </div>
                <div class="hr-team-training-meter"><i style="width:${percent}%"></i></div>
            </div>`;
        }).join('')
        : '<div class="hr-training-empty">Для цієї професії ще немає курсу.</div>';
    return `<section class="hr-training-profession-card">
        <div class="hr-training-profession-head">
            <div>
                <h4>${escapeHtml(entry.title || professionTitle(entry.key) || entry.key)}</h4>
                <span>${Number(entry.completed || 0)}/${Number(entry.total || 0)} · ${Number(entry.percent || 0)}%</span>
            </div>
            <div class="hr-team-training-meter"><i style="width:${Number(entry.percent || 0)}%"></i></div>
        </div>
        <div class="hr-training-subtitle">Чекліст</div>
        <div class="hr-training-check-list">${checklistHtml}</div>
        <div class="hr-training-subtitle">Навчальні курси</div>
        <div class="hr-training-course-list">${courseHtml}</div>
    </section>`;
}

function openStaffTrainingReadiness(staffId) {
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (!staff) return;
    const readiness = staffTrainingReadiness(staff);
    closeStaffTrainingReadinessModal();
    const overlay = document.createElement('div');
    overlay.id = 'staffTrainingReadinessOverlay';
    overlay.className = 'candidate-detail-overlay';
    overlay.innerHTML = `
        <div class="candidate-detail-modal hr-training-readiness-modal" role="dialog" aria-modal="true" aria-labelledby="staffTrainingReadinessTitle">
            <div class="candidate-detail-head">
                <div>
                    <div class="candidate-detail-kicker">${trainingUiIcon('cap')}<span>Навчання і чеклісти</span></div>
                    <h3 id="staffTrainingReadinessTitle">${escapeHtml(staff.name || 'Працівник')}</h3>
                    <p>${readiness.total ? `${readiness.completed}/${readiness.total} пунктів · ${readiness.percent}% готовності` : 'Для професій ще немає чеклістів'}</p>
                </div>
                <button type="button" class="candidate-detail-close" onclick="closeStaffTrainingReadinessModal()" aria-label="Закрити">${trainingUiIcon('close') || '×'}</button>
            </div>
            <div class="hr-training-readiness-summary">
                <div class="hr-team-training-meter"><i style="width:${readiness.total ? readiness.percent : 0}%"></i></div>
            </div>
            <div class="hr-training-profession-list">
                ${readiness.professions.length
                    ? readiness.professions.map(entry => renderStaffTrainingProfessionDetails(staff.id, entry)).join('')
                    : '<div class="hr-training-empty">У працівника немає активних професій для навчання.</div>'}
            </div>
        </div>`;
    document.body.appendChild(overlay);
    window.ModalLayer?.ensureTopLayer(overlay);
    openModal(overlay, document.activeElement, { initialFocus: '.candidate-detail-close', onRequestClose: () => closeStaffTrainingReadinessModal() });
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeStaffTrainingReadinessModal();
    });
}

async function toggleStaffProfessionChecklist(staffId, professionKey, checklistKey, title, completed, button) {
    if (!canEditProfessionCatalog()) return;
    if (button) button.disabled = true;
    const data = await hrFetch(`/staff/${staffId}/profession-checklist`, {
        method: 'PUT',
        body: JSON.stringify({
            profession_key: professionKey,
            checklist_key: checklistKey,
            title,
            completed
        })
    });
    if (!data?.success) {
        if (button) button.disabled = false;
        showNotification(data?.error || 'Не вдалося оновити чекліст', 'error');
        return;
    }
    showNotification(completed ? 'Пункт чекліста виконано' : 'Пункт чекліста знову відкрито', 'success');
    await loadTeam();
    openStaffTrainingReadiness(staffId);
}

window.openStaffTrainingReadiness = openStaffTrainingReadiness;
window.closeStaffTrainingReadinessModal = closeStaffTrainingReadinessModal;
window.toggleStaffProfessionChecklist = toggleStaffProfessionChecklist;
