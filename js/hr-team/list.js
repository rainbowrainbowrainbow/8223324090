/**
 * js/hr-team/list.js — Team list (/hr#team): loading, filtering, buckets, cards, overflow menu, moves, deletion, drag-and-drop, creation and Excel import.
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function staffMoveTargetOptions(currentBucket = 'workers', { includeDismissal = false } = {}) {
    return HR_TEAM_MOVE_TARGETS
        .filter(target => target.id !== currentBucket
            && (target.id === 'dismissed' ? includeDismissal : canSeeHrTeamBucket(target.id)))
        .map(target => ({
            value: target.id,
            label: target.label
        }));
}

function preferredWorkerRoleForStaff(staff = {}) {
    const currentPrimary = normalizeProfessionKey(staff.role_type);
    if (currentPrimary && currentPrimary !== 'intern') return currentPrimary;
    const secondary = staffSecondaryProfessions(staff).filter(key => key !== 'intern');
    return secondary[0] || 'animator';
}

function professionSelectOptionsForStaffMove(staff = {}) {
    const preferred = preferredWorkerRoleForStaff(staff);
    return professionOptionsFromCatalog(preferred)
        .filter(option => normalizeProfessionKey(option.value) !== 'intern')
        .map(option => ({ ...option, selected: normalizeProfessionKey(option.value) === preferred }));
}

function teamAccessContext() {
    const user = getHrCurrentUser();
    const business = typeof getLegacyBusinessSurfaceContextKey === 'function'
        ? getLegacyBusinessSurfaceContextKey('staff')
        : JSON.stringify([user?.id || user?.username || null, user?.activeBusinessContext,
            typeof getCrmBusinessScope === 'function' ? getCrmBusinessScope(user) : null]);
    let sessionGeneration = '';
    try { sessionGeneration = localStorage.getItem('pzp_auth_session_generation') || ''; } catch {}
    return JSON.stringify([business, sessionGeneration]);
}

function isCurrentTeamLoad(request, context) {
    if (request !== teamLoadRequestSeq) return false;
    if (context !== teamAccessContext()) {
        invalidateTeamContext();
        return false;
    }
    return true;
}

function invalidateTeamContext({ force = false, reload = true } = {}) {
    const context = teamAccessContext();
    if (staffProfileContextKey && (force || staffProfileContextKey !== context)) {
        void closeHrEditableModal('staffEditModal', true);
        staffProfileContextKey = '';
    }
    if (accountOnboardingState.open && (force || accountOnboardingState.accessContext !== context)) {
        closeAccountOnboardingWizard({ force: true });
    }
    if (!force && teamLoadState.context === context) return;
    setStaffExcelImportAccess(false);
    const importStatus = document.getElementById('hrStaffImportStatus');
    if (importStatus) { importStatus.hidden = true; importStatus.textContent = ''; }
    document.getElementById('hrCreateStaffDialog')?.close();
    setTeamCreateAccess(false);
    teamLoadRequestSeq++;
    teamLoadAbortController?.abort();
    teamStaff = [];
    teamRetryRestoreFocus = false;
    teamLoadState = { status: 'idle', context, message: 'Завантаження команди...' };
    if (!reload) {
        setTeamLoadFailure('restricted', 'Сеанс змінено. Команда недоступна.', context);
        return;
    }
    if (!getHrCurrentUser() || !canViewHrTab('team')) {
        setTeamLoadFailure('restricted', 'Команда недоступна для поточного доступу.', context);
        return;
    }
    renderPeopleBucketState(teamLoadState.message, 'loading');
    if (reload && document.getElementById('tab-team')?.classList.contains('active')) {
        void loadTeam();
    }
}

// TEAM-005: an open staff card reads and patches its row in teamStaff, so the
// rows stay while it is open in the same business context.
function staffCardKeepsTeamRows(context) {
    return document.getElementById('staffEditModal')?.style.display === 'flex'
        && Boolean(activeEditStaffId())
        && staffProfileContextKey === context
        && teamLoadState.context === context;
}

function setTeamLoadFailure(status, message, context) {
    setTeamCreateAccess(false);
    if (!staffCardKeepsTeamRows(context)) teamStaff = [];
    teamLoadState = { status, context, message };
    renderPeopleBucketState(message, status);
    if (teamRetryRestoreFocus) document.querySelector('#teamGrid .hr-people-retry')?.focus({ preventScroll: true });
    teamRetryRestoreFocus = false;
}

async function loadTeam() {
    const request = ++teamLoadRequestSeq;
    teamLoadAbortController?.abort();
    const controller = new AbortController();
    teamLoadAbortController = controller;
    const timeout = setTimeout(() => controller.abort(), teamLoadTimeoutMs);
    const context = teamAccessContext();
    setTeamCreateAccess(false);
    setStaffExcelImportAccess(false);
    void loadStaffExcelImportAccess(request, context);
    const grid = document.getElementById('teamGrid');
    teamRetryRestoreFocus = grid?.querySelector('.hr-people-retry') === document.activeElement;
    if (!staffCardKeepsTeamRows(context)) teamStaff = [];
    teamLoadState = { status: 'loading', context, message: 'Завантаження команди...' };
    renderPeopleBucketState(teamLoadState.message, 'loading');
    const catalogs = Promise.allSettled([
        ensureProfessionsLoaded({ silent: true }),
        ensureCompanyStructureNodesLoaded({ silent: true })
    ]);
    void catalogs.then(() => {
        if (isCurrentTeamLoad(request, context) && ['success', 'empty'].includes(teamLoadState.status)) filterAndRenderTeam();
    });
    try {
        const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort',
            () => reject(new Error('Team request cancelled')), { once: true }));
        const data = await Promise.race([hrFetch('/staff', { signal: controller.signal }), aborted]);
        if (!isCurrentTeamLoad(request, context)) return;
        if (!data?.success || !Array.isArray(data.data)) {
            const restricted = data?.status === 403;
            setTeamLoadFailure(restricted ? 'restricted' : 'error', restricted
                ? (data.error || 'Команда недоступна для вибраного бізнесу або поточного доступу.')
                : (data?.error || 'Не вдалося завантажити команду. Повторіть спробу.'), context);
            return;
        }
        const openCardRow = staffCardKeepsTeamRows(context)
            ? teamStaff.find(item => Number(item.id) === Number(activeEditStaffId())) : null;
        teamStaff = data.data;
        if (openCardRow) mergeFreshStaffProfile({ ...openCardRow, ...(teamStaff.find(item => Number(item.id) === Number(openCardRow.id)) || {}) });
        teamLoadState = { status: teamStaff.length ? 'success' : 'empty', context, message: '', workflows: data.staffCardAccess?.workflows };
        setTeamCreateAccess(data.staffCardAccess?.canCreate === true);
        filterAndRenderTeam();
        if (teamRetryRestoreFocus) document.getElementById('teamSearch')?.focus({ preventScroll: true });
        teamRetryRestoreFocus = false;
        const searchEl = document.getElementById('teamSearch');
        if (searchEl) searchEl.oninput = filterAndRenderTeam;
    } catch {
        if (isCurrentTeamLoad(request, context)) {
            setTeamLoadFailure('error', 'Не вдалося завантажити команду. Перевірте з’єднання та повторіть спробу.', context);
        }
    } finally {
        clearTimeout(timeout);
        if (teamLoadAbortController === controller) teamLoadAbortController = null;
        if (isCurrentTeamLoad(request, context) && teamLoadState.status === 'loading') {
            setTeamLoadFailure('error', 'Не вдалося завантажити команду. Повторіть спробу.', context);
        }
    }
}

function mountNewStaffFields(container, prefix, fieldNames) {
    const template = document.getElementById('hrNewStaffFields');
    if (!container || !template || container.childElementCount) return;
    const fields = template.content.cloneNode(true);
    for (const field of fields.querySelectorAll('[data-staff-field]')) {
        const name = field.dataset.staffField;
        if (fieldNames.includes(name)) {
            const input = field.querySelector('input, select');
            input.id = prefix + name;
            field.htmlFor = input.id;
        } else field.remove();
    }
    container.append(fields);
}

// Reuse existing business-scoped staff values and profession catalog entries.
function populateStaffDirectorySelect(select, values, current = '') {
    if (!select) return;
    const unique = new Map();
    [current, ...values].forEach(value => {
        const text = String(value || '').trim();
        if (text && !unique.has(normalizeSearchText(text))) unique.set(normalizeSearchText(text), text);
    });
    const selected = unique.get(normalizeSearchText(current)) || '';
    select.replaceChildren(new Option(select.name === 'department' ? 'Оберіть відділ' : 'Оберіть посаду', ''));
    [...unique.values()].sort((a, b) => a.localeCompare(b, 'uk')).forEach(value => select.add(new Option(value, value)));
    select.value = selected;
}

function professionDepartmentLabel(value) {
    const text = String(value || '').trim();
    const key = normalizeDepartmentKey(text);
    return Object.hasOwn(STAFF_DEPARTMENT_LABELS, key) ? STAFF_DEPARTMENT_LABELS[key] : text;
}

function professionDepartmentKey(value) {
    return normalizeDepartmentKey(professionDepartmentLabel(value));
}

function professionDepartmentOptions(values) {
    const unique = new Map();
    for (const value of values) {
        const label = professionDepartmentLabel(value);
        if (label) unique.set(professionDepartmentKey(label), label);
    }
    return [...unique].sort((a, b) => a[1].localeCompare(b[1], 'uk'));
}
let staffExcelImportPending = false;

async function loadStaffExcelImportAccess(request, context) {
    // Same registry right as the server import guard (hr.staff.create, implied by hr.staff.manage):
    // without it the button stays hidden and the access probe is never sent (no 403 in the console).
    if (!canUseHrCapability('hr.staff.create')) return;
    try {
        const response = await apiFetchWithAuthRetry('/api/staff/import-excel/access');
        // 403 is an expected "no import" answer: hide the button silently.
        const allowed = response?.ok && (await response.json()).canImport === true;
        if (isCurrentTeamLoad(request, context)) setStaffExcelImportAccess(allowed);
    } catch {
        if (isCurrentTeamLoad(request, context)) setStaffExcelImportAccess(false);
    }
}

function setStaffExcelImportAccess(importAllowed) {
    const importButton = document.getElementById('hrStaffImportBtn');
    if (importButton) {
        importButton.hidden = !importAllowed;
        importButton.disabled = !importAllowed || staffExcelImportPending;
    }
}

function setTeamCreateAccess(allowed) {
    const button = document.getElementById('hrCreateStaffBtn');
    if (button) button.hidden = !allowed;
}

const staffCreationAttempts = new Map();
const STAFF_CREATION_ENDPOINTS = {
    staff: { submit: '/api/staff', lookup: '/api/staff/creation-operations' },
    onboarding: { submit: '/api/users/onboarding', lookup: '/api/users/onboarding/operations' }
};

function staffCreationStorageKey(kind) {
    return `eventgenix:staff-creation:${kind}:${getHrCurrentUser()?.id ?? 'unknown'}`;
}

function readStaffCreationAttempt(storageKey) {
    if (staffCreationAttempts.has(storageKey)) return staffCreationAttempts.get(storageKey);
    try {
        const stored = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
        if (stored?.key && stored?.fingerprint) return stored;
    } catch {}
    return null;
}

function writeStaffCreationAttempt(storageKey, attempt) {
    if (attempt) staffCreationAttempts.set(storageKey, attempt);
    else staffCreationAttempts.delete(storageKey);
    try {
        if (attempt) sessionStorage.setItem(storageKey, JSON.stringify(attempt));
        else sessionStorage.removeItem(storageKey);
    } catch {}
}

async function lookupStaffCreationAttempt(kind, attempt) {
    if (!attempt) return null;
    const path = STAFF_CREATION_ENDPOINTS[kind].lookup;
    return crmApiFetch(`${path}/${encodeURIComponent(attempt.key)}`).catch(() => null);
}

async function recoverStaffCreation(kind) {
    const storageKey = staffCreationStorageKey(kind);
    const attempt = readStaffCreationAttempt(storageKey);
    const result = await lookupStaffCreationAttempt(kind, attempt);
    return result?.success ? { result, operationKey: attempt.key, acknowledge: () => writeStaffCreationAttempt(storageKey, null) } : null;
}

function completeStaffCreationAttempt(kind, body, result, storageKey, attempt) {
    if (kind === 'onboarding' && body.staff?.mode === 'existing') {
        const resultStaffId = Number(result.receipt?.staff?.id ?? result.staff?.id);
        if (resultStaffId !== Number(body.staff.id)) {
            return {
                result: {
                    success: false,
                    code: 'ACCOUNT_ONBOARDING_OTHER_STAFF',
                    error: 'Знайдено результат для іншої картки. Відкрийте картку, з якої починали видачу доступу, або центр акаунтів.'
                }
            };
        }
    }
    return { result, operationKey: attempt.key, acknowledge: () => writeStaffCreationAttempt(storageKey, null) };
}

async function submitStaffCreation(kind, initialBody, isCurrent) {
    const storageKey = staffCreationStorageKey(kind);
    const { submit } = STAFF_CREATION_ENDPOINTS[kind];
    let body = initialBody;
    for (let confirmation = 0; confirmation < 2; confirmation++) {
        let attempt = readStaffCreationAttempt(storageKey);
        if (attempt?.distinctStaffIds?.length) {
            body = kind === 'onboarding'
                ? { ...body, staff: { ...body.staff, distinctStaffIds: attempt.distinctStaffIds } }
                : { ...body, distinctStaffIds: attempt.distinctStaffIds };
        }
        // Keep the existing operation identity across password and role-preview changes.
        const { initialPassword: _initialPassword, expectedRole: _expectedRole, ...operationBody } = body;
        const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
            new TextEncoder().encode(JSON.stringify(operationBody))))).map(byte => byte.toString(16).padStart(2, '0')).join('');
        if (attempt) {
            const recovered = await lookupStaffCreationAttempt(kind, attempt);
            if (recovered?.success) return completeStaffCreationAttempt(kind, body, recovered, storageKey, attempt);
            if (recovered?.status === 403) return { result: recovered };
            if (attempt.fingerprint !== fingerprint) {
                return { result: { success: false, error: 'Попереднє збереження ще не підтверджено. Відновіть ті самі дані й повторіть перевірку. Нове створення заблоковане.' } };
            }
        }
        if (!isCurrent()) return {};
        if (!attempt) {
            attempt = { key: crypto.randomUUID(), fingerprint, distinctStaffIds: body.staff?.distinctStaffIds || body.distinctStaffIds };
            writeStaffCreationAttempt(storageKey, attempt);
        }
        let result = await crmApiFetch(submit, {
            method: 'POST', body, headers: { 'Idempotency-Key': attempt.key }
        }).catch(() => null);
        if (result?.success) return completeStaffCreationAttempt(kind, body, result, storageKey, attempt);
        if (!result || result.status >= 500 || [408, 429].includes(result.status)
            || result.code === 'STAFF_OPERATION_PAYLOAD_CHANGED') {
            const recovered = await lookupStaffCreationAttempt(kind, attempt);
            if (recovered?.success) return completeStaffCreationAttempt(kind, body, recovered, storageKey, attempt);
            return { result: { success: false, error: 'Результат збереження ще не підтверджено. Повторіть із тими самими даними, щоб перевірити попередню операцію.' } };
        }
        if (result.status === 403) return { result };
        writeStaffCreationAttempt(storageKey, null);
        if (result.code !== 'STAFF_POSSIBLE_DUPLICATE' || !result.candidates?.length || confirmation > 0 || !isCurrent()) {
            return { result };
        }
        const candidates = result.candidates.map(row => (
            `#${row.id} · ${row.name} · ${row.department || '—'} · ${row.position || '—'}${row.is_active ? '' : ' (неактивна)'}`
        )).join('\n');
        const distinct = await confirmHrAction(
            `Знайдено схожі картки. Звірте їхні ID та дані.\n\n${candidates}\n\nСтворити окрему картку для іншої людини?`,
            { type: 'warning', okText: 'Так, це інша людина', cancelText: 'Залишити чернетку' }
        );
        if (!distinct || !isCurrent()) return { result };
        const distinctStaffIds = result.candidates.map(row => Number(row.id));
        body = kind === 'onboarding' ? { ...body, staff: { ...body.staff, distinctStaffIds } } : { ...body, distinctStaffIds };
    }
    return {};
}

function bindHrStaffImport() {
    const button = document.getElementById('hrStaffImportBtn');
    const input = document.getElementById('hrStaffImportFile');
    const status = document.getElementById('hrStaffImportStatus');
    if (!button || !input || !status || input.dataset.bound) return;
    input.dataset.bound = 'true';
    let selectionContext;
    button.addEventListener('click', () => {
        if (button.hidden || button.disabled) return;
        selectionContext = teamAccessContext();
        input.click();
    });
    input.addEventListener('change', async () => {
        const file = input.files[0];
        input.value = '';
        if (!file || button.hidden || button.disabled || teamAccessContext() !== selectionContext) return;
        const context = selectionContext;
        staffExcelImportPending = true;
        button.disabled = true;
        status.hidden = false;
        status.textContent = 'Імпортуємо працівників…';
        try {
            const data = await apiImportStaffExcel(file);
            if (teamAccessContext() !== context) return;
            status.textContent = `Створено: ${data.created}. Уже у списку: ${data.updated}.`;
            await loadTeam();
        } catch (error) {
            if (teamAccessContext() === context) status.textContent = error.message;
        } finally {
            staffExcelImportPending = false;
            button.disabled = button.hidden;
        }
    });
}

function bindHrStaffCreation() {
    const button = document.getElementById('hrCreateStaffBtn');
    const dialog = document.getElementById('hrCreateStaffDialog');
    const form = document.getElementById('hrCreateStaffForm');
    if (!button || !dialog || !form || form.dataset.bound === 'true') return;
    form.dataset.bound = 'true';
    let open;
    button.addEventListener('click', () => {
        if (button.hidden || dialog.open) return;
        open ??= prepareHrStaffCreation(button, dialog, form);
        return open();
    });
}

function enhanceCreateStaffDialogFields(form) {
    const ui = window.HrTeamUi;
    if (!ui) return;
    form.querySelectorAll('select').forEach(select => ui.enhanceSelect(select));
    const hireDate = form.elements.hireDate;
    if (!hireDate || hireDate.dataset.htEnhanced) return;
    ui.enhanceDate(hireDate);
    const text = hireDate.parentElement?.querySelector('.ht-date-text');
    if (!text) return;
    // The label points at the visible field, not at the hidden native value holder.
    text.id = `${hireDate.id}Text`;
    const label = hireDate.closest('label');
    if (label) label.htmlFor = text.id;
}

function prepareHrStaffCreation(button, dialog, form) {
    mountNewStaffFields(document.getElementById('hrCreateStaffFields'), 'hrCreateStaff',
        ['FamilyName', 'GivenName', 'Phone', 'Department', 'Position', 'HireDate', 'Address']);
    const status = document.getElementById('hrCreateStaffStatus');
    const placement = document.getElementById('hrCreateStaffSchedulePlacement');
    const submit = form.querySelector('[type="submit"]');
    const cancel = document.getElementById('hrCreateStaffCancel');
    const department = form.elements.department;
    const position = form.elements.position;
    const hireDate = form.elements.hireDate;
    position.setAttribute('aria-describedby', placement.id);
    enhanceCreateStaffDialogFields(form);
    let jobs = [];
    const showSchedulePlacement = () => {
        const job = jobs.find(item => item.key === position.value && item.departmentKey === department.value);
        const { groupLabel, subgroupLabel } = job?.schedulePlacement || {};
        const labels = new Set([groupLabel, subgroupLabel].filter(Boolean));
        placement.textContent = labels.size ? `У графіку — ${[...labels].join(' → ')}` : '';
    };
    const showPositions = () => {
        const matching = jobs.filter(job => job.departmentKey === department.value);
        position.replaceChildren(new Option(department.value ? 'Оберіть посаду' : 'Спочатку оберіть відділ', ''));
        matching.sort((a, b) => a.title.localeCompare(b.title, 'uk'))
            .forEach(job => position.add(new Option(professionDisplayTitle(job.key, job.title), job.key)));
        position.disabled = !matching.length;
        submit.disabled = !position.value;
        showSchedulePlacement();
    };
    department.addEventListener('change', showPositions);
    position.addEventListener('change', () => {
        showSchedulePlacement();
        submit.disabled = saving || !position.value;
    });
    form.elements.phone.addEventListener('blur', event => {
        const input = event.currentTarget;
        const value = input.value.trim();
        if (!/^\+?[\d\s().-]+$/.test(value)) return;
        const digits = value.replace(/\D/g, '');
        const local = digits.match(/^(380|0)(\d{2})(\d{3})(\d{2})(\d{2})$/);
        if (local) {
            const [, prefix, operator, exchange, firstPair, secondPair] = local;
            input.value = [prefix === '380' ? '+380 ' + operator : '0' + operator, exchange, firstPair, secondPair].join(' ');
        }
    });
    let openContext;
    let dialogOpening;
    let saving = false;
    const openCreatedStaff = async (result, context) => {
        dialog.close();
        await loadTeam();
        if (context === teamAccessContext()) {
            await openStaffEdit(result.data.id);
            if (context === teamAccessContext() && isActiveStaffEditLoad(result.data.id)) {
                const feedback = document.getElementById('staffCreationResult');
                if (feedback) {
                    feedback.hidden = false;
                    feedback.textContent = result.replayed
                        ? `Картку #${result.data.id} відкрито за попередньою операцією. Доступ до CRM перевіряється окремо.`
                        : `Картку #${result.data.id} створено. CRM-акаунт цією дією не створювався.`;
                }
            }
        }
    };
    const refreshCreationCatalog = async (isCurrent, previousJob = null) => {
        status.textContent = 'Завантаження професій…';
        submit.disabled = true;
        jobs = [];
        department.replaceChildren(new Option('Оберіть відділ', ''));
        department.disabled = true;
        showPositions();
        const pending = professionCatalogPending;
        if (pending?.context === salaryAccessContext()) await pending.promise.catch(() => {});
        if (!isCurrent()) return;
        const catalog = await ensureProfessionsLoaded({ silent: true, force: true }).catch(() => []);
        if (!isCurrent()) return;
        jobs = catalog.flatMap(item => {
            const title = item.title || item.label || item.name;
            const departmentValue = String(item.department || '').trim();
            if (!item.key || !title || !departmentValue || item.is_active === false || item.isActive === false) return [];
            return [{
                key: item.key,
                title,
                departmentValue,
                departmentKey: professionDepartmentKey(departmentValue),
                structureNodeId: professionCatalogRowStructureNodeId(item),
                schedulePlacement: item.schedulePlacement
            }];
        });
        const departments = professionDepartmentOptions(jobs.map(job => job.departmentValue));
        departments.forEach(([key, label]) => department.add(new Option(label, key)));
        department.disabled = !departments.length;
        if (previousJob) {
            department.value = jobs.find(job => job.key === previousJob.key)?.departmentKey || '';
            showPositions();
            (position.disabled ? department : position).focus();
        }
        status.textContent = departments.length
            ? (previousJob ? 'Довідник оновлено. Оберіть актуальну посаду. Решту полів збережено.' : '')
            : (professionCatalogLoadError || 'Немає доступних посад із відділами. Перевірте довідник професій.');
    };
    const open = async () => {
        if (saving || button.hidden || dialog.open) return;
        const context = teamAccessContext();
        const opening = Symbol();
        const isCurrent = () => context === teamAccessContext() && dialog.open && dialogOpening === opening;
        dialogOpening = opening;
        form.reset();
        // form.reset() bypasses the value setter the date proxy listens to.
        if (hireDate) hireDate.value = '';
        status.textContent = 'Завантаження професій…';
        placement.textContent = '';
        department.disabled = true;
        position.disabled = true;
        submit.disabled = true;
        openContext = context;
        dialog.showModal();
        const recovery = await recoverStaffCreation('staff');
        if (!isCurrent()) return;
        if (recovery?.result?.data?.id) {
            recovery.acknowledge();
            await openCreatedStaff(recovery.result, context);
            return;
        }
        await refreshCreationCatalog(isCurrent);
    };
    cancel?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => {
        if (saving) event.preventDefault();
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (saving || submit.disabled || !dialog.open || button.hidden || openContext !== teamAccessContext()) return;
        const formData = new FormData(form);
        const body = Object.fromEntries(Array.from(formData, ([key, value]) => [key, String(value).trim()]));
        const job = jobs.find(item => item.key === body.position && item.departmentKey === body.department);
        if (!body.family_name || !body.given_name || !job) {
            status.textContent = 'Заповніть прізвище, імʼя та оберіть посаду у відповідному відділі.';
            return;
        }
        body.department = job.departmentValue;
        body.position = job.title;
        body.role_type = job.key;
        body.professionCatalogSelection = {
            structureNodeId: job.structureNodeId,
            groupLabel: job.schedulePlacement?.groupLabel || '',
            subgroupLabel: job.schedulePlacement?.subgroupLabel || ''
        };
        const context = openContext;
        saving = true;
        submit.disabled = true;
        if (cancel) cancel.disabled = true;
        status.textContent = 'Збереження…';
        try {
            const opening = dialogOpening;
            const isCurrent = () => context === teamAccessContext() && dialog.open && dialogOpening === opening;
            const { result, acknowledge } = await submitStaffCreation('staff', body, isCurrent);
            if (!isCurrent()) return;
            if (result?.code === 'STAFF_CREATION_CATALOG_STALE') {
                await refreshCreationCatalog(isCurrent, job);
                return;
            }
            if (!result?.success || !result.data?.id) {
                status.textContent = result?.error || 'Не вдалося підтвердити результат збереження.';
                submit.disabled = false;
                return;
            }
            acknowledge?.();
            await openCreatedStaff(result, context);
        } catch {
            if (context !== teamAccessContext() || !dialog.open) return;
            status.textContent = 'Не вдалося підтвердити результат. Повторіть із тими самими даними.';
            submit.disabled = false;
        } finally {
            saving = false;
            if (cancel) cancel.disabled = false;
        }
    });
    return open;
}

function clearTeamSearchOnBucketChange(nextBucket) {
    const normalizedNextBucket = normalizeVisiblePeopleBucket(nextBucket);
    if (!activePeopleBucket || normalizedNextBucket === activePeopleBucket) return;
    const search = document.getElementById('teamSearch');
    if (search) search.value = '';
}

// ==========================================
// TEAM LIST — view, filters, «Увага» (stream A, TEAM-018/019/021/027/034/038)
// ==========================================

const TEAM_VIEW_STORAGE_KEY = 'eventgenix:hr-team-view';
// TEAM-019: QA fixture records in the archive are hidden by default; nothing is deleted.
const TEAM_QA_FIXTURE_PATTERNS = [/^\s*baqa[-_]/i, /disposable\s+qa/i, /\bcodex\b.*\bqa\b/i];
const TEAM_ISSUES = [
    { id: 'crm', label: 'Немає акаунта в CRM', test: staff => !staffHasCrmAccount(staff) },
    { id: 'photo', label: 'Немає фото', test: staff => !staffHasProfilePhoto(staff) },
    { id: 'face', label: 'Немає Face ID', test: staff => !staffHasFaceDescriptor(staff) },
    {
        id: 'training',
        label: 'Навчання не завершено',
        test: staff => {
            const readiness = staffTrainingReadiness(staff);
            return readiness.total > 0 && readiness.completed < readiness.total;
        },
        describe: staff => {
            const readiness = staffTrainingReadiness(staff);
            return `Навчання: ${readiness.completed} з ${readiness.total}`;
        }
    },
    {
        // document_alert_count comes from GET /api/hr/staff (expired or ≤30 days).
        id: 'documents',
        label: 'Документи спливають',
        test: staff => Number(staff.document_alert_count || 0) > 0,
        describe: staff => {
            const count = Number(staff.document_alert_count || 0);
            return count === 1 ? 'Документ спливає або прострочений' : `Документи спливають або прострочені: ${count}`;
        }
    }
];
const TEAM_WEEKDAYS_SHORT = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

// «Найближча зміна» from next_shift ({ date, start, end }) of GET /api/hr/staff.
function teamNextShiftText(staff = {}) {
    const shift = staff.next_shift;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(shift?.date || ''));
    if (!match) return '';
    const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    const weekday = TEAM_WEEKDAYS_SHORT[day.getUTCDay()];
    const time = String(shift.start || '').slice(0, 5);
    return `Зміна: ${weekday}, ${match[3]}.${match[2]}${time ? ` · ${time}` : ''}`;
}
const TEAM_STATUS_BY_BUCKET = {
    workers: { tone: 'ok', text: 'Працює' },
    interns: { tone: 'info', text: 'Стажування' },
    reserve: { tone: 'info', text: 'Резерв' },
    blacklist: { tone: 'danger', text: 'Чорний список' },
    dismissed: { tone: 'muted', text: 'Співпрацю завершено' }
};
const TEAM_EMPTY_BUCKET_HINTS = {
    workers: 'Додайте працівника кнопкою «Додати працівника».',
    interns: 'Перемістіть сюди працівника через меню «⋯».',
    reserve: 'Перемістіть сюди працівника через меню «⋯».',
    blacklist: 'Перемістіть сюди працівника через меню «⋯».',
    dismissed: 'Тут будуть працівники, з якими завершили співпрацю.'
};
const teamListFilters = { profession: '', node: '', issue: '', showFixtures: false };

// Remembered in localStorage; the in-memory copy covers browsers that refuse storage.
let teamListViewFallback = 'list';

function teamListView() {
    try {
        const stored = localStorage.getItem(TEAM_VIEW_STORAGE_KEY);
        if (stored) return stored === 'cards' ? 'cards' : 'list';
    } catch {}
    return teamListViewFallback;
}

function setTeamListView(view) {
    const next = view === 'cards' ? 'cards' : 'list';
    teamListViewFallback = next;
    try { localStorage.setItem(TEAM_VIEW_STORAGE_KEY, next); } catch {}
    syncTeamViewSwitch();
    filterAndRenderTeam();
}

function syncTeamViewSwitch() {
    const view = teamListView();
    document.querySelectorAll('[data-team-view]').forEach(element => {
        if (element.id === 'teamGrid') element.dataset.teamView = view;
        else element.setAttribute('aria-pressed', element.dataset.teamView === view ? 'true' : 'false');
    });
}

function isQaFixtureStaff(staff = {}) {
    const name = String(staff.name || '');
    return TEAM_QA_FIXTURE_PATTERNS.some(pattern => pattern.test(name));
}

function isHiddenQaFixture(staff = {}) {
    return !teamListFilters.showFixtures && bucketForStaff(staff) === 'dismissed' && isQaFixtureStaff(staff);
}

function staffTeamIssues(staff = {}) {
    if (bucketForStaff(staff) === 'dismissed') return [];
    return TEAM_ISSUES.filter(issue => issue.test(staff))
        .map(issue => ({ id: issue.id, label: issue.describe ? issue.describe(staff) : issue.label }));
}

function staffTeamNodeKey(staff = {}) {
    const id = staff.company_structure_node_id ?? staff.companyStructureNodeId ?? staff.structure_node_id ?? staff.structureNodeId;
    if (id !== null && id !== undefined && String(id).trim()) return `id:${String(id).trim()}`;
    const title = staffStructureNodeTitle(staff);
    return title ? `title:${normalizeSearchText(title)}` : '';
}

function staffTeamProfessionKeys(staff = {}) {
    return normalizeProfessionList([staff.role_type, ...staffSecondaryProfessions(staff)]);
}

function teamFiltersActive() {
    return Boolean(teamListFilters.profession || teamListFilters.node || teamListFilters.issue);
}

function staffMatchesTeamFilters(staff = {}) {
    if (teamListFilters.profession && !staffTeamProfessionKeys(staff).includes(teamListFilters.profession)) return false;
    if (teamListFilters.node) {
        const key = staffTeamNodeKey(staff);
        if (teamListFilters.node === '__none' ? Boolean(key) : key !== teamListFilters.node) return false;
    }
    if (teamListFilters.issue) {
        const issues = staffTeamIssues(staff);
        if (teamListFilters.issue === '__any' ? !issues.length : !issues.some(issue => issue.id === teamListFilters.issue)) return false;
    }
    return true;
}

function fillTeamFilterSelect(select, placeholder, options, current) {
    if (!select) return '';
    const known = options.some(option => option.value === current);
    const value = known ? current : '';
    select.replaceChildren(new Option(placeholder, ''), ...options.map(option => new Option(option.label, option.value)));
    select.value = value;
    return value;
}

function populateTeamFilterOptions() {
    const professions = new Map();
    const nodes = new Map();
    let hasNoNode = false;
    teamStaff.forEach(staff => {
        staffTeamProfessionKeys(staff).forEach(key => {
            if (!professions.has(key)) professions.set(key, professionTitle(key) || ROLE_LABELS[key] || key);
        });
        const nodeKey = staffTeamNodeKey(staff);
        if (!nodeKey) hasNoNode = true;
        else if (!nodes.has(nodeKey)) nodes.set(nodeKey, staffStructureNodeTitle(staff) || 'Підрозділ без назви');
    });
    const byLabel = (a, b) => a.label.localeCompare(b.label, 'uk');
    teamListFilters.profession = fillTeamFilterSelect(document.getElementById('teamFilterProfession'), 'Усі професії',
        [...professions].map(([value, label]) => ({ value, label })).sort(byLabel), teamListFilters.profession);
    teamListFilters.node = fillTeamFilterSelect(document.getElementById('teamFilterNode'), 'Усі підрозділи', [
        ...[...nodes].map(([value, label]) => ({ value, label })).sort(byLabel),
        ...(hasNoNode ? [{ value: '__none', label: 'Без підрозділу' }] : [])
    ], teamListFilters.node);
    teamListFilters.issue = fillTeamFilterSelect(document.getElementById('teamFilterIssue'), 'Без фільтра проблем', [
        { value: '__any', label: 'Будь-яка проблема' },
        ...TEAM_ISSUES.map(issue => ({ value: issue.id, label: issue.label }))
    ], teamListFilters.issue);
}

function resetTeamFilters({ focus = false } = {}) {
    teamListFilters.profession = '';
    teamListFilters.node = '';
    teamListFilters.issue = '';
    const search = document.getElementById('teamSearch');
    if (search) search.value = '';
    filterAndRenderTeam();
    if (focus) search?.focus({ preventScroll: true });
}

function bindTeamListControls() {
    const root = document.getElementById('tab-team');
    if (!root || root.dataset.teamListBound === 'true') return;
    root.dataset.teamListBound = 'true';
    root.querySelectorAll('[data-team-filter]').forEach(select => {
        select.addEventListener('change', () => {
            teamListFilters[select.dataset.teamFilter] = select.value;
            filterAndRenderTeam();
        });
    });
    document.getElementById('teamFilterReset')?.addEventListener('click', () => resetTeamFilters({ focus: true }));
    document.getElementById('teamShowFixtures')?.addEventListener('change', event => {
        teamListFilters.showFixtures = event.currentTarget.checked;
        filterAndRenderTeam();
    });
    root.querySelectorAll('button[data-team-view]').forEach(button => {
        button.addEventListener('click', () => setTeamListView(button.dataset.teamView));
    });
    document.getElementById('teamGrid')?.addEventListener('click', event => {
        if (event.target.closest?.('[data-team-reset]')) resetTeamFilters({ focus: true });
    });
}

function syncTeamFilterChrome({ fixtureCount = 0 } = {}) {
    const search = document.getElementById('teamSearch');
    const reset = document.getElementById('teamFilterReset');
    if (reset) reset.hidden = !(teamFiltersActive() || String(search?.value || '').trim());
    const toggle = document.getElementById('teamFixturesToggle');
    if (toggle) {
        toggle.hidden = !(fixtureCount > 0 || teamListFilters.showFixtures);
        const checkbox = document.getElementById('teamShowFixtures');
        if (checkbox) checkbox.checked = teamListFilters.showFixtures;
        const count = document.getElementById('teamFixturesCount');
        if (count) count.textContent = fixtureCount > 0 ? `(${fixtureCount})` : '';
    }
}

// TEAM-038: activePeopleBucket is the one source of truth; the hash only mirrors it.
function syncTeamBucketHash(bucketId) {
    if (!bucketId || !document.getElementById('tab-team')?.classList.contains('active')) return;
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    const teamHashes = new Set(['team', ...Object.keys(HR_TAB_ALIASES).filter(key => HR_TAB_ALIASES[key]?.tab === 'team')]);
    if (!teamHashes.has(hash)) return;
    const target = hashForHrTarget('team', bucketId);
    if (hash !== target) history.replaceState(history.state, '', `${window.location.pathname}#${target}`);
}

function staffSearchBucket(staff, buckets) {
    const own = bucketForStaff(staff);
    if (buckets.some(bucket => bucket.id === own)) return own;
    return buckets.find(bucket => isStaffInPeopleBucket(staff, bucket.id))?.id || '';
}

function teamTerminationDate(staff = {}) {
    return staffUiDate(staff.termination_date || staff.terminationDate);
}

function sortTeamRows(rows, bucketId) {
    if (bucketId !== 'dismissed') return rows;
    return rows.slice().sort((a, b) => {
        const dateA = teamTerminationDate(a);
        const dateB = teamTerminationDate(b);
        if (dateA !== dateB) return dateA ? (dateB ? dateB.localeCompare(dateA) : -1) : 1;
        return String(a.name || '').localeCompare(String(b.name || ''), 'uk');
    });
}

function filterAndRenderTeam() {
    if (teamLoadState.context && teamLoadState.context !== teamAccessContext()) {
        invalidateTeamContext();
        return;
    }
    bindTeamListControls();
    syncTeamViewSwitch();
    if (!['success', 'empty'].includes(teamLoadState.status)) {
        renderPeopleBucketState(teamLoadState.message || 'Завантаження команди…',
            teamLoadState.status === 'idle' ? 'loading' : teamLoadState.status);
        return;
    }
    const buckets = visiblePeopleBuckets();
    const grouped = buckets.map(bucket => ({
        ...bucket,
        totalCount: teamStaff.filter(item => isStaffInPeopleBucket(item, bucket.id) && !isHiddenQaFixture(item)).length
    }));
    updatePeopleNavCounts(grouped);
    populateTeamFilterOptions();

    if (!buckets.length) {
        updateTeamFilterInfo({ mode: 'empty', resultCount: 0, totalCount: 0 });
        syncTeamFilterChrome();
        renderPeopleBucketState('Немає доступних розділів команди для вашої ролі', 'restricted');
        return;
    }

    if (pendingPeopleBucket) {
        activePeopleBucket = normalizeVisiblePeopleBucket(pendingPeopleBucket);
        pendingPeopleBucket = null;
    }
    activePeopleBucket = normalizeVisiblePeopleBucket(activePeopleBucket);
    syncTeamBucketHash(activePeopleBucket);
    const query = normalizeSearchText(document.getElementById('teamSearch')?.value);
    const fixtureCount = teamStaff.filter(item => bucketForStaff(item) === 'dismissed' && isQaFixtureStaff(item)
        && buckets.some(bucket => bucket.id === 'dismissed')).length;
    syncTeamFilterChrome({ fixtureCount });

    if (query) {
        // TEAM-018: search covers every section the role can see; each row names its section.
        const results = teamStaff
            .map(item => ({ item, bucket: staffSearchBucket(item, buckets) }))
            .filter(({ item, bucket }) => bucket && !isHiddenQaFixture(item)
                && teamSearchHaystack(item).includes(query) && staffMatchesTeamFilters(item));
        updateTeamFilterInfo({ mode: 'search', resultCount: results.length });
        renderTeamSearchResults(results.map(entry => entry.item), new Map(results.map(entry => [Number(entry.item.id), entry.bucket])));
        return;
    }

    const bucketStaff = teamStaff.filter(item => isStaffInPeopleBucket(item, activePeopleBucket) && !isHiddenQaFixture(item));
    const shown = sortTeamRows(bucketStaff.filter(staffMatchesTeamFilters), activePeopleBucket);
    updateTeamFilterInfo({
        mode: 'bucket',
        resultCount: shown.length,
        totalCount: bucketStaff.length,
        bucket: activePeopleBucket
    });
    renderTeamBucket(activePeopleBucket, shown, { totalCount: bucketStaff.length });
}

function updateTeamFilterInfo(context = {}) {
    const info = document.getElementById('teamFilterInfo');
    if (!info) return;
    if (context.mode === 'loading') {
        info.textContent = 'Завантаження…';
        return;
    }
    if (context.mode === 'error' || context.mode === 'restricted') {
        info.textContent = context.mode === 'restricted' ? 'Немає доступу' : 'Дані недоступні';
        return;
    }
    if (context.mode === 'empty') {
        info.textContent = 'Список порожній';
        return;
    }
    const count = Number(context.resultCount || 0);
    if (context.mode === 'search') {
        info.textContent = `Знайдено по всій команді: ${count}`;
        return;
    }
    const bucketTitle = peopleBucketTitle(context.bucket || activePeopleBucket);
    const total = Number(context.totalCount ?? count);
    info.textContent = count === total ? `${bucketTitle}: ${count}` : `${bucketTitle}: ${count} з ${total}`;
}

function renderTeamEmptyState({ state = 'empty', title = '', detail = '', reset = false, retry = false } = {}) {
    const role = state === 'error' || state === 'restricted' ? 'alert' : 'status';
    return `<div class="hr-people-empty hr-people-empty--${escapeHtml(state)}" role="${role}">
        <p class="hr-people-empty-title">${escapeHtml(title)}</p>
        ${detail && detail !== title ? `<p class="hr-people-empty-detail">${escapeHtml(detail)}</p>` : ''}
        ${reset ? '<button type="button" class="btn-secondary" data-team-reset>Скинути фільтри</button>' : ''}
        ${retry ? '<button type="button" class="btn-secondary hr-people-retry" data-team-retry>Повторити</button>' : ''}
    </div>`;
}

function renderTeamListHead(mode) {
    return `<div class="hr-team-head" aria-hidden="true">
        <span>ПІБ</span><span>Професія</span><span>${mode === 'search' ? 'Розділ' : 'Статус'}</span><span>Увага</span><span></span>
    </div>`;
}

function renderTeamList(staff, options = {}) {
    return `${renderTeamListHead(options.mode)}<div class="hr-people-results-grid hr-team-rows" role="list" aria-label="${escapeHtml(options.label || 'Команда')}">${renderTeamCards(staff, options)}</div>`;
}

function renderTeamBucket(bucketId, staff, { totalCount = staff.length } = {}) {
    const grid = document.getElementById('teamGrid');
    if (!grid) return;
    grid.className = 'hr-people-results';
    grid.dataset.peopleMode = 'bucket';
    grid.dataset.activeBucket = bucketId || '';
    grid.setAttribute('aria-busy', 'false');
    const title = peopleBucketTitle(bucketId);
    const createVisible = document.getElementById('hrCreateStaffBtn')?.hidden === false;
    grid.innerHTML = staff.length
        ? renderTeamList(staff, { mode: 'bucket', bucketId, label: title })
        : totalCount
            ? renderTeamEmptyState({ title: 'Нічого не знайдено', detail: 'Змініть фільтри або скиньте їх.', reset: true })
            : renderTeamEmptyState({
                title: `У розділі «${title}» поки нікого немає`,
                detail: bucketId === 'workers' && !createVisible ? '' : TEAM_EMPTY_BUCKET_HINTS[bucketId] || ''
            });
    initTeamDragAndDrop();
    syncHrNavActive('team', bucketId);
}

function renderTeamSearchResults(staff, sections = new Map()) {
    const grid = document.getElementById('teamGrid');
    if (!grid) return;
    grid.className = 'hr-people-results hr-people-results--search';
    grid.dataset.peopleMode = 'search';
    grid.dataset.activeBucket = activePeopleBucket || '';
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = staff.length
        ? renderTeamList(staff, { mode: 'search', sections, label: 'Результати пошуку' })
        : renderTeamEmptyState({ title: 'Нічого не знайдено', detail: 'Змініть запит або скиньте фільтри.', reset: true });
    initTeamDragAndDrop();
    syncHrNavActive('team', activePeopleBucket);
}

const TEAM_STATE_TITLES = {
    loading: 'Завантаження команди…',
    restricted: 'Немає доступу до команди',
    error: 'Не вдалося завантажити команду',
    empty: 'Список порожній'
};

function renderPeopleBucketState(message, state = 'empty') {
    const grid = document.getElementById('teamGrid');
    if (!grid) return;
    grid.className = 'hr-people-results';
    grid.dataset.peopleMode = state;
    grid.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');
    const buckets = visiblePeopleBuckets();
    const grouped = buckets.map(bucket => ({
        ...bucket,
        totalCount: state === 'empty' ? 0 : null
    }));
    updatePeopleNavCounts(grouped);
    updateTeamFilterInfo({ mode: state });
    const markup = renderTeamEmptyState({
        state,
        title: TEAM_STATE_TITLES[state] || TEAM_STATE_TITLES.empty,
        detail: state === 'loading' ? '' : message,
        retry: state === 'error'
    });
    grid.innerHTML = markup;
    grid.querySelector('[data-team-retry]')?.addEventListener('click', () => void loadTeam());
    if (!buckets.length) {
        syncHrNavActive('team', null);
        return;
    }
    if (!buckets.some(bucket => bucket.id === activePeopleBucket)) activePeopleBucket = firstVisiblePeopleBucketId();
    if (!activePeopleBucket) activePeopleBucket = firstVisiblePeopleBucketId();
    syncHrNavActive('team', activePeopleBucket);
}

window.setPeopleBucket = function(bucketId) {
    const nextBucket = normalizeVisiblePeopleBucket(bucketId);
    clearTeamSearchOnBucketChange(nextBucket);
    pendingPeopleBucket = null;
    activePeopleBucket = nextBucket;
    const hashTarget = activePeopleBucket ? hashForHrTarget('team', activePeopleBucket) : 'team';
    history.replaceState(null, '', hashTarget === 'team' ? window.location.pathname + '#team' : `${window.location.pathname}#${hashTarget}`);
    filterAndRenderTeam();
};

function teamUiStatus(tone, text) {
    if (window.HrTeamUi?.status) return window.HrTeamUi.status(tone, text);
    return `<span class="ht-status" data-tone="${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
}

function teamUiIcon(name) {
    return window.HrTeamUi?.icon ? window.HrTeamUi.icon(name) : '';
}

function teamUiDate(iso) {
    return window.HrTeamUi?.formatDate ? window.HrTeamUi.formatDate(iso) : formatStaffDateValue(iso);
}

function renderTeamStatusCell(staff, { mode, bucketId, sectionId } = {}) {
    const own = bucketForStaff(staff);
    const context = mode === 'search' ? (sectionId || own) : (bucketId || own);
    const terminated = staff.is_active === false;
    const date = teamTerminationDate(staff);
    let tone = TEAM_STATUS_BY_BUCKET[context]?.tone || 'muted';
    let text = mode === 'search' ? peopleBucketTitle(context) : (TEAM_STATUS_BY_BUCKET[context]?.text || peopleBucketTitle(context));
    let note = '';
    let hint = '';
    if (context === 'blacklist') {
        note = terminated ? 'Співпрацю завершено' : '';
        hint = staff.blacklist_reason ? `Причина: ${staff.blacklist_reason}` : '';
    } else if (context === 'dismissed') {
        note = date ? `з ${teamUiDate(date)}` : '';
        if (staffPoolStatus(staff) === 'blacklisted') note = [note, 'чорний список'].filter(Boolean).join(' · ');
        hint = staff.termination_reason ? `Причина: ${staff.termination_reason}` : '';
    }
    if (mode === 'search' && context !== 'dismissed' && terminated) note = 'Співпрацю завершено';
    if (!note && !terminated && context !== 'dismissed' && context !== 'blacklist') note = teamNextShiftText(staff);
    if (!TEAM_STATUS_BY_BUCKET[context]) tone = 'muted';
    if (!text) text = '—';
    return `${teamUiStatus(tone, text)}${note ? `<span class="hr-team-note">${escapeHtml(note)}</span>` : ''}${hint ? `<span class="hr-team-note hr-team-note--reason">${escapeHtml(hint)}</span>` : ''}`;
}

function renderTeamAttention(staff = {}) {
    const issues = staffTeamIssues(staff);
    if (!issues.length) return '';
    const id = Number(staff.id);
    const popId = `hrTeamAttention${id}`;
    const labels = issues.map(issue => issue.label);
    const label = `Увага: ${labels.join(', ')}`;
    const canOpenOnboarding = typeof canAccess === 'function' && canAccess('hr.staff.view');
    // Corporate onboarding and profession processes stay separate, as on the server summary.
    const assignment = staffOnboardingAssignment(staff);
    const professionSummary = staffProfessionOnboardingSummary(staff);
    const onboardingNote = assignment || professionSummary.activeCount
        ? `<small class="hr-team-onboarding-note">Корпоративний онбординг: ${escapeHtml(assignment ? onboardingStatusLabel(assignment.trainingStatus) : 'не стартував')}. ${escapeHtml(activeProfessionOnboardingLabel(professionSummary.activeCount))}</small>`
        : '';
    return `<div class="hr-team-pop hr-team-attention-pop">
        <button type="button" class="hr-team-attention" aria-haspopup="true" aria-expanded="false" aria-controls="${popId}" aria-label="${escapeHtml(label)}" title="${escapeHtml(labels.join('\n'))}" onclick="toggleTeamCardMenu(${id}, this)"><span class="ht-attention" aria-hidden="true">${issues.length}</span></button>
        <div id="${popId}" class="hr-team-overflow-menu hr-team-attention-menu" data-team-card-menu role="group" aria-label="${escapeHtml(label)}" hidden>
            <p class="hr-team-menu-title">Потребує уваги</p>
            <ul class="hr-team-issue-list">${issues.map(issue => `<li data-issue="${escapeHtml(issue.id)}">${escapeHtml(issue.label)}</li>`).join('')}</ul>
            <div class="hr-team-menu-section">
                <button type="button" class="hr-team-menu-item hr-team-training" onclick="openTeamTraining(${id}, this)">${teamUiIcon('cap')}<span>Навчання</span></button>
                ${canOpenOnboarding ? `<button type="button" class="hr-team-menu-item hr-team-onboarding" onclick="openTeamOnboarding(${id}, this)">${teamUiIcon('target')}<span>Онбординг</span></button>${onboardingNote}` : ''}
            </div>
        </div>
    </div>`;
}

function openTeamTraining(staffId, button) {
    closeTeamCardMenus();
    button?.closest?.('.hr-team-pop')?.querySelector('[aria-controls]')?.focus?.({ preventScroll: true });
    openStaffTrainingReadiness(staffId);
}

function openTeamOnboarding(staffId, button) {
    closeTeamCardMenus();
    button?.closest?.('.hr-team-pop')?.querySelector('[aria-controls]')?.focus?.({ preventScroll: true });
    return window.openStaffOnboardingAssignment(staffId);
}

window.openTeamTraining = openTeamTraining;
window.openTeamOnboarding = openTeamOnboarding;

function renderTeamCardOverflowMenu(staff = {}) {
    if (!canManage) return '';
    const id = Number(staff.id);
    const safeName = escapeHtml(staff.name || '');
    const menuId = `hrTeamCardMenu${id}`;
    const move = canUseTeamWorkflow('move');
    const unavailable = move ? '' : `aria-disabled="true" aria-describedby="${menuId}Unavailable"`;
    const items = bucketForStaff(staff) === 'dismissed'
        ? `<button type="button" role="menuitem" class="hr-team-menu-item hr-team-return" ${move ? `onclick="returnStaffToTeam(${id}, this)"` : unavailable}>${teamUiIcon('undo')}<span>Повернути в команду</span></button>`
        : `<button type="button" role="menuitem" class="hr-team-menu-item hr-team-move" ${move ? `onclick="openStaffMoveMenu(${id}, this)"` : unavailable}>${teamUiIcon('repeat')}<span>Перемістити</span></button>
           ${move && staff.is_active !== false ? `<button type="button" role="menuitem" class="hr-team-menu-item hr-team-offboarding" onclick="openStaffOffboarding(${id}, this)">${teamUiIcon('briefcase')}<span>Завершити співпрацю</span></button>` : ''}`;
    return `<div class="hr-team-overflow hr-team-pop">
        <button type="button" class="hr-team-overflow-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="${menuId}" aria-label="Дії: ${safeName}" onclick="toggleTeamCardMenu(${id}, this)"><svg class="hr-team-overflow-icon" viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
        <div id="${menuId}" class="hr-team-overflow-menu" data-team-card-menu role="menu" aria-label="Дії: ${safeName}" hidden>
            <div class="hr-team-menu-section">${items}</div>
            ${move ? '' : `<small id="${menuId}Unavailable">Недоступно в цьому бізнесі або для вашої ролі.</small>`}
        </div>
    </div>`;
}

function teamPopTrigger(menu) {
    return menu?.closest('.hr-team-pop')?.querySelector('[aria-controls]') || null;
}

function closeTeamCardMenus(exceptMenu = null) {
    document.querySelectorAll('[data-team-card-menu]').forEach(menu => {
        if (exceptMenu && menu === exceptMenu) return;
        if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) menu.hidePopover();
        menu.hidden = true;
        menu.classList.remove('is-open');
        menu.closest('.hr-team-card')?.classList.remove('has-open-menu');
        menu.removeAttribute('style');
        teamPopTrigger(menu)?.setAttribute('aria-expanded', 'false');
    });
}

function ensureTeamCardMenuHandlers() {
    if (ensureTeamCardMenuHandlers.bound) return;
    ensureTeamCardMenuHandlers.bound = true;
    document.addEventListener('click', event => {
        if (event.target.closest?.('.hr-team-pop')) return;
        closeTeamCardMenus();
    });
    document.addEventListener('keydown', event => {
        const activeMenu = event.target?.closest?.('[data-team-card-menu]');
        if (activeMenu && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const items = [...activeMenu.querySelectorAll('button:not([disabled])')];
            const index = items.indexOf(document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
            return;
        }
        if (event.key !== 'Escape') return;
        const openMenu = activeMenu || document.querySelector('[data-team-card-menu].is-open');
        if (!openMenu) return;
        const activeTrigger = teamPopTrigger(openMenu);
        closeTeamCardMenus();
        if (activeMenu || openMenu.closest('.hr-team-pop')?.contains(document.activeElement)) {
            activeTrigger?.focus?.({ preventScroll: true });
        }
    });
    window.addEventListener('resize', () => closeTeamCardMenus());
    document.addEventListener('scroll', event => {
        if (event.target.closest?.('[data-team-card-menu]')) return;
        const menu = document.querySelector('[data-team-card-menu].is-open');
        const trigger = teamPopTrigger(menu);
        const rect = trigger?.getBoundingClientRect();
        // A queued scroll event from bringing the trigger into view may arrive
        // after the click. Close only when the anchor has actually moved.
        if (rect && (Math.abs(rect.left - Number(menu.dataset.anchorLeft)) > 1
            || Math.abs(rect.top - Number(menu.dataset.anchorTop)) > 1)) closeTeamCardMenus();
    }, true);
    document.addEventListener('focusin', event => {
        if (!event.target.closest?.('.hr-team-pop')) closeTeamCardMenus();
    });
}

function toggleTeamCardMenu(staffId, button) {
    const menu = button?.closest?.('.hr-team-pop')?.querySelector('[data-team-card-menu]');
    if (!menu) return;
    const willOpen = menu.hidden || !menu.classList.contains('is-open');
    closeTeamCardMenus(menu);
    menu.hidden = !willOpen;
    menu.classList.toggle('is-open', willOpen);
    button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    menu.closest('.hr-team-card')?.classList.toggle('has-open-menu', willOpen);
    if (!willOpen && typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) menu.hidePopover();
    if (willOpen) {
        menu.style.position = 'fixed';
        menu.style.visibility = 'hidden';
        if (typeof menu.showPopover === 'function') {
            menu.setAttribute('popover', 'manual');
            menu.showPopover();
        }
        const triggerRect = button.getBoundingClientRect();
        menu.dataset.anchorLeft = String(triggerRect.left);
        menu.dataset.anchorTop = String(triggerRect.top);
        const bounds = menu.getBoundingClientRect();
        const width = document.documentElement.clientWidth;
        const height = document.documentElement.clientHeight;
        const origin = typeof menu.showPopover === 'function' && menu.matches(':popover-open')
            ? { left: 0, top: 0 } : fixedMenuContainingBlockOrigin(menu);
        const left = Math.max(8, Math.min(triggerRect.right - bounds.width, width - bounds.width - 8));
        const top = triggerRect.bottom + bounds.height + 8 <= height ? triggerRect.bottom + 4
            : Math.max(8, triggerRect.top - bounds.height - 4);
        menu.style.left = `${Math.round(left - origin.left)}px`;
        menu.style.top = `${Math.round(top - origin.top)}px`;
        menu.style.right = 'auto';
        menu.style.visibility = '';
        const firstItem = menu.querySelector('button');
        window.requestAnimationFrame?.(() => firstItem?.focus?.({ preventScroll: true }));
    }
}

// TEAM-005: after a staff card save, re-render only that person's list row from
// teamStaff instead of reloading the whole team.
function refreshStaffTeamCard(staffId) {
    const id = Number(staffId);
    const staff = teamStaff.find(item => Number(item.id) === id);
    const grid = document.getElementById('teamGrid');
    const card = grid?.querySelector(`.hr-team-card[data-staff-id="${id}"]`);
    if (!staff || !card) return false;
    const search = grid.dataset.peopleMode === 'search';
    if (search || teamFiltersActive() || bucketForStaff(staff) !== card.dataset.currentBucket) {
        filterAndRenderTeam();
        return true;
    }
    const template = document.createElement('template');
    template.innerHTML = renderTeamCards([staff], { mode: 'bucket', bucketId: grid.dataset.activeBucket }).trim();
    const next = template.content.firstElementChild;
    if (!next) return false;
    card.replaceWith(next);
    initTeamDragAndDrop();
    return true;
}

function renderTeamCards(staff, options = {}) {
    ensureTeamCardMenuHandlers();
    const canOpenProfile = canManage || (window.CrmBusinessContext?.current?.() === 'event_genix'
        && canUseHrCapability('hr.staff.view') && canUseHrCapability('hr.staff.profile.edit'));
    return staff.map(s => {
        const id = Number(s.id);
        const bucketId = bucketForStaff(s);
        const sectionId = options.sections?.get(id) || bucketId;
        const avatar = renderPersonAvatar(s.profile_avatar_url || s.photo_url || s.photoUrl, s.name);
        const secondary = staffSecondaryProfessions(s).filter(key => key !== normalizeProfessionKey(s.role_type));
        const secondaryTitles = secondary.map(key => professionTitle(key) || key);
        const primaryRole = normalizeProfessionKey(s.role_type)
            ? staffTeamPrimaryProfessionLabel(s)
            : (staffTeamLegacyPositionMeta(s) || staffTeamPrimaryProfessionLabel(s));
        const safeName = escapeHtml(s.name);
        const roleId = `hrTeamRowRole${id}`;
        const statusId = `hrTeamRowStatus${id}`;
        const nameNode = canOpenProfile
            ? `<button type="button" class="hr-team-open" onclick="openStaffEdit(${id}, { trigger: this })" aria-describedby="${roleId} ${statusId}"><span class="hr-team-name">${safeName}</span></button>`
            : `<span class="hr-team-name">${safeName}</span>`;
        const avatarNode = `<div class="hr-team-avatar" aria-hidden="true"${s.color ? ` style="--hr-team-avatar-tone:${escapeHtml(s.color)}"` : ''}>${avatar}</div>`;
        const secondaryNode = secondary.length
            ? `<span class="hr-team-more" title="${escapeHtml(secondaryTitles.join(', '))}">+${secondary.length}<span class="hr-team-sr">: ${escapeHtml(secondaryTitles.join(', '))}</span></span>`
            : '';
        const sectionAttr = options.mode === 'search' ? ` data-card-bucket="${escapeHtml(sectionId)}"` : '';

        return `<article class="hr-team-card${s.is_active === false ? ' inactive' : ''}" role="listitem" data-staff-id="${id}" data-current-bucket="${escapeHtml(bucketId)}"${sectionAttr} draggable="${canManage ? 'true' : 'false'}">
            <div class="hr-team-cell hr-team-person">
                ${avatarNode}
                ${nameNode}
            </div>
            <div class="hr-team-cell hr-team-role" id="${roleId}"><span class="hr-team-role-main">${escapeHtml(primaryRole)}</span>${secondaryNode}</div>
            <div class="hr-team-cell hr-team-status" id="${statusId}">${renderTeamStatusCell(s, { mode: options.mode, bucketId: options.bucketId, sectionId })}</div>
            <div class="hr-team-cell hr-team-attention-cell">${renderTeamAttention(s)}</div>
            <div class="hr-team-cell hr-team-card-actions">${renderTeamCardOverflowMenu(s)}</div>
        </article>`;
    }).join('');
}

function buildStaffMovePayload(staff = {}, targetBucket = 'workers', targetRole = '', reason = '') {
    const currentPrimary = normalizeProfessionKey(staff.role_type);
    const currentSecondary = staffSecondaryProfessions(staff);
    const body = {};
    if (targetBucket === 'reserve') {
        body.hr_pool_status = 'reserve';
        body.blacklist_reason = null;
        return body;
    }
    if (targetBucket === 'blacklist') {
        body.hr_pool_status = 'blacklisted';
        body.blacklist_reason = String(reason || staff.blacklist_reason || '').trim();
        return body;
    }
    if (targetBucket === 'interns') {
        body.hr_pool_status = 'core';
        body.blacklist_reason = null;
        body.role_type = 'intern';
        body.secondary_professions = normalizeProfessionList([
            currentPrimary && currentPrimary !== 'intern' ? currentPrimary : '',
            ...currentSecondary
        ], ['intern']);
        return body;
    }
    const nextPrimary = normalizeProfessionKey(targetRole) || preferredWorkerRoleForStaff(staff);
    body.hr_pool_status = 'core';
    body.blacklist_reason = null;
    if (isInternStaff(staff)) {
        body.role_type = nextPrimary;
        body.secondary_professions = normalizeProfessionList(
            currentSecondary.filter(key => key !== 'intern'),
            [nextPrimary]
        );
    }
    return body;
}

function formatStaffDeleteItems(items = [], emptyText = 'немає') {
    if (!Array.isArray(items) || !items.length) return emptyText;
    return items.map(item => `${item.label}: ${Number(item.count || 0)}`).join('; ');
}

const pendingStaffDeletions = new Set();

async function deleteStaffProfile(staffId) {
    if (!canManage) {
        showNotification('Видалення працівників доступне тільки HR/керівникам', 'error');
        return;
    }
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (!staff) return;
    const context = teamAccessContext();
    const requestSeq = teamLoadRequestSeq;
    const isCurrent = () => context === teamAccessContext() && requestSeq === teamLoadRequestSeq && canManage;
    const operationKey = JSON.stringify([context, Number(staffId)]);
    if (pendingStaffDeletions.has(operationKey)) return;
    pendingStaffDeletions.add(operationKey);
    const buttons = document.querySelectorAll(`[data-delete-staff-id="${Number(staffId)}"]`);
    buttons.forEach(button => {
        if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent;
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        button.textContent = 'Дія виконується…';
    });
    try {

    let readiness;
    try {
        readiness = await hrFetch(`/staff/${staffId}/delete-readiness`);
    } catch {
        if (isCurrent()) showNotification('Не вдалося перевірити можливість видалення. Перевірте з’єднання та спробуйте ще раз.', 'error');
        return;
    }
    if (!isCurrent()) return;
    if (!readiness?.success) {
        showNotification(readiness?.error || 'Не вдалося перевірити можливість видалення', 'error');
        return;
    }
    const data = readiness.data || {};
    if (!data.can_delete) {
        const blockers = formatStaffDeleteItems(data.blockers, 'немає');
        if (typeof confirmModal === 'function') {
            await confirmModal(
                `Картку "${staff.name}" не можна видалити.\n\nЗвʼязані записи: ${blockers}.\n\nДля реальної людини завершіть співпрацю. Для дубля спершу приберіть або перенесіть звʼязки.`,
                { type: 'warning', okText: 'Зрозуміло', cancelText: 'Закрити' }
            );
        } else {
            showNotification('Є звʼязані записи. Видалення заблоковано.', 'warning');
        }
        return;
    }

    const cleanup = formatStaffDeleteItems(data.cleanup, 'службових записів немає');
    const result = await formModal(`Видалити дубль · ${staff.name}`, [
        {
            key: 'confirmation',
            label: 'Введіть ТАК для підтвердження',
            placeholder: 'ТАК',
            required: true,
            hint: `Лише для дубля. Картку не можна буде відновити. Разом з нею буде видалено: ${cleanup}.`
        },
        {
            key: 'reason',
            label: 'Причина',
            type: 'textarea',
            placeholder: 'Наприклад: дубль картки працівника'
        }
    ], {
        type: 'danger',
        okText: 'Видалити дубль',
        cancelText: 'Скасувати',
        closeOnBackdrop: false
    });
    if (!result || !isCurrent()) return;
    if (String(result.confirmation || '').trim() !== 'ТАК') {
        showNotification('Видалення скасовано: потрібно ввести рівно ТАК', 'warning');
        return;
    }

    let response;
    try {
        response = await hrFetch(`/staff/${staffId}`, {
            method: 'DELETE',
            body: { confirmation: 'ТАК', reason: result.reason || 'duplicate_cleanup' }
        });
    } catch {
        if (!isCurrent()) return;
        let check;
        try { check = await hrFetch(`/staff/${staffId}`); } catch {}
        if (!isCurrent()) return;
        if (check?.status === 404) {
            showNotification('Картку не знайдено після втрати відповіді. Оновлюємо список.', 'warning');
            await loadTeam();
            await refreshHrOperationalViews();
        } else if (check?.success) {
            showNotification('Відповідь на видалення втрачено. Картка ще доступна; перевірте її перед повторною дією.', 'warning');
        } else {
            showNotification('Відповідь на видалення втрачено. Не вдалося перевірити стан картки; оновіть список перед повторною дією.', 'error');
        }
        return;
    }
    if (!isCurrent()) return;
    if (!response?.success) {
        const blockers = response?.data?.blockers ? `: ${formatStaffDeleteItems(response.data.blockers)}` : '';
        showNotification((response?.error || 'Не вдалося видалити працівника') + blockers, 'error');
        return;
    }
    showNotification(`Працівника ${staff.name} видалено`, 'success');
    await loadTeam();
    await refreshHrOperationalViews();
    } finally {
        pendingStaffDeletions.delete(operationKey);
        if (context === teamAccessContext()) {
            document.querySelectorAll(`[data-delete-staff-id="${Number(staffId)}"]`).forEach(button => {
                button.disabled = false;
                button.removeAttribute('aria-busy');
                button.textContent = button.dataset.idleLabel || 'Видалити дубль';
                delete button.dataset.idleLabel;
            });
        }
    }
}

window.deleteStaffProfile = deleteStaffProfile;

function focusStaffDocumentsPanel() {
    const panel = document.getElementById('editStaffDocumentsPanel');
    if (!panel) return;
    activateStaffProfileTab('resources').then(() => window.setTimeout(() => {
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        panel.classList.add('is-attention');
        // Open the add form first so the file field exists and can take focus.
        const opened = canManage && typeof setStaffDocsAddOpen === 'function'
            && setStaffDocsAddOpen('documents', true, { focusId: 'editDocumentFile' });
        if (!opened) document.getElementById('editDocumentFile')?.focus?.({ preventScroll: true });
        window.setTimeout(() => panel.classList.remove('is-attention'), 1800);
    }, 100));
}

function canUseTeamWorkflow(operation) {
    return canManage && teamLoadState.context === teamAccessContext()
        && teamLoadState.workflows?.[operation] === true;
}

async function openStaffDocuments(staffId) {
    if (!canUseTeamWorkflow('documents')) {
        showNotification('Документи доступні лише HR і керівникам', 'error');
        return;
    }
    await openStaffEdit(Number(staffId), { focus: 'documents' });
}

window.openStaffDocuments = openStaffDocuments;

async function openStaffOffboarding(staffId, button) {
    if (!canUseTeamWorkflow('move')) return false;
    const trigger = button?.closest?.('.hr-team-overflow')?.querySelector('.hr-team-overflow-trigger') || button;
    closeTeamCardMenus();
    trigger?.focus?.({ preventScroll: true });
    await openStaffEdit(staffId, { focus: 'offboarding', trigger });
    return true;
}

const pendingStaffMoves = new Set();

async function runStaffMove(staffId, chooseDestination, button = null) {
    if (!canUseTeamWorkflow('move')) {
        showNotification('Переміщення недоступне в цьому бізнесі або для вашої ролі.', 'error');
        return false;
    }
    const context = teamAccessContext();
    const generation = teamLoadRequestSeq;
    const current = () => context === teamAccessContext() && generation === teamLoadRequestSeq;
    const key = JSON.stringify([context, staffId]);
    if (pendingStaffMoves.has(key)) return false;
    pendingStaffMoves.add(key);
    if (button) button.disabled = true;
    let placementSaved = false;
    try {
        const latest = await hrFetch(`/staff/${staffId}`);
        if (!current()) return false;
        const staff = latest?.data;
        if (!latest?.success || staff?.profile_revision == null) {
            showNotification(latest?.error || 'Не вдалося завантажити актуальну картку. Повторіть спробу.', 'error');
            return false;
        }
        const currentBucket = bucketForStaff(staff);
        const destination = await chooseDestination(staff, currentBucket);
        if (!destination || !current()) return false;
        const { targetBucket, targetRole, reason } = destination;
        if (targetBucket === 'dismissed') {
            return currentBucket !== 'dismissed' && await openStaffOffboarding(staffId, button);
        }
        if (!staffMoveTargetOptions(currentBucket).some(option => option.value === targetBucket)) return false;
        if (targetBucket === 'blacklist' && !String(reason || staff.blacklist_reason || '').trim()) {
            showNotification('Для чорного списку потрібно вказати причину', 'error');
            return false;
        }
        const data = await hrFetch(`/staff/${staffId}`, {
            method: 'PUT',
            headers: { 'X-Staff-Profile-Revision': String(staff.profile_revision) },
            body: buildStaffMovePayload(staff, targetBucket, targetRole, reason)
        });
        if (!current()) return false;
        if (!data?.success) {
            showNotification(data?.error || 'Не вдалося перемістити працівника', 'error');
            return false;
        }
        placementSaved = true;
        if (currentBucket === 'dismissed') {
            const activation = await hrFetch(`/staff/${staffId}/status`, {
                method: 'PUT',
                headers: { 'X-Staff-Profile-Revision': String(data.data?.profile_revision ?? '') },
                body: { is_active: true }
            });
            if (!current()) return false;
            if (!activation?.success) {
                showNotification(`Розділ збережено, але працівника не активовано. ${activation?.error || 'Перевірте картку.'}`, 'warning');
                await loadTeam();
                return false;
            }
            if (activation.account_reactivation_blocked) {
                showNotification('Працівника активовано. Для відновлення CRM-акаунта зверніться до адміністратора.', 'warning');
            }
        }
        activePeopleBucket = normalizeVisiblePeopleBucket(targetBucket);
        showNotification(`Переміщено в «${HR_TEAM_MOVE_TARGETS.find(item => item.id === targetBucket)?.label || targetBucket}»`, 'success');
        await loadTeam();
        if (context === teamAccessContext()) await refreshHrOperationalViews();
        return true;
    } catch {
        if (current()) {
            showNotification(placementSaved
                ? 'Розділ збережено. Перевірте активність працівника після відновлення з’єднання.'
                : 'Не вдалося підтвердити переміщення. Перевірте картку перед повторною спробою.', 'warning');
            await loadTeam();
        }
        return false;
    } finally {
        pendingStaffMoves.delete(key);
        if (button) button.disabled = false;
    }
}

async function openStaffMoveMenu(staffId, button, fixedTarget = '') {
    return runStaffMove(Number(staffId), async (staff, currentBucket) => {
        const returning = currentBucket === 'dismissed';
        const targetOptions = staffMoveTargetOptions(currentBucket, { includeDismissal: !fixedTarget })
            .filter(option => !fixedTarget || option.value === fixedTarget);
        if (!targetOptions.length) return null;
        if (targetOptions[0].value === 'dismissed') {
            targetOptions.unshift({ value: '', label: 'Оберіть дію' });
        }
        const needsProfession = isInternStaff(staff) && targetOptions.some(option => option.value === 'workers');
        if (needsProfession) await ensureProfessionsLoaded({ silent: true });
        return formModal(`${returning ? 'Повернути в команду' : 'Перемістити'}: ${staff.name}`, [
            { key: 'targetBucket', label: returning ? 'У який розділ' : 'Куди перемістити', type: 'select', required: true,
                defaultValue: targetOptions[0].value, options: targetOptions },
            ...(needsProfession ? [{
                key: 'targetRole', label: 'Основна професія', type: 'select', required: true,
                defaultValue: preferredWorkerRoleForStaff(staff), options: professionSelectOptionsForStaffMove(staff),
                visibleWhen: values => values.targetBucket === 'workers'
            }] : []),
            { key: 'moveImpact', type: 'dynamicNote',
                render: values => HR_TEAM_MOVE_TARGETS.find(target => target.id === values.targetBucket)?.hint },
            { key: 'reason', label: 'Причина для чорного списку', type: 'textarea',
                defaultValue: staff.blacklist_reason || '', required: true,
                visibleWhen: values => values.targetBucket === 'blacklist' }
        ], {
            icon: typeof HrTeamUi !== 'undefined' ? HrTeamUi.icon(returning ? 'undo' : 'repeat') : '',
            type: 'info',
            okText: returning ? 'Повернути' : 'Перемістити',
            okTextForValues: values => values.targetBucket === 'dismissed' ? 'Завершити співпрацю' : (returning ? 'Повернути' : 'Перемістити'),
            className: 'hr-staff-move-modal'
        });
    }, button);
}

window.openStaffMoveMenu = openStaffMoveMenu;

// TEAM-020: explicit way back from the archive; the move itself is the existing runStaffMove.
async function returnStaffToTeam(staffId, button) {
    const trigger = teamPopTrigger(button?.closest?.('[data-team-card-menu]')) || button;
    closeTeamCardMenus();
    trigger?.focus?.({ preventScroll: true });
    return openStaffMoveMenu(Number(staffId), trigger);
}

window.returnStaffToTeam = returnStaffToTeam;

async function moveStaffToBucket(staffId, targetBucket) {
    if (targetBucket === 'dismissed') {
        showNotification('Щоб завершити співпрацю, відкрийте меню «⋯» працівника.', 'warning');
        return false;
    }
    if (!targetBucket) return false;
    return openStaffMoveMenu(staffId, null, targetBucket);
}


function initTeamDragAndDrop() {
    const grid = document.getElementById('teamGrid');
    if (!grid || !canUseTeamWorkflow('move')) return;
    const dropTargets = [
        ...grid.querySelectorAll('.hr-people-bucket'),
        ...document.querySelectorAll('.hr-tab[data-bucket]')
    ];
    const clearDropTargets = () => {
        dropTargets.forEach(bucket => bucket.classList.remove('is-drop-target'));
    };
    grid.querySelectorAll('.hr-team-card[draggable="true"]').forEach(card => {
        if (card.dataset.hrTeamDragBound === 'true') return;
        card.dataset.hrTeamDragBound = 'true';
        card.addEventListener('dragstart', event => {
            draggedTeamStaffId = card.dataset.staffId || null;
            card.classList.add('is-dragging');
            event.dataTransfer?.setData('text/plain', draggedTeamStaffId || '');
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        });
        card.addEventListener('dragend', () => {
            draggedTeamStaffId = null;
            card.classList.remove('is-dragging');
            clearDropTargets();
        });
    });
    dropTargets.forEach(bucket => {
        if (bucket.dataset.hrTeamDropBound === 'true') return;
        bucket.dataset.hrTeamDropBound = 'true';
        bucket.addEventListener('dragover', event => {
            if (!draggedTeamStaffId) return;
            event.preventDefault();
            bucket.classList.add('is-drop-target');
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        });
        bucket.addEventListener('dragleave', event => {
            if (bucket.contains(event.relatedTarget)) return;
            bucket.classList.remove('is-drop-target');
        });
        bucket.addEventListener('drop', async event => {
            event.preventDefault();
            bucket.classList.remove('is-drop-target');
            const staffId = draggedTeamStaffId || event.dataTransfer?.getData('text/plain');
            draggedTeamStaffId = null;
            if (!staffId) return;
            await moveStaffToBucket(staffId, bucket.dataset.peopleBucket || bucket.dataset.bucket);
        });
    });
}
