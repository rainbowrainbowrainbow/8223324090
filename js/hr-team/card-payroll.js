/**
 * js/hr-team/card-payroll.js — Staff profile card, "Оплата" tab: profession rates editor, payroll scheme form, payroll profiles.
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function renderStaffProfessionRatesEditor(staff = {}) {
    const root = document.getElementById('editProfessionRates');
    if (!root) return;
    const primary = normalizeProfessionKey(document.getElementById('editRoleType')?.value || staff.role_type);
    const rateMap = staffProfessionRateMap(staff);
    const keys = currentStaffProfessionKeysForEdit(staff).filter(key => key && (key !== primary || rateMap.has(key)));
    if (!keys.length) {
        root.innerHTML = '<div class="hr-profession-picker-empty">Окремих ставок професій немає. Для основної професії діє ставка вище.</div>';
        return;
    }
    const currentInputValues = new Map();
    const removedKeys = new Set();
    root.querySelectorAll('[data-profession-rate]').forEach(input => {
        const key = normalizeProfessionKey(input.dataset.professionRate);
        if (key) currentInputValues.set(key, input.value);
        if (input.dataset.rateRemoved === 'true' && rateMap.has(key)) removedKeys.add(key);
    });
    root.innerHTML = keys.map(key => {
        const customRate = rateMap.get(key);
        const displayRate = currentInputValues.has(key)
            ? currentInputValues.get(key)
            : (Number.isFinite(customRate) && customRate > 0 ? customRate : '');
        return `<label class="hr-profession-rate-row" data-rate-profession="${escapeHtml(key)}">
            <span><b>${escapeHtml(professionTitle(key))}</b><small>${key === primary ? 'Окрема ставка основної професії' : 'Додаткова професія'}</small></span>
            <div class="hr-profession-rate-control">
                <input type="number" min="0" step="10" inputmode="decimal" id="editProfessionRate-${escapeHtml(key)}" data-profession-rate="${escapeHtml(key)}" data-original-rate="${customRate || ''}" data-rate-removed="${removedKeys.has(key)}" ${removedKeys.has(key) ? 'disabled' : ''} value="${displayRate ? escapeHtml(displayRate) : ''}" placeholder="Не задана">
                <small>грн/год</small>
                ${rateMap.has(key) ? `<button type="button" data-remove-profession-rate="${escapeHtml(key)}">${removedKeys.has(key) ? 'Скасувати видалення' : 'Видалити ставку'}</button>` : ''}
            </div>
        </label>`;
    }).join('') + '<small>Порожнє поле зберігає наявну ставку. Для видалення натисніть «Видалити ставку».</small>';
    root.onclick = event => {
        const button = event.target.closest('[data-remove-profession-rate]');
        if (!button) return;
        const input = button.closest('[data-rate-profession]').querySelector('[data-profession-rate]');
        const removing = input.dataset.rateRemoved !== 'true';
        if (removing) input.dataset.beforeRemoval = input.value;
        input.dataset.rateRemoved = String(removing);
        input.value = removing ? '' : (input.dataset.beforeRemoval || String(rateMap.get(input.dataset.professionRate) || ''));
        input.disabled = removing;
        button.textContent = removing ? 'Скасувати видалення' : 'Видалити ставку';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };
}

function readStaffProfessionRates() {
    return Array.from(document.querySelectorAll('[data-profession-rate]'))
        .map(input => input.dataset.rateRemoved === 'true'
            ? { profession_key: normalizeProfessionKey(input.dataset.professionRate), remove: true }
            : { profession_key: normalizeProfessionKey(input.dataset.professionRate), hourly_rate: Number(input.value || 0) })
        .filter(row => row.profession_key && (row.remove === true || (Number.isFinite(row.hourly_rate) && row.hourly_rate > 0)));
}

function readStaffProfessionRateChanges() {
    const inputs = Array.from(document.querySelectorAll('[data-profession-rate]'));
    return readStaffProfessionRates().filter(row => row.remove === true || inputs.some(input =>
        normalizeProfessionKey(input.dataset.professionRate) === row.profession_key
        && Number(input.dataset.originalRate || 0) !== row.hourly_rate));
}

function refreshStaffRateEditorFromCurrentForm() {
    const staffId = Number(document.getElementById('editStaffId')?.value);
    const staff = teamStaff.find(item => Number(item.id) === staffId) || {};
    renderStaffProfessionRatesEditor(staff);
}

function syncStaffRateUnitUi(staff = {}) {
    const unit = currentEditRateUnit(staff);
    const label = document.getElementById('editHourlyRateLabel');
    const hint = document.getElementById('editHourlyRateHint');
    const suffix = staffRateUnitSuffix(unit);
    if (label) label.textContent = `Ставка грн/${suffix}`;
    if (hint) {
        hint.textContent = 'Для старих нарахувань і першого варіанта оплати.';
    }
}

function payrollSchemeAmount(scheme = {}, fallbackRate = 0) {
    const config = scheme.config || {};
    const type = scheme.scheme_type || scheme.schemeType || 'hourly';
    if (type === 'per_shift') return Number(config.perShiftRate ?? config.rate ?? config.amount ?? 0);
    if (type === 'monthly_fixed') return Number(config.monthlyAmount ?? config.fixedAmount ?? config.amount ?? 0);
    if (type === 'percent') return Number(config.percentRate ?? config.rate ?? 0);
    if (type === 'manual') return Number(config.manualAmount ?? config.amount ?? 0);
    if (type === 'piece') return Number(config.pieceRate ?? config.rate ?? config.amount ?? 0);
    if (type === 'hybrid') return Number(config.base?.rate ?? config.baseRate ?? fallbackRate ?? 0);
    return Number(config.hourlyRate ?? config.rate ?? fallbackRate ?? 0);
}

function payrollSchemeAmountLabel(type = 'hourly') {
    return {
        per_shift: 'Сума за вихід',
        hourly: 'Ставка за годину',
        monthly_fixed: 'Фікс за місяць',
        percent: 'Відсоток',
        hybrid: 'Базова ставка',
        manual: 'Ручна сума',
        piece: 'Ставка за одиницю'
    }[type] || 'Ставка';
}

function updatePayrollSchemeAmountLabel() {
    const type = document.getElementById('editPayrollSchemeType')?.value || 'hourly';
    const label = document.getElementById('editPayrollSchemeAmountLabel');
    if (label) label.textContent = payrollSchemeAmountLabel(type);
}

function updatePayrollAdvancedVisibility() {
    updatePayrollSchemeAmountLabel();
    const type = document.getElementById('editPayrollSchemeType')?.value || 'hourly';
    const baseKind = document.getElementById('editPayrollBaseKind')?.value || 'hourly';
    const hybridConfig = document.getElementById('editPayrollHybridConfig');
    const monthlyNormConfig = document.getElementById('editPayrollMonthlyNormConfig');
    if (hybridConfig) hybridConfig.hidden = type !== 'hybrid';
    if (monthlyNormConfig) monthlyNormConfig.hidden = !(type === 'monthly_fixed' || (type === 'hybrid' && baseKind === 'monthly_fixed'));
}

function numberFromInput(id, fallback = 0) {
    const value = Number(document.getElementById(id)?.value || fallback || 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function textFromInput(id, fallback = '') {
    return (document.getElementById(id)?.value || fallback || '').trim();
}

function setInputValue(id, value = '') {
    const el = document.getElementById(id);
    if (el) el.value = value === null || value === undefined ? '' : String(value);
}

function setPayrollHybridForm(config = {}, fallbackRate = 0) {
    const base = config.base || {};
    const bonus = (Array.isArray(config.bonusRules) && config.bonusRules[0]) || {};
    const percent = (Array.isArray(config.percentRules) && config.percentRules[0]) || {};
    const deduction = (Array.isArray(config.deductions) && config.deductions[0]) || {};
    const advance = (Array.isArray(config.zrsRules) && config.zrsRules[0])
        || (Array.isArray(config.zrs) && config.zrs[0])
        || (Array.isArray(config.advances) && config.advances[0])
        || {};
    setInputValue('editPayrollBaseKind', base.kind || config.baseKind || 'hourly');
    setInputValue('editPayrollBaseQuantity', base.quantity ?? config.baseQuantity ?? '');
    setInputValue('editPayrollHybridPercentRate', percent.rate ?? percent.percentRate ?? '');
    setInputValue('editPayrollHybridPercentBase', percent.baseAmount ?? percent.percentBase ?? '');
    setInputValue('editPayrollBonusLabel', bonus.label || 'Премія');
    setInputValue('editPayrollBonusAmount', bonus.amount ?? config.bonusAmount ?? '');
    setInputValue('editPayrollDeductionLabel', deduction.label || 'Утримання');
    setInputValue('editPayrollDeductionAmount', deduction.amount ?? config.deductionAmount ?? '');
    setInputValue('editPayrollAdvanceLabel', advance.label || 'ЗРС');
    setInputValue('editPayrollAdvanceAmount', advance.amount ?? config.advanceAmount ?? '');
    const amount = document.getElementById('editPayrollSchemeAmount');
    if (amount && amount.value === '') amount.value = String(base.rate ?? base.amount ?? config.baseRate ?? fallbackRate ?? 0);
}

function payrollMonthlyNormConfig(config = {}, type = 'monthly_fixed') {
    const source = type === 'hybrid' ? (config.base || {}) : config;
    return {
        month: source.monthlyNormMonth || source.monthly_norm_month || '',
        hours: Number(source.monthlyNormMinutes ?? source.monthly_norm_minutes ?? 0) / 60,
        source: source.monthlyNormSource || source.monthly_norm_source || '',
        confirmed: (source.monthlyNormConfirmed ?? source.monthly_norm_confirmed) === true
    };
}

function setPayrollMonthlyNormForm(config = {}, type = 'monthly_fixed') {
    const norm = payrollMonthlyNormConfig(config, type);
    setInputValue('editPayrollMonthlyNormMonth', norm.month);
    setInputValue('editPayrollMonthlyNormHours', norm.hours || '');
    setInputValue('editPayrollMonthlyNormSource', norm.source);
    const confirmed = document.getElementById('editPayrollMonthlyNormConfirmed');
    if (confirmed) confirmed.checked = norm.confirmed;
}

function collectPayrollMonthlyNormFromForm() {
    return {
        monthlyNormMinutes: Math.round(numberFromInput('editPayrollMonthlyNormHours') * 60),
        monthlyNormMonth: textFromInput('editPayrollMonthlyNormMonth') || null,
        monthlyNormSource: textFromInput('editPayrollMonthlyNormSource') || null,
        monthlyNormConfirmed: document.getElementById('editPayrollMonthlyNormConfirmed')?.checked === true
    };
}

function collectPayrollSchemeConfigFromForm(type, amount) {
    if (type === 'monthly_fixed') return collectPayrollMonthlyNormFromForm();
    if (type !== 'hybrid') return {};
    const bonusAmount = numberFromInput('editPayrollBonusAmount');
    const percentRate = numberFromInput('editPayrollHybridPercentRate');
    const deductionAmount = numberFromInput('editPayrollDeductionAmount');
    const advanceAmount = numberFromInput('editPayrollAdvanceAmount');
    const baseKind = document.getElementById('editPayrollBaseKind')?.value || 'hourly';
    return {
        base: {
            ...(baseKind === 'monthly_fixed' ? collectPayrollMonthlyNormFromForm() : {}),
            kind: baseKind,
            rate: amount,
            amount,
            quantity: numberFromInput('editPayrollBaseQuantity')
        },
        bonusRules: bonusAmount ? [{ kind: 'fixed', label: textFromInput('editPayrollBonusLabel', 'Премія'), amount: bonusAmount }] : [],
        percentRules: percentRate ? [{ kind: 'percent', label: 'Відсоток', rate: percentRate, baseAmount: numberFromInput('editPayrollHybridPercentBase') }] : [],
        deductions: deductionAmount ? [{ kind: 'fixed', label: textFromInput('editPayrollDeductionLabel', 'Утримання'), amount: deductionAmount }] : [],
        zrsRules: advanceAmount ? [{ kind: 'fixed', label: textFromInput('editPayrollAdvanceLabel', 'ЗРС'), amount: advanceAmount }] : []
    };
}

function setPayrollSchemeForm(payload = {}) {
    const scheme = payload.active_scheme || payload.activeScheme || null;
    const fallbackRate = Number(payload.fallback_hourly_rate ?? payload.fallbackHourlyRate ?? document.getElementById('editHourlyRate')?.value ?? 0);
    const fallbackUnit = normalizeStaffRateUnit(payload.fallback_rate_unit ?? payload.fallbackRateUnit ?? currentEditRateUnit());
    const type = scheme?.scheme_type || scheme?.schemeType || (fallbackUnit === 'day' ? 'per_shift' : 'hourly');
    const typeSelect = document.getElementById('editPayrollSchemeType');
    const amountInput = document.getElementById('editPayrollSchemeAmount');
    const titleInput = document.getElementById('editPayrollSchemeTitle');
    const fromInput = document.getElementById('editPayrollSchemeEffectiveFrom');
    const toInput = document.getElementById('editPayrollSchemeEffectiveTo');
    const summary = document.getElementById('editPayrollSchemeSummary');
    if (typeSelect) typeSelect.value = type;
    if (amountInput) amountInput.value = String(payrollSchemeAmount(scheme || { scheme_type: type, config: {} }, fallbackRate) || 0);
    setPayrollHybridForm(scheme?.config || {}, fallbackRate);
    setPayrollMonthlyNormForm(scheme?.config || {}, type);
    updatePayrollAdvancedVisibility();
    if (titleInput) titleInput.value = scheme?.title || PAYROLL_SCHEME_LABELS[type] || '';
    if (fromInput) fromInput.value = staffDateInputValue(scheme?.effective_from || scheme?.effectiveFrom);
    if (toInput) toInput.value = staffDateInputValue(scheme?.effective_to || scheme?.effectiveTo);
    if (summary) {
        summary.textContent = scheme
            ? `Активна: ${PAYROLL_SCHEME_LABELS[type] || type} · ${scheme.title || 'без назви'}${scheme.effective_from ? ` · з ${formatStaffDateValue(scheme.effective_from)}` : ''}${scheme.effective_to ? ` · до ${formatStaffDateValue(scheme.effective_to)}` : ''}`
            : `Активної схеми немає. За замовченням використовується HR-ставка: ${fmtMoney(fallbackRate)} / ${staffRateUnitSuffix(fallbackUnit)}.`;
    }
}

async function loadStaffPayrollScheme(staffId) {
    const summary = document.getElementById('editPayrollSchemeSummary');
    if (!summary || !staffId) return;
    const seq = ++staffPayrollSchemeLoadSeq;
    summary.textContent = 'Зарплатна схема завантажується...';
    const data = await hrFetch(`/staff/${staffId}/payroll-scheme`).catch(() => null);
    if (seq !== staffPayrollSchemeLoadSeq || !isActiveStaffEditLoad(staffId)) return { success: false, stale: true };
    if (!data?.success) {
        summary.textContent = data?.error || 'Не вдалося завантажити зарплатну схему.';
        return data || { success: false };
    }
    if (staffProfileDirtyScopes().includes('payroll')) {
        summary.textContent = 'Зарплатну схему змінено під час завантаження. Збережіть або скасуйте зміни перед оновленням.';
        return { success: false, error: 'payroll_draft_changed' };
    }
    setPayrollSchemeForm(data.data || {});
    markStaffProfileScopesClean(['payroll']);
    return data;
}

function currentStaffPayrollProfessionKeys() {
    const primary = normalizeProfessionKey(document.getElementById('editRoleType')?.value || '');
    const secondary = typeof readStaffSecondaryProfessionSelection === 'function'
        ? readStaffSecondaryProfessionSelection()
        : [];
    return normalizeProfessionList([primary, ...secondary]).filter(Boolean);
}

function refreshStaffPayrollProfilesFromCurrentForm() {
    const root = document.getElementById('editStaffPayrollProfiles');
    if (!root || Number(staffPayrollProfileState.staffId || 0) !== Number(activeEditStaffId() || 0)) return;
    renderStaffPayrollProfiles();
}

function staffPayrollProfileById(profileId, rows = staffPayrollProfileState.profiles) {
    const id = Number(profileId);
    return rows.find(profile => Number(profile.id) === id) || null;
}

function staffPayrollProfileProfessionKey(profile = {}) {
    return normalizeProfessionKey(profile.professionKey || profile.profession_key);
}

function staffPayrollAssignmentProfessionKey(assignment = {}) {
    return normalizeProfessionKey(assignment.professionKey || assignment.profession_key);
}

function staffPayrollAssignmentProfileId(assignment = {}) {
    return Number(assignment.profileId || assignment.profile_id || 0);
}

function staffPayrollAssignmentKind(assignment = {}) {
    return String(assignment.assignmentKind || assignment.assignment_kind || 'explicit');
}

function staffPayrollAssignmentFrom(assignment = {}) {
    return staffDateInputValue(assignment.effectiveFrom || assignment.effective_from);
}

function staffPayrollAssignmentTo(assignment = {}) {
    return staffDateInputValue(assignment.effectiveTo || assignment.effective_to);
}

function staffPayrollAssignmentIsActiveOn(assignment = {}, date = todayStr()) {
    const from = staffPayrollAssignmentFrom(assignment);
    const to = staffPayrollAssignmentTo(assignment);
    return (!from || from <= date) && (!to || to >= date);
}

function staffPayrollAssignmentIsFutureOrActive(assignment = {}, fromDate = todayStr()) {
    const to = staffPayrollAssignmentTo(assignment);
    return !to || to >= fromDate;
}

function previousDateString(dateStr) {
    const date = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    date.setDate(date.getDate() - 1);
    return formatDate(date);
}

function staffPayrollAssignmentPayloadFromExisting(assignment = {}, overrides = {}) {
    return {
        id: assignment.id,
        professionKey: overrides.professionKey || staffPayrollAssignmentProfessionKey(assignment),
        profileId: overrides.profileId || staffPayrollAssignmentProfileId(assignment),
        assignmentKind: overrides.assignmentKind || staffPayrollAssignmentKind(assignment),
        effectiveFrom: overrides.effectiveFrom || staffPayrollAssignmentFrom(assignment),
        effectiveTo: Object.prototype.hasOwnProperty.call(overrides, 'effectiveTo')
            ? overrides.effectiveTo
            : (staffPayrollAssignmentTo(assignment) || null)
    };
}

function staffPayrollPlanAssignmentReplacement(professionKey, effectiveFrom = todayStr()) {
    const key = normalizeProfessionKey(professionKey);
    const from = staffDateInputValue(effectiveFrom) || todayStr();
    const updates = [];
    const removeAssignmentIds = [];
    staffPayrollProfileState.assignments
        .filter(assignment => staffPayrollAssignmentProfessionKey(assignment) === key)
        .filter(assignment => staffPayrollAssignmentIsFutureOrActive(assignment, from))
        .forEach(assignment => {
            const currentFrom = staffPayrollAssignmentFrom(assignment);
            const previous = previousDateString(from);
            if (currentFrom && currentFrom < from && previous >= currentFrom) {
                updates.push(staffPayrollAssignmentPayloadFromExisting(assignment, { effectiveTo: previous }));
            } else if (assignment.id) {
                removeAssignmentIds.push(Number(assignment.id));
            }
        });
    return { updates, removeAssignmentIds };
}

function staffPayrollActiveAssignmentForProfession(professionKey, date = todayStr()) {
    const key = normalizeProfessionKey(professionKey);
    return staffPayrollProfileState.assignments
        .filter(assignment => staffPayrollAssignmentProfessionKey(assignment) === key)
        .filter(assignment => staffPayrollAssignmentIsActiveOn(assignment, date))
        .sort((a, b) => {
            const kindDelta = (staffPayrollAssignmentKind(b) === 'temporary' ? 1 : 0) - (staffPayrollAssignmentKind(a) === 'temporary' ? 1 : 0);
            if (kindDelta) return kindDelta;
            return staffPayrollAssignmentFrom(b).localeCompare(staffPayrollAssignmentFrom(a)) || Number(b.id || 0) - Number(a.id || 0);
        })[0] || null;
}

function staffPayrollDefaultProfileForProfession(professionKey) {
    const key = normalizeProfessionKey(professionKey);
    return staffPayrollProfileState.profiles.find(profile =>
        staffPayrollProfileProfessionKey(profile) === key
        && (profile.profileKind || profile.profile_kind) === 'shared'
        && profile.status === 'active'
        && (profile.isDefaultForProfession || profile.is_default_for_profession)
    ) || null;
}

function staffPayrollEffectiveProfileForProfession(professionKey, date = staffPayrollConditionsDate()) {
    const requestedAssignment = staffPayrollActiveAssignmentForProfession(professionKey, date);
    const assignedProfile = requestedAssignment ? staffPayrollProfileById(staffPayrollAssignmentProfileId(requestedAssignment)) : null;
    const defaultProfile = staffPayrollDefaultProfileForProfession(professionKey);
    const assignedVersion = assignedProfile?.status === 'active' ? payrollProfileCurrentVersion(assignedProfile, date) : null;
    const assignment = assignedVersion ? requestedAssignment : null;
    const defaultVersion = defaultProfile ? payrollProfileCurrentVersion(defaultProfile, date) : null;
    const profile = assignedVersion ? assignedProfile : (defaultVersion ? defaultProfile : null);
    return {
        assignment, profile, defaultProfile, version: assignedVersion || defaultVersion,
        warning: requestedAssignment && !assignedVersion ? 'Призначений варіант оплати не має чинних умов на цю дату. Перевірте історію.' : '',
        source: assignment ? (staffPayrollAssignmentKind(assignment) === 'temporary' ? 'temporary' : 'explicit')
            : (profile ? 'inherited' : 'unresolved')
    };
}

function staffPayrollProfileSourceLabel(source = '') {
    return {
        inherited: 'Типові умови професії',
        explicit: 'Обраний варіант',
        temporary: 'Тимчасові умови',
        unresolved: 'Не визначено'
    }[source] || '—';
}

function staffPayrollAssignableProfilesForProfession(professionKey) {
    const key = normalizeProfessionKey(professionKey);
    const staffId = Number(activeEditStaffId());
    return staffPayrollProfileState.profiles
        .filter(profile => staffPayrollProfileProfessionKey(profile) === key)
        .filter(profile => profile.status !== 'archived')
        .filter(profile => {
            const kind = profile.profileKind || profile.profile_kind;
            if (kind !== 'personal') return true;
            return Number(profile.ownerStaffId || profile.owner_staff_id || 0) === staffId;
        })
        .sort((a, b) => {
            const defaultDelta = Number(Boolean(b.isDefaultForProfession || b.is_default_for_profession)) - Number(Boolean(a.isDefaultForProfession || a.is_default_for_profession));
            if (defaultDelta) return defaultDelta;
            const kindDelta = String(a.profileKind || a.profile_kind || '').localeCompare(String(b.profileKind || b.profile_kind || ''));
            if (kindDelta) return kindDelta;
            return String(a.title || '').localeCompare(String(b.title || ''), 'uk');
        });
}

function staffPayrollProfileSelectOptions(professionKey) {
    return staffPayrollAssignableProfilesForProfession(professionKey).map(profile => {
        const version = payrollProfileCurrentVersion(profile, staffPayrollConditionsDate()) || payrollProfileLatestVersion(profile);
        const owner = payrollProfileOwnerLabel(profile);
        const kind = profile.profileKind || profile.profile_kind || 'shared';
        const rate = version ? ` · ${payrollProfileMoney(version.defaultRate ?? version.default_rate)} ${payrollProfileRateUnitLabel(version.rateUnit || version.rate_unit)}` : '';
        return {
            value: String(profile.id),
            label: `${staffPayrollProfileTitle(profile)} · ${payrollProfileKindLabel(kind)}${owner ? ` · ${owner}` : ''}${rate}${version ? ` · ${staffPayrollVersionPeriod(version)}` : ''}`
        };
    });
}

function staffPayrollLegacyRateForProfession(professionKey) {
    const key = normalizeProfessionKey(professionKey);
    const primary = normalizeProfessionKey(document.getElementById('editRoleType')?.value || '');
    const unit = normalizeStaffRateUnit(currentEditRateUnit());
    const professionInput = Array.from(document.querySelectorAll('[data-profession-rate]'))
        .find(input => normalizeProfessionKey(input.dataset.professionRate) === key);
    const primaryRate = Number(document.getElementById('editHourlyRate')?.value || 0);
    const explicitRate = Number(professionInput?.value || 0);
    if (key && key !== primary && Number.isFinite(explicitRate) && explicitRate > 0) {
        return { rate: explicitRate, rateUnit: 'hour', source: 'Окрема погодинна ставка' };
    }
    if (key !== primary) return { rate: 0, rateUnit: 'hour', source: 'Окрему ставку не задано' };
    if (Number.isFinite(primaryRate) && primaryRate > 0) {
        return { rate: primaryRate, rateUnit: unit, source: 'Основна стара ставка' };
    }
    return { rate: 0, rateUnit: unit, source: 'Не задано' };
}

function staffPayrollProfileDayDiff(activeProfile = null, baseProfile = null) {
    const activeVersion = payrollProfileCurrentVersion(activeProfile || {}, staffPayrollConditionsDate());
    const baseVersion = payrollProfileCurrentVersion(baseProfile || {}, staffPayrollConditionsDate());
    if (!activeVersion || !baseVersion) return [];
    const activeUnit = normalizeStaffRateUnit(activeVersion.rateUnit || activeVersion.rate_unit);
    const baseUnit = normalizeStaffRateUnit(baseVersion.rateUnit || baseVersion.rate_unit);
    const diffs = [];
    if (activeUnit !== baseUnit) {
        diffs.push(`одиниця: ${payrollProfileRateUnitLabel(baseUnit)} → ${payrollProfileRateUnitLabel(activeUnit)}`);
    }
    const activeDefault = payrollProfileNumber(activeVersion.defaultRate ?? activeVersion.default_rate, 0);
    const baseDefault = payrollProfileNumber(baseVersion.defaultRate ?? baseVersion.default_rate, 0);
    if (activeDefault !== baseDefault) {
        diffs.push(`ставка: ${payrollProfileMoney(baseDefault)} → ${payrollProfileMoney(activeDefault)}`);
    }
    if (activeUnit !== 'month' || baseUnit !== 'month') {
        PAYROLL_PROFILE_WEEKDAYS.forEach(day => {
            const activeRate = payrollProfileRateForDay(activeVersion, day.iso);
            const baseRate = payrollProfileRateForDay(baseVersion, day.iso);
            if (activeRate !== baseRate) diffs.push(`${day.short}: ${payrollProfileMoney(baseRate)} → ${payrollProfileMoney(activeRate)}`);
        });
    }
    return diffs;
}

const STAFF_PAYROLL_RATE_PERIODS = Object.freeze([
    { key: 'weekday', label: 'Будні', daysLabel: 'Пн–Пт', isoWeekdays: [1, 2, 3, 4, 5] },
    { key: 'weekend', label: 'Вихідні', daysLabel: 'Сб–Нд', isoWeekdays: [6, 7] }
]);

function staffPayrollProfilePeriodRate(version = null, period = STAFF_PAYROLL_RATE_PERIODS[0]) {
    if (!version) return { value: '—', hint: 'Умови не задані', mixed: false };
    const unit = normalizeStaffRateUnit(version.rateUnit || version.rate_unit);
    if (unit === 'month') {
        return { value: '—', hint: 'Для місячної ставки не застосовується', mixed: false };
    }
    const rates = period.isoWeekdays.map(day => payrollProfileRateForDay(version, day));
    const uniqueRates = [...new Set(rates)];
    const mixed = uniqueRates.length > 1;
    const value = mixed
        ? `${payrollProfileMoney(Math.min(...uniqueRates))}–${payrollProfileMoney(Math.max(...uniqueRates))}`
        : payrollProfileMoney(uniqueRates[0] || 0);
    return {
        value,
        hint: `${period.daysLabel}${mixed ? ' · по днях різна' : ''}`,
        mixed
    };
}

function staffPayrollProfilePeriodSummary(version = null) {
    return STAFF_PAYROLL_RATE_PERIODS.map(period => {
        const rate = staffPayrollProfilePeriodRate(version, period);
        return `<div data-payroll-rate-period="${period.key}"${rate.mixed ? ' class="is-mixed"' : ''}>
            <span>${period.label}</span>
            <strong>${escapeHtml(rate.value)}</strong>
            <small>${escapeHtml(rate.hint)}</small>
        </div>`;
    }).join('');
}

// ---- Оплата tab view (stream C, UI only) -------------------------------------
// The summary, the one «Змінити умови оплати» menu and the old-rate block below
// only render markup. Every action button keeps its data-staff-payroll-profile-action,
// data-profession-key and data-profile-id, so handleStaffPayrollProfileAction() and
// the request payloads are the same as before.

function staffPayrollModalIcon(name) {
    return window.HrTeamUi?.icon(name) || undefined;
}

function staffPayrollProfileTitle(profile = {}) {
    return String(profile?.title || '').trim() || 'Варіант без назви';
}

function staffPayrollDate(value) {
    const iso = String(value || '').slice(0, 10);
    if (!iso) return '';
    return window.HrTeamUi?.formatDate(iso) || formatStaffDateValue(iso);
}

function staffPayrollPeriodText(from, to) {
    const start = staffPayrollDate(from);
    const end = staffPayrollDate(to);
    if (start && end) return `${start} – ${end}`;
    if (start) return `з ${start}`;
    return end ? `до ${end}` : '—';
}

function staffPayrollRate(rate, unit = 'hour') {
    return `${payrollProfileMoney(rate)}/${staffRateUnitSuffix(unit)}`;
}

function staffPayrollVersionPeriod(version = null) {
    if (!version) return 'немає чинної ставки';
    return staffPayrollPeriodText(version.effectiveFrom || version.effective_from, version.effectiveTo || version.effective_to);
}

function staffPayrollAuditActionLabel(action = '') {
    return {
        staff_payroll_profile_assignments_update: 'Змінено умови оплати',
        payroll_profile_create: 'Створено варіант оплати',
        payroll_profile_clone: 'Створено індивідуальні умови',
        payroll_profile_version_create: 'Нова ставка',
        payroll_profile_draft_update: 'Змінено чернетку варіанта',
        payroll_profile_activate: 'Варіант оплати увімкнено',
        payroll_profile_archive: 'Варіант оплати в архіві',
        payroll_profile_bulk_apply: 'Застосовано до кількох працівників',
        payroll_profile_sync_from_base: 'Оновлено з типових умов'
    }[String(action || '')] || 'Зміна умов оплати';
}

function staffPayrollSourceStatus(source = '', profileKind = '') {
    if (source === 'explicit' && profileKind === 'personal') return { tone: 'info', text: 'Індивідуальні умови' };
    return {
        inherited: { tone: 'ok', text: 'Типові умови професії' },
        explicit: { tone: 'info', text: 'Обраний варіант' },
        temporary: { tone: 'warn', text: 'Тимчасові умови' },
        unresolved: { tone: 'muted', text: 'Умови не визначено' }
    }[source] || { tone: 'muted', text: 'Умови не визначено' };
}

function renderStaffPayrollStatus(tone, text) {
    return window.HrTeamUi?.status(tone, text) || `<span class="ht-status" data-tone="${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
}

function renderStaffPayrollProfileDiff(activeProfile = null, baseProfile = null) {
    if (!activeProfile || !baseProfile || Number(activeProfile.id) === Number(baseProfile.id)) return '';
    const diffs = staffPayrollProfileDayDiff(activeProfile, baseProfile);
    if (!diffs.length) return '';
    return `<p class="hr-staff-payroll-note">Відмінності від типових умов: ${diffs.slice(0, 8).map(escapeHtml).join(' · ')}${diffs.length > 8 ? ' · …' : ''}</p>`;
}

function staffPayrollProfileRateOnDate(version, date) {
    if ((version.rateUnit || version.rate_unit) === 'month') return version.defaultRate ?? version.default_rate;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    return payrollProfileRateForDay(version, weekday === 0 ? 7 : weekday);
}

function renderStaffPayrollFuture(professionKey) {
    const rows = staffPayrollFutureConditions(professionKey);
    if (!rows.length) return '';
    return `<details class="hr-staff-payroll-future">
        <summary>Заплановані зміни: ${rows.length}</summary>
        <ul>${rows.map(row => `<li><span>з ${escapeHtml(staffPayrollDate(row.date))}</span> ${escapeHtml(row.profile ? staffPayrollProfileTitle(row.profile) : 'Умови не визначено')}${row.version ? ` · ${escapeHtml(staffPayrollRate(row.version.defaultRate ?? row.version.default_rate, row.version.rateUnit || row.version.rate_unit))}` : ''} · ${escapeHtml(staffPayrollProfileSourceLabel(row.source))}</li>`).join('')}</ul>
    </details>`;
}

const STAFF_PAYROLL_CHANGE_ACTIONS = Object.freeze([
    { action: 'change', icon: 'money', label: 'Змінити ставку з дати', hint: 'Нова ставка чинного варіанта діє з вибраної дати', needs: 'profile' },
    { action: 'choose', icon: 'briefcase', label: 'Обрати інший варіант оплати', hint: 'Один із готових варіантів для цієї професії' },
    { action: 'clone', icon: 'user', label: 'Зробити індивідуальні умови', hint: 'Копія чинних умов лише для цього працівника', needs: 'profile' },
    { action: 'temporary', icon: 'timer', label: 'Тимчасові умови', hint: 'Інший варіант на обмежений період' },
    { action: 'use-default', icon: 'undo', label: 'Повернути типові умови професії', hint: 'Як у всіх працівників цієї професії', needs: 'assignment' }
]);

function staffPayrollChangeBlockedReason() {
    if (!hrCanUsePayrollAction('manage_payroll_rules')) return 'Немає права змінювати умови оплати';
    if (staffProfileDirtyScopes().includes('work')) return 'Спершу збережіть робочі дані працівника';
    return '';
}

function renderStaffPayrollChangeMenu(key, profile, assignment) {
    const blocked = staffPayrollChangeBlockedReason();
    const blockedAttr = blocked ? ` disabled title="${escapeHtml(blocked)}"` : '';
    const items = STAFF_PAYROLL_CHANGE_ACTIONS.map(item => {
        const missing = (item.needs === 'profile' && !profile) || (item.needs === 'assignment' && !assignment);
        const profileAttr = item.action === 'change' || item.action === 'clone' ? ` data-profile-id="${profile ? Number(profile.id) : ''}"` : '';
        return `<li><button type="button" class="hr-staff-payroll-change-item" data-staff-payroll-profile-action="${item.action}" data-profession-key="${escapeHtml(key)}"${profileAttr}${missing ? ' disabled' : blockedAttr}>
            ${window.HrTeamUi?.icon(item.icon) || ''}<span><b>${escapeHtml(item.label)}</b><small>${escapeHtml(item.hint)}</small></span>
        </button></li>`;
    }).join('');
    return `<details class="hr-staff-payroll-change">
        <summary>Змінити умови оплати</summary>
        ${blocked ? `<p class="hr-staff-payroll-note" role="note">${escapeHtml(blocked)}.</p>` : ''}
        <ul class="hr-staff-payroll-change-list">${items}</ul>
    </details>`;
}

function renderStaffPayrollTerm(label, value, note = '', attrs = '') {
    return `<div${attrs}><dt>${escapeHtml(label)}</dt><dd>${value}${note ? `<small>${note}</small>` : ''}</dd></div>`;
}

function renderStaffPayrollProfileCard(professionKey) {
    const key = normalizeProfessionKey(professionKey);
    const { assignment, profile, defaultProfile, source, version, warning } = staffPayrollEffectiveProfileForProfession(key);
    const primary = normalizeProfessionKey(document.getElementById('editRoleType')?.value || '');
    const profileKind = profile?.profileKind || profile?.profile_kind || '';
    const status = staffPayrollSourceStatus(source, profileKind);
    const legacy = staffPayrollLegacyRateForProfession(key);
    const unit = version ? normalizeStaffRateUnit(version.rateUnit || version.rate_unit) : '';
    const terms = [];
    if (profile) {
        terms.push(renderStaffPayrollTerm('Варіант оплати', escapeHtml(staffPayrollProfileTitle(profile)), profileKind ? escapeHtml(payrollProfileKindLabel(profileKind)) : ''));
    } else {
        terms.push(renderStaffPayrollTerm('Варіант оплати', legacy.rate > 0 ? 'Стара ставка' : 'Не задано', legacy.rate > 0 ? '' : 'Немає чинних умов на вибрану дату'));
    }
    if (version) {
        terms.push(renderStaffPayrollTerm('Одиниця', escapeHtml(payrollProfileRateUnitLabel(unit))));
        if (unit === 'month') {
            terms.push(renderStaffPayrollTerm('Оклад', escapeHtml(payrollProfileMoney(version.defaultRate ?? version.default_rate))));
        } else {
            STAFF_PAYROLL_RATE_PERIODS.forEach(period => {
                const rate = staffPayrollProfilePeriodRate(version, period);
                terms.push(renderStaffPayrollTerm(period.label, escapeHtml(rate.value), escapeHtml(rate.hint),
                    ` data-payroll-rate-period="${period.key}"${rate.mixed ? ' class="is-mixed"' : ''}`));
            });
        }
        const period = assignment
            ? staffPayrollPeriodText(staffPayrollAssignmentFrom(assignment), staffPayrollAssignmentTo(assignment))
            : staffPayrollVersionPeriod(version);
        terms.push(renderStaffPayrollTerm('Діє', escapeHtml(period)));
    } else if (legacy.rate > 0) {
        terms.push(renderStaffPayrollTerm('Ставка', escapeHtml(staffPayrollRate(legacy.rate, legacy.rateUnit)), escapeHtml(legacy.source)));
    }
    const notes = [
        version?.payRules && window.HrPayRules ? `<p class="hr-staff-payroll-note hr-pay-rule-summary">${escapeHtml(window.HrPayRules.describe(version.payRules))}</p>` : '',
        ...Object.entries(version?.payRules?.conditionReviews || {}).filter(([, review]) => review).map(([condition, review]) =>
            `<p class="hr-staff-payroll-note">${escapeHtml(window.HrPayRules.describeReview(condition, review, version.payRules))}${review.state === 'confirmed' ? '' : '. Перевірте через «Змінити ставку з дати».'}</p>`),
        profile?.templateOrigin ? '<p class="hr-staff-payroll-note">Умови скопійовано з вакансії. Зміни вакансії цю ставку не змінюють.</p>' : '',
        profile && legacy.rate > 0 ? `<p class="hr-staff-payroll-note">Стара ставка ${escapeHtml(staffPayrollRate(legacy.rate, legacy.rateUnit))} не застосовується.</p>` : '',
        warning ? `<p class="hr-staff-payroll-note" data-tone="warn" role="status">${escapeHtml(warning)}</p>` : '',
        renderStaffPayrollProfileDiff(profile, defaultProfile)
    ].join('');
    return `<article class="hr-staff-payroll-profile-card" data-staff-payroll-profession="${escapeHtml(key)}" aria-labelledby="staffPayrollProfession-${escapeHtml(key)}">
        <header class="hr-staff-payroll-profile-card-head">
            <h4 id="staffPayrollProfession-${escapeHtml(key)}">${escapeHtml(professionTitle(key) || key)}${key === primary ? '<span>основна професія</span>' : ''}</h4>
            ${renderStaffPayrollStatus(status.tone, status.text)}
        </header>
        <dl class="hr-staff-payroll-terms">${terms.join('')}</dl>
        ${notes}
        ${renderStaffPayrollFuture(key)}
        <div class="hr-staff-payroll-profile-actions">
            ${renderStaffPayrollChangeMenu(key, profile, assignment)}
            <button type="button" class="hr-staff-payroll-link" data-staff-payroll-profile-action="history" data-profession-key="${escapeHtml(key)}">Історія</button>
            <button type="button" class="hr-staff-payroll-link" data-staff-payroll-profile-action="rules-workspace" data-profession-key="${escapeHtml(key)}">Рівень і бази відсотків</button>
        </div>
    </article>`;
}

function renderStaffPayrollLegacyPanel(professionKeys = currentStaffPayrollProfessionKeys()) {
    const blocked = staffPayrollChangeBlockedReason();
    const blockedAttr = blocked ? ` disabled title="${escapeHtml(blocked)}"` : '';
    const rows = professionKeys.map(key => {
        const legacy = staffPayrollLegacyRateForProfession(key);
        return `<li class="hr-staff-payroll-legacy-row" data-legacy-profession="${escapeHtml(key)}">
            <span><b>${escapeHtml(professionTitle(key) || key)}</b><small>${legacy.rate > 0 ? escapeHtml(`${staffPayrollRate(legacy.rate, legacy.rateUnit)} · ${legacy.source}`) : escapeHtml(legacy.source)}</small></span>
            <button type="button" class="btn-secondary" data-staff-payroll-profile-action="convert-legacy" data-profession-key="${escapeHtml(key)}"${blockedAttr}>${legacy.rate > 0 ? 'Перенести в індивідуальні умови' : 'Створити індивідуальні умови'}</button>
        </li>`;
    }).join('');
    return `<section class="hr-staff-payroll-legacy-panel" aria-labelledby="staffPayrollLegacyTitle">
        <h4 id="staffPayrollLegacyTitle">Перенести стару ставку в нові умови</h4>
        ${rows ? `<ul>${rows}</ul>` : '<p class="hr-payroll-profile-empty-state">Професії ще не вибрані.</p>'}
    </section>`;
}

function bindStaffPayrollLegacyRoot(root) {
    if (!root || root.dataset.bound === 'true') return;
    root.dataset.bound = 'true';
    root.addEventListener('click', event => {
        const button = event.target.closest('[data-staff-payroll-profile-action]');
        if (!button) return;
        event.preventDefault();
        void handleStaffPayrollProfileAction(button);
    });
}

function renderStaffPayrollProfiles() {
    const root = document.getElementById('editStaffPayrollProfiles');
    if (!root) return;
    const legacyRoot = document.getElementById('editStaffPayrollLegacy');
    const professionKeys = currentStaffPayrollProfessionKeys();
    if (!professionKeys.length) {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Додайте працівнику професію, щоб налаштувати її оплату.</div>';
        if (legacyRoot) legacyRoot.innerHTML = '';
        return;
    }
    if (!canViewPayrollWorkspace()) {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Немає права переглядати умови оплати.</div>';
        if (legacyRoot) legacyRoot.innerHTML = '';
        return;
    }
    const cards = professionKeys.map(renderStaffPayrollProfileCard).join('');
    if (legacyRoot) {
        bindStaffPayrollLegacyRoot(legacyRoot);
        root.innerHTML = cards;
        legacyRoot.innerHTML = renderStaffPayrollLegacyPanel(professionKeys);
    } else {
        root.innerHTML = cards + renderStaffPayrollLegacyPanel(professionKeys);
    }
}

async function loadStaffPayrollProfiles(staffId, options = {}) {
    if (!canViewPayrollWorkspace()) return { success: false, status: 403 };
    const root = document.getElementById('editStaffPayrollProfiles');
    if (!root || !staffId) return null;
    const seq = ++staffPayrollProfilesLoadSeq;
    root.setAttribute('aria-busy', 'true');
    root.innerHTML = '<div class="hr-payroll-profile-empty-state">Завантажуємо умови оплати…</div>';
    const [profilesResponse, assignmentsResponse] = await Promise.all([
        hrFetch('/payroll-profiles?include_archived=true').catch(error => ({ success: false, error: error?.message })),
        hrFetch(`/staff/${Number(staffId)}/payroll-profile-assignments?include_past=true`).catch(error => ({ success: false, error: error?.message })),
        ensureProfessionsLoaded({ silent: true })
    ]);
    if (seq !== staffPayrollProfilesLoadSeq || !isActiveStaffEditLoad(staffId)) return { success: false, stale: true };
    root.setAttribute('aria-busy', 'false');
    if (!profilesResponse?.success || !assignmentsResponse?.success) {
        const error = profilesResponse?.error || assignmentsResponse?.error || 'Не вдалося завантажити умови оплати.';
        staffPayrollProfileState = { staffId: Number(staffId), profiles: [], assignments: [], history: null, preview: null, error };
        root.innerHTML = renderStaffFoundationEmpty(error);
        return { success: false, error, status: profilesResponse?.status || assignmentsResponse?.status };
    }
    staffPayrollProfileState = {
        ...staffPayrollProfileState,
        staffId: Number(staffId),
        profiles: Array.isArray(profilesResponse.data) ? profilesResponse.data : [],
        assignments: Array.isArray(assignmentsResponse.data?.assignments) ? assignmentsResponse.data.assignments : [],
        history: null,
        error: ''
    };
    renderStaffPayrollProfiles();
    return { success: true };
}

function ensureStaffPayrollProfileCanMutate() {
    if (!hrCanUsePayrollAction('manage_payroll_rules')) {
        showNotification('Немає права змінювати умови оплати.', 'error');
        return false;
    }
    if (staffProfileDirtyScopes().includes('work')) {
        showNotification('Спершу збережіть робочі дані працівника: професії змінилися, тому зміни оплати поки недоступні.', 'warning');
        void activateStaffProfileTab('work');
        return false;
    }
    return true;
}

async function staffPayrollSaveAssignmentPatch(staffId, assignments = [], removeAssignmentIds = [], reason = '') {
    const response = await hrFetch(`/staff/${Number(staffId)}/payroll-profile-assignments`, {
        method: 'PUT',
        body: {
            mode: 'patch',
            assignments,
            removeAssignmentIds,
            reason: reason || 'Staff payroll profile assignment update'
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося змінити умови оплати', 'error');
        return response || { success: false };
    }
    staffPayrollProfileState.assignments = Array.isArray(response.data?.assignments) ? response.data.assignments : staffPayrollProfileState.assignments;
    await Promise.allSettled([
        loadStaffPayrollProfiles(staffId, { force: true }),
        loadStaffPayrollProfilePreview(staffId, { force: true })
    ]);
    return response;
}

async function useDefaultStaffPayrollProfile(professionKey) {
    if (!ensureStaffPayrollProfileCanMutate()) return { success: false };
    const staffId = activeEditStaffId();
    const key = normalizeProfessionKey(professionKey);
    const result = await formModal(`Типові умови професії · ${professionTitle(key) || key}`, [
        { key: 'effectiveFrom', label: 'Дата початку', type: 'date', required: true, defaultValue: todayStr() },
        { key: 'reason', label: 'Причина', required: true, defaultValue: 'Повернення до базового зарплатного профілю' }
    ], { icon: staffPayrollModalIcon('undo'), okText: 'Повернути типові умови' });
    if (!result) return { cancelled: true };
    const plan = staffPayrollPlanAssignmentReplacement(key, result.effectiveFrom);
    const response = await staffPayrollSaveAssignmentPatch(staffId, plan.updates, plan.removeAssignmentIds, result.reason);
    if (response?.success) showNotification('Повернено типові умови професії', 'success');
    return response;
}

async function chooseStaffPayrollProfile(professionKey, options = {}) {
    if (!ensureStaffPayrollProfileCanMutate()) return { success: false };
    const staffId = activeEditStaffId();
    const key = normalizeProfessionKey(professionKey);
    const profileOptions = staffPayrollProfileSelectOptions(key);
    if (!profileOptions.length) {
        showNotification('Для цієї професії ще немає чинних варіантів оплати.', 'warning');
        return { success: false, error: 'no_profiles' };
    }
    const isTemporary = options.assignmentKind === 'temporary';
    const result = await formModal(`${isTemporary ? 'Тимчасові умови' : 'Обрати варіант оплати'} · ${professionTitle(key) || key}`, [
        { key: 'profileId', label: 'Варіант оплати', type: 'select', options: profileOptions, required: true },
        { key: 'effectiveFrom', label: 'Дата початку', type: 'date', required: true, defaultValue: todayStr() },
        { key: 'effectiveTo', label: 'Дата завершення', type: 'date', required: isTemporary, hint: isTemporary ? 'Для тимчасових умов дата завершення обовʼязкова.' : 'Залиште порожнім, якщо без завершення.' },
        { key: 'reason', label: 'Причина', required: true, defaultValue: isTemporary ? 'Тимчасова ставка працівника' : 'Призначення зарплатного профілю працівнику' }
    ], {
        icon: staffPayrollModalIcon(isTemporary ? 'timer' : 'briefcase'),
        okText: isTemporary ? 'Призначити тимчасово' : 'Призначити',
        validate: values => {
            if (values.effectiveTo && values.effectiveTo < values.effectiveFrom) return { key: 'effectiveTo', message: 'Дата завершення має бути не раніше дати початку.' };
            if (isTemporary && !values.effectiveTo) return { key: 'effectiveTo', message: 'Для тимчасового призначення вкажіть дату завершення.' };
            return null;
        }
    });
    if (!result) return { cancelled: true };
    const plan = staffPayrollPlanAssignmentReplacement(key, result.effectiveFrom);
    const assignments = [
        ...plan.updates,
        {
            professionKey: key,
            profileId: Number(result.profileId),
            assignmentKind: isTemporary ? 'temporary' : 'explicit',
            effectiveFrom: result.effectiveFrom,
            effectiveTo: result.effectiveTo || null
        }
    ];
    const response = await staffPayrollSaveAssignmentPatch(staffId, assignments, plan.removeAssignmentIds, result.reason);
    if (response?.success) showNotification('Умови оплати призначено', 'success');
    return response;
}

async function cloneStaffPayrollProfile(professionKey, profileId = null) {
    if (!ensureStaffPayrollProfileCanMutate()) return { success: false };
    const staffId = activeEditStaffId();
    const key = normalizeProfessionKey(professionKey);
    const source = staffPayrollProfileById(profileId) || staffPayrollEffectiveProfileForProfession(key).profile;
    if (!source) {
        showNotification('Немає чинних умов, які можна скопіювати. Спершу оберіть варіант оплати.', 'warning');
        return { success: false, error: 'missing_source_profile' };
    }
    const staffName = document.getElementById('editStaffName')?.value?.trim() || `Staff #${staffId}`;
    const version = payrollProfileCurrentVersion(source);
    const copied = version
        ? `${payrollProfileMoney(version.defaultRate ?? version.default_rate)} · ${payrollProfileRateUnitLabel(version.rateUnit || version.rate_unit)} · ${payrollProfileVersionDayChips(version).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}`
        : 'Чинної ставки немає.';
    const result = await formModal(`Індивідуальні умови · ${professionTitle(key) || key}`, [
        { key: 'note', type: 'note', text: `Буде створено окрему копію умов «${staffPayrollProfileTitle(source)}» лише для цього працівника. Скопійовано: ${copied}` },
        { key: 'title', label: 'Назва', required: true, defaultValue: `${source.title || 'Профіль'} · ${staffName}` },
        { key: 'effectiveFrom', label: 'Дата призначення', type: 'date', required: true, defaultValue: todayStr() },
        { key: 'reason', label: 'Причина', required: true, defaultValue: 'Індивідуальні умови оплати працівника' }
    ], { icon: staffPayrollModalIcon('user'), okText: 'Створити й призначити' });
    if (!result) return { cancelled: true };
    const cloneResponse = await hrFetch(`/payroll-profiles/${Number(source.id)}/clone`, {
        method: 'POST',
        body: {
            ownerStaffId: staffId,
            title: result.title,
            effectiveFrom: result.effectiveFrom,
            assign: false,
            reason: result.reason
        }
    });
    if (!cloneResponse?.success) {
        showNotification(cloneResponse?.error || 'Не вдалося створити індивідуальні умови', 'error');
        return cloneResponse || { success: false };
    }
    const clone = cloneResponse.data?.profile || cloneResponse.data;
    const plan = staffPayrollPlanAssignmentReplacement(key, result.effectiveFrom);
    const assignmentResponse = await staffPayrollSaveAssignmentPatch(staffId, [
        ...plan.updates,
        {
            professionKey: key,
            profileId: Number(clone.id),
            assignmentKind: 'explicit',
            effectiveFrom: result.effectiveFrom,
            effectiveTo: null
        }
    ], plan.removeAssignmentIds, result.reason);
    if (assignmentResponse?.success) {
        showNotification('Індивідуальні умови створено. Щоб змінити ставку, оберіть «Змінити умови оплати».', 'success');
    }
    return assignmentResponse;
}

function staffPayrollPeriodDraft(version = null, period = STAFF_PAYROLL_RATE_PERIODS[0]) {
    if (!version || normalizeStaffRateUnit(version.rateUnit || version.rate_unit) === 'month') {
        return { value: '', mixed: false };
    }
    const rates = period.isoWeekdays.map(day => payrollProfileRateForDay(version, day));
    const uniqueRates = [...new Set(rates)];
    return {
        value: uniqueRates.length === 1 && uniqueRates[0] > 0 ? String(uniqueRates[0]) : '',
        mixed: uniqueRates.length > 1
    };
}

function staffPayrollVersionPeriodFields(version = null) {
    const drafts = new Map(STAFF_PAYROLL_RATE_PERIODS.map(period => [
        period.key,
        staffPayrollPeriodDraft(version, period)
    ]));
    const mixedPeriods = STAFF_PAYROLL_RATE_PERIODS.filter(period => drafts.get(period.key)?.mixed);
    return [
        ...(mixedPeriods.length ? [{
            key: 'periodRateNotice',
            type: 'note',
            text: `Зараз у групі «${mixedPeriods.map(period => period.label).join(', ')}» ставка різна по днях. Нова ставка буде однаковою для всієї групи.`
        }] : []),
        ...STAFF_PAYROLL_RATE_PERIODS.map(period => ({
            key: `${period.key}Rate`,
            label: `${period.label} (${period.daysLabel})`,
            type: 'number',
            required: true,
            hiddenWhen: values => normalizeStaffRateUnit(values.rateUnit || 'hour') === 'month',
            defaultValue: drafts.get(period.key)?.value || '',
            placeholder: 'Ставка',
            hint: `Одна ставка для ${period.daysLabel}.`
        }))
    ];
}

function validateStaffPayrollPeriodRates(values = {}) {
    const defaultRate = Number(values.defaultRate);
    if (!Number.isFinite(defaultRate) || defaultRate <= 0) {
        return { key: 'defaultRate', message: 'Ставка має бути більшою за нуль.' };
    }
    const unit = normalizeStaffRateUnit(values.rateUnit || 'hour');
    if (unit === 'month') {
        // The day fields are hidden when switching a daily/hourly profile to a
        // month. The collector discards them; requiring hidden fields to be
        // cleared would make this transition impossible in the form.
        return null;
    }
    for (const period of STAFF_PAYROLL_RATE_PERIODS) {
        const key = `${period.key}Rate`;
        const rate = Number(values[key]);
        if (!Number.isFinite(rate) || rate <= 0) {
            return { key, message: `Ставка «${period.label}» має бути більшою за нуль.` };
        }
    }
    return null;
}

function staffPayrollDayRatesFromPeriods(values = {}, defaultRate = Number(values.defaultRate)) {
    if (normalizeStaffRateUnit(values.rateUnit || 'hour') === 'month') return [];
    const dayRates = [];
    STAFF_PAYROLL_RATE_PERIODS.forEach(period => {
        const rate = Number(values[`${period.key}Rate`]);
        if (!Number.isFinite(rate) || rate <= 0 || rate === Number(defaultRate)) return;
        period.isoWeekdays.forEach(isoWeekday => dayRates.push({ isoWeekday, rate }));
    });
    return dayRates;
}

async function changeStaffPayrollProfileVersion(professionKey, profileId = null) {
    if (!ensureStaffPayrollProfileCanMutate()) return { success: false };
    const key = normalizeProfessionKey(professionKey);
    const profile = staffPayrollProfileById(profileId) || staffPayrollEffectiveProfileForProfession(key).profile;
    if (!profile) return { success: false, error: 'missing_profile' };
    const version = payrollProfileCurrentVersion(profile, staffPayrollConditionsDate()) || payrollProfileLatestVersion(profile);
    const kind = profile.profileKind || profile.profile_kind;
    if (kind === 'shared') {
        const confirmed = await confirmHrAction('Це спільний варіант оплати. Нова ставка зміниться в усіх, хто його має. Щоб змінити лише цьому працівнику, спершу оберіть «Зробити індивідуальні умови».', {
            type: 'warning',
            okText: 'Продовжити'
        });
        if (!confirmed) return { cancelled: true };
    }
    const unit = normalizeStaffRateUnit(version?.rateUnit || version?.rate_unit || 'hour');
    const defaultRate = payrollProfileNumber(version?.defaultRate ?? version?.default_rate, 0);
    const result = await formModal(`Змінити ставку з дати · ${staffPayrollProfileTitle(profile)}`, [
        { key: 'rateUnit', label: 'Одиниця оплати', type: 'select', defaultValue: unit, options: [
            { value: 'hour', label: 'Погодинна оплата' },
            { value: 'day', label: 'За вихід' },
            { value: 'month', label: 'Місячний оклад' }
        ] },
        { key: 'defaultRate', label: 'Ставка', type: 'number', required: true, defaultValue: String(defaultRate || '') },
        ...staffPayrollVersionPeriodFields(version),
        ...(window.HrPayRules?.fields(version) || []),
        { key: 'effectiveFrom', label: 'Нова ставка діє з', type: 'date', required: true, defaultValue: payrollProfileNextEffectiveDate(profile) },
        { key: 'changeReason', label: 'Причина зміни', required: true, defaultValue: 'Зміна умов оплати з картки працівника' }
    ], {
        icon: staffPayrollModalIcon('money'),
        okText: 'Зберегти нову ставку',
        className: 'hr-pay-rule-form',
        validate: values => validateStaffPayrollPeriodRates(values) || window.HrPayRules?.validate(values, version)
    });
    if (!result) return { cancelled: true };
    const nextDefaultRate = payrollProfileNumber(result.defaultRate, NaN);
    const dayRates = staffPayrollDayRatesFromPeriods(result, nextDefaultRate);
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/versions`, {
        method: 'POST',
        body: {
            rateUnit: normalizeStaffRateUnit(result.rateUnit),
            defaultRate: nextDefaultRate,
            effectiveFrom: result.effectiveFrom,
            changeReason: result.changeReason,
            dayRates,
            payRules: window.HrPayRules?.collect(result, version)
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося зберегти нову ставку', 'error');
        return response || { success: false };
    }
    showNotification('Нову ставку збережено', 'success');
    await Promise.allSettled([
        loadStaffPayrollProfiles(activeEditStaffId(), { force: true }),
        loadStaffPayrollProfilePreview(activeEditStaffId(), { force: true })
    ]);
    return response;
}

async function convertLegacyStaffPayrollProfile(professionKey) {
    if (!ensureStaffPayrollProfileCanMutate()) return { success: false };
    const staffId = activeEditStaffId();
    const key = normalizeProfessionKey(professionKey);
    const staffName = document.getElementById('editStaffName')?.value?.trim() || `Staff #${staffId}`;
    const legacy = staffPayrollLegacyRateForProfession(key);
    const result = await formModal(`Індивідуальні умови · ${professionTitle(key) || key}`, [
        { key: 'title', label: 'Назва', required: true, defaultValue: `Профіль · ${staffName}` },
        { key: 'rateUnit', label: 'Одиниця оплати', type: 'select', defaultValue: legacy.rateUnit, options: [
            { value: 'hour', label: 'Погодинна оплата' },
            { value: 'day', label: 'За вихід' },
            { value: 'month', label: 'Місячний оклад' }
        ] },
        { key: 'defaultRate', label: 'Ставка', type: 'number', required: true, defaultValue: legacy.rate > 0 ? String(legacy.rate) : '' },
        ...staffPayrollVersionPeriodFields({
            rateUnit: legacy.rateUnit,
            defaultRate: legacy.rate,
            dayRates: []
        }),
        ...(window.HrPayRules?.fields({ rateUnit: legacy.rateUnit }) || []),
        { key: 'effectiveFrom', label: 'Дата початку', type: 'date', required: true, defaultValue: todayStr() },
        { key: 'reason', label: 'Причина', required: true, defaultValue: 'Індивідуальні умови оплати працівника' }
    ], { icon: staffPayrollModalIcon('repeat'), okText: 'Створити й призначити', className: 'hr-pay-rule-form',
        validate: values => validateStaffPayrollPeriodRates(values) || window.HrPayRules?.validate(values, { rateUnit: legacy.rateUnit }) });
    if (!result) return { cancelled: true };
    const dayRates = staffPayrollDayRatesFromPeriods(result, Number(result.defaultRate));
    const createResponse = await hrFetch('/payroll-profiles', {
        method: 'POST',
        body: {
            title: result.title,
            professionKey: key,
            profileKind: 'personal',
            ownerStaffId: staffId,
            isDefaultForProfession: false,
            status: 'active',
            rateUnit: normalizeStaffRateUnit(result.rateUnit),
            defaultRate: Number(result.defaultRate),
            effectiveFrom: result.effectiveFrom,
            changeReason: result.reason,
            dayRates,
            payRules: window.HrPayRules?.collect(result, { rateUnit: legacy.rateUnit })
        }
    });
    if (!createResponse?.success) {
        showNotification(createResponse?.error || 'Не вдалося створити індивідуальні умови', 'error');
        return createResponse || { success: false };
    }
    const profile = createResponse.data;
    const plan = staffPayrollPlanAssignmentReplacement(key, result.effectiveFrom);
    const assignmentResponse = await staffPayrollSaveAssignmentPatch(staffId, [
        ...plan.updates,
        {
            professionKey: key,
            profileId: Number(profile.id),
            assignmentKind: 'explicit',
            effectiveFrom: result.effectiveFrom,
            effectiveTo: null
        }
    ], plan.removeAssignmentIds, result.reason);
    if (assignmentResponse?.success) showNotification('Індивідуальні умови створено й призначено', 'success');
    return assignmentResponse;
}

async function showStaffPayrollProfileHistory(professionKey = '') {
    const staffId = activeEditStaffId();
    const response = await hrFetch(`/staff/${Number(staffId)}/payroll-profile-history?limit=60`);
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося завантажити історію оплати', 'error');
        return response || { success: false };
    }
    const key = normalizeProfessionKey(professionKey);
    const assignments = Array.isArray(response.data?.assignments) ? response.data.assignments : [];
    const audit = Array.isArray(response.data?.audit) ? response.data.audit : [];
    const assignmentLines = assignments
        .filter(item => !key || staffPayrollAssignmentProfessionKey(item) === key)
        .slice(0, 12)
        .map(item => `${professionTitle(staffPayrollAssignmentProfessionKey(item)) || staffPayrollAssignmentProfessionKey(item)} · ${item.profileTitle || item.profile_title || 'Варіант без назви'} · ${staffPayrollAssignmentKind(item) === 'temporary' ? 'тимчасово' : 'постійно'} · з ${staffPayrollDate(staffPayrollAssignmentFrom(item))}${staffPayrollAssignmentTo(item) ? ` до ${staffPayrollDate(staffPayrollAssignmentTo(item))}` : ''}`);
    const auditLines = audit.slice(0, 8).map(item => `${formatStaffHistoryTime(item.createdAt || item.created_at)} · ${staffPayrollAuditActionLabel(item.action)} · ${item.performedBy || item.performed_by || 'система'}`);
    await formModal(`Історія оплати${key ? ` · ${professionTitle(key) || key}` : ''}`, [
        { key: 'assignments', type: 'note', text: `Призначення:\n${assignmentLines.length ? assignmentLines.join('\n') : 'Немає призначень для вибраної професії.'}` },
        { key: 'audit', type: 'note', text: `Журнал змін:\n${auditLines.length ? auditLines.join('\n') : 'Подій ще немає.'}` }
    ], { icon: staffPayrollModalIcon('clock'), okText: 'Закрити', cancelText: 'Закрити', type: 'info' });
    return response;
}

function staffPayrollPreviewMonthRange(month) {
    const safe = /^\d{4}-\d{2}$/.test(String(month || '')) ? month : todayStr().slice(0, 7);
    const [year, monthNumber] = safe.split('-').map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    return {
        month: safe,
        from: `${safe}-01`,
        to: `${safe}-${String(lastDay).padStart(2, '0')}`
    };
}

function staffPayrollProfileApproxBaseDelta(row = {}) {
    const segments = Array.isArray(row.profession_rate_summary) ? row.profession_rate_summary : [];
    return segments.reduce((sum, segment) => {
        const key = normalizeProfessionKey(segment.profession_key || segment.professionKey || segment.key);
        const defaultProfile = staffPayrollDefaultProfileForProfession(key);
        const effective = staffPayrollEffectiveProfileForProfession(key).profile;
        if (!key || !defaultProfile || !effective || Number(defaultProfile.id) === Number(effective.id)) return sum;
        const defaultVersion = payrollProfileCurrentVersion(defaultProfile);
        if (!defaultVersion) return sum;
        const unit = normalizeStaffRateUnit(segment.rate_unit || segment.rateUnit || defaultVersion.rateUnit || defaultVersion.rate_unit || 'hour');
        const activeRate = Number(segment.rate || 0);
        const baseRate = payrollProfileNumber(defaultVersion.defaultRate ?? defaultVersion.default_rate, 0);
        const quantity = unit === 'month'
            ? 1
            : unit === 'day'
                ? Number(segment.days || row.days_worked || 0)
                : Number(segment.hours || row.hours_worked || 0);
        if (!Number.isFinite(activeRate) || !Number.isFinite(baseRate) || !Number.isFinite(quantity)) return sum;
        return sum + ((activeRate - baseRate) * quantity);
    }, 0);
}

function renderStaffPayrollProfilePreview(data = {}) {
    const root = document.getElementById('editStaffPayrollProfilePreview');
    if (!root) return;
    const staffId = Number(activeEditStaffId());
    const rows = Array.isArray(data.data) ? data.data : [];
    const row = rows.find(item => Number(item.staff_id || item.staffId) === staffId);
    if (!row) {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">За вибраний період немає даних про оплату цього працівника.</div>';
        return;
    }
    const scheduled = row.days_scheduled ?? row.scheduled_days ?? row.planned_days ?? null;
    const actualDays = Number(row.days_worked || 0);
    const hours = Number(row.hours_worked || 0);
    const total = Number(row.total_salary || row.estimated_salary || 0);
    const base = Number(row.base_salary || 0);
    const overtime = Number(row.overtime_pay || 0);
    const delta = staffPayrollProfileApproxBaseDelta(row);
    const segments = Array.isArray(row.profession_rate_summary) ? row.profession_rate_summary : [];
    root.innerHTML = `<div class="hr-staff-payroll-preview-summary">
        <div><span>Заплановані виходи</span><strong>${scheduled == null ? '—' : Number(scheduled)}</strong></div>
        <div><span>Фактичні виходи</span><strong>${actualDays}</strong><small>${hours.toLocaleString('uk-UA')} год</small></div>
        <div><span>Очікувана сума</span><strong>${fmtMoney(total)}</strong><small>основна ${fmtMoney(base)} · понаднормові ${fmtMoney(overtime)}</small></div>
        <div><span>Різниця від типових умов</span><strong class="${delta >= 0 ? 'is-positive' : 'is-negative'}">${delta ? fmtMoney(Math.round(delta)) : '0 ₴'}</strong><small>орієнтовно, за ставками професій</small></div>
    </div>
    <div class="hr-staff-payroll-preview-segments">
        ${segments.length ? segments.map(segment => {
            const key = normalizeProfessionKey(segment.profession_key || segment.professionKey || segment.key);
            const profileId = segment.profile_id || segment.profileId;
            const profileTitle = segment.profile_title || segment.profileTitle || (profileId ? 'Варіант без назви' : 'Стара ставка');
            const unit = normalizeStaffRateUnit(segment.rate_unit || segment.rateUnit || 'hour');
            const quantity = unit === 'day' ? `${Number(segment.days || 0)} вих.` : unit === 'month' ? '1 період' : `${Number(segment.hours || 0).toLocaleString('uk-UA')} год`;
            return `<span>${escapeHtml(professionTitle(key) || key)} · ${escapeHtml(profileTitle)} · ${escapeHtml(staffPayrollRate(Number(segment.rate || 0), unit))} · ${escapeHtml(quantity)}</span>`;
        }).join('') : '<span>Розбивки за професіями немає.</span>'}
    </div>`;
}

async function loadStaffPayrollProfilePreview(staffId, options = {}) {
    const root = document.getElementById('editStaffPayrollProfilePreview');
    if (!root || !staffId) return null;
    const monthInput = document.getElementById('editPayrollProfilePreviewMonth');
    if (monthInput && !monthInput.value) monthInput.value = currentSalaryMonth() || todayStr().slice(0, 7);
    const range = staffPayrollPreviewMonthRange(monthInput?.value || currentSalaryMonth());
    const seq = ++staffPayrollProfilePreviewSeq;
    root.setAttribute('aria-busy', 'true');
    root.innerHTML = '<div class="hr-payroll-profile-empty-state">Рахуємо…</div>';
    const response = await hrFetch(`/salary?month=${encodeURIComponent(range.month)}&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`).catch(error => ({ success: false, error: error?.message }));
    if (seq !== staffPayrollProfilePreviewSeq || !isActiveStaffEditLoad(staffId)) return { success: false, stale: true };
    root.setAttribute('aria-busy', 'false');
    if (!response?.success) {
        root.innerHTML = renderStaffFoundationEmpty(response?.error || 'Не вдалося порахувати. Спробуйте ще раз.');
        return response || { success: false };
    }
    staffPayrollProfileState.preview = response;
    renderStaffPayrollProfilePreview(response);
    return response;
}

async function showStaffPayrollProfileSimulator() {
    const staffId = Number(activeEditStaffId());
    if (!staffId) return;
    const professionKeys = currentStaffPayrollProfessionKeys();
    if (!professionKeys.length) {
        showNotification('Спочатку додайте працівнику професію', 'warning');
        return;
    }
    const defaultProfession = professionKeys[0];
    const professionOptions = professionKeys.map(key => ({ value: key, label: professionTitle(key) || key }));
    const profileOptions = staffPayrollProfileState.profiles
        .filter(profile => profile.status !== 'archived')
        .map(profile => ({
            value: String(profile.id),
            label: `${staffPayrollProfileTitle(profile)} · ${professionTitle(staffPayrollProfileProfessionKey(profile)) || staffPayrollProfileProfessionKey(profile)}`
        }));
    const active = staffPayrollEffectiveProfileForProfession(defaultProfession).profile;
    if (!active) {
        showNotification('Для порівняння потрібні чинні умови оплати', 'warning');
        return;
    }
    const range = payrollProfileForecastRange(6);
    const result = await formModal('Порівняти варіанти оплати', [
        { key: 'professionKey', label: 'Професія', type: 'select', options: professionOptions, defaultValue: defaultProfession, required: true },
        { key: 'profileAId', label: 'Варіант А', type: 'select', options: profileOptions, defaultValue: String(active.id), required: true },
        { key: 'profileBId', label: 'Варіант Б для порівняння', type: 'select', options: [{ value: '', label: 'Не порівнювати' }, ...profileOptions] },
        { key: 'from', label: 'З дати', type: 'date', defaultValue: range.from, required: true },
        { key: 'to', label: 'До дати', type: 'date', defaultValue: range.to, required: true },
        { key: 'hoursPerDay', label: 'Годин на день', type: 'number', defaultValue: '8', required: true },
        { key: 'exits', label: 'К-сть виходів у періоді', type: 'number', placeholder: 'порожньо = усі дні' },
        { key: 'weekdays', label: 'Дні тижня через кому (1 — понеділок)', placeholder: '1,2,3,4,5 або 6,7' }
    ], { icon: staffPayrollModalIcon('calc'), okText: 'Порахувати' });
    if (!result) return;
    const response = await hrFetch('/payroll-profiles/simulator', {
        method: 'POST',
        body: {
            staffId,
            professionKey: result.professionKey,
            profileAId: Number(result.profileAId),
            profileBId: result.profileBId ? Number(result.profileBId) : null,
            from: result.from,
            to: result.to,
            hoursPerDay: Number(result.hoursPerDay || 0),
            exits: result.exits ? Number(result.exits) : 0,
            weekdays: String(result.weekdays || '').split(',').map(item => Number(item.trim())).filter(Number.isInteger)
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося порахувати порівняння', 'error');
        return;
    }
    const data = response.data || {};
    const primary = data.primary || {};
    const compare = data.compare || null;
    const breakdown = payrollProfileResultLines(primary.breakdown, row => row.dailyNorm
        ? `• ${row.date} · ставка ${payrollProfileMoney(row.rate)} · ${row.paidMinutes} хв із ${row.dailyNorm.minutes} хв (${row.dailyNorm.source === 'weekday' ? 'норма дня тижня' : 'базова норма'}) · ${payrollProfileMoney(row.amount)}`
        : `• ${row.date}: ${payrollProfileMoney(row.amount)} · ${row.formula}`, 10);
    const compareText = compare
        ? `\n\nВаріант Б: ${compare.profile?.title || ''}\nСума Б: ${payrollProfileMoney(compare.total)}\nРізниця Б − А: ${payrollProfileMoney(data.delta)}`
        : '';
    const review = payrollProfileReviewNote([...(primary.blockingIssues || []), ...(compare?.blockingIssues || [])]);
    const assumptions = payrollProfileAssumptionsNote([...(primary.conditionAssumptions || []), ...(compare?.conditionAssumptions || [])]);
    await formModal('Результат порівняння', [
        ...(review ? [{ key: 'review', type: 'note', text: review }] : []),
        ...(assumptions ? [{ key: 'assumptions', type: 'note', text: assumptions }] : []),
        { key: 'note', type: 'note', text: `Варіант А: ${primary.profile?.title || ''}\nПеріод: ${primary.period?.from || result.from} — ${primary.period?.to || result.to}\nСума А: ${payrollProfileMoney(primary.total)}${compareText}\n\nПо днях:\n${breakdown || 'Немає робочих днів у сценарії.'}` }
    ], { icon: staffPayrollModalIcon('calc'), okText: 'Закрити' });
}

async function handleStaffPayrollProfileAction(button) {
    const action = button?.dataset?.staffPayrollProfileAction;
    const professionKey = button?.dataset?.professionKey || '';
    const profileId = button?.dataset?.profileId || null;
    const actionMap = {
        'use-default': () => useDefaultStaffPayrollProfile(professionKey),
        choose: () => chooseStaffPayrollProfile(professionKey),
        clone: () => cloneStaffPayrollProfile(professionKey, profileId),
        temporary: () => chooseStaffPayrollProfile(professionKey, { assignmentKind: 'temporary' }),
        change: () => changeStaffPayrollProfileVersion(professionKey, profileId),
        history: () => showStaffPayrollProfileHistory(professionKey),
        'rules-workspace': () => window.HrCompensationUi?.employee(professionKey),
        'convert-legacy': () => convertLegacyStaffPayrollProfile(professionKey)
    };
    if (!actionMap[action]) return { success: false, error: 'unknown_action' };
    return runStaffProfileAction(button, {
        loadingLabel: 'Обробка…',
        successLabel: 'Готово',
        errorLabel: 'Помилка'
    }, actionMap[action]);
}

// Internal step of the «Оплата» save bar. Request order, endpoints and payloads
// are unchanged; options.quiet only drops the success toast because the save
// bar shows the visible result.
async function saveStaffPayrollScheme(button = null, options = {}) {
    const staffId = activeEditStaffId();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    return runStaffProfileAction(button, {
        loadingLabel: 'Збереження…',
        successLabel: 'Збережено',
        errorLabel: 'Помилка',
        isCurrent
    }, async () => {
        if (!staffId) return { success: false, error: 'missing_staff_id' };
        const dirtyScopes = new Set(staffProfileDirtyScopes());
        let savedRates = false;
        let savedScheme = false;
        let result = { success: true, noChanges: true };

        if (dirtyScopes.has('rates')) {
            result = await saveStaffRates(staffId, isCurrent);
            if (!isCurrent()) return { success: false, stale: true };
            if (!result?.success) return result || { success: false };
            savedRates = true;
        }
        if (dirtyScopes.has('payroll')) {
            const schemeType = document.getElementById('editPayrollSchemeType')?.value || 'hourly';
            const amount = Number(document.getElementById('editPayrollSchemeAmount')?.value || 0);
            const config = collectPayrollSchemeConfigFromForm(schemeType, amount);
            result = await hrFetch(`/staff/${staffId}/payroll-scheme`, {
                method: 'PUT',
                body: {
                    scheme_type: schemeType,
                    amount,
                    config,
                    title: document.getElementById('editPayrollSchemeTitle')?.value || PAYROLL_SCHEME_LABELS[schemeType] || schemeType,
                    effective_from: document.getElementById('editPayrollSchemeEffectiveFrom')?.value || null,
                    effective_to: document.getElementById('editPayrollSchemeEffectiveTo')?.value || null
                }
            });
            if (!isCurrent()) return { success: false, stale: true };
            if (!result?.success) {
                showNotification(result?.error || 'Не вдалося зберегти зарплатну схему', 'error');
                return result || { success: false };
            }
            await loadStaffPayrollScheme(staffId);
            if (!isCurrent()) return { success: false, stale: true };
            markStaffProfileScopesClean(['payroll']);
            savedScheme = true;
        }
        if (options.quiet) return result;
        if (savedRates && savedScheme) showNotification('Оплату збережено', 'success');
        else if (savedRates) showNotification('Резервні ставки збережено', 'success');
        else if (savedScheme) showNotification('Зарплатну схему оновлено', 'success');
        else showNotification('Змін в оплаті немає', 'info');
        return result;
    });
}
