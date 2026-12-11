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
    try {
        const response = await apiFetchWithAuthRetry('/api/staff/import-excel/access');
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

function prepareHrStaffCreation(button, dialog, form) {
    mountNewStaffFields(document.getElementById('hrCreateStaffFields'), 'hrCreateStaff',
        ['FamilyName', 'GivenName', 'Phone', 'Department', 'Position', 'HireDate', 'Address']);
    const status = document.getElementById('hrCreateStaffStatus');
    const placement = document.getElementById('hrCreateStaffSchedulePlacement');
    const submit = form.querySelector('[type="submit"]');
    const cancel = document.getElementById('hrCreateStaffCancel');
    const department = form.elements.department;
    const position = form.elements.position;
    position.setAttribute('aria-describedby', placement.id);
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

function filterAndRenderTeam() {
    if (teamLoadState.context && teamLoadState.context !== teamAccessContext()) {
        invalidateTeamContext();
        return;
    }
    if (!['success', 'empty'].includes(teamLoadState.status)) {
        renderPeopleBucketState(teamLoadState.message || 'Завантаження команди...',
            teamLoadState.status === 'idle' ? 'loading' : teamLoadState.status);
        return;
    }
    const buckets = visiblePeopleBuckets();
    const grouped = buckets.map(bucket => ({
        ...bucket,
        totalCount: teamStaff.filter(item => isStaffInPeopleBucket(item, bucket.id)).length
    }));
    updatePeopleNavCounts(grouped);

    if (!buckets.length) {
        updateTeamFilterInfo({ mode: 'empty', resultCount: 0, totalCount: 0 });
        renderPeopleBucketState('Немає доступних списків команди для цієї ролі', 'empty');
        return;
    }

    if (pendingPeopleBucket) {
        activePeopleBucket = normalizeVisiblePeopleBucket(pendingPeopleBucket);
        pendingPeopleBucket = null;
    }
    activePeopleBucket = normalizeVisiblePeopleBucket(activePeopleBucket);
    const activeStaff = teamStaff.filter(item => isStaffInPeopleBucket(item, activePeopleBucket));
    const query = normalizeSearchText(document.getElementById('teamSearch')?.value);

    if (query) {
        const results = activeStaff.filter(item => teamSearchHaystack(item).includes(query));
        updateTeamFilterInfo({
            mode: 'search',
            resultCount: results.length,
            totalCount: activeStaff.length,
            bucket: activePeopleBucket
        });
        renderTeamSearchResults(results);
        return;
    }

    updateTeamFilterInfo({
        mode: 'bucket',
        resultCount: activeStaff.length,
        totalCount: activeStaff.length,
        bucket: activePeopleBucket
    });
    renderTeamBucket(activePeopleBucket, activeStaff);
}

function updateTeamFilterInfo(context = {}) {
    const info = document.getElementById('teamFilterInfo');
    if (!info) return;
    if (context.mode === 'loading') {
        info.textContent = 'Завантаження…';
        return;
    }
    if (context.mode === 'error' || context.mode === 'restricted') {
        info.textContent = context.mode === 'restricted' ? 'Доступ обмежено' : 'Дані недоступні';
        return;
    }
    if (context.mode === 'empty') {
        info.textContent = 'Список порожній';
        return;
    }
    const count = Number(context.resultCount || 0);
    const bucketTitle = peopleBucketTitle(context.bucket || activePeopleBucket);
    if (context.mode === 'search') {
        info.textContent = `${bucketTitle}: ${count} знайдено`;
        return;
    }
    info.textContent = `${bucketTitle}: ${count}`;
}

function renderTeamBucket(bucketId, staff) {
    const grid = document.getElementById('teamGrid');
    if (!grid) return;
    grid.className = 'hr-people-results';
    grid.dataset.peopleMode = 'bucket';
    grid.dataset.activeBucket = bucketId || '';
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = staff.length
        ? `<div class="hr-people-results-grid">${renderTeamCards(staff)}</div>`
        : `<div class="hr-people-empty">Список "${escapeHtml(peopleBucketTitle(bucketId))}" порожній</div>`;
    initTeamDragAndDrop();
    syncHrNavActive('team', bucketId);
}

function renderTeamSearchResults(staff) {
    const grid = document.getElementById('teamGrid');
    if (!grid) return;
    grid.className = 'hr-people-results hr-people-results--search';
    grid.dataset.peopleMode = 'search';
    grid.dataset.activeBucket = activePeopleBucket || '';
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = staff.length
        ? `<div class="hr-people-results-grid">${renderTeamCards(staff, { showBucketBadge: true, bucketId: activePeopleBucket })}</div>`
        : '<div class="hr-people-empty">Нічого не знайдено в цій категорії. Змініть запит.</div>';
    initTeamDragAndDrop();
    syncHrNavActive('team', activePeopleBucket);
}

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
    const retry = state === 'error'
        ? '<button type="button" class="hr-people-retry" data-team-retry>Повторити</button>'
        : '';
    const role = state === 'error' || state === 'restricted' ? 'alert' : 'status';
    if (!buckets.length) {
        const emptyMessage = state === 'empty' ? 'Немає доступних списків команди для цієї ролі' : message;
        grid.innerHTML = `<div class="hr-people-empty hr-people-empty--${escapeHtml(state)}" role="${role}">${escapeHtml(emptyMessage)}${retry}</div>`;
        grid.querySelector('[data-team-retry]')?.addEventListener('click', () => void loadTeam());
        syncHrNavActive('team', null);
        return;
    }
    if (!buckets.some(bucket => bucket.id === activePeopleBucket)) activePeopleBucket = firstVisiblePeopleBucketId();
    if (!activePeopleBucket) activePeopleBucket = firstVisiblePeopleBucketId();
    grid.innerHTML = `<div class="hr-people-empty hr-people-empty--${escapeHtml(state)}" role="${role}">${escapeHtml(message)}${retry}</div>`;
    grid.querySelector('[data-team-retry]')?.addEventListener('click', () => void loadTeam());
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

function renderTeamCardStatusChips(staff = {}, bucketBadge = '') {
    const chips = [];
    const poolStatus = staffPoolStatus(staff);
    const profile = staffProfileCompleteness(staff);
    if (bucketBadge) chips.push(bucketBadge);
    if (staff.is_active === false) {
        chips.push('<span class="hr-team-status-chip is-muted">Звільнений</span>');
    }
    if (poolStatus === 'blacklisted') {
        chips.push('<span class="hr-team-status-chip is-danger">Чорний список</span>');
    } else if (staff.is_active !== false && poolStatus === 'reserve') {
        chips.push('<span class="hr-team-status-chip is-info">Резерв</span>');
    }
    chips.push(`<span class="hr-team-status-chip is-info">${staffHasCrmAccount(staff) ? 'CRM прив’язано' : 'CRM не привʼязано'}</span>`);
    if (!staffHasProfilePhoto(staff) && chips.length < 3) {
        chips.push('<span class="hr-team-status-chip is-muted" title="Фото можна додати у картці співробітника">Без фото профілю</span>');
    }
    if (!staffHasFaceDescriptor(staff) && chips.length < 3) {
        chips.push('<span class="hr-team-status-chip is-muted" title="Додається через модуль Камера / Check-in">Без Face ID</span>');
    }
    if (!staffHasStructureLink(staff) && chips.length < 3) {
        chips.push('<span class="hr-team-status-chip is-muted">Без структури</span>');
    }
    if (chips.length < 3) {
        const tone = profile.percent >= 85 ? 'is-ok' : profile.percent >= 55 ? 'is-info' : 'is-warn';
        chips.push(`<span class="hr-team-status-chip ${tone}" title="Заповнення профілю — окрема метрика від навчання та lifecycle.">Заповнення ${profile.done}/${profile.total}</span>`);
    }
    return chips.slice(0, 3).join('');
}

function renderTeamTrainingCompact(staff = {}) {
    const readiness = staffTrainingReadiness(staff);
    const tone = trainingTone(readiness.percent, readiness.total);
    const label = readiness.total
        ? `${readiness.completed}/${readiness.total} · ${readiness.percent}%`
        : '0 чек-листів';
    return `<button type="button" class="hr-team-training-compact ${tone}" onclick="openStaffTrainingReadiness(${Number(staff.id)})" aria-label="Навчання ${escapeHtml(staff.name || '')}: ${escapeHtml(label)}">
        <span>Навчання</span>
        <b>${escapeHtml(label)}</b>
        <i aria-hidden="true"><em style="width:${readiness.total ? readiness.percent : 0}%"></em></i>
    </button>`;
}

function renderTeamOnboardingCompact(staff = {}) {
    const assignment = staffOnboardingAssignment(staff);
    const professionSummary = staffProfessionOnboardingSummary(staff);
    if (!assignment && !professionSummary.activeCount) return '';
    const hasResponsible = Boolean(assignment?.responsibleUserId);
    const status = assignment ? onboardingStatusLabel(assignment.trainingStatus) : 'корпоративний процес не стартував';
    const label = assignment
        ? (hasResponsible ? assignment.responsibleName : 'Відповідального немає')
        : 'Не стартував';
    const percent = assignment ? assignment.percent : 0;
    const professionLabel = activeProfessionOnboardingLabel(professionSummary.activeCount);
    const content = `<span>Корпоративний онбординг</span><b>${escapeHtml(label)}</b><small>${escapeHtml(status)}</small><small class="hr-team-onboarding-profession-count">${escapeHtml(professionLabel)}</small><i aria-hidden="true"><em style="width:${percent}%"></em></i>`;
    if (typeof canAccess !== 'function' || !canAccess('hr.staff.view')) return `<div class="hr-team-onboarding-compact">${content}</div>`;
    return `<button type="button" class="hr-team-onboarding-compact" onclick="openStaffOnboardingAssignment(${Number(staff.id)})" aria-label="Корпоративний онбординг ${escapeHtml(staff.name || '')}: ${escapeHtml(label)}; ${escapeHtml(professionLabel)}">${content}</button>`;
}

function renderTeamCardOverflowMenu(staff = {}) {
    const id = Number(staff.id);
    const safeName = escapeHtml(staff.name || '');
    const menuId = `hrTeamCardMenu${id}`;
    const accountItems = canLinkAccounts()
        ? (staff.has_account
            ? `<button type="button" role="menuitem" class="hr-team-menu-item" onclick="openAccountForStaff(${id}, this)">CRM-акаунт</button>`
            : `<button type="button" role="menuitem" class="hr-team-menu-item" onclick="openAccountLinkForStaff(${id}, this)">Прив'язати CRM</button>`)
        : '';
    const createAccountItem = !staff.has_account && canRunAccountOnboarding()
        ? `<button type="button" role="menuitem" class="hr-team-menu-item" onclick="openAccountCreateForStaff(${id}, this)">Створити CRM</button>`
        : '';
    const documents = canUseTeamWorkflow('documents');
    const move = canUseTeamWorkflow('move');
    const manageItems = canManage
        ? `<button type="button" role="menuitem" class="hr-team-menu-item hr-team-document" data-ui-contract="hr-staff-document-paperclip" ${documents ? `onclick="openStaffDocuments(${id})"` : `aria-disabled="true" aria-describedby="${menuId}Unavailable"`}>Документи</button>
           <button type="button" role="menuitem" class="hr-team-menu-item hr-team-move" ${move ? `onclick="openStaffMoveMenu(${id}, this)"` : `aria-disabled="true" aria-describedby="${menuId}Unavailable"`}>Перемістити</button>
           ${documents && move ? '' : `<small id="${menuId}Unavailable">Деякі дії недоступні в цьому бізнесі або для вашої ролі.</small>`}`
        : '';
    const actionSection = [accountItems, createAccountItem, manageItems].filter(Boolean).join('');
    const dangerSection = canManage
        ? `<div class="hr-team-menu-section hr-team-menu-section--danger">
                ${move && staff.is_active !== false ? `<button type="button" role="menuitem" class="hr-team-menu-item hr-team-offboarding" onclick="openStaffOffboarding(${id}, this)">Звільнити</button>` : ''}
                <small>Повне видалення — тільки для дубля.</small>
                <button type="button" role="menuitem" class="hr-team-menu-item hr-team-delete" data-delete-staff-id="${id}" ${pendingStaffDeletions.has(JSON.stringify([teamAccessContext(), id])) ? 'disabled aria-busy="true"' : ''} onclick="deleteStaffProfile(${id})">${pendingStaffDeletions.has(JSON.stringify([teamAccessContext(), id])) ? 'Дія виконується…' : 'Видалити назавжди'}</button>
           </div>`
        : '';
    if (!actionSection && !dangerSection) return '';
    return `<div class="hr-team-overflow">
        <button type="button" class="hr-team-overflow-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="${menuId}" aria-label="Дії: ${safeName}" onclick="toggleTeamCardMenu(${id}, this)"><svg class="hr-team-overflow-icon" viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
        <div id="${menuId}" class="hr-team-overflow-menu" data-team-card-menu role="menu" hidden>
            ${actionSection ? `<div class="hr-team-menu-section">${actionSection}</div>` : ''}
            ${dangerSection}
        </div>
    </div>`;
}

function closeTeamCardMenus(exceptMenu = null) {
    document.querySelectorAll('[data-team-card-menu]').forEach(menu => {
        if (exceptMenu && menu === exceptMenu) return;
        if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) menu.hidePopover();
        menu.hidden = true;
        menu.classList.remove('is-open');
        menu.closest('.hr-team-card')?.classList.remove('has-open-menu');
        menu.removeAttribute('style');
        const trigger = menu.closest('.hr-team-overflow')?.querySelector('.hr-team-overflow-trigger');
        trigger?.setAttribute('aria-expanded', 'false');
    });
}

function ensureTeamCardMenuHandlers() {
    if (ensureTeamCardMenuHandlers.bound) return;
    ensureTeamCardMenuHandlers.bound = true;
    document.addEventListener('click', event => {
        if (event.target.closest?.('.hr-team-overflow')) return;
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
        const activeTrigger = activeMenu?.closest('.hr-team-overflow')?.querySelector('.hr-team-overflow-trigger');
        closeTeamCardMenus();
        activeTrigger?.focus?.({ preventScroll: true });
    });
    window.addEventListener('resize', () => closeTeamCardMenus());
    document.addEventListener('scroll', event => {
        if (event.target.closest?.('[data-team-card-menu]')) return;
        const menu = document.querySelector('[data-team-card-menu].is-open');
        const trigger = menu?.closest('.hr-team-overflow')?.querySelector('.hr-team-overflow-trigger');
        const rect = trigger?.getBoundingClientRect();
        // A queued scroll event from bringing the trigger into view may arrive
        // after the click. Close only when the anchor has actually moved.
        if (rect && (Math.abs(rect.left - Number(menu.dataset.anchorLeft)) > 1
            || Math.abs(rect.top - Number(menu.dataset.anchorTop)) > 1)) closeTeamCardMenus();
    }, true);
    document.addEventListener('focusin', event => {
        if (!event.target.closest?.('.hr-team-overflow')) closeTeamCardMenus();
    });
}

function toggleTeamCardMenu(staffId, button) {
    const menu = button?.closest?.('.hr-team-overflow')?.querySelector('[data-team-card-menu]');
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

// TEAM-005: after a staff card save, re-render only that person's list card from
// teamStaff instead of reloading the whole team.
function refreshStaffTeamCard(staffId) {
    const id = Number(staffId);
    const staff = teamStaff.find(item => Number(item.id) === id);
    const grid = document.getElementById('teamGrid');
    const card = grid?.querySelector(`.hr-team-card[data-staff-id="${id}"]`);
    if (!staff || !card) return false;
    if (bucketForStaff(staff) !== card.dataset.currentBucket) {
        filterAndRenderTeam();
        return true;
    }
    const badge = card.querySelector('[data-card-bucket]');
    const template = document.createElement('template');
    template.innerHTML = renderTeamCards([staff], {
        showBucketBadge: Boolean(badge),
        bucketId: badge?.dataset.cardBucket
    }).trim();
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
        const bucketId = bucketForStaff(s);
        const avatar = renderPersonAvatar(s.profile_avatar_url || s.photo_url || s.photoUrl, s.name);
        const secondary = staffSecondaryProfessions(s);
        const secondaryVisible = secondary.slice(0, 3);
        const secondaryChips = renderProfessionChips(secondaryVisible);
        const secondaryMore = secondary.length > secondaryVisible.length
            ? `<span class="hr-secondary-profession-chip is-more">+${secondary.length - secondaryVisible.length}</span>`
            : '';
        const poolStatus = s.hr_pool_status || 'core';
        const badgeBucketId = options.bucketId || bucketId;
        const bucketBadge = options.showBucketBadge
            ? `<span class="hr-team-bucket-badge" data-card-bucket="${escapeHtml(badgeBucketId)}">${escapeHtml(peopleBucketTitle(badgeBucketId))}</span>`
            : '';
        const dismissedMeta = s.is_active === false
            ? [
                s.termination_date ? `дата: ${formatStaffDateValue(s.termination_date)}` : '',
                s.termination_reason ? `причина: ${escapeHtml(s.termination_reason)}` : ''
            ].filter(Boolean).join(' · ')
            : '';
        const primaryRole = staffTeamPrimaryProfessionLabel(s);
        const legacyPosition = staffTeamLegacyPositionMeta(s);
        const profileClick = `openStaffEdit(${Number(s.id)}, { trigger: this })`;
        const safeName = escapeHtml(s.name);
        const avatarNode = `<div class="hr-team-avatar" aria-hidden="true" style="${s.color ? 'background:' + s.color + '30;color:' + s.color : ''}">${avatar}</div>`;
        const nameNode = canOpenProfile
            ? `<button type="button" class="hr-team-name-action" onclick="${profileClick}">${hrTodayActionIconSvg('profile')}<span class="hr-team-name">${safeName}</span></button>`
            : `<div class="hr-team-name">${safeName}</div>`;
        const profileTopAction = canOpenProfile
            ? `<button type="button" class="hr-team-open" onclick="${profileClick}" aria-label="Відкрити профіль: ${safeName}">Відкрити</button>`
            : '';
        const overflowMenu = renderTeamCardOverflowMenu(s);
        const cardActions = [profileTopAction, overflowMenu].filter(Boolean).join('');
        const statusChips = renderTeamCardStatusChips(s, bucketBadge);
        const onboardingCompact = renderTeamOnboardingCompact(s);

        return `<article class="hr-team-card ${s.is_active ? '' : 'inactive'}" data-staff-id="${Number(s.id)}" data-current-bucket="${escapeHtml(bucketId)}" draggable="${canManage ? 'true' : 'false'}">
            <div class="hr-team-card-head">
                ${avatarNode}
                <div class="hr-team-details">
                    <div class="hr-team-name-row">
                        <div class="hr-team-title-main">
                            ${nameNode}
                        </div>
                    </div>
                    <div class="hr-team-role">
                        <strong>${escapeHtml(primaryRole)}</strong>
                        ${legacyPosition ? `<span>${escapeHtml(legacyPosition)}</span>` : ''}
                    </div>
                    ${cardActions ? `<div class="hr-team-card-actions">${cardActions}</div>` : ''}
                </div>
            </div>
            <div class="hr-team-profession-area">
                ${secondaryChips ? secondaryChips.replace('</div>', `${secondaryMore}</div>`) : '<span class="hr-team-no-secondary">Додаткові професії не додані</span>'}
            </div>
            <div class="hr-team-status-row">
                ${statusChips}
            </div>
            ${renderTeamTrainingCompact(s)}
            ${onboardingCompact}
            ${dismissedMeta ? `<div class="hr-team-warning-note">Звільнення: ${dismissedMeta}</div>` : ''}
            ${poolStatus === 'blacklisted' && s.blacklist_reason ? `<div class="hr-team-warning-note">Причина: ${escapeHtml(s.blacklist_reason)}</div>` : ''}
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
    buttons.forEach(button => { button.disabled = true; button.setAttribute('aria-busy', 'true'); button.textContent = 'Дія виконується…'; });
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
                `Працівника "${staff.name}" не можна видалити назавжди.\n\nЗнайдені звʼязані записи: ${blockers}.\n\nДля реальної людини використовуйте завершення співпраці. Для дубля спершу приберіть або перенесіть звʼязки.`,
                { type: 'warning', okText: 'Зрозуміло', cancelText: 'Закрити' }
            );
        } else {
            showNotification('Є звʼязані записи. Видалення заблоковано.', 'warning');
        }
        return;
    }

    const cleanup = formatStaffDeleteItems(data.cleanup, 'службових записів немає');
    const result = await formModal(`Видалити працівника · ${staff.name}`, [
        {
            key: 'confirmation',
            label: 'Введіть ТАК для підтвердження',
            placeholder: 'ТАК',
            required: true,
            hint: `Це hard delete для дублів. Після видалення картку не можна відновити з HR. Автоматично зачепить: ${cleanup}.`
        },
        {
            key: 'reason',
            label: 'Причина',
            type: 'textarea',
            placeholder: 'Наприклад: дубль картки працівника'
        }
    ], {
        type: 'danger',
        okText: 'Видалити назавжди',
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
                button.textContent = 'Видалити назавжди';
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
        document.getElementById('editDocumentFile')?.focus?.({ preventScroll: true });
        window.setTimeout(() => panel.classList.remove('is-attention'), 1800);
    }, 100));
}

function canUseTeamWorkflow(operation) {
    return canManage && teamLoadState.context === teamAccessContext()
        && teamLoadState.workflows?.[operation] === true;
}

async function openStaffDocuments(staffId) {
    if (!canUseTeamWorkflow('documents')) {
        showNotification('Скани документів доступні тільки HR/керівникам', 'error');
        return;
    }
    await openStaffEdit(Number(staffId), { focus: 'documents' });
}

window.openStaffDocuments = openStaffDocuments;

async function openStaffOffboarding(staffId, button) {
    if (!canUseTeamWorkflow('move')) return false;
    const trigger = button?.closest?.('.hr-team-overflow')?.querySelector('.hr-team-overflow-trigger') || button;
    closeTeamCardMenus();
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
            showNotification(data?.error || 'Не вдалося перемістити співробітника', 'error');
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
        const targetOptions = staffMoveTargetOptions(currentBucket, { includeDismissal: !fixedTarget })
            .filter(option => !fixedTarget || option.value === fixedTarget);
        if (!targetOptions.length) return null;
        if (targetOptions[0].value === 'dismissed') {
            targetOptions.unshift({ value: '', label: 'Оберіть дію' });
        }
        const needsProfession = isInternStaff(staff) && targetOptions.some(option => option.value === 'workers');
        if (needsProfession) await ensureProfessionsLoaded({ silent: true });
        return formModal(`Перемістити: ${staff.name}`, [
            { key: 'targetBucket', label: 'Куди перемістити', type: 'select', required: true,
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
            icon: '↔',
            type: 'info',
            okText: 'Перемістити',
            okTextForValues: values => values.targetBucket === 'dismissed' ? 'Звільнити' : 'Перемістити',
            className: 'hr-staff-move-modal'
        });
    }, button);
}

window.openStaffMoveMenu = openStaffMoveMenu;

async function moveStaffToBucket(staffId, targetBucket) {
    if (targetBucket === 'dismissed') {
        showNotification('Для звільнення відкрийте профіль і завершіть співпрацю через вкладку завершення співпраці.', 'warning');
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
