/**
 * js/hr-team/card-offboarding.js — Staff profile card, "Завершення співпраці" tab: readiness, schedule preview, completion.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function staffOffboardingDestinationLabel(poolStatus) {
    return poolStatus === 'blacklisted' ? 'Звільнені та чорний список' : 'Лише звільнені';
}

function renderStaffOffboarding(rows = []) {
    if (!rows.length) return renderStaffFoundationEmpty('Подій завершення співпраці ще немає.');
    return rows.slice(0, 5).map(item => {
        const account = STAFF_OFFBOARDING_ACCOUNT_LABELS[item.account_action] || item.account_action || '';
        const resources = Number(item.open_resource_count || 0);
        const resourceText = resources ? ` · неповернуті ресурси: ${resources}` : '';
        return `<article class="hr-staff-foundation-item ${resources ? 'hr-staff-foundation-warning' : ''}">
            <div>
                <b>${escapeHtml(formatStaffDateValue(item.effective_date))} · ${escapeHtml(staffOffboardingDestinationLabel(item.target_pool_status))}</b>
                <span>${escapeHtml(item.reason || 'Без причини')} · ${escapeHtml(account)}${escapeHtml(resourceText)}</span>
            </div>
        </article>`;
    }).join('');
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
    const hasPermissionBlocker = (payload.disable_blockers || []).some(item => item.block_reason === 'requires_manage_accounts');
    const blockerAlert = hasPermissionBlocker
        ? 'Автоматичне вимкнення акаунта потребує доступу manage_accounts.'
        : 'Автоматичне вимкнення акаунта заблоковано для поточного або protected-акаунта.';
    const summaryTone = openResources || documentAlerts || outstandingPayroll || hasBlockers || activeChanges ? 'is-warning' : 'is-ok';
    const resourceList = (payload.open_resources || []).slice(0, 3).map(item => {
        const due = item.return_on_employment_end ? ' · при завершенні співпраці'
            : item.due_return_at ? ` · до ${formatStaffDateValue(item.due_return_at)}` : '';
        return `<span>${escapeHtml(item.title || 'Ресурс')} · ${escapeHtml(String(item.quantity || 1))} шт.${escapeHtml(due)}</span>`;
    }).join('');
    const accountList = (payload.active_accounts || []).slice(0, 3).map(account => {
        const role = ROLE_LABELS[account.role] || account.role || 'роль не вказана';
        const flags = account.is_current_user ? ' · поточний акаунт' : (account.is_protected ? ' · protected' : '');
        return `<span>${escapeHtml(account.username || account.name || 'CRM-акаунт')} · ${escapeHtml(role)}${escapeHtml(flags)}</span>`;
    }).join('');
    const documentList = (payload.document_alerts || []).slice(0, 3).map(item => {
        const source = STAFF_OFFBOARDING_DOC_SOURCE_LABELS[item.source] || item.source || 'Документ';
        const expires = item.expires_at ? ` · до ${formatStaffDateValue(item.expires_at)}` : '';
        return `<span>${escapeHtml(source)}: ${escapeHtml(item.title || 'без назви')}${escapeHtml(expires)}</span>`;
    }).join('');
    const changeList = lifecycleMetrics
        ? `<span>Майбутніх змін: ${futureScheduleCount}. Активних тайм-записів: ${openTimeRecordCount}.</span>`
        : '<span>Стан майбутніх і активних змін поки не завантажено.</span>';
    const payrollList = outstandingPayroll
        ? `<span>Неврегульованих payroll installments: ${outstandingPayroll} · ${outstandingPayrollAmount.toLocaleString('uk-UA')} ₴.</span>`
        : '<span>Неврегульованих payroll installments немає.</span>';
    const details = [
        resourceList || '<span>Неповернутих ресурсів немає.</span>',
        accountList || '<span>Активного CRM-акаунта не знайдено.</span>',
        documentList || '<span>Критичних строків документів на 30 днів немає.</span>',
        changeList,
        payrollList
    ].join('');
    return `<div class="hr-offboarding-readiness-card ${summaryTone}">
        <div class="hr-offboarding-readiness-grid">
            <div class="${openResources ? 'is-warning' : 'is-ok'}"><b>${openResources}</b><span>ресурси</span></div>
            <div class="${activeAccounts ? 'is-info' : 'is-muted'}"><b>${activeAccounts}</b><span>акаунти</span></div>
            <div class="${documentAlerts ? 'is-warning' : 'is-ok'}"><b>${documentAlerts}</b><span>документи</span></div>
            <div class="${outstandingPayroll ? 'is-warning' : 'is-ok'}"><b>${outstandingPayroll}</b><span>payroll борги</span></div>
            <div class="${lifecycleMetrics ? (activeChanges ? 'is-warning' : 'is-ok') : 'is-muted'}"><b>${lifecycleMetrics ? activeChanges : '—'}</b><span>активні зміни</span></div>
        </div>
        <div class="hr-offboarding-readiness-detail">${details}</div>
        ${hasBlockers ? `<div class="hr-offboarding-readiness-alert">${escapeHtml(blockerAlert)}</div>` : ''}
    </div>`;
}

function staffOffboardingIsCompleted() {
    return staffOffboardingCompleted === true;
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
    if (staffOffboardingCompleted === null) blockers.push('Статус звільнення не підтверджено. Оновіть перевірку.');
    if (!readiness) blockers.push('Перевірку готовності не завантажено. Оновіть readiness.');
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
    const needsAccountAccess = (readiness?.disable_blockers || []).some(item => item.block_reason === 'requires_manage_accounts');
    if (accountAction === 'disable' && readiness?.disable_available === false) {
        blockers.push(needsAccountAccess
            ? 'Вимкнення CRM-акаунта потребує доступу manage_accounts.'
            : 'Вибраний CRM-акаунт захищений або є поточним користувачем.');
    }
    if (outstandingPayroll > 0) {
        blockers.push(`Спочатку врегулюйте payroll installments: ${outstandingPayroll} на суму ${outstandingPayrollAmount.toLocaleString('uk-UA')} ₴.`);
    }

    const accountText = activeAccounts > 0
        ? `CRM-акаунтів буде автоматично вимкнено: ${activeAccounts}. Їхні активні сесії буде завершено.`
        : 'Активних CRM-акаунтів немає — дію вимкнення буде пропущено.';
    const consequences = [
        date
            ? `Дата звільнення в історії: ${formatStaffDateValue(date)}. Профіль стане неактивним одразу після підтвердження.`
            : 'Дата звільнення ще не вказана.',
        `Відображення після підтвердження: ${staffOffboardingDestinationLabel(poolStatus)}.`,
        accountText,
        schedule?.data
            ? `З ${formatStaffDateValue(schedule.data.from_date)} буде прибрано записів: зміни HR — ${schedule.data.hr_shifts}, графік — ${schedule.data.staff_schedule}. Виходи з відмітками відвідування або погодженими умовами фрілансу залишаться: зміни HR — ${schedule.data.preserved_hr_shifts}, графік — ${schedule.data.preserved_staff_schedule}.`
            : 'Кількість записів графіка для видалення ще не підтверджена.',
        ...(lifecycleMetrics ? [`Відкриті записи часу, які залишаться: ${openTimeRecordCount}.`] : []),
        openResources || documentAlerts
            ? `Попередження не блокують серверну операцію: ресурси ${openResources}, документи ${documentAlerts}.`
            : 'Ресурсів і критичних документів у readiness не знайдено.',
        outstandingPayroll
            ? `Payroll блокує завершення: ${outstandingPayroll} installments, ${outstandingPayrollAmount.toLocaleString('uk-UA')} ₴.`
            : 'Неврегульованих payroll installments немає.'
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
    const completed = staffOffboardingIsCompleted();
    const tab = document.getElementById('staffProfileTabOffboarding');
    if (tab) tab.textContent = completed ? 'Історія звільнення' : 'Завершення співпраці';
    const completedNote = document.getElementById('editOffboardingCompleted');
    if (completedNote) completedNote.hidden = !completed;
    const panel = document.getElementById('staffProfilePanelOffboarding');
    panel?.querySelectorAll('[data-offboarding-active-only]').forEach(element => { element.hidden = completed; });
    if (completed) {
        if (button) button.disabled = true;
        return { ready: false, blockers: ['Співпрацю вже завершено.'] };
    }
    const preview = getStaffOffboardingPreview();
    if (summaryRoot) {
        summaryRoot.innerHTML = `<strong>Що буде змінено</strong><ul>${preview.consequences.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
    }
    if (statusRoot) {
        statusRoot.className = `hr-offboarding-action-status ${preview.ready ? 'is-ready' : (preview.blockers.some(item => item.includes('акаунт') || item.includes('manage_accounts')) ? 'is-blocked' : '')}`.trim();
        statusRoot.textContent = preview.ready
            ? 'Готово до фінального підтвердження. Перед submit ще раз буде показано підсумок наслідків.'
            : preview.blockers.join(' ');
    }
    if (button && button.dataset.staffActionPending !== 'true') {
        button.disabled = !preview.ready;
        button.setAttribute('aria-disabled', preview.ready ? 'false' : 'true');
        button.title = preview.ready ? 'Показати фінальне підтвердження завершення співпраці' : preview.blockers.join(' ');
    }
    return preview;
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
            skippedAccountActionNote = ' Активного CRM-акаунта немає, тому дію з акаунтом пропущено.';
        }
        if (accountAction === 'disable' && hasOffboardingReadiness && staffOffboardingReadiness.disable_available === false) {
            const needsAccountAccess = (staffOffboardingReadiness.disable_blockers || [])
                .some(item => item.block_reason === 'requires_manage_accounts');
            showNotification(needsAccountAccess
                ? 'Вимкнення CRM-акаунта потребує доступу manage_accounts.'
                : 'CRM-акаунт не можна вимкнути автоматично: перевірте блок готовності.', 'error');
            return { success: false, error: 'offboarding_account_not_allowed' };
        }
        const confirmationSummary = preview.consequences.map(item => `• ${item}`).join('\n');
        const ok = await confirmHrAction(
            `Підтвердьте завершення співпраці.\n\n${confirmationSummary}\n\nПричину буде збережено в історії HR-картки.`,
            { type: 'danger', okText: 'Звільнити', cancelText: 'Повернутись', initialFocus: '.confirm-cancel' }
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
        const accountNote = data.disabled_accounts ? ` Вимкнено CRM-акаунтів: ${data.disabled_accounts}.` : '';
        const cleanup = data.schedule_cleanup;
        const scheduleNote = cleanup
            ? ` Прибрано записів: зміни HR — ${cleanup.hr_shifts}, графік — ${cleanup.staff_schedule}.`
            : '';
        const destinationNote = preview.poolStatus === 'blacklisted'
            ? ' Працівник у «Звільнених» і «Чорному списку».'
            : ' Працівник у «Звільнених».';
        showNotification(`Співпрацю завершено.${destinationNote}${resourceNote}${accountNote}${skippedAccountActionNote}${scheduleNote}`, data.open_resource_count ? 'warning' : 'success');
        if (!isCurrent()) return data;
        markStaffProfileScopesClean(['offboarding']);
        if (data.staff?.id) mergeFreshStaffProfile(data.staff);
        accountCenterDetailRequestSeq += 1;
        accountCenterDetailData = null;
        await closeHrEditableModal('staffEditModal', true);
        await loadTeam();
        await refreshHrOperationalViews();
        return data;
    });
}
