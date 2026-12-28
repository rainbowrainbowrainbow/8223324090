/**
 * js/hr-team/card-save.js — Staff profile card save model: one save bar per tab,
 * a serialized write queue with revision hand-off, the conflict dialog, field
 * errors, payload builders, saveStaffEdit and saveStaffRates.
 *
 * Classic script. It shares the global scope with js/hr-page.js and the other
 * js/hr-team/*.js files and must be loaded after js/hr-page.js in the order
 * listed in hr.html.
 */

function staffProfileHasNameParts() {
    return document.getElementById('editStaffLegacyNameField')?.hidden === true;
}

function staffProfilePayloadAccessKey(key) {
    return key === 'given_name' || key === 'family_name' ? 'name' : key;
}

// Stream B: «Профіль» (scope main) holds the person, «Робота» (scope work) holds
// professions, the document position and structure. Same PUT payload keys as before.
function buildStaffMainPayload() {
    return {
        ...(staffProfileHasNameParts() ? {
            given_name: document.getElementById('editStaffGivenName')?.value || null,
            family_name: document.getElementById('editStaffFamilyName')?.value || null
        } : { name: document.getElementById('editStaffName')?.value || null }),
        phone: document.getElementById('editPhone')?.value || null,
        photo_url: document.getElementById('editPhotoUrl')?.value?.trim() || null,
        birth_date: document.getElementById('editBirthDate')?.value || null,
        address: document.getElementById('editAddress')?.value || null,
        emergency_contact: document.getElementById('editEmergencyContact')?.value || null,
        emergency_phone: document.getElementById('editEmergencyPhone')?.value || null,
        telegram_id: document.getElementById('editTelegramId')?.value || null,
        telegram_username: document.getElementById('editTelegramUsername')?.value || null,
        show_in_schedule: document.getElementById('editShowInSchedule')?.checked !== false
    };
}

function buildStaffWorkPayload() {
    const primaryRole = document.getElementById('editRoleType')?.value;
    const body = {
        role_type: primaryRole,
        secondary_professions: normalizeProfessionList(readStaffSecondaryProfessionSelection(), [primaryRole]),
        position: document.getElementById('editStaffPosition')?.value || null,
        contract_type: document.getElementById('editContractType')?.value || 'parttime',
        hire_date: document.getElementById('editHireDate')?.value || null,
        company_structure_node_id: document.getElementById('editCompanyStructureNode')?.value || null,
        skills: document.getElementById('editSkills')?.value
            ? document.getElementById('editSkills').value.split(',').map(value => value.trim()).filter(Boolean)
            : null,
        notes: document.getElementById('editNotes')?.value || null
    };
    return body;
}

const STAFF_MAIN_PAYLOAD_FIELDS = {
    name: ['editStaffName'],
    given_name: ['editStaffGivenName', 'editStaffFamilyName', 'editStaffName'],
    family_name: ['editStaffGivenName', 'editStaffFamilyName', 'editStaffName'],
    phone: ['editPhone'],
    photo_url: ['editPhotoUrl'],
    birth_date: ['editBirthDate'],
    address: ['editAddress'],
    emergency_contact: ['editEmergencyContact'],
    emergency_phone: ['editEmergencyPhone'],
    telegram_id: ['editTelegramId'],
    telegram_username: ['editTelegramUsername'],
    show_in_schedule: ['editShowInSchedule']
};

const STAFF_WORK_PAYLOAD_FIELDS = {
    role_type: ['editRoleType', 'editSecondaryProfessions'],
    secondary_professions: ['editRoleType', 'editSecondaryProfessions'],
    position: ['editStaffPosition'],
    contract_type: ['editContractType'],
    hire_date: ['editHireDate'],
    company_structure_node_id: ['editCompanyStructureNode'],
    skills: ['editSkills'],
    notes: ['editNotes']
};

// Human labels for profile fields. Used by the conflict dialog; never show raw keys.
const STAFF_PROFILE_FIELD_LABELS = {
    name: 'Імʼя та прізвище',
    given_name: 'Імʼя',
    family_name: 'Прізвище',
    position: 'Посада в документах',
    phone: 'Телефон',
    photo_url: 'Фото',
    role_type: 'Основна професія',
    secondary_professions: 'Додаткові професії',
    birth_date: 'Дата народження',
    address: 'Адреса',
    emergency_contact: 'Екстрений контакт',
    emergency_phone: 'Телефон екстреного контакту',
    telegram_id: 'Telegram ID',
    telegram_username: 'Telegram нік',
    show_in_schedule: 'Показувати в графіку',
    contract_type: 'Тип контракту',
    hire_date: 'Дата прийому',
    company_structure_node_id: 'Підрозділ',
    skills: 'Навички',
    notes: 'Нотатки',
    hourly_rate: 'Стара ставка',
    rate_unit: 'Одиниця ставки',
    profession_rates: 'Ставки професій'
};

// Field key (payload / server `field`) -> form control that shows the error.
const STAFF_PROFILE_FIELD_CONTROLS = {
    name: 'editStaffName',
    given_name: 'editStaffGivenName',
    family_name: 'editStaffFamilyName',
    position: 'editStaffPosition',
    phone: 'editPhone',
    photo_url: 'editPhotoUrl',
    photo: 'editStaffPhotoFile',
    role_type: 'editRoleType',
    secondary_professions: 'editSecondaryProfessionSearch',
    birth_date: 'editBirthDate',
    address: 'editAddress',
    emergency_contact: 'editEmergencyContact',
    emergency_phone: 'editEmergencyPhone',
    telegram_id: 'editTelegramId',
    telegram_username: 'editTelegramUsername',
    show_in_schedule: 'editShowInSchedule',
    contract_type: 'editContractType',
    hire_date: 'editHireDate',
    company_structure_node_id: 'editCompanyStructureNode',
    skills: 'editSkills',
    notes: 'editNotes',
    hourly_rate: 'editHourlyRate',
    rate_unit: 'editRateUnit'
};

