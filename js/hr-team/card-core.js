/**
 * js/hr-team/card-core.js — Staff card shell: header (name, profession, section, status,
 * phone), the «⋯» menu, tabs Профіль · Робота · Оплата · Документи · Історія (a select on
 * narrow screens), tab/dirty-scope state, shared card helpers, workspace sections, action
 * buttons, lazy tab loading and openStaffEdit.
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

const STAFF_PROFILE_DEFAULT_TAB = 'main';
// «Навчання» and «Завершення співпраці» are no longer tabs (TEAM-011, TEAM-016): readiness
// lives in the header strip, training in «Робота», ending cooperation in a dialog.
const STAFF_PROFILE_TABS = [
    { id: 'main', label: 'Профіль', scopes: ['main', 'photoUpload'] },
    { id: 'work', label: 'Робота', scopes: ['work', 'shift', 'roles'] },
    { id: 'payroll', label: 'Оплата', scopes: ['rates', 'payroll'] },
    { id: 'resources', label: 'Документи', scopes: ['documents', 'medical', 'resourceIssue'] },
    { id: 'history', label: 'Історія', scopes: [] }
];
const STAFF_PROFILE_TAB_IDS = new Set(STAFF_PROFILE_TABS.map(tab => tab.id));
const STAFF_PROFILE_TAB_SCOPES = Object.fromEntries(STAFF_PROFILE_TABS.map(tab => [tab.id, tab.scopes]));
const STAFF_PROFILE_SCOPE_LABELS = {
    main: 'Профіль',
    photoUpload: 'Фото профілю',
    work: 'Робота',
    shift: 'Типові зміни',
    roles: 'Допуски',
    rates: 'Ставки професій',
    payroll: 'Зарплатна схема',
    documents: 'Документи',
    medical: 'Медкнижка',
    resourceIssue: 'Видача ресурсу',
    offboarding: 'Завершення співпраці'
};
const STAFF_PROFILE_SCOPE_SELECTORS = {
    // «Профіль» = the person; «Робота» = professions, structure, contract (TEAM-013).
    main: [
        '#editStaffName', '#editStaffFamilyName', '#editStaffGivenName', '#editPhone', '#editPhotoUrl',
        '#editBirthDate', '#editAddress', '#editEmergencyContact', '#editEmergencyPhone',
        '#editTelegramId', '#editTelegramUsername'
    ],
    photoUpload: ['#editStaffPhotoFile'],
    work: [
        '#editRoleType', '#editStaffPosition', '#editSecondaryProfessions', '#editCompanyStructureNode',
        '#editContractType', '#editSkills', '#editNotes'
    ],
    shift: ['#editStaffShiftPreferences input', '#editStaffShiftPreferences select', '#editStaffShiftPreferences textarea'],
    roles: ['#editStaffRoleAssignments input', '#editStaffRoleAssignments select', '#editStaffRoleAssignments textarea'],
    rates: ['#editRateUnit', '#editHourlyRate', '[data-profession-rate]'],
    payroll: [
        '#editPayrollSchemeType', '#editPayrollSchemeAmount', '#editPayrollBaseKind',
        '#editPayrollMonthlyNormMonth', '#editPayrollMonthlyNormHours',
        '#editPayrollMonthlyNormSource', '#editPayrollMonthlyNormConfirmed',
        '#editPayrollBaseQuantity', '#editPayrollBonusLabel', '#editPayrollBonusAmount',
        '#editPayrollHybridPercentRate', '#editPayrollHybridPercentBase',
        '#editPayrollDeductionLabel', '#editPayrollDeductionAmount',
        '#editPayrollAdvanceLabel', '#editPayrollAdvanceAmount',
        '#editPayrollSchemeTitle', '#editPayrollSchemeEffectiveFrom', '#editPayrollSchemeEffectiveTo'
    ],
    documents: [
        '#editDocumentType', '#editDocumentTitle', '#editDocumentFile', '#editDocumentNotes'
    ],
    medical: ['#editMedicalIssuedAt', '#editMedicalExpiresAt', '#editMedicalDocumentId', '#editMedicalNotes'],
    resourceIssue: ['#editResourceKind', '#editResourceSourceId', '#editResourceTitle', '#editResourceQuantity', '#editResourceDueReturnAt', '#editResourceReturnOnEmploymentEnd', '#editResourceNotes'],
    offboarding: ['#editOffboardingDate', '#editOffboardingPoolStatus', '#editOffboardingAccountAction', '#editOffboardingReason', '#editOffboardingNotes']
};
let staffProfileLoadedTabs = new Set();
let staffProfileTabLoadPromises = new Map();
let staffProfileTabLoadSeq = new Map();
let staffProfileScopeBaselines = new Map();
let staffProfileContextKey = '';
let parkStaffProfileEditableFields = null;
let staffEditOpenAbortController = null;
let staffProfileRequestTimeoutMs = 15000;
let staffDocumentListView = 'active';
let staffResourceListView = 'active';

function activeEditStaffId() {
    return document.getElementById('editStaffId')?.value;
}

function isActiveStaffEditLoad(staffId) {
    const numericStaffId = Number(staffId);
    return Number.isFinite(numericStaffId)
        && Number(activeEditStaffId()) === numericStaffId
        && staffProfileContextKey === teamAccessContext()
        && document.getElementById('staffEditModal')?.style.display !== 'none';
}

function staffProfileSaveIsCurrent(staffId) {
    const openSeq = staffEditOpenSeq;
    const context = teamAccessContext();
    return () => openSeq === staffEditOpenSeq && context === teamAccessContext() && isActiveStaffEditLoad(staffId);
}

function mergeFreshStaffProfile(staff = {}) {
    const id = Number(staff?.id);
    if (!Number.isFinite(id) || id <= 0) return staff || {};
    const index = teamStaff.findIndex(item => Number(item.id) === id);
    const merged = { ...(index >= 0 ? teamStaff[index] : {}), ...staff, id };
    if (index >= 0) teamStaff[index] = merged;
    else teamStaff.push(merged);
    if (Number(activeEditStaffId()) === id) renderStaffCardHeaderMeta(merged);
    return merged;
}

// ---------------------------------------------------------------------------
// Card header: meta line and «⋯» menu (TEAM-015, TEAM-016, TEAM-017)
// ---------------------------------------------------------------------------

function staffCardStaff() {
    const id = Number(activeEditStaffId());
    return Number.isFinite(id) && id > 0 ? teamStaff.find(item => Number(item.id) === id) || null : null;
}

function staffCardIsActive(staff = staffCardStaff()) {
    return Boolean(staff) && staff.is_active !== false && staffOffboardingCompleted !== true;
}

function staffCardCanMove() {
    return typeof canUseTeamWorkflow === 'function' && canUseTeamWorkflow('move');
}

function staffCardCanOffboard() {
    return staffCardCanMove() && staffCardIsActive();
}

function staffCardCanDelete() {
    return Boolean(canManage) && Boolean(staffCardStaff());
}

function setStaffCardMetaPart(id, text) {
    const node = document.getElementById(id);
    if (!node) return;
    const value = String(text || '').trim();
    node.hidden = !value;
    node.textContent = value;
}

function renderStaffCardHeaderMeta(staff = staffCardStaff()) {
    const state = document.getElementById('editStaffHeaderState');
    if (!staff) {
        setStaffCardMetaPart('editStaffHeaderSection', '');
        setStaffCardMetaPart('editStaffHeaderPhone', '');
        if (state) { state.hidden = true; state.replaceChildren(); }
        syncStaffCardMenu();
        return;
    }
    const active = staffCardIsActive(staff);
    setStaffCardMetaPart('editStaffHeaderSection', active ? (HR_POOL_LABELS[staffPoolStatus(staff)] || HR_POOL_LABELS.core) : 'Архів');
    setStaffCardMetaPart('editStaffHeaderPhone', staff.phone || '');
    if (state) {
        const tone = active ? 'ok' : 'muted';
        const text = active ? 'Працює' : 'Співпрацю завершено';
        state.hidden = false;
        state.innerHTML = window.HrTeamUi ? window.HrTeamUi.status(tone, text) : escapeHtml(text);
    }
    syncStaffCardMenu();
}

function syncStaffCardMenu() {
    const root = document.getElementById('staffCardMenuRoot');
    if (!root) return;
    const loaded = Boolean(staffCardStaff()) && document.getElementById('staffEditModal')?.dataset.cardState === 'ready';
    const move = document.getElementById('staffCardMenuMove');
    const offboarding = document.getElementById('staffCardMenuOffboarding');
    const remove = document.getElementById('staffCardMenuDelete');
    if (move) {
        move.hidden = !loaded || !staffCardCanMove();
        move.textContent = staffCardIsActive() ? 'Перемістити' : 'Повернути в команду';
    }
    if (offboarding) offboarding.hidden = !loaded || !staffCardCanOffboard();
    if (remove) remove.hidden = !loaded || !staffCardCanDelete();
    const danger = document.getElementById('staffDangerZone');
    if (danger) danger.hidden = !loaded || !staffCardCanDelete();
    root.hidden = ![move, offboarding, remove].some(item => item && !item.hidden);
    if (root.hidden) closeStaffCardMenu({ restoreFocus: false });
}

function staffCardMenuItems() {
    return Array.from(document.querySelectorAll('#staffCardMenu [role="menuitem"]')).filter(item => !item.hidden && !item.disabled);
}

function openStaffCardMenu({ focus = 'first' } = {}) {
    const button = document.getElementById('staffCardMenuButton');
    const menu = document.getElementById('staffCardMenu');
    if (!button || !menu) return;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const items = staffCardMenuItems();
    (focus === 'last' ? items[items.length - 1] : items[0])?.focus();
}

function closeStaffCardMenu({ restoreFocus = true } = {}) {
    const button = document.getElementById('staffCardMenuButton');
    const menu = document.getElementById('staffCardMenu');
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    button?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button?.focus();
}

async function runStaffCardMenuAction(action) {
    const staff = staffCardStaff();
    const button = document.getElementById('staffCardMenuButton');
    closeStaffCardMenu({ restoreFocus: action !== 'offboarding' });
    if (!staff) return;
    if (action === 'move') {
        await openStaffMoveMenu(Number(staff.id), button);
        if (isActiveStaffEditLoad(staff.id)) renderStaffCardHeaderMeta();
        return;
    }
    if (action === 'offboarding') {
        await openStaffOffboardingDialog(button);
        return;
    }
    if (action === 'delete') {
        await activateStaffProfileTab('main');
        const zone = document.getElementById('staffDangerZone');
        zone?.scrollIntoView?.({ block: 'center' });
        document.getElementById('staffDeleteDuplicate')?.focus({ preventScroll: true });
    }
}

// Hard delete lives only in the danger zone of «Профіль»; it reuses
// deleteStaffProfile() with its readiness check and «ТАК» confirmation.
async function deleteStaffDuplicateFromCard() {
    const staff = staffCardStaff();
    if (!staff || !staffCardCanDelete()) return;
    const staffId = Number(staff.id);
    await deleteStaffProfile(staffId);
    const stillExists = teamStaff.some(item => Number(item.id) === staffId);
    if (!stillExists && isActiveStaffEditLoad(staffId)) await closeHrEditableModal('staffEditModal', true);
}

function bindStaffCardMenu(modal) {
    const root = modal?.querySelector('#staffCardMenuRoot');
    const button = modal?.querySelector('#staffCardMenuButton');
    const menu = modal?.querySelector('#staffCardMenu');
    if (!root || !button || !menu || root.dataset.bound === 'true') return;
    root.dataset.bound = 'true';
    if (window.HrTeamUi) button.innerHTML = window.HrTeamUi.icon('more');
    button.addEventListener('click', () => {
        if (menu.hidden) openStaffCardMenu();
        else closeStaffCardMenu();
    });
    button.addEventListener('keydown', event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        openStaffCardMenu({ focus: event.key === 'ArrowUp' ? 'last' : 'first' });
    });
    menu.addEventListener('click', event => {
        const item = event.target.closest('[data-staff-card-action]');
        if (item) void runStaffCardMenuAction(item.dataset.staffCardAction);
    });
    menu.addEventListener('keydown', event => {
        const items = staffCardMenuItems();
        const index = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeStaffCardMenu();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
        } else if (event.key === 'Tab') {
            closeStaffCardMenu({ restoreFocus: false });
        }
    });
    document.addEventListener('click', event => {
        if (!menu.hidden && !root.contains(event.target)) closeStaffCardMenu({ restoreFocus: false });
    });
    modal.querySelector('#staffDeleteDuplicate')?.addEventListener('click', () => void deleteStaffDuplicateFromCard());
}

function formatStaffDateValue(value) {
    if (!value) return 'без дати';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
    return date.toLocaleDateString('uk-UA');
}

function formatStaffFileSize(bytes) {
    return formatResumeFileSize(bytes);
}

function staffDateTone(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const days = Math.ceil((date.getTime() - Date.now()) / 86400000);
    if (days < 0) return 'hr-staff-foundation-danger';
    if (days <= 30) return 'hr-staff-foundation-warning';
    return '';
}

function renderStaffFoundationEmpty(text) {
    return `<div class="hr-staff-foundation-empty">${escapeHtml(text)}</div>`;
}

function staffDateInputValue(value) {
    if (!value) return '';
    if (typeof value === 'string') return value.slice(0, 10);
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

const STAFF_WORKSPACE_SECTION_CONFIG = {
    documents: {
        rootId: 'editStaffDocuments',
        feedbackId: 'editStaffDocumentsFeedback',
        loading: 'Завантажуємо документи…',
        empty: 'Документи ще не додані.',
        restricted: 'Документи доступні лише HR і керівникам.',
        error: 'Не вдалося завантажити документи.'
    },
    medical: {
        rootId: 'editMedicalBookList',
        feedbackId: 'editMedicalBookFeedback',
        loading: 'Завантажуємо медкнижку…',
        empty: 'Медкнижка ще не зафіксована.',
        restricted: 'Медкнижка доступна лише HR і керівникам.',
        error: 'Не вдалося завантажити медкнижку.'
    },
    resources: {
        rootId: 'editStaffResources',
        feedbackId: 'editStaffResourcesFeedback',
        loading: 'Завантажуємо видані ресурси…',
        empty: 'Немає активних виданих ресурсів.',
        restricted: 'Видані ресурси доступні лише HR і керівникам.',
        error: 'Не вдалося завантажити ресурси.'
    }
};

function getStaffWorkspaceSectionConfig(section) {
    return STAFF_WORKSPACE_SECTION_CONFIG[section] || null;
}

function getStaffWorkspaceRoot(section) {
    const config = getStaffWorkspaceSectionConfig(section);
    return config ? document.getElementById(config.rootId) : null;
}

function renderStaffWorkspaceState(section, state, message = '') {
    const config = getStaffWorkspaceSectionConfig(section);
    if (!config) return '';
    const fallback = config[state] || config.empty;
    const text = escapeHtml(message || fallback);
    if (state === 'loading') {
        return `<div class="hr-staff-workspace-state" data-state="loading" role="status">
            <span class="hr-staff-workspace-skeleton" aria-hidden="true"><span></span><span></span><span></span></span>
            <span class="hr-staff-workspace-state__message">${text}</span>
        </div>`;
    }
    const retry = state === 'error'
        ? `<button type="button" class="hr-staff-action hr-staff-action--secondary" onclick="retryStaffWorkspaceSection('${section}', this)">Повторити</button>`
        : '';
    return `<div class="hr-staff-workspace-state" data-state="${escapeHtml(state)}" role="${state === 'error' ? 'alert' : 'status'}">
        <span class="hr-staff-workspace-state__message">${text}</span>${retry}
    </div>`;
}

function setStaffWorkspaceState(section, state, message = '') {
    const root = getStaffWorkspaceRoot(section);
    if (!root) return;
    root.dataset.state = state;
    root.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');
    root.innerHTML = renderStaffWorkspaceState(section, state, message);
}

function setStaffWorkspaceContent(section, html) {
    const root = getStaffWorkspaceRoot(section);
    if (!root) return;
    root.dataset.state = 'ready';
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = html;
}

function setStaffWorkspaceFeedback(section, state = '', message = '') {
    const config = getStaffWorkspaceSectionConfig(section);
    const root = config ? document.getElementById(config.feedbackId) : null;
    if (!root) return;
    root.hidden = !state || !message;
    root.dataset.state = state || '';
    root.setAttribute('role', state === 'error' ? 'alert' : 'status');
    root.textContent = message || '';
}

function staffEditRestoreFocusTarget(staffId, fallback = null) {
    const id = Number(staffId);
    const card = Number.isFinite(id)
        ? document.querySelector(`[data-staff-id="${id}"]`)
        : null;
    if (fallback?.isConnected && fallback.matches?.('.hr-team-name-action, .hr-team-overflow-trigger')) return fallback;
    return card?.querySelector?.('.hr-team-open, .hr-team-overflow-trigger')
        || fallback
        || null;
}

function setStaffProfileHydrationState(modal, active) {
    if (!modal) return;
    modal.dataset.staffProfileHydrating = active ? 'true' : 'false';
    if (active) modal.dataset.staffProfileHydrationDirty = 'false';
}

function bindStaffProfileHydrationDirtyTracking(modal) {
    if (!modal || modal._staffProfileHydrationDirtyBound) return;
    modal._staffProfileHydrationDirtyBound = true;
    const markDirty = () => {
        if (modal.dataset.staffProfileHydrating === 'true') {
            modal.dataset.staffProfileHydrationDirty = 'true';
        }
    };
    modal.addEventListener('input', markDirty, true);
    modal.addEventListener('change', markDirty, true);
}

function normalizeStaffProfileTab(tabId) {
    const key = String(tabId || '').trim();
    return STAFF_PROFILE_TAB_IDS.has(key) ? key : STAFF_PROFILE_DEFAULT_TAB;
}

function staffProfileTabForFocusTarget(focusTarget) {
    const target = String(focusTarget || '').trim();
    if (target === 'documents' || target === 'resources') return 'resources';
    if (target === 'payroll') return 'payroll';
    if (target === 'history') return 'history';
    // Training is a block in «Робота»; ending cooperation is a dialog over «Профіль».
    if (target === 'work' || target === 'roles' || target === 'shift-preferences'
        || target === 'training' || target === 'lifecycle') return 'work';
    return STAFF_PROFILE_DEFAULT_TAB;
}

function staffProfileFieldValue(el) {
    if (!el) return '';
    if (el.matches?.('input[type="checkbox"],input[type="radio"]')) return el.checked ? '1' : '0';
    if (el.matches?.('input[type="file"]')) return Array.from(el.files || []).map(file => `${file.name}:${file.size}`).join(',');
    if (el.matches?.('select[multiple]')) {
        return Array.from(el.selectedOptions || []).map(option => option.value).sort().join(',');
    }
    return el.value || '';
}

function staffProfileScopeFieldSnapshot(scope) {
    const selectors = STAFF_PROFILE_SCOPE_SELECTORS[scope] || [];
    if (!selectors.length) return new Map();
    const fields = selectors.flatMap(selector => Array.from(document.querySelectorAll(selector)));
    return new Map(fields
        .filter((el, index) => el && !el.disabled && fields.indexOf(el) === index)
        .map((el, index) => [el.id || el.name || el.dataset.key || `${el.tagName}:${index}`, staffProfileFieldValue(el)]));
}

function staffProfileScopeFieldsChanged(scope, fieldIds = []) {
    const baseline = staffProfileScopeBaselines.get(scope);
    if (!(baseline instanceof Map)) return fieldIds.length > 0;
    const current = staffProfileScopeFieldSnapshot(scope);
    return fieldIds.some(fieldId => current.get(fieldId) !== baseline.get(fieldId));
}

function captureStaffProfileScopeFields(scope, fieldIds = []) {
    const current = staffProfileScopeFieldSnapshot(scope);
    return new Map(fieldIds.filter(fieldId => current.has(fieldId)).map(fieldId => [fieldId, current.get(fieldId)]));
}

function markStaffProfileScopeFieldsClean(scope, submittedFields) {
    if (!(submittedFields instanceof Map)) return;
    const baseline = new Map(staffProfileScopeBaselines.get(scope) || []);
    submittedFields.forEach((value, fieldId) => baseline.set(fieldId, value));
    staffProfileScopeBaselines.set(scope, baseline);
    updateStaffProfileDirtyIndicators();
    const modal = document.getElementById('staffEditModal');
    if (modal && !isStaffProfileDirty() && window.UnsafeDismissGuard) {
        window.UnsafeDismissGuard.markClean(modal);
    }
}

function staffProfileDirtyScopes() {
    return Object.keys(STAFF_PROFILE_SCOPE_LABELS).filter(scope => {
        if (!staffProfileScopeBaselines.has(scope)) return false;
        const baseline = staffProfileScopeBaselines.get(scope);
        const current = staffProfileScopeFieldSnapshot(scope);
        if (!(baseline instanceof Map) || baseline.size !== current.size) return true;
        return Array.from(current).some(([key, value]) => baseline.get(key) !== value);
    });
}

function isStaffProfileDirty() {
    return staffProfileDirtyScopes().length > 0;
}

function staffProfileDirtyMessage(defaultMessage) {
    const labels = staffProfileDirtyScopes().map(scope => STAFF_PROFILE_SCOPE_LABELS[scope] || scope);
    if (!labels.length) return defaultMessage;
    return `Є незбережені зміни у секціях: ${labels.join(', ')}. Закрити без збереження?`;
}

function updateStaffProfileDirtyIndicators() {
    const dirty = new Set(staffProfileDirtyScopes());
    document.querySelectorAll('[data-staff-profile-tab]').forEach(button => {
        const tab = normalizeStaffProfileTab(button.dataset.staffProfileTab);
        const tabDirty = (STAFF_PROFILE_TAB_SCOPES[tab] || []).some(scope => dirty.has(scope));
        button.classList.toggle('is-dirty', tabDirty);
        if (tabDirty) button.setAttribute('data-dirty-label', 'Незбережено');
        else button.removeAttribute('data-dirty-label');
    });
    if (typeof updateStaffProfileSaveBars === 'function') updateStaffProfileSaveBars();
}

function markStaffProfileScopesClean(scopes = Object.keys(STAFF_PROFILE_SCOPE_LABELS)) {
    const list = Array.isArray(scopes) ? scopes : [scopes];
    list.forEach(scope => {
        if (STAFF_PROFILE_SCOPE_LABELS[scope]) {
            staffProfileScopeBaselines.set(scope, staffProfileScopeFieldSnapshot(scope));
        }
    });
    updateStaffProfileDirtyIndicators();
    const modal = document.getElementById('staffEditModal');
    if (modal && !isStaffProfileDirty() && window.UnsafeDismissGuard) {
        window.UnsafeDismissGuard.markClean(modal);
    }
}

function bindStaffProfileScopeDirtyTracking(modal) {
    if (!modal || modal._staffProfileScopeDirtyBound) return;
    modal._staffProfileScopeDirtyBound = true;
    const handler = () => updateStaffProfileDirtyIndicators();
    modal.addEventListener('input', handler, true);
    modal.addEventListener('change', handler, true);
}

function staffProfileActionButton(buttonOrId) {
    if (buttonOrId && typeof buttonOrId === 'object' && buttonOrId.nodeType === 1) return buttonOrId;
    if (typeof buttonOrId === 'string' && buttonOrId) return document.getElementById(buttonOrId);
    return null;
}

function decorateStaffProfileActionButton(button) {
    if (!button) return null;
    button.classList.add('hr-staff-action');
    if (button.classList.contains('btn-primary')) button.classList.add('hr-staff-action--primary');
    else if (button.classList.contains('btn-danger')) button.classList.add('hr-staff-action--danger');
    else button.classList.add('hr-staff-action--secondary');
    if (!button.dataset.staffActionLabel) button.dataset.staffActionLabel = button.textContent.trim();
    return button;
}

function setStaffProfileActionState(button, state, label = '') {
    if (!button) return;
    button.dataset.actionState = state;
    button.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');
    if (label) button.textContent = label;
    if (label) announceStaffProfileStatus(label);
}

function announceStaffProfileStatus(message = '') {
    const status = document.getElementById('staffProfileLiveStatus');
    if (!status) return;
    status.textContent = '';
    window.requestAnimationFrame(() => { status.textContent = String(message || ''); });
}

function resetStaffProfileActionState(button) {
    if (!button) return;
    button.disabled = button.dataset.staffActionWasDisabled === 'true';
    delete button.dataset.staffActionPending;
    delete button.dataset.actionState;
    button.removeAttribute('aria-busy');
    if (button.dataset.staffActionLabel) button.textContent = button.dataset.staffActionLabel;
}

function scheduleStaffProfileActionReset(button, isCurrent) {
    window.setTimeout(() => {
        if (!isCurrent || isCurrent()) resetStaffProfileActionState(button);
    }, 1200);
}

async function runStaffProfileAction(buttonOrId, options, action) {
    const button = decorateStaffProfileActionButton(staffProfileActionButton(buttonOrId));
    if (!button) return action();
    if (button.dataset.staffActionPending === 'true' || button.disabled) {
        return { success: false, ignored: true };
    }
    button.dataset.staffActionPending = 'true';
    button.dataset.staffActionWasDisabled = button.disabled ? 'true' : 'false';
    button.disabled = true;
    setStaffProfileActionState(button, 'loading', options?.loadingLabel || 'Обробка…');
    try {
        const result = await action();
        if (options?.isCurrent && !options.isCurrent()) return result;
        if (result?.cancelled) {
            resetStaffProfileActionState(button);
            return result;
        }
        if (result?.success === false) {
            setStaffProfileActionState(button, 'error', options?.errorLabel || 'Помилка');
            scheduleStaffProfileActionReset(button, options?.isCurrent);
            return result;
        }
        setStaffProfileActionState(button, 'success', options?.successLabel || 'Готово');
        scheduleStaffProfileActionReset(button, options?.isCurrent);
        return result || { success: true };
    } catch (err) {
        if (options?.isCurrent && !options.isCurrent()) return { success: false, stale: true };
        console.error('Staff profile action failed', err);
        if (options?.workspaceSection) {
            setStaffWorkspaceFeedback(options.workspaceSection, 'error', options?.workspaceErrorMessage || 'Не вдалося виконати дію. Спробуйте ще раз.');
        }
        showNotification(options?.errorMessage || 'Не вдалося виконати дію', 'error');
        setStaffProfileActionState(button, 'error', options?.errorLabel || 'Помилка');
        scheduleStaffProfileActionReset(button, options?.isCurrent);
        return { success: false, error: err?.message || 'action_failed' };
    }
}

function bindStaffProfileActionButton(id, handler) {
    const button = decorateStaffProfileActionButton(document.getElementById(id));
    if (!button) return;
    button.onclick = event => {
        event?.preventDefault?.();
        return handler(button);
    };
}

function prepareStaffProfileActionButtons(modal) {
    if (!modal || modal.dataset.staffProfileActionsReady === 'true') return;
    modal.dataset.staffProfileActionsReady = 'true';
    modal.querySelectorAll('.btn-primary, .btn-secondary, .btn-danger').forEach(decorateStaffProfileActionButton);

    // Main, work and fallback-rate edits share one save bar per tab (TEAM-001);
    // the former section save functions are its internal steps.
    bindStaffProfileSaveBars(modal);
    bindStaffProfileActionButton('editDocumentUpload', button => uploadStaffDocument(button));
    bindStaffProfileActionButton('editStaffPhotoUpload', uploadStaffProfilePhoto);
    document.getElementById('editStaffPhotoFile')?.addEventListener('change', syncStaffPhotoFileStatus);
    document.getElementById('editDocumentFile')?.addEventListener('change', syncStaffDocumentFileStatus);
    bindStaffProfileActionButton('editMedicalSave', button => saveStaffMedicalBook(button));
    bindStaffProfileActionButton('editResourceIssue', button => issueStaffResource(button));
    document.getElementById('editResourceReturnOnEmploymentEnd')?.addEventListener('change', syncStaffResourceReturnFields);
    bindStaffProfileActionButton('editOffboardingComplete', button => completeStaffOffboarding(button));
    bindStaffProfileActionButton('editOffboardingReadinessRefresh', button => runStaffProfileAction(button, {
        loadingLabel: 'Оновлення…',
        successLabel: 'Оновлено',
        errorLabel: 'Помилка'
    }, async () => {
        const [result] = await Promise.all([
            loadStaffOffboardingSurface(activeEditStaffId()),
            loadStaffOffboardingSchedulePreview({ force: true })
        ]);
        return result;
    }));
    bindStaffProfileActionButton('editOpenTraining', () => openStaffTrainingReadiness(Number(activeEditStaffId())));
    bindStaffCardMenu(modal);
    bindStaffReadinessStrip(modal);
    bindStaffOffboardingDialog(modal);
    bindStaffProfileActionButton('editShiftPreferencesRefresh', button => runStaffProfileAction(button, {
        loadingLabel: 'Оновлення…',
        successLabel: 'Оновлено',
        errorLabel: 'Помилка'
    }, () => loadStaffShiftPreferences(activeEditStaffId(), { force: true })));
    bindStaffProfileActionButton('editPayrollProfilesRefresh', button => runStaffProfileAction(button, {
        loadingLabel: 'Оновлення…',
        successLabel: 'Оновлено',
        errorLabel: 'Помилка'
    }, () => loadStaffPayrollProfiles(activeEditStaffId(), { force: true })));
    bindStaffProfileActionButton('editPayrollProfilePreviewRefresh', button => runStaffProfileAction(button, {
        loadingLabel: 'Розрахунок…',
        successLabel: 'Пораховано',
        errorLabel: 'Помилка'
    }, () => loadStaffPayrollProfilePreview(activeEditStaffId(), { force: true })));
    bindStaffProfileActionButton('editPayrollProfileSimulator', button => runStaffProfileAction(button, {
        loadingLabel: 'Симуляція…',
        successLabel: 'Пораховано',
        errorLabel: 'Помилка'
    }, () => showStaffPayrollProfileSimulator()));
    bindStaffProfileActionButton('editHistoryRefresh', button => runStaffProfileAction(button, {
        loadingLabel: 'Оновлення…',
        successLabel: 'Оновлено',
        errorLabel: 'Помилка'
    }, () => loadStaffProfileTabData('history', { force: true })));
    const conditionsDate = modal.querySelector('#editPayrollConditionsDate');
    if (conditionsDate && !conditionsDate.dataset.bound) {
        conditionsDate.dataset.bound = 'true';
        conditionsDate.addEventListener('change', () => renderStaffPayrollProfiles());
    }
    const payrollProfilesRoot = modal.querySelector('#editStaffPayrollProfiles');
    if (payrollProfilesRoot && payrollProfilesRoot.dataset.bound !== 'true') {
        payrollProfilesRoot.dataset.bound = 'true';
        payrollProfilesRoot.addEventListener('click', event => {
            const button = event.target.closest('[data-staff-payroll-profile-action]');
            if (!button) return;
            event.preventDefault();
            void handleStaffPayrollProfileAction(button);
        });
    }
}

function bindStaffOffboardingActionState(modal) {
    if (!modal || modal.dataset.staffOffboardingActionStateReady === 'true') return;
    modal.dataset.staffOffboardingActionStateReady = 'true';
    ['editOffboardingDate', 'editOffboardingReason', 'editOffboardingPoolStatus', 'editOffboardingAccountAction']
        .map(id => modal.querySelector(`#${id}`))
        .filter(Boolean)
        .forEach(field => {
            const update = field.id === 'editOffboardingDate'
                ? () => void loadStaffOffboardingSchedulePreview()
                : updateStaffOffboardingActionState;
            field.addEventListener('input', update);
            field.addEventListener('change', update);
        });
    updateStaffOffboardingActionState();
}

function bindStaffProfileFormControls() {
    const shiftPreferencesRoot = document.getElementById('editStaffShiftPreferences');
    const markShiftPreferenceTouched = event => {
        if (!event.target.matches('[data-shift-pref-start], [data-shift-pref-end]')) return;
        const row = event.target.closest('[data-shift-pref-profession][data-shift-pref-day]');
        if (row) row.dataset.shiftPrefTouched = 'true';
    };
    shiftPreferencesRoot?.addEventListener('input', markShiftPreferenceTouched);
    shiftPreferencesRoot?.addEventListener('change', markShiftPreferenceTouched);
    bindSecondaryProfessionPicker();
    document.getElementById('editRoleType')?.addEventListener('change', () => {
        const selected = readStaffSecondaryProfessionSelection();
        populateSecondaryProfessionSelect(selected, document.getElementById('editRoleType')?.value);
        refreshStaffRateEditorFromCurrentForm();
        refreshStaffRoleAssignmentsFromCurrentForm();
        refreshStaffShiftPreferencesFromCurrentForm();
        refreshStaffPayrollProfilesFromCurrentForm();
    });
    document.getElementById('editHourlyRate')?.addEventListener('input', () => {
        refreshStaffRateEditorFromCurrentForm();
        refreshStaffPayrollProfilesFromCurrentForm();
    });
    document.getElementById('editRateUnit')?.addEventListener('change', () => {
        syncStaffRateUnitUi();
        refreshStaffRateEditorFromCurrentForm();
        refreshStaffPayrollProfilesFromCurrentForm();
        const payrollType = document.getElementById('editPayrollSchemeType');
        const unit = currentEditRateUnit();
        if (payrollType && !document.getElementById('editPayrollSchemeTitle')?.value) {
            payrollType.value = unit === 'day' ? 'per_shift' : 'hourly';
            updatePayrollAdvancedVisibility();
        }
    });
    document.getElementById('editProfessionRates')?.addEventListener('input', event => {
        if (event.target?.matches?.('[data-profession-rate]')) refreshStaffPayrollProfilesFromCurrentForm();
    });
    document.getElementById('editStaffName')?.addEventListener('input', event => {
        syncStaffProfileHeaderName(event.target?.value || '');
    });
    for (const id of ['editStaffGivenName', 'editStaffFamilyName']) {
        document.getElementById(id)?.addEventListener('input', () => {
            const name = ['editStaffFamilyName', 'editStaffGivenName']
                .map(fieldId => document.getElementById(fieldId)?.value.trim()).filter(Boolean).join(' ');
            document.getElementById('editStaffName').value = name;
            syncStaffProfileHeaderName(name);
        });
    }
    document.getElementById('editResourceKind')?.addEventListener('change', event => {
        loadStaffResourceOptions(event.target?.value || 'custom');
    });
    document.getElementById('editResourceSourceId')?.addEventListener('change', syncResourceTitleFromOption);
    document.getElementById('editPayrollSchemeType')?.addEventListener('change', updatePayrollAdvancedVisibility);
    document.getElementById('editPayrollBaseKind')?.addEventListener('change', updatePayrollAdvancedVisibility);
}

function prepareStaffProfileDrawerLayout() {
    const modal = document.getElementById('staffEditModal');
    if (!modal || modal.dataset.staffProfileDrawerReady === 'true') return;
    modal.dataset.staffProfileDrawerReady = 'true';
    bindStaffProfileFormControls();
    const closeTop = modal.querySelector('#editCloseTop');
    if (closeTop && window.HrTeamUi) closeTop.innerHTML = window.HrTeamUi.icon('close');
    closeTop?.addEventListener('click', () => closeHrEditableModal('staffEditModal'));
    // Narrow screens switch sections with one select instead of a scrolling tab row (TEAM-035).
    modal.querySelector('#staffProfileTabSelect')?.addEventListener('change', event => {
        void activateStaffProfileTab(event.target.value);
    });
    modal.addEventListener('click', event => {
        if (event.target === modal) closeHrEditableModal('staffEditModal');
    });
    bindStaffProfileScopeDirtyTracking(modal);
    bindStaffProfileUnsavedNavigationGuard(modal);
    prepareStaffProfileActionButtons(modal);
    bindStaffOffboardingActionState(modal);

    STAFF_PROFILE_TABS.forEach(tab => {
        const panelId = `staffProfilePanel${tab.id.charAt(0).toUpperCase()}${tab.id.slice(1)}`;
        const panel = modal.querySelector(`#${panelId}`);
        const button = modal.querySelector(`[data-staff-profile-tab="${tab.id}"]`);
        if (button) button.setAttribute('aria-controls', panel?.id || panelId);
    });

    // TEAM-003: switching tabs never saves and never blocks. Drafts stay in the
    // DOM; a dirty tab keeps its dot until the user saves or cancels it.
    const selectProfileTab = async button => {
        const tab = normalizeStaffProfileTab(button.dataset.staffProfileTab);
        if (tab === normalizeStaffProfileTab(modal.dataset.activeProfileTab)) return;
        await activateStaffProfileTab(tab);
    };
    modal.querySelectorAll('[data-staff-profile-tab]').forEach(button => {
        button.addEventListener('click', () => void selectProfileTab(button));
        button.addEventListener('keydown', event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const tabs = Array.from(modal.querySelectorAll('[data-staff-profile-tab]'));
            const current = tabs.indexOf(button);
            if (current < 0) return;
            event.preventDefault();
            const nextIndex = event.key === 'Home'
                ? 0
                : event.key === 'End'
                    ? tabs.length - 1
                    : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            tabs[nextIndex]?.focus();
            void selectProfileTab(tabs[nextIndex]);
        });
    });
}

function staffProfileLeaveMessage() {
    const labels = staffProfileDirtyScopes().map(scope => STAFF_PROFILE_SCOPE_LABELS[scope] || scope);
    return `Є незбережені зміни у секціях: ${labels.join(', ')}. Перейти без збереження?`;
}

// TEAM-008: protect unsaved card edits from page unload and from links inside
// the card that leave the current view.
function bindStaffProfileUnsavedNavigationGuard(modal) {
    if (!modal || modal.dataset.staffProfileNavigationGuard === 'true') return;
    modal.dataset.staffProfileNavigationGuard = 'true';
    const cardHasUnsavedChanges = () => modal.style.display !== 'none' && isStaffProfileDirty();
    window.addEventListener('beforeunload', event => {
        if (!cardHasUnsavedChanges()) return;
        event.preventDefault();
        event.returnValue = '';
    });
    modal.addEventListener('click', event => {
        const link = event.target?.closest?.('a[href]');
        if (!link || event.defaultPrevented || event.button !== 0
            || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return;
        if (!cardHasUnsavedChanges()) return;
        const url = new URL(link.getAttribute('href'), window.location.href);
        if (url.origin === window.location.origin && url.pathname === window.location.pathname
            && url.search === window.location.search && url.hash === window.location.hash) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void (async () => {
            const leave = typeof confirmModal === 'function'
                ? await confirmModal(staffProfileLeaveMessage(), {
                    type: 'warning', okText: 'Перейти без збереження', cancelText: 'Повернутись'
                })
                : true;
            if (!leave) return;
            markStaffProfileScopesClean(Object.keys(STAFF_PROFILE_SCOPE_LABELS));
            if (url.origin === window.location.origin && url.pathname === window.location.pathname) {
                await closeHrEditableModal('staffEditModal', true);
            }
            window.location.assign(url.href);
        })();
    }, true);
}

function resetStaffProfileLazyState(staffId) {
    const feedback = document.getElementById('staffCreationResult');
    if (feedback) {
        feedback.hidden = true;
        feedback.textContent = '';
    }
    resetStaffAccountAccess();
    resetStaffReadinessStrip();
    closeStaffCardMenu({ restoreFocus: false });
    void closeStaffOffboardingDialog({ force: true });
    const offboardingHistory = document.getElementById('staffOffboardingHistory');
    if (offboardingHistory) offboardingHistory.hidden = true;
    const conditionsDate = document.getElementById('editPayrollConditionsDate');
    if (conditionsDate) conditionsDate.value = hrTodayKyivDate();
    staffProfileLoadedTabs = new Set();
    staffProfileTabLoadPromises = new Map();
    staffProfileTabLoadSeq = new Map();
    staffProfileScopeBaselines = new Map();
    staffWorkspaceSectionLoadSeq = new Map();
    closeStaffDocumentPreview({ restoreFocus: false });
    closeStaffResourceDetails({ restoreFocus: false });
    staffDocumentMetaById = new Map();
    staffResourceById = new Map();
    staffMedicalBookById = new Map();
    staffMedicalBookRows = [];
    setStaffMedicalBookEditMode();
    const modal = document.getElementById('staffEditModal');
    if (modal) {
        modal.dataset.staffProfileStaffId = String(staffId || '');
        modal.dataset.activeProfileTab = STAFF_PROFILE_DEFAULT_TAB;
    }
    restoreStaffWorkspaceViews();
    if (typeof resetStaffProfileSaveBars === 'function') resetStaffProfileSaveBars();
    updateStaffProfileDirtyIndicators();
}

function setStaffProfileTabLoading(tabId, loading) {
    const tab = normalizeStaffProfileTab(tabId);
    const button = document.querySelector(`[data-staff-profile-tab="${tab}"]`);
    const panel = document.querySelector(`[data-staff-profile-panel="${tab}"]`);
    const label = STAFF_PROFILE_TABS.find(item => item.id === tab)?.label || tab;
    if (button) {
        button.classList.toggle('is-loading', Boolean(loading));
        button.setAttribute('aria-busy', loading ? 'true' : 'false');
    }
    if (panel) panel.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (loading) announceStaffProfileStatus(`Завантажуємо: ${label}`);
}

function setStaffProfileTabResult(tabId, state, message = '') {
    const tab = normalizeStaffProfileTab(tabId);
    const panel = document.querySelector(`[data-staff-profile-panel="${tab}"]`);
    if (!panel) return;
    let status = panel.querySelector(':scope > .hr-staff-profile-section-state');
    if (!status) {
        status = document.createElement('div');
        status.className = 'hr-staff-profile-section-state';
        panel.prepend(status);
    }
    panel.dataset.loadState = state;
    status.hidden = state === 'ready';
    if (status.hidden) {
        status.replaceChildren();
        announceStaffProfileStatus(`Розділ готовий: ${STAFF_PROFILE_TABS.find(item => item.id === tab)?.label || tab}`);
        return;
    }
    status.setAttribute('role', state === 'error' || state === 'partial' ? 'alert' : 'status');
    const labels = {
        loading: `Завантажуємо: ${STAFF_PROFILE_TABS.find(item => item.id === tab)?.label || tab}`,
        restricted: 'Цей розділ недоступний для поточного доступу.',
        partial: 'Частину даних не вдалося завантажити.',
        error: 'Не вдалося завантажити розділ.'
    };
    const description = document.createElement('span');
    description.textContent = message || labels[state] || labels.error;
    status.replaceChildren(description);
    if (state === 'error' || state === 'partial') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn-secondary';
        retry.textContent = 'Повторити';
        retry.addEventListener('click', async () => {
            const restoreFocus = document.activeElement === retry;
            await activateStaffProfileTab(tab, { force: true });
            if (restoreFocus && panel.isConnected) {
                (panel.querySelector(':scope > .hr-staff-profile-section-state button')
                    || document.querySelector(`[data-staff-profile-tab="${tab}"]`))?.focus({ preventScroll: true });
            }
        });
        status.appendChild(retry);
    }
    announceStaffProfileStatus(description.textContent);
}

function staffProfileLoadOutcome(results) {
    const responses = results.flatMap(result => {
        if (result?.status === 'rejected') return [{ success: false, error: result.reason?.message }];
        const value = result?.status === 'fulfilled' ? result.value : result;
        if (value?.stale) return [{ success: false, stale: true }];
        if (value?.docs || value?.medical || value?.resources) {
            return [value.docs, value.medical, value.resources].filter(Boolean);
        }
        if (value?.offboarding || value?.readiness || value?.lifecycle) {
            return [value.offboarding, value.readiness, value.lifecycle].filter(Boolean);
        }
        return [value || { success: false, error: 'empty_response' }];
    });
    if (responses.some(item => item?.stale)) return { success: false, stale: true };
    const failed = responses.filter(item => !item?.success);
    if (!failed.length) return { success: true, state: 'ready' };
    const restricted = failed.every(item => item?.status === 403 || item?.error === 'restricted' || item?.error === 'forbidden');
    const successful = responses.some(item => item?.success);
    return {
        success: false,
        state: restricted && !successful ? 'restricted' : successful ? 'partial' : 'error',
        error: failed[0]?.error || ''
    };
}

async function loadStaffDocumentsAndResources(staffId, options = {}) {
    const availableSections = ['documents', 'medical', 'resources'].filter(section => getStaffWorkspaceRoot(section));
    const requested = Array.isArray(options.sections)
        ? availableSections.filter(section => options.sections.includes(section))
        : availableSections;
    if (!requested.length) return null;

    const id = Number(staffId);
    syncStaffDocumentPermissionState(canManage);
    syncStaffMedicalBookPermissionState(canManage);
    if (!canManage) {
        requested.forEach(section => {
            setStaffWorkspaceState(section, 'restricted');
            setStaffWorkspaceFeedback(section);
        });
        return { success: false, error: 'restricted' };
    }

    const openSeq = staffEditOpenSeq;
    const requestTokens = new Map();
    requested.forEach(section => {
        const token = Number(staffWorkspaceSectionLoadSeq.get(section) || 0) + 1;
        staffWorkspaceSectionLoadSeq.set(section, token);
        requestTokens.set(section, token);
        setStaffWorkspaceFeedback(section);
        setStaffWorkspaceState(section, 'loading');
    });

    const requestBySection = {
        documents: () => hrFetch(`/staff/${id}/documents${currentStaffWorkspaceView('documents') === 'archive' ? '?include_archived=true' : ''}`).catch(error => ({ success: false, error: error?.message })),
        medical: () => hrFetch(`/staff/${id}/medical-book`).catch(error => ({ success: false, error: error?.message })),
        resources: () => hrFetch(`/staff/${id}/resources?view=${currentStaffWorkspaceView('resources')}`).catch(error => ({ success: false, error: error?.message }))
    };
    const responses = await Promise.all(requested.map(async section => [section, await requestBySection[section]()]));
    if (openSeq !== staffEditOpenSeq || !isActiveStaffEditLoad(id)) return { success: false, stale: true };

    const result = Object.fromEntries(responses);
    requested.forEach(section => {
        if (staffWorkspaceSectionLoadSeq.get(section) !== requestTokens.get(section)) return;
        const data = result[section];
        if (!data?.success) {
            setStaffWorkspaceState(section, 'error', data?.error || getStaffWorkspaceSectionConfig(section)?.error);
            return;
        }
        const rows = data.data || [];
        const renderer = section === 'documents'
            ? renderStaffDocuments
            : section === 'medical'
                ? renderStaffMedicalBook
                : renderStaffResources;
        setStaffWorkspaceContent(section, renderer(rows));
    });

    return {
        success: requested.some(section => result[section]?.success),
        docs: result.documents,
        medical: result.medical,
        resources: result.resources
    };
}

async function retryStaffWorkspaceSection(section, button = null) {
    const staffId = activeEditStaffId();
    if (!getStaffWorkspaceSectionConfig(section) || !staffId) return { success: false, error: 'missing_workspace_context' };
    return runStaffProfileAction(button, {
        loadingLabel: 'Оновлення…',
        successLabel: 'Оновлено',
        errorLabel: 'Помилка'
    }, async () => {
        const result = await loadStaffDocumentsAndResources(staffId, { sections: [section], force: true });
        const response = section === 'documents' ? result?.docs : result?.[section];
        return response?.success ? response : { success: false, error: response?.error || result?.error || 'workspace_retry_failed' };
    });
}

async function loadStaffOffboardingSurface(staffId) {
    const offboardingRoot = document.getElementById('editStaffOffboarding');
    const readinessRoot = document.getElementById('editOffboardingReadiness');
    if (!offboardingRoot && !readinessRoot) return null;
    const id = Number(staffId);
    const seq = ++staffOffboardingLoadSeq;
    if (!canManage) {
        staffOffboardingReadiness = null;
        staffOffboardingLifecycle = null;
        if (readinessRoot) readinessRoot.innerHTML = renderStaffFoundationEmpty('Завершення співпраці доступне лише HR і керівнику.');
        updateStaffOffboardingActionState();
        return { success: false, error: 'restricted' };
    }
    staffOffboardingReadiness = null;
    staffOffboardingLifecycle = null;
    if (readinessRoot) {
        readinessRoot.setAttribute('aria-busy', 'true');
        readinessRoot.textContent = 'Перевірка завантажується…';
    }
    updateStaffOffboardingActionState();
    const offboarding = await hrFetch(`/staff/${id}/offboarding`).catch(error => ({ success: false, error: error?.message }));
    if (seq !== staffOffboardingLoadSeq || !isActiveStaffEditLoad(id)) return { success: false, stale: true };
    staffOffboardingCompleted = offboarding?.success && typeof offboarding.completed === 'boolean' ? offboarding.completed : null;
    const completed = staffOffboardingIsCompleted();
    const [readiness, lifecycle] = await Promise.all([
        completed ? null : hrFetch(`/staff/${id}/offboarding-readiness`).catch(error => ({ success: false, error: error?.message })),
        completed ? null : hrFetch(`/staff/${id}/lifecycle-checklist`).catch(error => ({ success: false, error: error?.message }))
    ]);
    if (seq !== staffOffboardingLoadSeq || !isActiveStaffEditLoad(id)) return { success: false, stale: true };
    staffOffboardingReadiness = readiness?.success ? (readiness.data || null) : null;
    staffOffboardingLifecycle = lifecycle?.success ? (lifecycle.data || null) : null;
    if (offboardingRoot && offboarding?.success) renderStaffOffboardingHistory(offboarding);
    if (readinessRoot) {
        readinessRoot.setAttribute('aria-busy', 'false');
        readinessRoot.innerHTML = completed
            ? renderStaffFoundationEmpty('Співпрацю вже завершено.')
            : readiness?.success
                ? renderStaffOffboardingReadiness(readiness.data || {}, staffOffboardingLifecycle)
                : renderStaffFoundationEmpty(readiness?.error || 'Не вдалося завантажити перевірку.');
    }
    updateStaffOffboardingActionState();
    return { success: Boolean(offboarding?.success || readiness?.success), offboarding, readiness, lifecycle };
}

async function loadStaffProfileTabData(tabId, options = {}) {
    const tab = normalizeStaffProfileTab(tabId);
    const staffId = Number(activeEditStaffId());
    if (!Number.isFinite(staffId) || staffId <= 0) return null;
    const openSeq = staffEditOpenSeq;
    const context = staffProfileContextKey;
    const key = `${staffId}:${tab}`;
    if (!options.force && staffProfileLoadedTabs.has(key)) return { success: true, cached: true };
    if (!options.force && staffProfileTabLoadPromises.has(key)) return staffProfileTabLoadPromises.get(key);
    const requestSeq = Number(staffProfileTabLoadSeq.get(key) || 0) + 1;
    staffProfileTabLoadSeq.set(key, requestSeq);
    const promise = (async () => {
        setStaffProfileTabLoading(tab, true);
        setStaffProfileTabResult(tab, 'loading');
        let timeoutId;
        try {
            let requests = [];
            if (tab === 'main') {
                requests = [loadStaffAccountAccess(staffId)];
                if (options.force) {
                    void loadStaffOffboardingHistory(staffId);
                    void loadStaffLifecycleChecklist(staffId, { force: true });
                }
            } else if (tab === 'work') {
                renderStaffTrainingSummary(staffId);
                requests = [
                    loadStaffRoleAssignments(staffId),
                    loadStaffShiftPreferences(staffId, { force: Boolean(options.force) })
                ];
            } else if (tab === 'payroll') {
                requests = [
                    loadStaffPayrollScheme(staffId),
                    loadStaffPayrollProfiles(staffId, { force: Boolean(options.force) }),
                    loadStaffPayrollProfilePreview(staffId, { force: Boolean(options.force) })
                ];
            } else if (tab === 'resources') {
                requests = [
                    loadStaffDocumentsAndResources(staffId),
                    loadStaffResourceOptions(document.getElementById('editResourceKind')?.value || 'custom')
                ];
            } else if (tab === 'history') {
                requests = [loadStaffProfileHistory(staffId)];
            }
            const settled = await Promise.race([
                Promise.allSettled(requests),
                new Promise(resolve => { timeoutId = setTimeout(() => resolve(null), staffProfileRequestTimeoutMs); })
            ]);
            if (openSeq !== staffEditOpenSeq || context !== teamAccessContext() || requestSeq !== staffProfileTabLoadSeq.get(key) || !isActiveStaffEditLoad(staffId)) {
                return { success: false, stale: true };
            }
            const outcome = settled === null
                ? { success: false, state: 'error', error: 'Час очікування вичерпано. Повторіть запит.' }
                : staffProfileLoadOutcome(settled);
            if (!outcome.stale) {
                if (outcome.success) staffProfileLoadedTabs.add(key);
                else staffProfileLoadedTabs.delete(key);
                setStaffProfileTabResult(tab, outcome.state, outcome.state === 'restricted' ? '' : outcome.error);
            }
            return outcome;
        } finally {
            clearTimeout(timeoutId);
            if (openSeq === staffEditOpenSeq && context === teamAccessContext() && requestSeq === staffProfileTabLoadSeq.get(key)) setStaffProfileTabLoading(tab, false);
            if (staffProfileTabLoadPromises.get(key) === promise) staffProfileTabLoadPromises.delete(key);
        }
    })();
    staffProfileTabLoadPromises.set(key, promise);
    return promise;
}

async function activateStaffProfileTab(tabId, options = {}) {
    const tab = normalizeStaffProfileTab(tabId);
    prepareStaffProfileDrawerLayout();
    const modal = document.getElementById('staffEditModal');
    const body = modal?.querySelector('.hr-staff-profile-body');
    const previousTab = normalizeStaffProfileTab(modal?.dataset.activeProfileTab || body?.dataset.activeProfileTab);
    const tabChanged = previousTab !== tab;
    if (modal) modal.dataset.activeProfileTab = tab;
    if (body) body.dataset.activeProfileTab = tab;
    modal?.querySelectorAll('[data-staff-profile-tab]').forEach(button => {
        const active = normalizeStaffProfileTab(button.dataset.staffProfileTab) === tab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = active ? 0 : -1;
    });
    const tabSelect = modal?.querySelector('#staffProfileTabSelect');
    if (tabSelect && tabSelect.value !== tab) tabSelect.value = tab;
    body?.querySelectorAll(':scope > [data-staff-profile-panel]').forEach(panel => {
        const active = normalizeStaffProfileTab(panel.dataset.staffProfilePanel) === tab;
        panel.hidden = !active;
    });
    if (body && tabChanged) body.scrollTop = 0;
    const result = await loadStaffProfileTabData(tab, options);
    updateStaffProfileDirtyIndicators();
    return result;
}

async function hydrateStaffEditProfile(staffId, openSeq, initialTab = STAFF_PROFILE_DEFAULT_TAB) {
    const numericStaffId = Number(staffId);
    const modal = document.getElementById('staffEditModal');
    if (!Number.isFinite(numericStaffId) || numericStaffId <= 0 || !modal) return;
    await activateStaffProfileTab(initialTab).catch(() => ({ success: false }));
    if (openSeq !== staffEditOpenSeq || !isActiveStaffEditLoad(numericStaffId) || modal.style.display === 'none') return;
    setStaffProfileHydrationState(modal, false);
    updateStaffProfileDirtyIndicators();
}

function setStaffProfileCardState(modal, state, message = '', retryStaffId = null) {
    if (!modal) return;
    modal.dataset.cardState = state;
    const root = modal.querySelector('#staffProfileCardState');
    if (!root) return;
    root.hidden = state === 'ready';
    root.setAttribute('role', state === 'error' ? 'alert' : 'status');
    root.replaceChildren();
    if (root.hidden) return;
    const description = document.createElement('span');
    description.textContent = message || (state === 'loading' ? 'Завантажуємо картку працівника…' : 'Не вдалося завантажити картку працівника.');
    root.appendChild(description);
    if (state === 'error' && retryStaffId) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn-secondary';
        retry.textContent = 'Повторити';
        retry.addEventListener('click', () => { void openStaffEdit(retryStaffId, { trigger: retry }); });
        root.appendChild(retry);
    }
}

function setStaffProfileCatalogState(modal, state, message = '') {
    if (!modal) return;
    modal.dataset.catalogState = state;
    const blocked = state !== 'ready';
    const scoped = modal.dataset.parkProfileEditMode === 'true';
    const professionPicker = modal.querySelector('#editSecondaryProfessionPicker');
    if (professionPicker) professionPicker.inert = blocked || scoped;
    ['editRoleType', 'editSecondaryProfessions', 'editSecondaryProfessionSearch', 'editCompanyStructureNode']
        .forEach(id => {
            const field = modal.querySelector(`#${id}`);
            if (field) field.disabled = blocked || scoped;
        });
    if (typeof updateStaffProfileSaveBars === 'function') updateStaffProfileSaveBars();
    let status = modal.querySelector('#staffProfileCatalogState');
    if (!status) {
        status = document.createElement('div');
        status.id = 'staffProfileCatalogState';
        status.className = 'hr-staff-profile-section-state';
        modal.querySelector('[data-staff-profile-panel="work"]')?.prepend(status);
    }
    status.hidden = !blocked;
    if (status.hidden) { status.replaceChildren(); return; }
    status.setAttribute('role', state === 'error' ? 'alert' : 'status');
    status.replaceChildren();
    const description = document.createElement('span');
    description.textContent = message || 'Завантажуємо довідники для редагування робочих даних…';
    status.appendChild(description);
    if (state === 'error') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn-secondary';
        retry.textContent = 'Повторити';
        retry.addEventListener('click', () => { void loadStaffProfileCatalogs(Number(activeEditStaffId()), staffEditOpenSeq); });
        status.appendChild(retry);
    }
}

async function loadStaffProfileCatalogs(staffId, openSeq) {
    const modal = document.getElementById('staffEditModal');
    setStaffProfileCatalogState(modal, 'loading');
    let timeoutId;
    const settled = await Promise.race([
        Promise.allSettled([
            ensureProfessionsLoaded({ silent: true, force: true }),
            ensureCompanyStructureNodesLoaded({ silent: true, force: true, hydrateFields: false })
        ]),
        new Promise(resolve => { timeoutId = setTimeout(() => resolve(null), staffProfileRequestTimeoutMs); })
    ]);
    clearTimeout(timeoutId);
    if (openSeq !== staffEditOpenSeq || !isActiveStaffEditLoad(staffId)) return;
    if (!settled || professionCatalogLoadState !== 'ready' || !['ready', 'empty'].includes(companyStructureLoadState)) {
        const message = modal?.dataset?.parkProfileEditMode !== 'true'
            ? 'Довідники професій або структури недоступні. Редагування робочих даних призупинено.'
            : 'Довідники професій або структури недоступні.';
        setStaffProfileCatalogState(modal, 'error', message);
        return;
    }
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (staff && !staffProfileDirtyScopes().some(scope => scope === 'work' || scope === 'rates')) {
        setStaffProfileCatalogState(modal, 'ready');
        populateStaffProfessionControls(staff);
        markStaffProfileScopesClean(['work', 'rates']);
        return;
    }
    setStaffProfileCatalogState(modal, 'deferred', 'Довідники завантажено. Збережіть незбережені правки й відкрийте картку знову, щоб оновити вибір професій та структури.');
}


function hrScheduleDraftContext() {
    const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    if (!user?.id) return '';
    const scope = window.CrmBusinessContext?.scope?.() || {};
    return JSON.stringify([String(user.id), String(user.role || ''), scope.mode || 'single',
        scope.activeContext || window.CrmBusinessContext?.current?.() || '',
        scope.activeBusinessId || '', [...(scope.selectedBusinessIds || scope.selectedContexts || [])].sort()]);
}

function renderStaffScheduleReturnLink(options = {}, staffId = activeEditStaffId()) {
    document.getElementById('staffScheduleReturnLink')?.remove();
    try {
        const params = new URLSearchParams(window.location.search);
        const token = options.scheduleDraft || (Number(params.get('employee')) === Number(staffId) ? params.get('scheduleDraft') : '');
        if (!token) return;
        const draft = JSON.parse(sessionStorage.getItem('pzp_schedule_hr_draft_v1') || 'null');
        if (!draft || draft.token !== token || !hrScheduleDraftContext()
            || !Number.isFinite(draft.createdAt) || draft.owner !== hrScheduleDraftContext() || Date.now() - draft.createdAt > 2 * 60 * 60 * 1000
            || draft.createdAt > Date.now() || draft.staffId !== Number(staffId)) return;
        const url = new URL(draft.returnUrl, window.location.origin);
        if (url.origin !== window.location.origin || !['/staff', '/hr'].includes(url.pathname)
            || (url.pathname === '/hr' && url.hash !== '#schedule')) return;
        const link = document.createElement('a');
        link.id = 'staffScheduleReturnLink';
        link.className = 'hr-account-link';
        link.href = url.pathname + url.search + url.hash;
        link.textContent = 'Повернутися до чернетки зміни';
        const close = document.getElementById('editCloseTop');
        const heading = close?.parentElement?.querySelector('.hr-staff-profile-heading');
        if (heading) heading.append(link);
        else close?.parentElement?.insertBefore(link, close);
    } catch {}
}

async function openStaffEditFromLocation() {
    const params = new URLSearchParams(window.location.search);
    const employee = params.get('employee');
    if (!employee || !/^\d+$/.test(employee)) return;
    await activateHrTab('team', { updateHash: false });
    return openStaffEdit(Number(employee), {
        focus: params.get('profileTab') === 'payroll' && canViewPayrollWorkspace() ? 'payroll'
            : params.get('profileTab') === 'work' || params.get('profileTab') === 'payroll' ? 'work' : undefined,
        professionKey: normalizeProfessionKey(params.get('profession')),
        payDate: params.get('payDate'), scheduleDraft: params.get('scheduleDraft'), payReview: params.get('payReview')
    });
}

function focusStaffPayConditions(professionKey) {
    const key = normalizeProfessionKey(professionKey);
    const root = document.getElementById('editStaffPayrollProfiles');
    const card = Array.from(root?.querySelectorAll('[data-staff-payroll-profession]') || [])
        .find(item => item.dataset.staffPayrollProfession === key);
    if (!card) return;
    card.tabIndex = -1;
    card.scrollIntoView({ block: 'nearest' });
    card.focus({ preventScroll: true });
}

async function openStaffEdit(staffId, options = {}) {
    const numericStaffId = Number(staffId);
    if (!Number.isFinite(numericStaffId) || numericStaffId <= 0) return;
    const modal = document.getElementById('staffEditModal');
    if (!modal) return;
    if (modal.style.display !== 'none' && !(await closeHrEditableModal('staffEditModal'))) return;
    const openSeq = ++staffEditOpenSeq;
    const triggerEl = options?.trigger || document.activeElement || null;
    const focusTarget = typeof options === 'string' ? options : options?.focus;
    const initialTab = staffProfileTabForFocusTarget(focusTarget);
    const context = teamAccessContext();
    staffProfileContextKey = context;
    staffProfileRevision = null;
    staffEditOpenAbortController?.abort();
    const controller = new AbortController();
    staffEditOpenAbortController = controller;
    prepareStaffProfileDrawerLayout();
    resetStaffProfileLazyState(null);
    setParkStaffProfileEditFields(modal, null);
    document.getElementById('editStaffId').value = '';
    syncStaffProfileHeaderName('Завантаження…', {});
    setStaffProfileCardState(modal, 'loading');
    renderStaffCardHeaderMeta(null);
    setStaffProfileHydrationState(modal, true);
    showHrEditableModal('staffEditModal', {
        trigger: triggerEl,
        initialFocus: '#editCloseTop',
        restoreFocus: () => staffEditRestoreFocusTarget(numericStaffId, triggerEl)
    });
    const timeout = setTimeout(() => controller.abort(), staffProfileRequestTimeoutMs);
    const profileData = await hrFetch(`/staff/${numericStaffId}`, { signal: controller.signal })
        .catch(error => ({ success: false, error: error?.name === 'AbortError' ? 'Час очікування вичерпано.' : error?.message }));
    clearTimeout(timeout);
    if (openSeq !== staffEditOpenSeq || context !== teamAccessContext() || modal.style.display === 'none') return;
    if (!profileData?.success) {
        setStaffProfileHydrationState(modal, false);
        setStaffProfileCardState(modal, 'error', profileData?.error || 'Не вдалося завантажити профіль працівника.', numericStaffId);
        syncStaffProfileHeaderName('Картка недоступна', {});
        renderStaffCardHeaderMeta(null);
        renderStaffScheduleReturnLink(options,numericStaffId);
        return profileData || { success: false };
    }
    const s = mergeFreshStaffProfile(profileData.data || { id: numericStaffId });
    staffProfileRevision = s.profile_revision ?? null;

    resetStaffProfileLazyState(numericStaffId);
    document.getElementById('editStaffId').value = numericStaffId;
    const editStaffName = document.getElementById('editStaffName');
    if (editStaffName) editStaffName.value = s.name || '';
    const splitName = Boolean(s.family_name && s.given_name && s.name === `${s.family_name} ${s.given_name}`);
    const legacyNameLabel = document.getElementById('editStaffLegacyNameField');
    if (legacyNameLabel) legacyNameLabel.hidden = splitName;
    for (const [id, value] of [['editStaffFamilyName', s.family_name], ['editStaffGivenName', s.given_name]]) {
        const field = document.getElementById(id);
        if (!field) continue;
        const part = field.closest('[data-edit-staff-name-part]') || field.closest('label');
        if (part) part.hidden = !splitName;
        field.value = splitName ? value : '';
    }
    const editStaffPosition = document.getElementById('editStaffPosition');
    populateStaffDirectorySelect(editStaffPosition, [...teamStaff.map(row => row.position), ...hrProfessions.map(row => row.title)], s.position || '');
    syncStaffProfileHeaderName(s.name || '', s);
    populateStaffProfessionControlsPending(s);
    document.getElementById('editPhone').value = s.phone || '';
    const editPhotoUrl = document.getElementById('editPhotoUrl');
    if (editPhotoUrl) editPhotoUrl.value = s.photo_url || '';
    const editStaffPhotoFile = document.getElementById('editStaffPhotoFile');
    if (editStaffPhotoFile) editStaffPhotoFile.value = '';
    syncStaffPhotoFileStatus();
    updateStaffPhotoPreview(s.photo_url || '');
    document.getElementById('editBirthDate').value = s.birth_date ? s.birth_date.substring(0, 10) : '';
    document.getElementById('editAddress').value = s.address || '';
    document.getElementById('editEmergencyContact').value = s.emergency_contact || '';
    document.getElementById('editEmergencyPhone').value = s.emergency_phone || '';
    document.getElementById('editHourlyRate').value = s.hourly_rate ?? 0;
    const rateUnitSelect = document.getElementById('editRateUnit');
    if (rateUnitSelect) rateUnitSelect.value = staffRateUnit(s);
    syncStaffRateUnitUi(s);
    document.getElementById('editTelegramId').value = s.telegram_id || '';
    document.getElementById('editTelegramUsername').value = s.telegram_username || '';
    document.getElementById('editContractType').value = s.contract_type || 'parttime';
    const editHireDate = document.getElementById('editHireDate');
    if (editHireDate) {
        const hireDate = s.hire_date ? String(s.hire_date).substring(0, 10) : '';
        editHireDate.value = hireDate && window.HrTeamUi?.formatDate ? window.HrTeamUi.formatDate(hireDate) : (hireDate || '—');
    }
    document.getElementById('editSkills').value = (s.skills || []).join(', ');
    document.getElementById('editNotes').value = s.notes || '';
    ['editDocumentTitle', 'editDocumentNotes',
     'editMedicalIssuedAt', 'editMedicalExpiresAt', 'editMedicalNotes',
     'editResourceTitle', 'editResourceDueReturnAt', 'editResourceNotes',
     'editOffboardingReason', 'editOffboardingNotes'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const documentFile = document.getElementById('editDocumentFile');
    if (documentFile) documentFile.value = '';
    syncStaffDocumentFileStatus();
    resetStaffResourceReturnMode();
    const documentType = document.getElementById('editDocumentType');
    if (documentType) documentType.value = 'other';
    setStaffMedicalBookEditMode();
    syncStaffMedicalBookPermissionState(canManage);
    const resourceKind = document.getElementById('editResourceKind');
    if (resourceKind) resourceKind.value = 'custom';
    const resourceSource = document.getElementById('editResourceSourceId');
    if (resourceSource) resourceSource.innerHTML = '<option value="">Ручний запис</option>';
    updateResourcePickerVisibility();
    const payrollType = document.getElementById('editPayrollSchemeType');
    if (payrollType) {
        const unit = staffRateUnit(s);
        payrollType.value = unit === 'month' ? 'monthly_fixed' : unit === 'day' ? 'per_shift' : 'hourly';
    }
    updatePayrollAdvancedVisibility();
    const payrollAmount = document.getElementById('editPayrollSchemeAmount');
    if (payrollAmount) payrollAmount.value = String(s.hourly_rate || 0);
    setPayrollHybridForm({}, s.hourly_rate || 0);
    setPayrollMonthlyNormForm({}, payrollType?.value || 'hourly');
    const payrollTitle = document.getElementById('editPayrollSchemeTitle');
    if (payrollTitle) payrollTitle.value = '';
    ['editPayrollSchemeEffectiveFrom', 'editPayrollSchemeEffectiveTo'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const resourceQuantity = document.getElementById('editResourceQuantity');
    if (resourceQuantity) resourceQuantity.value = '1';
    const offboardingDate = document.getElementById('editOffboardingDate');
    if (offboardingDate) offboardingDate.value = '';
    staffOffboardingSchedulePreview = null;
    staffOffboardingCompleted = null;
    const offboardingPool = document.getElementById('editOffboardingPoolStatus');
    if (offboardingPool) offboardingPool.value = staffPoolStatus(s) === 'blacklisted' ? 'blacklisted' : 'reserve';
    const offboardingAccount = document.getElementById('editOffboardingAccountAction');
    if (offboardingAccount) offboardingAccount.value = 'disable';
    staffOffboardingReadiness = null;
    staffOffboardingLifecycle = null;
    updateStaffOffboardingActionState();

    const editableFields = profileData.staffCardAccess?.editableFields;
    if (Array.isArray(editableFields)) {
        setParkStaffProfileEditFields(modal, canUseHrCapability('hr.staff.profile.edit') ? editableFields : []);
    }
    setStaffProfileCatalogState(modal, 'loading');
    markStaffProfileScopesClean(Object.keys(STAFF_PROFILE_SCOPE_LABELS));
    setStaffProfileCardState(modal, 'ready');
    renderStaffCardHeaderMeta(s);
    renderStaffTrainingSummary(numericStaffId);
    // Header strip «Готовність» and «Історія завершення» load with the card, whatever tab opens first.
    void loadStaffOffboardingHistory(numericStaffId);
    void loadStaffLifecycleChecklist(numericStaffId);
    void loadStaffProfileCatalogs(numericStaffId, openSeq);
    const payDate = document.getElementById('editPayrollConditionsDate');
    if (payDate && /^\d{4}-\d{2}-\d{2}$/.test(options?.payDate || '')
        && !Number.isNaN(Date.parse(options.payDate + 'T12:00:00Z'))) payDate.value = options.payDate;
    renderStaffScheduleReturnLink(options);
    hydrateStaffEditProfile(numericStaffId, openSeq, initialTab).then(() => {
        if (focusTarget === 'payroll' && openSeq === staffEditOpenSeq && isActiveStaffEditLoad(numericStaffId)) {
            focusStaffPayConditions(options?.professionKey);
            if (options?.professionKey && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(options.payReview || '')) {
                const url = new URL(window.location.href);
                url.searchParams.delete('payReview');
                history.replaceState(history.state, '', url);
                void window.HrCompensationUi?.reviewFromLink(numericStaffId, options.professionKey, options.payReview);
            }
        }
        if (focusTarget === 'documents' && openSeq === staffEditOpenSeq) focusStaffDocumentsPanel();
        if (openSeq !== staffEditOpenSeq || !isActiveStaffEditLoad(numericStaffId)) return;
        if (focusTarget === 'offboarding') void openStaffOffboardingDialog(null);
        if (focusTarget === 'training' || focusTarget === 'lifecycle') {
            document.getElementById('staffTrainingBlock')?.scrollIntoView?.({ block: 'start' });
        }
    });
    return profileData;
}
