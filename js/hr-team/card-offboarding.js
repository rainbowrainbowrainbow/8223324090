/**
 * js/hr-team/card-offboarding.js — Ending cooperation with a person (TEAM-016).
 *
 * Not a tab: a dialog opened from the card header menu «⋯ → Завершити співпрацю»,
 * with the readiness check, the fields and completeStaffOffboarding() exactly as
 * before (same POST /staff/:id/offboarding payload). People whose cooperation has
 * already ended get a read-only «Історія завершення» block in «Профіль».
 *
 * Classic script. It shares the global scope with js/hr-page.js and the other
 * js/hr-team/*.js files and must be loaded after js/hr-page.js in the order listed
 * in hr.html.
 */

function staffOffboardingDestinationLabel(poolStatus) {
    return poolStatus === 'blacklisted' ? 'Архів і чорний список' : 'Лише архів';
}

function staffOffboardingAccountLabel(action) {
    return {
        none: 'акаунт не змінювався',
        review: 'акаунт перевірено вручну',
        disable: 'акаунт у CRM вимкнено'
    }[action] || '';
}

function renderStaffOffboarding(rows = []) {
    if (!rows.length) return renderStaffFoundationEmpty('Подій завершення ще немає.');
    // TEAM-020: show every event the server returns (GET /offboarding sends up to 20,
    // newest first); the old client cap of 5 hid earlier rehire cycles.
    return rows.map(item => {
        const account = staffOffboardingAccountLabel(item.account_action);
        const resources = Number(item.open_resource_count || 0);
        const details = [
            item.reason || 'Без причини',
            account,
            resources ? `неповернуті ресурси: ${resources}` : ''
        ].filter(Boolean).join(' · ');
        return `<article class="hr-staff-offboarding-event${resources ? ' is-warning' : ''}">
            <b>${escapeHtml(formatStaffDateValue(item.effective_date))} · ${escapeHtml(staffOffboardingDestinationLabel(item.target_pool_status))}</b>
            <span>${escapeHtml(details)}</span>
        </article>`;
    }).join('');
}

function staffOffboardingAccountBlockerText(readiness = {}) {
    const needsAccountAccess = (readiness.disable_blockers || []).some(item => item.block_reason === 'requires_manage_accounts');
    return needsAccountAccess
        ? 'Щоб вимкнути акаунт у CRM, потрібен доступ до керування акаунтами.'
        : 'Акаунт у CRM захищений або це ваш поточний акаунт — автоматично вимкнути не можна.';
}

function renderStaffOffboardingReadiness(payload = {}, lifecycle = null) {
    const openResources = Number(payload.open_resource_count || 0);
    const activeAccounts = Number(payload.active_account_count || 0);
    const documentAlerts = Number(payload.document_alert_count || 0);
    const outstandingPayroll = Number(payload.outstanding_payroll_installment_count || 0);
    const outstandingPayrollAmount = Number(payload.outstanding_payroll_installment_amount || 0);
    const lifecycleMetrics = lifecycle?.metrics || null;
    const futureScheduleCount = Number(lifecycleMetrics?.future_schedule_count || 0);
    const openTimeRecordCount = Number(lifecycleMetrics?.open_time_record_count || 0);
    const activeChanges = futureScheduleCount + openTimeRecordCount;
    const hasBlockers = Array.isArray(payload.disable_blockers) && payload.disable_blockers.length > 0;
    const resourceList = (payload.open_resources || []).slice(0, 3).map(item => {
        const due = item.return_on_employment_end ? ' · при завершенні співпраці'
            : item.due_return_at ? ` · до ${formatStaffDateValue(item.due_return_at)}` : '';
        return `<li>${escapeHtml(item.title || 'Ресурс')} · ${escapeHtml(String(item.quantity || 1))} шт.${escapeHtml(due)}</li>`;
    }).join('');
    const accountList = (payload.active_accounts || []).slice(0, 3).map(account => {
        const role = ROLE_LABELS[account.role] || 'роль не вказана';
        const flags = account.is_current_user ? ' · ваш акаунт' : (account.is_protected ? ' · захищений' : '');
        return `<li>${escapeHtml(account.username || account.name || 'Акаунт у CRM')} · ${escapeHtml(role)}${escapeHtml(flags)}</li>`;
    }).join('');
    const documentList = (payload.document_alerts || []).slice(0, 3).map(item => {
        const source = STAFF_OFFBOARDING_DOC_SOURCE_LABELS[item.source] || 'Документ';
        const expires = item.expires_at ? ` · до ${formatStaffDateValue(item.expires_at)}` : '';
        return `<li>${escapeHtml(source)}: ${escapeHtml(item.title || 'без назви')}${escapeHtml(expires)}</li>`;
    }).join('');
    const row = (tone, value, label, list = '') => `<div class="hr-offboarding-check ${tone}">
            <b>${escapeHtml(String(value))}</b><span>${escapeHtml(label)}</span>${list ? `<ul>${list}</ul>` : ''}
        </div>`;
    return `<div class="hr-offboarding-readiness-grid">
            ${row(openResources ? 'is-warning' : 'is-ok', openResources, 'неповернуті ресурси', resourceList)}
            ${row(activeAccounts ? 'is-info' : 'is-muted', activeAccounts, 'акаунти в CRM', accountList)}
            ${row(documentAlerts ? 'is-warning' : 'is-ok', documentAlerts, 'документи з терміном', documentList)}
            ${row(outstandingPayroll ? 'is-warning' : 'is-ok', outstandingPayroll, outstandingPayroll
                ? `невиплачені частини оплати · ${outstandingPayrollAmount.toLocaleString('uk-UA')} ₴`
                : 'невиплачені частини оплати')}
            ${row(lifecycleMetrics ? (activeChanges ? 'is-warning' : 'is-ok') : 'is-muted', lifecycleMetrics ? activeChanges : '—', 'майбутні й відкриті зміни')}
        </div>
        ${hasBlockers ? `<p class="hr-offboarding-readiness-alert" role="note">${escapeHtml(staffOffboardingAccountBlockerText(payload))}</p>` : ''}`;
}