// Server limits for PUT /api/hr/staff/:id. Name and position apply to every
// lane; the rest are enforced by the server only in the Park profile lane.
const STAFF_PROFILE_FIELD_LIMITS = { name: 100, given_name: 100, family_name: 100, position: 100 };
const PARK_STAFF_PROFILE_FIELD_LIMITS_UI = {
    ...STAFF_PROFILE_FIELD_LIMITS,
    phone: 30, photo_url: 500, address: 1000, emergency_contact: 100, emergency_phone: 20, notes: 4000
};

const STAFF_PROFILE_SAVE_BARS = {
    main: { scopes: ['main'], buttonId: 'editSave' },
    work: { scopes: ['work', 'shift', 'roles'], buttonId: 'editSaveWork' },
    payroll: { scopes: ['rates'], buttonId: 'editPayrollSchemeSave' }
};
let staffProfileSaveBarState = new Map();
let staffProfileSaveBarPending = new Map();
let staffProfileSaveBarToken = 0;
let staffProfileWriteQueue = Promise.resolve();

function setParkStaffProfileEditFields(modal, fields) {
    if (parkStaffProfileEditableFields === null && fields === null) return;
    const allowed = fields === null ? null : new Set(fields);
    parkStaffProfileEditableFields = allowed;
    modal.dataset.parkProfileEditMode = allowed === null ? 'false' : 'true';
    for (const [mapping, buttonId] of [[STAFF_MAIN_PAYLOAD_FIELDS, 'editSave'], [STAFF_WORK_PAYLOAD_FIELDS, 'editSaveWork']]) {
        const allowedIds = new Set(Object.entries(mapping)
            .filter(([key]) => allowed === null || allowed.has(staffProfilePayloadAccessKey(key)))
            .flatMap(([, ids]) => ids));
        for (const id of new Set(Object.values(mapping).flat())) {
            const field = modal.querySelector(`#${id}`);
            if (field) field.disabled = !allowedIds.has(id);
        }
        const button = modal.querySelector(`#${buttonId}`);
        if (button) button.hidden = allowedIds.size === 0;
    }
    const clearPhoto = modal.querySelector('#editPhotoClear');
    if (clearPhoto) clearPhoto.disabled = allowed !== null && !allowed.has('photo_url');
    for (const id of ['editStaffPhotoFile', 'editStaffPhotoUpload']) {
        const field = modal.querySelector('#' + id);
        if (field) field.disabled = allowed !== null && !allowed.has('photo_url');
    }
    const professionPicker = modal.querySelector('#editSecondaryProfessionPicker');
    if (professionPicker) professionPicker.inert = allowed !== null;
    const hint = modal.querySelector('#editStaffWorkSaveHint');
    if (hint) {
        hint.hidden = allowed === null;
        hint.textContent = allowed === null ? '' : allowed.size ? 'Частину полів можна лише переглянути.' : 'Лише перегляд.';
    }
    updateStaffProfileSaveBars();
}

function buildChangedStaffPayload(scope, fullPayload, payloadFields) {
    const body = {};
    const submittedFieldIds = new Set();
    Object.entries(payloadFields).forEach(([payloadKey, fieldIds]) => {
        if (!Object.prototype.hasOwnProperty.call(fullPayload, payloadKey)) return;
        if (!staffProfileScopeFieldsChanged(scope, fieldIds)) return;
        body[payloadKey] = fullPayload[payloadKey];
        fieldIds.forEach(fieldId => submittedFieldIds.add(fieldId));
    });
    return {
        body,
        submittedFields: captureStaffProfileScopeFields(scope, Array.from(submittedFieldIds))
    };
}

function buildStaffRatesPayload() {
    return {
        hourly_rate: parseFloat(document.getElementById('editHourlyRate')?.value) || 0,
        rate_unit: currentEditRateUnit(),
        profession_rates: readStaffProfessionRateChanges()
    };
}

// ---------------------------------------------------------------------------
// Field errors (TEAM-010)
// ---------------------------------------------------------------------------

function staffProfileFieldControl(field) {
    const key = field === 'name' && staffProfileHasNameParts() ? 'family_name' : field;
    const id = STAFF_PROFILE_FIELD_CONTROLS[key];
    return id ? document.getElementById(id) : null;
}

function clearStaffProfileFieldError(control) {
    if (!control) return;
    const errorId = `${control.id}FieldError`;
    document.getElementById(errorId)?.remove();
    control.removeAttribute('aria-invalid');
    const describedBy = String(control.getAttribute('aria-describedby') || '')
        .split(/\s+/).filter(id => id && id !== errorId);
    if (describedBy.length) control.setAttribute('aria-describedby', describedBy.join(' '));
    else control.removeAttribute('aria-describedby');
}

function clearStaffProfileFieldErrors(tab = null) {
    const root = tab
        ? document.querySelector(`[data-staff-profile-panel="${tab}"]`)
        : document.getElementById('staffEditModal');
    root?.querySelectorAll('[aria-invalid="true"]').forEach(clearStaffProfileFieldError);
    root?.querySelectorAll('.hr-staff-field-error').forEach(node => node.remove());
}

