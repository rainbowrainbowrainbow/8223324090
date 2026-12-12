/**
 * js/hr-team/card-work.js — Staff card, «Робота» tab: professions, structure, admissions
 * per profession (допуски) and typical shifts. Profession codes are shown by catalogue title.
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function selectedSecondaryProfessionKeys() {
    const picker = document.getElementById('editSecondaryProfessionPicker');
    if (!picker) return [];
    try {
        return normalizeProfessionList(JSON.parse(picker.dataset.selected || '[]'), [document.getElementById('editRoleType')?.value]);
    } catch {
        return [];
    }
}

function setSelectedSecondaryProfessionKeys(keys = [], primaryRole = '') {
    const picker = document.getElementById('editSecondaryProfessionPicker');
    if (!picker) return;
    picker.dataset.selected = JSON.stringify(normalizeProfessionList(keys, [primaryRole]));
}

function renderProfessionOptions(options, selectedValues = []) {
    const selected = new Set(normalizeProfessionList(selectedValues));
    return options.map(option => `<option value="${escapeHtml(option.value)}" ${selected.has(normalizeProfessionKey(option.value)) ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('');
}

function readStaffSecondaryProfessionSelection() {
    const pickerSelection = selectedSecondaryProfessionKeys();
    if (pickerSelection.length || document.getElementById('editSecondaryProfessionPicker')) return pickerSelection;
    return Array.from(document.getElementById('editSecondaryProfessions')?.selectedOptions || [])
        .map(option => option.value);
}

function syncHiddenSecondaryProfessionSelect(options = [], selected = []) {
    const select = document.getElementById('editSecondaryProfessions');
    if (!select) return;
    select.innerHTML = renderProfessionOptions(options, selected);
}

function renderSecondaryProfessionPicker(options = [], selected = [], query = '') {
    const chipsRoot = document.getElementById('editSecondaryProfessionChips');
    const optionsRoot = document.getElementById('editSecondaryProfessionOptions');
    const countRoot = document.getElementById('editSecondaryProfessionCount');
    const selectedSet = new Set(normalizeProfessionList(selected));
    if (countRoot) {
        countRoot.textContent = selectedSet.size
            ? `Вибрано: ${selectedSet.size}`
            : 'Не вибрано';
    }
    if (chipsRoot) {
        chipsRoot.innerHTML = selectedSet.size
            ? Array.from(selectedSet).map(key => `
                <button type="button" class="hr-profession-selected-chip" data-secondary-remove="${escapeHtml(key)}">
                    <span>${escapeHtml(professionTitle(key))}</span>
                    <b aria-hidden="true">×</b>
                </button>
            `).join('')
            : '';
    }
    if (optionsRoot) {
        const normalizedQuery = String(query || '').trim().toLowerCase();
        const filtered = options
            .filter(option => !selectedSet.has(normalizeProfessionKey(option.value)))
            .filter(option => {
                if (!normalizedQuery) return true;
                return String(option.label || '').toLowerCase().includes(normalizedQuery);
            })
            .slice(0, 18);
        optionsRoot.innerHTML = filtered.length
            ? filtered.map(option => `
                <button type="button" class="hr-profession-option" data-secondary-add="${escapeHtml(option.value)}">
                    <span>${escapeHtml(option.label)}</span>
                </button>
            `).join('')
            : '<div class="hr-profession-picker-empty">Нічого не знайдено.</div>';
    }
}

function setSecondaryProfessionPickerOpen(open) {
    const picker = document.getElementById('editSecondaryProfessionPicker');
    if (picker) picker.classList.toggle('is-open', Boolean(open));
}

function populateSecondaryProfessionSelect(selected = [], primaryRole = '') {
    const primary = normalizeProfessionKey(primaryRole);
    const options = professionOptionsFromCatalog(primary).filter(option => normalizeProfessionKey(option.value) !== primary);
    const normalized = normalizeProfessionList(selected, [primary])
        .filter(key => options.some(option => normalizeProfessionKey(option.value) === key));
    setSelectedSecondaryProfessionKeys(normalized, primary);
    syncHiddenSecondaryProfessionSelect(options, normalized);
    renderSecondaryProfessionPicker(options, normalized, document.getElementById('editSecondaryProfessionSearch')?.value || '');
}

function currentStaffProfessionKeysForEdit(staff = {}) {
    return normalizeProfessionList([
        document.getElementById('editRoleType')?.value || staff.role_type,
        ...readStaffSecondaryProfessionSelection()
    ]);
}

function normalizeShiftPreferenceTimeForUi(value, fallback = '') {
    const raw = String(value || '').trim();
    const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return fallback;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return fallback;
    }
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function shiftPreferenceDomKey(professionKey, dayType) {
    return `${normalizeProfessionKey(professionKey)}:${String(dayType || '').trim().toLowerCase()}`;
}

function defaultShiftPreferenceForProfession(professionKey, dayType) {
    const normalizedProfession = normalizeProfessionKey(professionKey);
    const normalizedDayType = String(dayType || '').trim().toLowerCase();
    const defaults = STAFF_SHIFT_PREFERENCE_DEFAULTS[normalizedProfession] || STAFF_SHIFT_PREFERENCE_DEFAULTS.default;
    return defaults[normalizedDayType] || STAFF_SHIFT_PREFERENCE_DEFAULTS.default[normalizedDayType] || STAFF_SHIFT_PREFERENCE_DEFAULTS.default.weekday;
}

function shiftPreferenceRowsByKey(preferences = []) {
    const map = new Map();
    (Array.isArray(preferences) ? preferences : []).forEach(row => {
        const professionKey = normalizeProfessionKey(row.profession_key || row.professionKey);
        const dayType = String(row.day_type || row.dayType || '').trim().toLowerCase();
        if (!professionKey || !STAFF_SHIFT_PREFERENCE_DAY_TYPES.some(item => item.key === dayType)) return;
        if (row.is_active === false || row.isActive === false) return;
        map.set(shiftPreferenceDomKey(professionKey, dayType), {
            professionKey,
            dayType,
            startTime: normalizeShiftPreferenceTimeForUi(row.start_time || row.startTime),
            endTime: normalizeShiftPreferenceTimeForUi(row.end_time || row.endTime),
            source: 'staff_shift_preferences',
            touched: false
        });
    });
    return map;
}

function readCurrentStaffShiftPreferenceInputs() {
    const root = document.getElementById('editStaffShiftPreferences');
    const map = new Map();
    if (!root) return map;
    root.querySelectorAll('[data-shift-pref-profession][data-shift-pref-day]').forEach(row => {
        const professionKey = normalizeProfessionKey(row.dataset.shiftPrefProfession);
        const dayType = String(row.dataset.shiftPrefDay || '').trim().toLowerCase();
        const startInput = row.querySelector('[data-shift-pref-start]');
        const endInput = row.querySelector('[data-shift-pref-end]');
        const startTime = normalizeShiftPreferenceTimeForUi(startInput?.value);
        const endTime = normalizeShiftPreferenceTimeForUi(endInput?.value);
        if (professionKey && dayType && startTime && endTime) {
            map.set(shiftPreferenceDomKey(professionKey, dayType), {
                startTime,
                endTime,
                source: row.dataset.shiftPrefSource || 'staff_shift_preferences',
                touched: row.dataset.shiftPrefTouched === 'true'
            });
        }
    });
    return map;
}

function renderStaffShiftPreferencesEditor(staff = {}, preferences = []) {
    const root = document.getElementById('editStaffShiftPreferences');
    if (!root) return;
    const keys = currentStaffProfessionKeysForEdit(staff);
    const apiRows = shiftPreferenceRowsByKey(preferences);
    const currentRows = readCurrentStaffShiftPreferenceInputs();
    if (!keys.length) {
        root.innerHTML = '<div class="hr-shift-preferences-empty">Додайте основну або додаткову професію, щоб налаштувати типові зміни.</div>';
        return;
    }
    root.innerHTML = keys.map(professionKey => {
        const dayRows = STAFF_SHIFT_PREFERENCE_DAY_TYPES.map(dayType => {
            const domKey = shiftPreferenceDomKey(professionKey, dayType.key);
            const fallback = defaultShiftPreferenceForProfession(professionKey, dayType.key);
            const source = currentRows.get(domKey) || apiRows.get(domKey) || {
                ...fallback,
                source: 'system_fallback',
                touched: false
            };
            const startTime = normalizeShiftPreferenceTimeForUi(source.startTime || source.start_time, fallback.startTime);
            const endTime = normalizeShiftPreferenceTimeForUi(source.endTime || source.end_time, fallback.endTime);
            const sourceKey = source.source || 'staff_shift_preferences';
            return `<div class="hr-shift-preference-day" data-shift-pref-profession="${escapeHtml(professionKey)}" data-shift-pref-day="${escapeHtml(dayType.key)}" data-shift-pref-source="${escapeHtml(sourceKey)}" data-shift-pref-touched="${source.touched ? 'true' : 'false'}">
                <span>${escapeHtml(dayType.label)}</span>
                <div class="hr-shift-preference-time-row">
                    <label>
                        <small>Початок</small>
                        <input type="time" data-shift-pref-start value="${escapeHtml(startTime)}" aria-label="${escapeHtml(professionTitle(professionKey))}: ${escapeHtml(dayType.label)} початок">
                    </label>
                    <label>
                        <small>Кінець</small>
                        <input type="time" data-shift-pref-end value="${escapeHtml(endTime)}" aria-label="${escapeHtml(professionTitle(professionKey))}: ${escapeHtml(dayType.label)} кінець">
                    </label>
                </div>
                <small>${sourceKey === 'system_fallback' ? 'Типовий час, ще не збережено' : 'Збережено'}</small>
            </div>`;
        }).join('');
        return `<article class="hr-shift-preference-card" data-shift-pref-card="${escapeHtml(professionKey)}">
            <div class="hr-shift-preference-head">
                <strong>${escapeHtml(professionTitle(professionKey))}</strong>
            </div>
            <div class="hr-shift-preference-grid">${dayRows}</div>
        </article>`;
    }).join('');
}

function refreshStaffShiftPreferencesFromCurrentForm() {
    const staffId = Number(activeEditStaffId());
    const staff = teamStaff.find(item => Number(item.id) === staffId) || {};
    renderStaffShiftPreferencesEditor(staff, staffShiftPreferencesByStaffId.get(staffId) || []);
}

async function loadStaffShiftPreferences(staffId, options = {}) {
    const numericStaffId = Number(staffId);
    const root = document.getElementById('editStaffShiftPreferences');
    if (!numericStaffId || !root) return null;
    if (!options.force && staffShiftPreferencesByStaffId.has(numericStaffId)) {
        refreshStaffShiftPreferencesFromCurrentForm();
        return { success: true, data: staffShiftPreferencesByStaffId.get(numericStaffId) };
    }
    const seq = ++staffShiftPreferencesLoadSeq;
    root.innerHTML = '<div class="hr-shift-preferences-empty">Типові зміни завантажуються...</div>';
    const data = await crmApiFetch(`/api/staff/${encodeURIComponent(numericStaffId)}/shift-preferences`).catch(error => ({ success: false, error: error?.message }));
    if (seq !== staffShiftPreferencesLoadSeq || !isActiveStaffEditLoad(numericStaffId)) return { success: false, stale: true };
    if (!data?.success) {
        root.innerHTML = '<div class="hr-shift-preferences-empty">Не вдалося завантажити типові зміни.</div>';
        return data;
    }
    const rows = Array.isArray(data.data) ? data.data : [];
    staffShiftPreferencesByStaffId.set(numericStaffId, rows);
    refreshStaffShiftPreferencesFromCurrentForm();
    markStaffProfileScopesClean(['shift']);
    return data;
}

function readStaffShiftPreferences() {
    const root = document.getElementById('editStaffShiftPreferences');
    const preferences = [];
    if (!root) return { ok: true, preferences };
    let error = '';
    root.querySelectorAll('[data-shift-pref-profession][data-shift-pref-day]').forEach(row => {
        row.classList.remove('has-error');
        const professionKey = normalizeProfessionKey(row.dataset.shiftPrefProfession);
        const dayType = String(row.dataset.shiftPrefDay || '').trim().toLowerCase();
        const startTime = normalizeShiftPreferenceTimeForUi(row.querySelector('[data-shift-pref-start]')?.value);
        const endTime = normalizeShiftPreferenceTimeForUi(row.querySelector('[data-shift-pref-end]')?.value);
        if (!professionKey || !STAFF_SHIFT_PREFERENCE_DAY_TYPES.some(item => item.key === dayType)) return;
        const source = row.dataset.shiftPrefSource || 'staff_shift_preferences';
        const touched = row.dataset.shiftPrefTouched === 'true';
        if (source === 'system_fallback' && !touched) return;
        if (!startTime || !endTime) {
            row.classList.add('has-error');
            error = error || 'Заповніть початок і кінець для всіх типових змін.';
            return;
        }
        if (startTime === endTime) {
            row.classList.add('has-error');
            error = error || 'Початок і кінець типової зміни не можуть бути однаковими.';
            return;
        }
        preferences.push({
            professionKey,
            dayType,
            startTime,
            endTime,
            isActive: true
        });
    });
    return { ok: !error, preferences, error };
}

async function saveStaffShiftPreferences(staffId, { payload, isCurrent = () => true } = {}) {
    const numericStaffId = Number(staffId);
    if (!numericStaffId) return { success: false, error: 'Картку не відкрито.' };
    const root = document.getElementById('editStaffShiftPreferences');
    if (!payload && root && !root.querySelector('[data-shift-pref-profession]') && !staffShiftPreferencesByStaffId.has(numericStaffId)) {
        const loaded = await loadStaffShiftPreferences(numericStaffId);
        if (!loaded?.success) {
            return { success: false, error: loaded?.error || 'Не вдалося завантажити типові зміни перед збереженням.' };
        }
    }
    if (!isCurrent()) return { success: false, stale: true };
    payload ||= readStaffShiftPreferences();
    if (!payload.ok) return { success: false, error: payload.error };
    const data = await crmApiFetch(`/api/staff/${encodeURIComponent(numericStaffId)}/shift-preferences`, {
        method: 'PUT',
        body: { preferences: payload.preferences }
    });
    if (!isCurrent()) return { success: false, stale: true };
    if (data?.success) {
        staffShiftPreferencesByStaffId.set(numericStaffId, Array.isArray(data.data) ? data.data : payload.preferences);
        refreshStaffShiftPreferencesFromCurrentForm();
    }
    return data;
}

// Internal step of the «Робота» save bar (typical shifts, C).
async function saveStaffShiftPreferencesScope(button = null, options = {}) {
    const staffId = activeEditStaffId();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    return runStaffProfileAction(button, {
        loadingLabel: 'Збереження…',
        successLabel: 'Збережено',
        errorLabel: 'Помилка',
        isCurrent
    }, async () => {
        const data = await saveStaffShiftPreferences(staffId, { isCurrent });
        if (!isCurrent()) return { success: false, stale: true };
        if (!data?.success) {
            showNotification(data?.error || 'Не вдалося зберегти типові зміни', 'error');
            return data || { success: false };
        }
        markStaffProfileScopesClean(['shift']);
        if (!options.quiet) showNotification('Типові зміни збережено', 'success');
        return data;
    });
}

function populateStaffStructureSelect(staff = {}) {
    const select = document.getElementById('editCompanyStructureNode');
    if (!select) return;
    const current = staff.company_structure_node_id || staff.companyStructureNodeId || '';
    select.innerHTML = renderSelectOptions(companyStructureSelectOptions(current), current);
}

function bindSecondaryProfessionPicker() {
    const search = document.getElementById('editSecondaryProfessionSearch');
    const picker = document.getElementById('editSecondaryProfessionPicker');
    if (search) {
        // Opens on click, typing or ArrowDown — not on focus alone, so a programmatic or
        // Tab focus on opening «Робота» no longer drops the list over the next field.
        search.onfocus = null;
        search.onclick = () => setSecondaryProfessionPickerOpen(true);
        search.oninput = () => {
            setSecondaryProfessionPickerOpen(true);
            populateSecondaryProfessionSelect(readStaffSecondaryProfessionSelection(), document.getElementById('editRoleType')?.value);
            refreshStaffRateEditorFromCurrentForm();
            refreshStaffRoleAssignmentsFromCurrentForm();
        };
        search.onkeydown = event => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSecondaryProfessionPickerOpen(true);
                return;
            }
            if (event.key === 'Escape') {
                setSecondaryProfessionPickerOpen(false);
                search.blur();
            }
        };
    }
    if (picker) {
        picker.onclick = event => {
            const add = event.target.closest('[data-secondary-add]');
            const remove = event.target.closest('[data-secondary-remove]');
            if (!add && !remove) return;
            const current = readStaffSecondaryProfessionSelection();
            const primary = document.getElementById('editRoleType')?.value;
            const next = add
                ? normalizeProfessionList([...current, add.dataset.secondaryAdd], [primary])
                : normalizeProfessionList(current.filter(key => key !== remove.dataset.secondaryRemove), [primary]);
            if (search && add) search.value = '';
            populateSecondaryProfessionSelect(next, primary);
            if (add) {
                setSecondaryProfessionPickerOpen(true);
                search?.focus();
            }
            refreshStaffRateEditorFromCurrentForm();
            refreshStaffRoleAssignmentsFromCurrentForm();
            refreshStaffShiftPreferencesFromCurrentForm();
            refreshStaffPayrollProfilesFromCurrentForm();
        };
        document.addEventListener('click', event => {
            if (!picker.contains(event.target)) setSecondaryProfessionPickerOpen(false);
        });
    }
}

function populateStaffProfessionControls(staff = {}) {
    const primarySelect = document.getElementById('editRoleType');
    const primary = normalizeProfessionKey(staff.role_type || 'animator') || 'animator';
    if (primarySelect) {
        primarySelect.innerHTML = renderProfessionOptions(professionOptionsFromCatalog(primary), [primary]);
        primarySelect.value = primary;
    }
    const search = document.getElementById('editSecondaryProfessionSearch');
    if (search) search.value = '';
    populateSecondaryProfessionSelect(staffSecondaryProfessions(staff), primary);
    populateStaffStructureSelect(staff);
    renderStaffProfessionRatesEditor(staff);
}

function populateStaffProfessionControlsPending(staff = {}) {
    const primary = normalizeProfessionKey(staff.role_type);
    const primarySelect = document.getElementById('editRoleType');
    if (primarySelect) primarySelect.innerHTML = primary
        ? `<option value="${escapeHtml(primary)}">${escapeHtml(professionTitle(primary) || 'Завантаження…')}</option>`
        : '<option value="">Професія не задана</option>';
    const secondary = document.getElementById('editSecondaryProfessions');
    if (secondary) secondary.innerHTML = staffSecondaryProfessions(staff)
        .map(key => `<option value="${escapeHtml(key)}" selected>${escapeHtml(professionTitle(key) || key)}</option>`).join('');
    const picker = document.getElementById('editSecondaryProfessionPicker');
    if (picker) {
        setSelectedSecondaryProfessionKeys(staffSecondaryProfessions(staff), primary);
        renderSecondaryProfessionPicker([], staffSecondaryProfessions(staff));
    }
    const search = document.getElementById('editSecondaryProfessionSearch');
    if (search) search.value = '';
    const structure = document.getElementById('editCompanyStructureNode');
    const nodeId = String(staff.company_structure_node_id || staff.companyStructureNodeId || '');
    if (structure) structure.innerHTML = `<option value="">Не призначено</option>${nodeId ? `<option value="${escapeHtml(nodeId)}" selected>Завантаження…</option>` : ''}`;
    const rates = document.getElementById('editProfessionRates');
    if (rates) rates.textContent = 'Ставки професій з’являться після завантаження довідників.';
}

function renderStaffRoleAssignments(rows = []) {
    if (!rows.length) return renderStaffFoundationEmpty('Допусків ще немає.');
    const optionHtml = (labels, selected) => Object.entries(labels).map(([value, label]) =>
        `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`
    ).join('');
    return rows.map(row => {
        const key = normalizeProfessionKey(row.profession_key || row.professionKey);
        const primary = row.is_primary || row.isPrimary;
        const title = professionDisplayTitle(key, row.profession_title || row.professionTitle || professionTitle(key));
        return `<article class="hr-staff-role-assignment-row" data-role-assignment="${escapeHtml(key)}" data-primary="${primary ? 'true' : 'false'}">
            <div class="hr-staff-role-assignment-title">
                <b>${escapeHtml(title)}</b>
                <small>${primary ? 'Основна професія' : 'Додаткова професія'}</small>
            </div>
            <select data-role-field="status" aria-label="Статус: ${escapeHtml(title)}">${optionHtml(STAFF_ROLE_STATUS_LABELS, row.status || 'active')}</select>
            <select data-role-field="admission_status" aria-label="Допуск: ${escapeHtml(title)}">${optionHtml(STAFF_ROLE_ADMISSION_LABELS, row.admission_status || row.admissionStatus || 'pending')}</select>
            <select data-role-field="internship_status" aria-label="Стажування: ${escapeHtml(title)}">${optionHtml(STAFF_ROLE_INTERNSHIP_LABELS, row.internship_status || row.internshipStatus || 'none')}</select>
        </article>`;
    }).join('');
}

function readStaffRoleAssignmentRows() {
    const explicitRates = new Map(readStaffProfessionRates().map(row => [normalizeProfessionKey(row.profession_key), Number(row.hourly_rate || 0)]));
    const baseRate = Number(document.getElementById('editHourlyRate')?.value || 0);
    return Array.from(document.querySelectorAll('[data-role-assignment]')).map(row => {
        const key = normalizeProfessionKey(row.dataset.roleAssignment);
        const isPrimary = row.dataset.primary === 'true';
        return {
            profession_key: key,
            is_primary: isPrimary,
            status: row.querySelector('[data-role-field="status"]')?.value || 'active',
            admission_status: row.querySelector('[data-role-field="admission_status"]')?.value || 'pending',
            internship_status: row.querySelector('[data-role-field="internship_status"]')?.value || 'none',
            hourly_rate: explicitRates.get(key) || (isPrimary && baseRate > 0 ? baseRate : null)
        };
    }).filter(row => row.profession_key);
}

function refreshStaffRoleAssignmentsFromCurrentForm() {
    const root = document.getElementById('editStaffRoleAssignments');
    if (!root) return;
    const existing = new Map(readStaffRoleAssignmentRows().map(row => [row.profession_key, row]));
    const primary = normalizeProfessionKey(document.getElementById('editRoleType')?.value);
    const keys = normalizeProfessionList([primary, ...readStaffSecondaryProfessionSelection()]);
    if (!keys.length) {
        root.innerHTML = renderStaffFoundationEmpty('Спочатку виберіть професію.');
        return;
    }
    const rows = keys.map(key => ({
        profession_key: key,
        profession_title: professionTitle(key),
        is_primary: key === primary,
        status: existing.get(key)?.status || 'active',
        admission_status: existing.get(key)?.admission_status || (key === primary ? 'approved' : 'pending'),
        internship_status: existing.get(key)?.internship_status || (key === 'intern' ? 'in_progress' : 'none')
    }));
    root.innerHTML = renderStaffRoleAssignments(rows);
}

async function loadStaffRoleAssignments(staffId) {
    const root = document.getElementById('editStaffRoleAssignments');
    if (!root || !staffId) return;
    const seq = ++staffRoleAssignmentsLoadSeq;
    root.textContent = 'Допуски завантажуються…';
    const data = await hrFetch(`/staff/${staffId}/role-assignments`).catch(() => null);
    if (seq !== staffRoleAssignmentsLoadSeq || !isActiveStaffEditLoad(staffId)) return { success: false, stale: true };
    root.innerHTML = data?.success
        ? renderStaffRoleAssignments(data.data || [])
        : renderStaffFoundationEmpty(data?.error || 'Не вдалося завантажити допуски.');
    markStaffProfileScopesClean(['roles']);
    return data || { success: false };
}

// Internal step of the «Робота» save bar (roles and admissions, D).
async function saveStaffRoleAssignments(button = null, options = {}) {
    if (document.getElementById('staffEditModal')?.dataset.catalogState !== 'ready') {
        showNotification('Довідники для збереження допусків ще недоступні.', 'error');
        return { success: false, error: 'staff_catalog_unavailable' };
    }
    return runStaffProfileAction(button, {
        loadingLabel: 'Збереження…',
        successLabel: 'Збережено',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId) return { success: false, error: 'missing_staff_id' };
        const assignments = readStaffRoleAssignmentRows().map(({ hourly_rate, ...assignment }) => assignment);
        const submittedWorkFields = captureStaffProfileScopeFields('work', ['editRoleType', 'editSecondaryProfessions']);
        const isCurrent = staffProfileSaveIsCurrent(staffId);
        if (!assignments.length) {
            showNotification('Немає допусків для збереження', 'error');
            return { success: false, error: 'empty_role_assignments' };
        }
        const primaryRole = document.getElementById('editRoleType')?.value || assignments[0].profession_key;
        // Role assignments also bump the staff profile revision, so they wait in
        // the same write queue as profile PUTs and hand the new revision on.
        const data = await enqueueStaffProfileWrite(async () => {
            const response = await hrFetch(`/staff/${staffId}/role-assignments`, {
                method: 'PUT',
                body: {
                    primary_role: primaryRole,
                    assignments
                }
            });
            if (response?.success && isCurrent()) staffProfileRevision = response.profile_revision ?? staffProfileRevision;
            return response;
        });
        if (!isCurrent()) return { success: false, stale: true };
        if (!data?.success) {
            showNotification(data?.error || 'Не вдалося оновити допуски', 'error');
            return data || { success: false };
        }
        const savedRoles = data.data || assignments;
        const fresh = mergeFreshStaffProfile({ id: Number(staffId),
            role_type: savedRoles.find(row => row.is_primary)?.profession_key,
            secondary_professions: savedRoles.filter(row => !row.is_primary).map(row => row.profession_key)
        });
        syncStaffProfileHeaderName(document.getElementById('editStaffName')?.value ?? fresh?.name ?? '', fresh);
        refreshStaffTeamCard(staffId);
        await loadStaffRoleAssignments(staffId);
        if (!isCurrent()) return { success: false, stale: true };
        markStaffProfileScopeFieldsClean('work', submittedWorkFields);
        markStaffProfileScopesClean(['roles']);
        if (!options.quiet) showNotification('Допуски оновлено', 'success');
        return data;
    });
}