function staffOffboardingIsCompleted() {
    return staffOffboardingCompleted === true;
}

function renderStaffOffboardingHistory(offboarding) {
    const section = document.getElementById('staffOffboardingHistory');
    const root = document.getElementById('editStaffOffboarding');
    if (!section || !root) return;
    const rows = offboarding?.success && Array.isArray(offboarding.data) ? offboarding.data : [];
    root.innerHTML = offboarding?.success ? renderStaffOffboarding(rows) : '';
    section.hidden = !(offboarding?.success && (staffOffboardingIsCompleted() || rows.length));
}

// Read-only history for «Профіль»: shown when cooperation has ended or there are past events.
async function loadStaffOffboardingHistory(staffId) {
    const section = document.getElementById('staffOffboardingHistory');
    const root = document.getElementById('editStaffOffboarding');
    const id = Number(staffId);
    if (!section || !root || !Number.isFinite(id) || id <= 0) return null;
    section.hidden = true;
    root.replaceChildren();
    if (!canManage) return { success: true, skipped: true };
    const seq = ++staffOffboardingLoadSeq;
    const offboarding = await hrFetch(`/staff/${id}/offboarding`).catch(error => ({ success: false, error: error?.message }));
    if (seq !== staffOffboardingLoadSeq || !isActiveStaffEditLoad(id)) return { success: false, stale: true };
    if (offboarding?.success && typeof offboarding.completed === 'boolean') staffOffboardingCompleted = offboarding.completed;
    renderStaffOffboardingHistory(offboarding);
    renderStaffCardHeaderMeta();
    if (typeof renderStaffReadinessStrip === 'function') renderStaffReadinessStrip();
    return offboarding || { success: false };
}

async function loadStaffOffboardingSchedulePreview({ force = false } = {}) {
    const staffId = Number(activeEditStaffId());
    const date = document.getElementById('editOffboardingDate')?.value;
    if (!canManage || !staffId || !date || staffOffboardingIsCompleted()) {
        staffOffboardingSchedulePreview = null;
        updateStaffOffboardingActionState();
        return;
    }
    const current = staffOffboardingSchedulePreview;
    if (!force && current?.staffId === staffId && current.date === date) return;
    const request = { staffId, date, state: 'loading', data: null };
    staffOffboardingSchedulePreview = request;
    updateStaffOffboardingActionState();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    const result = await hrFetch(
        `/staff/${staffId}/offboarding-readiness?effective_date=${encodeURIComponent(date)}`,
        { allowForbiddenResponse: true }
    ).catch(() => null);
    if (staffOffboardingSchedulePreview !== request || !isCurrent()) return;
    request.data = result?.success ? result.data?.schedule_cleanup : null;
    request.state = request.data ? 'ready' : 'error';
    updateStaffOffboardingActionState();
}