function setStaffProfileFieldError(field, message) {
    const control = staffProfileFieldControl(field);
    if (!control?.id) return null;
    clearStaffProfileFieldError(control);
    const error = document.createElement('small');
    error.id = `${control.id}FieldError`;
    error.className = 'hr-staff-field-error';
    error.textContent = String(message || 'Перевірте це поле.');
    control.insertAdjacentElement('afterend', error);
    control.setAttribute('aria-invalid', 'true');
    const describedBy = String(control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    control.setAttribute('aria-describedby', [...describedBy, error.id].join(' '));
    return control;
}

function focusFirstStaffProfileFieldError(tab) {
    const panel = document.querySelector(`[data-staff-profile-panel="${tab}"]`);
    const control = panel?.querySelector('[aria-invalid="true"]');
    if (!control) return false;
    control.focus?.({ preventScroll: false });
    return true;
}

function validateStaffProfilePayload(body) {
    const limits = parkStaffProfileEditableFields ? PARK_STAFF_PROFILE_FIELD_LIMITS_UI : STAFF_PROFILE_FIELD_LIMITS;
    const errors = [];
    Object.entries(body || {}).forEach(([field, value]) => {
        if (Array.isArray(value) || (value !== null && typeof value === 'object')) return;
        const text = value == null ? '' : String(value).trim();
        if (['name', 'given_name', 'family_name'].includes(field) && !text) {
            errors.push({ field, message: 'Заповніть це поле.' });
        } else if (field === 'birth_date' && (document.getElementById('editBirthDate')?.validity?.badInput
            || (text && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text > hrTodayKyivDate())))) {
            errors.push({ field, message: 'Перевірте дату народження. Вона не може бути в майбутньому.' });
        } else if (field === 'position' && !text) {
            errors.push({ field, message: 'Оберіть посаду.' });
        } else if (limits[field] && Array.from(text).length > limits[field]) {
            errors.push({ field, message: `Не більше ${limits[field]} символів.` });
        }
    });
    return errors;
}

function applyStaffProfileServerFieldError(result) {
    if (!result || result.success !== false || !result.field) return false;
    return Boolean(setStaffProfileFieldError(result.field, result.error));
}

// ---------------------------------------------------------------------------
// Serialized profile writes and conflict dialog (TEAM-002)
// ---------------------------------------------------------------------------

function enqueueStaffProfileWrite(task) {
    const run = staffProfileWriteQueue.then(task, task);
    staffProfileWriteQueue = run.then(() => undefined, () => undefined);
    return run;
}

function staffProfileComparableValue(key, value) {
    if (value === undefined || value === null || value === '') return '';
    if (key === 'hourly_rate') return String(Number(value));
    if (key === 'profession_rates' && Array.isArray(value)) {
        return JSON.stringify(value.map(row => `${row?.profession_key}:${Number(row?.hourly_rate || 0)}`).sort());
    }
    if (Array.isArray(value)) return JSON.stringify(value.map(item => String(item)).sort());
    if (typeof value === 'object') return JSON.stringify(value);
    const text = String(value).trim();
    return key === 'birth_date' || key === 'hire_date' ? text.slice(0, 10) : text;
}

function staffProfileExternalChanges(known = {}, latest = {}) {
    return Object.keys(STAFF_PROFILE_FIELD_LABELS).filter(key => Object.prototype.hasOwnProperty.call(latest || {}, key)
        && Object.prototype.hasOwnProperty.call(known || {}, key)
        && staffProfileComparableValue(key, known[key]) !== staffProfileComparableValue(key, latest[key]));
}

function staffProfileFieldLabelList(keys = []) {
    const labels = [...new Set(keys.map(key => STAFF_PROFILE_FIELD_LABELS[key]).filter(Boolean))];
    return labels.join(', ');
}

function staffProfileConflictMessage(externalKeys, ownKeys) {
    const external = staffProfileFieldLabelList(externalKeys);
    const own = staffProfileFieldLabelList(ownKeys);
    return [
        'Цю картку щойно змінив інший оператор або інша вкладка браузера.',
        external ? `Там змінено: ${external}.` : 'Які саме поля змінено, визначити не вдалося.',
        own ? `Ваші незбережені зміни: ${own}.` : '',
        '',
        '«Оновити картку» — показати актуальні дані, ваші зміни буде скинуто.',
        '«Зберегти мої поверх» — записати ваші поля поверх нових значень.'
    ].filter((line, index, lines) => line || lines[index - 1]).join('\n');
}

function chooseStaffProfileConflictAction(message) {
    if (typeof document === 'undefined' || typeof openModal !== 'function' || typeof closeModal !== 'function') {
        if (typeof confirmModal !== 'function') return Promise.resolve('keep');
        return Promise.resolve(confirmModal(message, {
            type: 'warning', okText: 'Зберегти мої поверх', cancelText: 'Залишити чернетку'
        })).then(confirmed => (confirmed ? 'overwrite' : 'keep'));
    }
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'confirm-overlay hr-staff-conflict-overlay';
        overlay.dataset.confirmKind = 'staff-profile-conflict';
        overlay.setAttribute('role', 'alertdialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'staffProfileConflictTitle');
        overlay.setAttribute('aria-describedby', 'staffProfileConflictMessage');
        overlay.innerHTML = `
            <div class="confirm-dialog warning hr-staff-conflict-dialog">
                <div class="confirm-icon" aria-hidden="true">⚠️</div>
                <strong id="staffProfileConflictTitle" class="hr-staff-conflict-title">Картку змінено</strong>
                <div class="confirm-message hr-staff-conflict-message" id="staffProfileConflictMessage"></div>
                <div class="confirm-actions hr-staff-conflict-actions">
                    <button type="button" class="confirm-btn confirm-cancel" data-conflict-action="keep">Залишити чернетку</button>
                    <button type="button" class="confirm-btn confirm-cancel" data-conflict-action="reload">Оновити картку</button>
                    <button type="button" class="confirm-btn confirm-ok warning" data-conflict-action="overwrite">Зберегти мої поверх</button>
                </div>
            </div>`;
        overlay.querySelector('#staffProfileConflictMessage').textContent = message;
        let closed = false;
        const close = action => {
            if (closed) return;
            closed = true;
            closeModal(overlay);
            overlay.remove();
            resolve(action);
        };
        overlay.addEventListener('click', event => {
            const button = event.target.closest?.('[data-conflict-action]');
            if (button) close(button.dataset.conflictAction);
            else if (event.target === overlay) close('keep');
        });
        document.body.appendChild(overlay);
        window.ModalLayer?.ensureTopLayer?.(overlay);
        openModal(overlay, document.activeElement, {
            initialFocus: '[data-conflict-action="keep"]',
            onRequestClose: () => close('keep'),
            hide: () => {}
        });
    });
}

