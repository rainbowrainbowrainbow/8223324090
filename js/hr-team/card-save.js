/**
 * js/hr-team/card-save.js — Staff profile card save: payload builders, saveStaffEdit, saveStaffRates.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function staffProfileHasNameParts() {
    return document.getElementById('editStaffLegacyNameField')?.hidden === true;
}

function staffProfilePayloadAccessKey(key) {
    return key === 'given_name' || key === 'family_name' ? 'name' : key;
}

function buildStaffMainPayload() {
    return {
        ...(staffProfileHasNameParts() ? {
            given_name: document.getElementById('editStaffGivenName')?.value || null,
            family_name: document.getElementById('editStaffFamilyName')?.value || null
        } : { name: document.getElementById('editStaffName')?.value || null }),
        position: document.getElementById('editStaffPosition')?.value || null,
        phone: document.getElementById('editPhone')?.value || null,
        photo_url: document.getElementById('editPhotoUrl')?.value?.trim() || null
    };
}

function buildStaffWorkPayload() {
    const primaryRole = document.getElementById('editRoleType')?.value;
    const body = {
        role_type: primaryRole,
        secondary_professions: normalizeProfessionList(readStaffSecondaryProfessionSelection(), [primaryRole]),
        birth_date: document.getElementById('editBirthDate')?.value || null,
        address: document.getElementById('editAddress')?.value || null,
        emergency_contact: document.getElementById('editEmergencyContact')?.value || null,
        emergency_phone: document.getElementById('editEmergencyPhone')?.value || null,
        telegram_id: document.getElementById('editTelegramId')?.value || null,
        telegram_username: document.getElementById('editTelegramUsername')?.value || null,
        contract_type: document.getElementById('editContractType')?.value || 'parttime',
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
    position: ['editStaffPosition'],
    phone: ['editPhone'],
    photo_url: ['editPhotoUrl']
};

const STAFF_WORK_PAYLOAD_FIELDS = {
    role_type: ['editRoleType', 'editSecondaryProfessions'],
    secondary_professions: ['editRoleType', 'editSecondaryProfessions'],
    birth_date: ['editBirthDate'],
    address: ['editAddress'],
    emergency_contact: ['editEmergencyContact'],
    emergency_phone: ['editEmergencyPhone'],
    telegram_id: ['editTelegramId'],
    telegram_username: ['editTelegramUsername'],
    contract_type: ['editContractType'],
    company_structure_node_id: ['editCompanyStructureNode'],
    skills: ['editSkills'],
    notes: ['editNotes']
};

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
    if (hint) hint.textContent = allowed === null
        ? 'Зберігає професії, структуру, Telegram, контракт, навички й нотатки.'
        : allowed.size ? 'Зберігає адресу, екстрений контакт і нотатки.' : 'Лише перегляд.';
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

async function updateStaffProfileFields(staffId, body, isCurrent = () => true) {
    const write = revision => hrFetch(`/staff/${staffId}`, {
        method: 'PUT',
        headers: revision == null ? {} : { 'X-Staff-Profile-Revision': String(revision) },
        body: JSON.stringify(body)
    });
    let result = await write(staffProfileRevision);
    if (!isCurrent()) return { success: false, stale: true };
    if (result?.code === 'STAFF_PROFILE_CONFLICT') {
        const latest = await hrFetch(`/staff/${staffId}`);
        if (!isCurrent()) return { success: false, stale: true };
        if (latest?.success && latest.data?.profile_revision != null && typeof confirmModal === 'function') {
            const describe = value => Array.isArray(value) || (value && typeof value === 'object')
                ? JSON.stringify(value) : String(value ?? '—');
            const changes = Object.keys(body).map(key => (
                `${key}: ${describe(latest.data[key])} → ${describe(body[key])}`
            )).join('\n');
            const confirmed = await confirmModal(
                `Картку змінив інший оператор. Нижче актуальні та ваші значення.\n\n${changes}\n\nЗастосувати ваші зміни?`,
                { type: 'warning', okText: 'Застосувати мої зміни', cancelText: 'Залишити чернетку' }
            );
            if (!isCurrent()) return { success: false, stale: true };
            if (!confirmed) return { success: false, cancelled: true };
            result = await write(latest.data.profile_revision);
            if (!isCurrent()) return { success: false, stale: true };
        }
    }
    if (result?.success) staffProfileRevision = result.data?.profile_revision ?? staffProfileRevision;
    return result;
}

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
    if (editableFields && Object.keys(body).length === 0) {
        showNotification('Змін для збереження немає', 'info');
        return { success: true, skipped: true };
    }
    const labels = { loadingLabel: 'Збереження…', successLabel: 'Збережено', errorLabel: 'Помилка', isCurrent };
    const shouldSaveShiftPreferences = scope === 'work' && staffProfileDirtyScopes().includes('shift')
        && (Object.prototype.hasOwnProperty.call(body, 'role_type')
            || Object.prototype.hasOwnProperty.call(body, 'secondary_professions'));
    const pendingShiftPreferences = shouldSaveShiftPreferences ? readStaffShiftPreferences() : null;

    return runStaffProfileAction(button || (scope === 'work' ? 'editSaveWork' : 'editSave'), labels, async () => {
        const data = await updateStaffProfileFields(staffId, body, isCurrent);
        if (!isCurrent()) return { success: false, stale: true };
        if (data?.cancelled) return data;
        if (!data?.success) {
            showNotification(data?.error || 'Не вдалося зберегти дані профілю', 'error');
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
        const reportSave = shiftPreferencesSaveFailed || scheduleRefreshFailed || options?.closeAfterSave ? showNotification : announceStaffProfileStatus;
        reportSave(
            shiftPreferencesSaveFailed
                ? `Професії збережено. Типові години: ${shiftPreferencesSave?.error || 'не вдалося зберегти'}`
                : (scheduleRefreshFailed
                    ? 'Робочі дані збережено, але графік не вдалося оновити автоматично'
                    : (scope === 'work'
                        ? (shouldSaveShiftPreferences ? 'Робочі дані та типові години збережено' : 'Робочі дані збережено')
                        : 'Основні дані збережено')),
            shiftPreferencesSaveFailed || scheduleRefreshFailed ? 'warning' : 'success'
        );
        if (options?.closeAfterSave && !shiftPreferencesSaveFailed) await closeHrEditableModal('staffEditModal', true);
        await loadTeam();
        await refreshHrOperationalViews();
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
    const data = await updateStaffProfileFields(staffId, body, isCurrent);
    if (!isCurrent() || data?.cancelled) return data;
    if (!data?.success) {
        showNotification(data?.error || 'Не вдалося зберегти ставки професій', 'error');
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