function getStaffOffboardingPreview() {
    const date = document.getElementById('editOffboardingDate')?.value || '';
    const reason = document.getElementById('editOffboardingReason')?.value?.trim() || '';
    const poolStatus = document.getElementById('editOffboardingPoolStatus')?.value || 'reserve';
    const accountAction = 'disable';
    const readiness = staffOffboardingReadiness && typeof staffOffboardingReadiness === 'object'
        ? staffOffboardingReadiness
        : null;
    const lifecycleMetrics = staffOffboardingLifecycle?.metrics || null;
    const schedule = staffOffboardingSchedulePreview?.staffId === Number(activeEditStaffId())
        && staffOffboardingSchedulePreview.date === date ? staffOffboardingSchedulePreview : null;
    const blockers = [];
    if (!date) blockers.push('Вкажіть дату завершення співпраці.');
    if (!reason) blockers.push('Вкажіть причину завершення співпраці.');
    if (staffOffboardingCompleted === null) blockers.push('Не вдалося перевірити, чи співпрацю вже завершено. Оновіть перевірку.');
    if (!readiness) blockers.push('Перевірку не завантажено. Оновіть перевірку.');
    if (date && schedule?.state !== 'ready') {
        blockers.push(schedule?.state === 'error'
            ? 'Не вдалося перевірити графік. Натисніть «Оновити перевірку».'
            : 'Перевіряємо наслідки для графіка.');
    }

    const activeAccounts = Number(readiness?.active_account_count || 0);
    const openResources = Number(readiness?.open_resource_count || 0);
    const documentAlerts = Number(readiness?.document_alert_count || 0);
    const outstandingPayroll = Number(readiness?.outstanding_payroll_installment_count || 0);
    const outstandingPayrollAmount = Number(readiness?.outstanding_payroll_installment_amount || 0);
    const openTimeRecordCount = Number(lifecycleMetrics?.open_time_record_count || 0);
    if (accountAction === 'disable' && readiness?.disable_available === false) {
        blockers.push(staffOffboardingAccountBlockerText(readiness));
    }
    if (outstandingPayroll > 0) {
        blockers.push(`Спершу виплатіть залишок оплати: ${outstandingPayroll} на суму ${outstandingPayrollAmount.toLocaleString('uk-UA')} ₴.`);
    }

    const accountText = activeAccounts > 0
        ? `Акаунтів у CRM буде автоматично вимкнено: ${activeAccounts}. Їхні активні сесії буде завершено.`
        : 'Активних акаунтів у CRM немає — вимикати нічого.';
    const consequences = [
        date
            ? `Дата завершення в історії: ${formatStaffDateValue(date)}. Профіль стане неактивним одразу після підтвердження.`
            : 'Дата завершення ще не вказана.',
        `Після підтвердження: ${staffOffboardingDestinationLabel(poolStatus)}.`,
        accountText,
        schedule?.data
            ? `З ${formatStaffDateValue(schedule.data.from_date)} буде прибрано записів: зміни HR — ${schedule.data.hr_shifts}, графік — ${schedule.data.staff_schedule}. Виходи з відмітками відвідування або погодженими умовами фрілансу залишаться: зміни HR — ${schedule.data.preserved_hr_shifts}, графік — ${schedule.data.preserved_staff_schedule}.`
            : 'Кількість записів графіка для видалення ще не підтверджена.',
        ...(lifecycleMetrics ? [`Відкриті записи часу, які залишаться: ${openTimeRecordCount}.`] : []),
        openResources || documentAlerts
            ? `Не блокує завершення: ресурси ${openResources}, документи ${documentAlerts}.`
            : 'Неповернутих ресурсів і документів з терміном немає.',
        outstandingPayroll
            ? `Невиплачена оплата блокує завершення: ${outstandingPayroll} на суму ${outstandingPayrollAmount.toLocaleString('uk-UA')} ₴.`
            : 'Невиплаченої оплати немає.'
    ];
    return {
        date,
        reason,
        poolStatus,
        accountAction,
        activeAccounts,
        openResources,
        documentAlerts,
        outstandingPayroll,
        outstandingPayrollAmount,
        openTimeRecordCount,
        blockers,
        consequences,
        ready: blockers.length === 0
    };
}