async function resolveStaffProfileConflict(staffId, ownKeys, isCurrent) {
    const latest = await hrFetch(`/staff/${staffId}`).catch(() => null);
    if (!isCurrent()) return { stale: true };
    if (!latest?.success || latest.data?.profile_revision == null) {
        return { action: 'keep', error: latest?.error || 'Не вдалося перечитати картку після конфлікту.' };
    }
    const known = teamStaff.find(item => Number(item.id) === Number(staffId)) || {};
    const message = staffProfileConflictMessage(staffProfileExternalChanges(known, latest.data), ownKeys);
    const action = await chooseStaffProfileConflictAction(message);
    if (!isCurrent()) return { stale: true };
    return { action, revision: latest.data.profile_revision, latest: latest.data };
}

async function reloadStaffProfileCard(staffId) {
    const modal = document.getElementById('staffEditModal');
    const tab = normalizeStaffProfileTab(modal?.dataset.activeProfileTab);
    markStaffProfileScopesClean(Object.keys(STAFF_PROFILE_SCOPE_LABELS));
    return openStaffEdit(Number(staffId), { focus: tab === STAFF_PROFILE_DEFAULT_TAB ? undefined : tab });
}

function reportStaffProfileWriteAfterClose(result, label, staffName) {
    const who = staffName ? `«${staffName}»` : 'картки';
    if (result?.success) showNotification(`${label} ${who} збережено.`, 'success');
    else showNotification(`${label} ${who} не збережено: ${result?.error || 'спробуйте ще раз'}.`, 'error');
}

// One PUT /api/hr/staff/:id at a time per page. Each write reads the cached
// revision only when it starts, after the previous write stored its response
// revision, so quick consecutive saves never conflict with each other.
function performStaffProfileWrite(staffId, body, { isCurrent = () => true, keys = [], label = 'Зміни' } = {}) {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const staffName = teamStaff.find(item => Number(item.id) === Number(staffId))?.name || '';
    const send = revision => hrFetch(`/staff/${staffId}`, {
        method: 'PUT',
        headers: revision == null ? {} : { 'X-Staff-Profile-Revision': String(revision) },
        body: isForm ? body : JSON.stringify(body)
    }).catch(error => ({ success: false, error: error?.message ? 'Немає звʼязку із сервером. Спробуйте ще раз.' : 'Не вдалося зберегти.' }));
    return enqueueStaffProfileWrite(async () => {
        if (!isCurrent()) {
            reportStaffProfileWriteAfterClose({ success: false, error: 'картку закрито до відправлення' }, label, staffName);
            return { success: false, stale: true };
        }
        let result = await send(staffProfileRevision);
        if (result?.code === 'STAFF_PROFILE_CONFLICT' && isCurrent()) {
            const choice = await resolveStaffProfileConflict(staffId, keys, isCurrent);
            if (choice.stale) return { success: false, stale: true };
            if (choice.action === 'reload') {
                void reloadStaffProfileCard(staffId);
                return { success: false, cancelled: true, reloaded: true };
            }
            if (choice.action !== 'overwrite') {
                return {
                    success: false,
                    conflict: true,
                    error: choice.error || 'Картку змінив інший оператор. Ваші зміни лишилися в чернетці.'
                };
            }
            result = await send(choice.revision);
        }
        if (result?.success && result.data) {
            if (isCurrent()) staffProfileRevision = result.data.profile_revision ?? staffProfileRevision;
            mergeFreshStaffProfile(result.data);
            refreshStaffTeamCard(staffId);
        }
        if (!isCurrent()) {
            reportStaffProfileWriteAfterClose(result, label, staffName);
            return { ...(result || {}), success: false, stale: true };
        }
        return result || { success: false, error: 'Не вдалося зберегти.' };
    });
}

async function updateStaffProfileFields(staffId, body, isCurrent = () => true, options = {}) {
    const keys = Object.keys(body || {});
    if (!keys.length) return { success: true, skipped: true, noChanges: true };
    return performStaffProfileWrite(staffId, body, { isCurrent, keys, label: options.label || 'Зміни' });
}

// ---------------------------------------------------------------------------
// Section saves (internal steps of the save bar)
// ---------------------------------------------------------------------------

async function saveStaffEdit(options = {}) {
    const staffId = activeEditStaffId();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    const scope = (typeof options === 'string' ? options : options?.scope) === 'work' ? 'work' : 'main';
    const editableFields = parkStaffProfileEditableFields;
    if (editableFields && (!editableFields.size || !canUseHrCapability('hr.staff.profile.edit')
        || !isActiveStaffEditLoad(Number(staffId)))) {
        return { success: false, error: 'staff_profile_edit_unavailable' };
    }
    if (!editableFields && scope === 'work' && !['ready', 'deferred'].includes(document.getElementById('staffEditModal')?.dataset.catalogState)) {
        showNotification('Довідники для редагування робочих даних ще недоступні.', 'error');
        return { success: false, error: 'staff_catalog_unavailable' };
    }
    const button = typeof options === 'object' ? options?.button : null;
    const fullPayload = scope === 'work' ? buildStaffWorkPayload() : buildStaffMainPayload();
    const payloadFields = scope === 'work' ? STAFF_WORK_PAYLOAD_FIELDS : STAFF_MAIN_PAYLOAD_FIELDS;
    const { body, submittedFields } = buildChangedStaffPayload(
        scope,
        fullPayload,
        editableFields ? Object.fromEntries(Object.entries(payloadFields).filter(([key]) => editableFields.has(staffProfilePayloadAccessKey(key)))) : payloadFields
    );
    // TEAM-009: never send an empty PUT {}; nothing changed means nothing to save.
    if (Object.keys(body).length === 0) return { success: true, skipped: true, noChanges: true };
    const invalid = validateStaffProfilePayload(body);
    if (invalid.length) {
        invalid.forEach(error => setStaffProfileFieldError(error.field, error.message));
        return { success: false, validation: true, error: 'Перевірте виділені поля.' };
    }
    const labels = { loadingLabel: 'Збереження…', successLabel: 'Збережено', errorLabel: 'Помилка', isCurrent };
    const shouldSaveShiftPreferences = scope === 'work' && staffProfileDirtyScopes().includes('shift')
        && (Object.prototype.hasOwnProperty.call(body, 'role_type')
            || Object.prototype.hasOwnProperty.call(body, 'secondary_professions'));
    const pendingShiftPreferences = shouldSaveShiftPreferences ? readStaffShiftPreferences() : null;

    return runStaffProfileAction(button || null, labels, async () => {
        const data = await updateStaffProfileFields(staffId, body, isCurrent, {
            label: scope === 'work' ? 'Робочі дані' : 'Дані профілю'
        });
        if (!isCurrent()) return { success: false, stale: true };
        if (data?.cancelled) return data;
        if (!data?.success) {
            if (!applyStaffProfileServerFieldError(data)) {
                showNotification(data?.error || 'Не вдалося зберегти дані профілю', 'error');
            }
            return data || { success: false };
        }
        const fresh = mergeFreshStaffProfile(data.data || { ...body, id: Number(staffId) });
        const currentName = document.getElementById('editStaffName')?.value;
        syncStaffProfileHeaderName(currentName ?? fresh?.name ?? body.name ?? '', fresh || body);
        markStaffProfileScopeFieldsClean(scope, submittedFields);
        const shiftPreferencesSave = shouldSaveShiftPreferences
            ? await saveStaffShiftPreferences(staffId, { payload: pendingShiftPreferences, isCurrent })
                .catch(() => ({ success: false, error: 'Не вдалося підтвердити збереження. Перевірте типові години перед повторною спробою.' }))
            : null;
        if (!isCurrent()) return { success: false, stale: true };
        const shiftPreferencesSaveFailed = shouldSaveShiftPreferences && shiftPreferencesSave?.success !== true;
        if (shouldSaveShiftPreferences && !shiftPreferencesSaveFailed) {
            markStaffProfileScopesClean(['shift']);
        }
        const scheduleRefresh = scope === 'work'
            ? await refreshHrStaffScheduleAfterWorkSave(staffId)
            : null;
        if (!isCurrent()) return { success: false, stale: true };
        const scheduleRefreshFailed = scope === 'work' && scheduleRefresh?.success === false && !scheduleRefresh?.skipped;
        const reportSave = shiftPreferencesSaveFailed || scheduleRefreshFailed ? showNotification : announceStaffProfileStatus;
        reportSave(
            shiftPreferencesSaveFailed
                ? `Професії збережено. Типові години: ${shiftPreferencesSave?.error || 'не вдалося зберегти'}`
                : (scheduleRefreshFailed
                    ? 'Робочі дані збережено, але графік не вдалося оновити автоматично'
                    : (scope === 'work'
                        ? (shouldSaveShiftPreferences ? 'Робочі дані та типові години збережено' : 'Робочі дані збережено')
                        : 'Дані профілю збережено')),
            shiftPreferencesSaveFailed || scheduleRefreshFailed ? 'warning' : 'success'
        );
        // TEAM-005: patch the one list card instead of reloading the whole team;
        // other HR views refresh in the background without holding the button.
        refreshStaffTeamCard(staffId);
        void Promise.resolve().then(refreshHrOperationalViews).catch(() => {});
        if (shiftPreferencesSaveFailed) {
            return {
                success: false,
                partial: true,
                data: data.data,
                error: shiftPreferencesSave?.error || 'shift_preferences_save_failed'
            };
        }
        return data;
    });
}