function updateStaffOffboardingActionState() {
    const button = document.getElementById('editOffboardingComplete');
    const summaryRoot = document.getElementById('editOffboardingConsequenceSummary');
    const statusRoot = document.getElementById('editOffboardingActionStatus');
    if (staffOffboardingIsCompleted()) {
        if (button) button.disabled = true;
        if (statusRoot) statusRoot.textContent = 'Співпрацю вже завершено.';
        return { ready: false, blockers: ['Співпрацю вже завершено.'] };
    }
    const preview = getStaffOffboardingPreview();
    if (summaryRoot) {
        summaryRoot.innerHTML = `<h4 class="hr-staff-card-section-title">Що буде змінено</h4><ul>${preview.consequences.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
    }
    if (statusRoot) {
        const accountBlocked = preview.blockers.some(item => item.includes('акаунт'));
        statusRoot.className = `hr-offboarding-action-status ${preview.ready ? 'is-ready' : (accountBlocked ? 'is-blocked' : '')}`.trim();
        statusRoot.textContent = preview.ready
            ? 'Можна завершувати. Перед цим ще раз покажемо підсумок.'
            : preview.blockers.join(' ');
    }
    if (button && button.dataset.staffActionPending !== 'true') {
        button.disabled = !preview.ready;
        button.setAttribute('aria-disabled', preview.ready ? 'false' : 'true');
    }
    return preview;
}

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

function staffOffboardingDialogOpen() {
    const overlay = document.getElementById('staffOffboardingDialog');
    return Boolean(overlay && !overlay.hidden);
}

async function openStaffOffboardingDialog(trigger = null) {
    const overlay = document.getElementById('staffOffboardingDialog');
    const dialog = document.getElementById('staffProfilePanelOffboarding');
    const staffId = Number(activeEditStaffId());
    if (!overlay || !dialog || !Number.isFinite(staffId) || staffId <= 0 || !staffCardCanOffboard()) return false;
    if (staffOffboardingDialogOpen()) return true;
    const drawer = document.querySelector('#staffEditModal .hr-staff-profile-modal');
    const show = () => {
        overlay.hidden = false;
        if (drawer) drawer.inert = true;
    };
    const hide = () => {
        overlay.hidden = true;
        if (drawer) drawer.inert = false;
    };
    if (typeof openModal === 'function') {
        openModal(dialog, trigger || document.getElementById('staffCardMenuButton') || document.activeElement, {
            show,
            hide,
            initialFocus: '#editOffboardingReason',
            restoreFocus: () => (trigger?.isConnected && !trigger.closest('[hidden]') ? trigger : document.getElementById('staffCardMenuButton')),
            onRequestClose: () => void closeStaffOffboardingDialog()
        });
    } else {
        show();
    }
    announceStaffProfileStatus('Завершення співпраці: перевіряємо наслідки');
    const [result] = await Promise.all([
        loadStaffOffboardingSurface(staffId),
        loadStaffOffboardingSchedulePreview({ force: true })
    ]);
    return result;
}

async function closeStaffOffboardingDialog({ force = false } = {}) {
    const overlay = document.getElementById('staffOffboardingDialog');
    const dialog = document.getElementById('staffProfilePanelOffboarding');
    if (!overlay || overlay.hidden) return true;
    if (!force && staffProfileDirtyScopes().includes('offboarding')) {
        const discard = typeof confirmModal === 'function'
            ? await confirmModal('Закрити без завершення співпраці? Введені дані буде скинуто.', {
                type: 'warning', okText: 'Закрити', cancelText: 'Повернутись'
            })
            : true;
        if (!discard) return false;
    }
    ['editOffboardingReason', 'editOffboardingNotes', 'editOffboardingDate'].forEach(id => {
        const field = document.getElementById(id);
        if (field) field.value = '';
    });
    staffOffboardingSchedulePreview = null;
    markStaffProfileScopesClean(['offboarding']);
    if (typeof closeModal === 'function' && dialog) closeModal(dialog, { force: true });
    overlay.hidden = true;
    const drawer = document.querySelector('#staffEditModal .hr-staff-profile-modal');
    if (drawer) drawer.inert = false;
    return true;
}

function bindStaffOffboardingDialog(modal) {
    const overlay = modal?.querySelector('#staffOffboardingDialog');
    if (!overlay || overlay.dataset.bound === 'true') return;
    overlay.dataset.bound = 'true';
    overlay.addEventListener('click', event => {
        if (event.target === overlay) void closeStaffOffboardingDialog();
    });
    const close = modal.querySelector('#staffOffboardingClose');
    if (close && window.HrTeamUi) close.innerHTML = window.HrTeamUi.icon('close');
    close?.addEventListener('click', () => void closeStaffOffboardingDialog());
    modal.querySelector('#staffOffboardingCancel')?.addEventListener('click', () => void closeStaffOffboardingDialog());
}

async function completeStaffOffboarding(button = null) {
    return runStaffProfileAction(button || 'editOffboardingComplete', {
        loadingLabel: 'Завершення…',
        successLabel: 'Завершено',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId) return { success: false, error: 'missing_staff_id' };
        const isCurrent = staffProfileSaveIsCurrent(staffId);
        const preview = updateStaffOffboardingActionState();
        if (!preview.ready) {
            showNotification(preview.blockers[0] || 'Завершення співпраці поки недоступне', 'error');
            return { success: false, error: 'offboarding_not_ready' };
        }
        const reason = preview.reason;
        const selectedAccountAction = preview.accountAction;
        const hasOffboardingReadiness = Boolean(staffOffboardingReadiness && typeof staffOffboardingReadiness === 'object');
        const activeAccountCount = hasOffboardingReadiness ? Number(staffOffboardingReadiness.active_account_count || 0) : null;
        let accountAction = selectedAccountAction;
        let skippedAccountActionNote = '';
        if (selectedAccountAction === 'disable' && hasOffboardingReadiness && activeAccountCount <= 0) {
            accountAction = 'none';
            skippedAccountActionNote = ' Активного акаунта в CRM не було.';
        }
        if (accountAction === 'disable' && hasOffboardingReadiness && staffOffboardingReadiness.disable_available === false) {
            showNotification(staffOffboardingAccountBlockerText(staffOffboardingReadiness), 'error');
            return { success: false, error: 'offboarding_account_not_allowed' };
        }
        const confirmationSummary = preview.consequences.map(item => `• ${item}`).join('\n');
        const ok = await confirmHrAction(
            `Підтвердьте завершення співпраці.\n\n${confirmationSummary}\n\nПричину буде збережено в історії картки.`,
            { type: 'danger', okText: 'Завершити співпрацю', cancelText: 'Повернутись', initialFocus: '.confirm-cancel' }
        );
        if (!ok || !isCurrent()) return { success: false, cancelled: true };
        const body = {
            effective_date: preview.date,
            target_pool_status: preview.poolStatus,
            account_action: accountAction,
            reason,
            notes: document.getElementById('editOffboardingNotes')?.value || null
        };
        const data = await hrFetch(`/staff/${staffId}/offboarding`, { method: 'POST', body, allowForbiddenResponse: true });
        if (!data?.success) {
            showNotification(data?.error || 'Не вдалося завершити співпрацю', 'error');
            return data || { success: false };
        }
        const resourceNote = data.open_resource_count ? ` Неповернуті ресурси: ${data.open_resource_count}.` : '';
        const accountNote = data.disabled_accounts ? ` Вимкнено акаунтів у CRM: ${data.disabled_accounts}.` : '';
        const cleanup = data.schedule_cleanup;
        const scheduleNote = cleanup
            ? ` Прибрано записів: зміни HR — ${cleanup.hr_shifts}, графік — ${cleanup.staff_schedule}.`
            : '';
        const destinationNote = preview.poolStatus === 'blacklisted'
            ? ' Працівник в «Архіві» і в чорному списку.'
            : ' Працівник в «Архіві».';
        showNotification(`Співпрацю завершено.${destinationNote}${resourceNote}${accountNote}${skippedAccountActionNote}${scheduleNote}`, data.open_resource_count ? 'warning' : 'success');
        if (!isCurrent()) return data;
        markStaffProfileScopesClean(['offboarding']);
        if (data.staff?.id) mergeFreshStaffProfile(data.staff);
        accountCenterDetailRequestSeq += 1;
        accountCenterDetailData = null;
        await closeStaffOffboardingDialog({ force: true });
        await closeHrEditableModal('staffEditModal', true);
        await loadTeam();
        await refreshHrOperationalViews();
        return data;
    });
}