async function saveStaffRates(staffId, isCurrent = staffProfileSaveIsCurrent(staffId)) {
    if (document.getElementById('staffEditModal')?.dataset.catalogState !== 'ready') {
        showNotification('Довідники для збереження ставок ще недоступні.', 'error');
        return { success: false, error: 'staff_catalog_unavailable' };
    }
    if (staffProfileDirtyScopes().includes('work')) {
        showNotification('Спершу збережіть робочі дані: ставки залежать від вибраних професій.', 'error');
        return { success: false, error: 'work_scope_dirty' };
    }
    const submittedScope = staffProfileScopeFieldSnapshot('rates');
    const submittedInputs = new Map(Array.from(document.querySelectorAll('[data-profession-rate]'))
        .map(input => [input.dataset.professionRate, { value: input.value, removed: input.dataset.rateRemoved }]));
    const body = buildStaffRatesPayload();
    const data = await updateStaffProfileFields(staffId, body, isCurrent, { label: 'Старі ставки' });
    if (!isCurrent() || data?.cancelled) return data;
    if (!data?.success) {
        if (!applyStaffProfileServerFieldError(data)) {
            showNotification(data?.error || 'Не вдалося зберегти ставки професій', 'error');
        }
        return data || { success: false };
    }
    const merged = mergeFreshStaffProfile(data.data || { ...body, id: Number(staffId) });
    const currentScope = staffProfileScopeFieldSnapshot('rates');
    const concurrentEdit = currentScope.size !== submittedScope.size
        || [...currentScope].some(([key, value]) => submittedScope.get(key) !== value);
    if (!concurrentEdit) {
        document.getElementById('editProfessionRates')?.replaceChildren();
        renderStaffProfessionRatesEditor(merged);
        markStaffProfileScopesClean(['rates']);
    } else {
        const savedRates = staffProfessionRateMap(merged);
        const savedBaseline = new Map(submittedScope);
        document.querySelectorAll('[data-profession-rate]').forEach(input => {
            const key = input.dataset.professionRate;
            const savedValue = String(savedRates.get(key) || '');
            const submitted = submittedInputs.get(key);
            input.dataset.originalRate = savedValue;
            savedBaseline.set(input.id, savedValue);
            if (submitted && input.value === submitted.value && input.dataset.rateRemoved === submitted.removed) {
                input.value = savedValue;
                input.dataset.rateRemoved = 'false';
                input.disabled = false;
                const button = input.closest('[data-rate-profession]')?.querySelector('[data-remove-profession-rate]');
                if (!savedRates.has(key)) button?.remove();
                else if (button) button.textContent = 'Видалити ставку';
            }
        });
        staffProfileScopeBaselines.set('rates', savedBaseline);
        updateStaffProfileDirtyIndicators();
    }
    return data;
}

// ---------------------------------------------------------------------------
// Save bar: one «Скасувати / Зберегти зміни» per form tab (TEAM-001, 004, 009)
// ---------------------------------------------------------------------------

function staffProfileScopeChangeCount(scope) {
    if (!staffProfileScopeBaselines.has(scope)) return 0;
    const baseline = staffProfileScopeBaselines.get(scope);
    const current = staffProfileScopeFieldSnapshot(scope);
    if (!(baseline instanceof Map)) return current.size ? 1 : 0;
    // In split-name mode the legacy full-name field mirrors the two name parts.
    const ignored = scope === 'main' && staffProfileHasNameParts() ? 'editStaffName' : '';
    let count = 0;
    new Set([...baseline.keys(), ...current.keys()]).forEach(key => {
        if (key !== ignored && baseline.get(key) !== current.get(key)) count += 1;
    });
    return count;
}

function staffProfileChangeCountLabel(count) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    const word = mod10 === 1 && mod100 !== 11 ? 'зміна'
        : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'зміни' : 'змін';
    return `${count} ${word}`;
}

function formatStaffProfileSavedTime(date = new Date()) {
    try {
        return date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
    } catch {
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    }
}

function staffProfileSaveBarBlockedReason(tab) {
    const modal = document.getElementById('staffEditModal');
    if (tab !== 'work' || !modal || modal.dataset.parkProfileEditMode === 'true') return '';
    if (modal.dataset.catalogState === 'loading') return 'Завантажуємо довідники…';
    if (modal.dataset.catalogState === 'error') return 'Довідники недоступні — збереження призупинено.';
    return '';
}

const STAFF_PROFILE_SAVE_ERROR_TEXT = {
    staff_catalog_unavailable: 'довідники ще недоступні.',
    work_scope_dirty: 'спершу збережіть вкладку «Робота».',
    empty_role_assignments: 'немає допусків для збереження.',
    staff_profile_edit_unavailable: 'редагування недоступне.',
    shift_preferences_save_failed: 'типові години не збережено.',
    missing_staff_id: 'картку не відкрито.'
};

function staffProfileSaveErrorMessage(result) {
    const raw = String(result?.error || '').trim();
    if (STAFF_PROFILE_SAVE_ERROR_TEXT[raw]) return STAFF_PROFILE_SAVE_ERROR_TEXT[raw];
    if (!raw || /^[a-z0-9_]+$/.test(raw) || /^HTTP \d+$/.test(raw)) return 'спробуйте ще раз.';
    return raw;
}

function updateStaffProfileSaveBars() {
    const modal = document.getElementById('staffEditModal');
    if (!modal) return;
    for (const [tab, config] of Object.entries(STAFF_PROFILE_SAVE_BARS)) {
        const bar = modal.querySelector(`[data-staff-save-bar="${tab}"]`);
        const button = modal.querySelector(`#${config.buttonId}`);
        if (!bar || !button) continue;
        const count = config.scopes.reduce((sum, scope) => sum + staffProfileScopeChangeCount(scope), 0);
        const pending = staffProfileSaveBarPending.has(tab);
        let entry = staffProfileSaveBarState.get(tab) || { state: 'idle' };
        if (!pending && ((entry.state === 'saved' && count > 0) || (entry.state === 'error' && count === 0))) {
            entry = { state: 'idle' };
            staffProfileSaveBarState.set(tab, entry);
        }
        const blocked = staffProfileSaveBarBlockedReason(tab);
        const state = pending ? 'saving' : entry.state === 'idle' ? (count ? 'dirty' : 'clean') : entry.state;
        bar.hidden = button.hidden;
        bar.dataset.saveState = state;
        bar.dataset.changeCount = String(count);
        const status = bar.querySelector('[data-save-bar-status]');
        if (status) {
            status.textContent = pending ? 'Збереження…'
                : entry.state === 'error' ? `${staffProfileChangeCountLabel(count)} не збережено: ${entry.message}`
                    : entry.state === 'saved' ? `Збережено о ${entry.time}`
                        : count ? `${staffProfileChangeCountLabel(count)} не збережено`
                            : blocked || 'Змін немає';
        }
        button.disabled = pending || count === 0 || Boolean(blocked);
        button.setAttribute('aria-busy', pending ? 'true' : 'false');
        if (pending) button.dataset.actionState = 'loading';
        else if (entry.state === 'saved') button.dataset.actionState = 'success';
        else if (entry.state === 'error') button.dataset.actionState = 'error';
        else delete button.dataset.actionState;
        const cancel = bar.querySelector('[data-save-bar-cancel]');
        if (cancel) cancel.disabled = pending || count === 0;
    }
    const photoUrl = document.getElementById('editPhotoUrl');
    const clearHint = document.getElementById('editPhotoClearHint');
    if (clearHint) {
        const savedUrl = staffProfileScopeBaselines.get('main')?.get?.('editPhotoUrl');
        clearHint.hidden = !(photoUrl && !photoUrl.value.trim() && savedUrl);
    }
}

function resetStaffProfileSaveBars() {
    staffProfileSaveBarState = new Map();
    staffProfileSaveBarPending = new Map();
    clearStaffProfileFieldErrors();
    updateStaffProfileSaveBars();
}

function staffProfileSaveSteps(tab) {
    const dirty = scope => staffProfileDirtyScopes().includes(scope);
    if (tab === 'main') {
        return [{ when: () => dirty('main'), run: () => saveStaffEdit({ scope: 'main' }) }];
    }
    if (tab === 'work') {
        // Same order and dependencies as the former section buttons: professions and
        // work data first (A'), then typical shifts (C), then roles and admissions (D).
        return [
            { when: () => dirty('work'), run: () => saveStaffEdit({ scope: 'work' }) },
            { when: () => dirty('shift'), run: () => saveStaffShiftPreferencesScope(null, { quiet: true }) },
            { when: () => dirty('roles'), run: () => saveStaffRoleAssignments(null, { quiet: true }) }
        ];
    }
    if (tab === 'payroll') {
        return [{ when: () => dirty('rates'), run: () => saveStaffPayrollScheme(null, { quiet: true }) }];
    }
    return [];
}

async function saveStaffProfileTab(tab) {
    const config = STAFF_PROFILE_SAVE_BARS[tab];
    const staffId = activeEditStaffId();
    const button = config ? document.getElementById(config.buttonId) : null;
    if (!config || !staffId || !button || button.hidden || staffProfileSaveBarPending.has(tab)) {
        return { success: false, ignored: true };
    }
    const dirtyScopes = staffProfileDirtyScopes().filter(scope => config.scopes.includes(scope));
    if (!dirtyScopes.length) {
        updateStaffProfileSaveBars();
        return { success: true, noChanges: true };
    }
    const blocked = staffProfileSaveBarBlockedReason(tab);
    if (blocked) return { success: false, error: blocked };
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    const token = ++staffProfileSaveBarToken;
    clearStaffProfileFieldErrors(tab);
    staffProfileSaveBarPending.set(tab, token);
    staffProfileSaveBarState.set(tab, { state: 'idle' });
    updateStaffProfileSaveBars();
    announceStaffProfileStatus('Зберігаємо зміни…');
    let result = { success: true };
    try {
        for (const step of staffProfileSaveSteps(tab)) {
            if (!step.when()) continue;
            result = await step.run();
            if (!isCurrent() || !result?.success || result?.partial) break;
        }
    } catch (error) {
        console.error('Staff profile save failed', error);
        result = { success: false, error: 'Не вдалося зберегти. Спробуйте ще раз.' };
    } finally {
        if (staffProfileSaveBarPending.get(tab) === token) staffProfileSaveBarPending.delete(tab);
    }
    if (!isCurrent()) return { ...(result || {}), success: false, stale: true };
    if (result?.cancelled) {
        staffProfileSaveBarState.set(tab, { state: 'idle' });
    } else if (result?.success && !result.partial) {
        const time = formatStaffProfileSavedTime();
        staffProfileSaveBarState.set(tab, { state: 'saved', time });
        announceStaffProfileStatus(`Зміни збережено о ${time}`);
    } else {
        const message = staffProfileSaveErrorMessage(result);
        staffProfileSaveBarState.set(tab, { state: 'error', message });
        announceStaffProfileStatus(`Не збережено: ${message}`);
    }
    updateStaffProfileSaveBars();
    if (!result?.success) focusFirstStaffProfileFieldError(tab);
    return result;
}

function restoreStaffMainFields(staff) {
    const name = document.getElementById('editStaffName');
    if (name) name.value = staff.name || '';
    if (staffProfileHasNameParts()) {
        const family = document.getElementById('editStaffFamilyName');
        const given = document.getElementById('editStaffGivenName');
        if (family) family.value = staff.family_name || '';
        if (given) given.value = staff.given_name || '';
    }
    const phone = document.getElementById('editPhone');
    if (phone) phone.value = staff.phone || '';
    setStaffBirthDate(staff.birth_date);
    const personal = {
        editAddress: staff.address || '',
        editEmergencyContact: staff.emergency_contact || '',
        editEmergencyPhone: staff.emergency_phone || '',
        editTelegramId: staff.telegram_id || '',
        editTelegramUsername: staff.telegram_username || ''
    };
    Object.entries(personal).forEach(([id, value]) => {
        const field = document.getElementById(id);
        if (field) field.value = value;
    });
    const showInSchedule = document.getElementById('editShowInSchedule');
    if (showInSchedule) showInSchedule.checked = staff.show_in_schedule !== false;
    const photoUrl = document.getElementById('editPhotoUrl');
    if (photoUrl) photoUrl.value = staff.photo_url || '';
    updateStaffPhotoPreview(staff.photo_url || '');
    syncStaffProfileHeaderName(staff.name || '', staff);
    markStaffProfileScopesClean(['main']);
}

async function restoreStaffWorkFields(staff, staffId) {
    const modal = document.getElementById('staffEditModal');
    const catalogsReady = ['ready', 'deferred'].includes(modal?.dataset.catalogState) && professionCatalogLoadState === 'ready';
    if (catalogsReady) {
        if (modal.dataset.catalogState === 'deferred') setStaffProfileCatalogState(modal, 'ready');
        populateStaffProfessionControls(staff);
    } else {
        populateStaffProfessionControlsPending(staff);
    }
    const position = document.getElementById('editStaffPosition');
    if (position) {
        const value = staff.position || '';
        if (!Array.from(position.options || []).some(option => option.value === value)) {
            populateStaffDirectorySelect(position, [...teamStaff.map(row => row.position), ...hrProfessions.map(row => row.title)], value);
        }
        position.value = value;
    }
    const values = {
        editContractType: staff.contract_type || 'parttime',
        editHireDate: staff.hire_date ? String(staff.hire_date).substring(0, 10) : '',
        editSkills: (staff.skills || []).join(', '),
        editNotes: staff.notes || ''
    };
    Object.entries(values).forEach(([id, value]) => {
        const field = document.getElementById(id);
        if (field) field.value = value;
    });
    markStaffProfileScopesClean(['work']);
    refreshStaffPayrollProfilesFromCurrentForm();
    await Promise.all([
        loadStaffRoleAssignments(staffId),
        loadStaffShiftPreferences(staffId, { force: true })
    ]);
}

async function restoreStaffRateFields(staff, staffId) {
    const hourlyRate = document.getElementById('editHourlyRate');
    if (hourlyRate) hourlyRate.value = staff.hourly_rate ?? 0;
    const rateUnit = document.getElementById('editRateUnit');
    if (rateUnit) rateUnit.value = staffRateUnit(staff);
    syncStaffRateUnitUi(staff);
    if (document.getElementById('staffEditModal')?.dataset.catalogState === 'ready') {
        document.getElementById('editProfessionRates')?.replaceChildren();
        renderStaffProfessionRatesEditor(staff);
    }
    refreshStaffPayrollProfilesFromCurrentForm();
    markStaffProfileScopesClean(['rates']);
}

async function cancelStaffProfileTab(tab) {
    if (!STAFF_PROFILE_SAVE_BARS[tab] || staffProfileSaveBarPending.has(tab)) return { success: false, ignored: true };
    const staffId = Number(activeEditStaffId());
    const staff = teamStaff.find(item => Number(item.id) === staffId);
    if (!staff) return { success: false, ignored: true };
    clearStaffProfileFieldErrors(tab);
    if (tab === 'main') restoreStaffMainFields(staff);
    else if (tab === 'work') await restoreStaffWorkFields(staff, staffId);
    else await restoreStaffRateFields(staff, staffId);
    staffProfileSaveBarState.set(tab, { state: 'idle' });
    updateStaffProfileDirtyIndicators();
    announceStaffProfileStatus('Зміни скасовано');
    return { success: true };
}

function bindStaffProfileSaveBars(modal) {
    if (!modal || modal.dataset.staffProfileSaveBarsReady === 'true') return;
    modal.dataset.staffProfileSaveBarsReady = 'true';
    for (const [tab, config] of Object.entries(STAFF_PROFILE_SAVE_BARS)) {
        const bar = modal.querySelector(`[data-staff-save-bar="${tab}"]`);
        const button = modal.querySelector(`#${config.buttonId}`);
        if (button) {
            decorateStaffProfileActionButton(button);
            button.onclick = event => {
                event?.preventDefault?.();
                return saveStaffProfileTab(tab);
            };
        }
        const cancel = bar?.querySelector('[data-save-bar-cancel]');
        if (cancel) {
            decorateStaffProfileActionButton(cancel);
            cancel.onclick = event => {
                event?.preventDefault?.();
                return cancelStaffProfileTab(tab);
            };
        }
    }
    // Enter in a single-line field of a form tab saves that tab (TEAM-010).
    modal.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        const target = event.target;
        if (!(target instanceof HTMLInputElement) || target.id === 'editSecondaryProfessionSearch') return;
        if (['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'color', 'range'].includes(target.type)) return;
        const tab = normalizeStaffProfileTab(target.closest('[data-staff-profile-panel]')?.dataset.staffProfilePanel);
        const config = STAFF_PROFILE_SAVE_BARS[tab];
        if (!config) return;
        const inScope = config.scopes.some(scope => (STAFF_PROFILE_SCOPE_SELECTORS[scope] || []).some(selector => target.matches(selector)));
        if (!inScope) return;
        event.preventDefault();
        void saveStaffProfileTab(tab);
    });
    // A field error disappears as soon as the user edits that field.
    const clearOnEdit = event => {
        if (event.target?.getAttribute?.('aria-invalid') === 'true') clearStaffProfileFieldError(event.target);
    };
    modal.addEventListener('input', clearOnEdit, true);
    modal.addEventListener('change', clearOnEdit, true);
}
