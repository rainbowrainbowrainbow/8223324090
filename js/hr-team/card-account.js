/**
 * js/hr-team/card-account.js — Staff profile card: linked CRM account access block.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

let staffAccountLoadRequestSeq = 0;
let staffAccountRows = [];

function resetStaffAccountAccess() {
    staffAccountLoadRequestSeq += 1;
    staffAccountRows = [];
    const section = document.getElementById('staffAccountAccess');
    const root = document.getElementById('staffAccountAccessContent');
    if (section) section.hidden = !canManageAccountSecurity() && !canRunAccountOnboarding();
    if (root) {
        root.innerHTML = '';
        root.setAttribute('aria-busy', 'false');
    }
}

async function loadStaffAccountAccess(staffId) {
    resetStaffAccountAccess();
    const root = document.getElementById('staffAccountAccessContent');
    const numericStaffId = Number(staffId);
    if (!root || (!canManageAccountSecurity() && !canRunAccountOnboarding())) return { success: true };
    if (!isActiveStaffEditLoad(numericStaffId)) return { success: false, stale: true };
    const requestSeq = staffAccountLoadRequestSeq;
    const openSeq = staffEditOpenSeq;
    const context = teamAccessContext();
    root.setAttribute('aria-busy', 'true');
    root.textContent = 'Завантаження доступу до CRM…';
    const securityAccess = canManageAccountSecurity();
    const data = await crmApiFetch(securityAccess ? '/api/users' : '/api/users/onboarding/options').catch(() => ({ success: false }));
    if (requestSeq !== staffAccountLoadRequestSeq || openSeq !== staffEditOpenSeq
        || context !== teamAccessContext() || !isActiveStaffEditLoad(numericStaffId)) {
        return { success: false, stale: true };
    }
    if (securityAccess !== canManageAccountSecurity() || (!canManageAccountSecurity() && !canRunAccountOnboarding())) {
        resetStaffAccountAccess();
        return { success: false, stale: true };
    }
    root.setAttribute('aria-busy', 'false');
    if (!securityAccess) {
        const staff = data?.staff?.find(item => Number(item.id) === numericStaffId);
        if (!data?.success || !staff) {
            root.innerHTML = '<p role="alert">Не вдалося перевірити звʼязок з акаунтом у CRM.</p><button type="button" class="btn-secondary" onclick="loadStaffAccountAccess(activeEditStaffId())">Повторити</button>';
            return { success: false };
        }
        root.innerHTML = staff.linked_user_id || staff.linkedUserId
            ? '<p>Акаунт у CRM привʼязано. Пароль і доступ змінює власник.</p>'
            : staffAccountCreationActions(numericStaffId);
        return { success: true };
    }
    const rows = Array.isArray(data) ? data : (Array.isArray(data?.users) ? data.users : (Array.isArray(data?.data) ? data.data : null));
    if (!rows) {
        root.innerHTML = '<p role="alert">Не вдалося завантажити доступ до CRM.</p><button type="button" class="btn-secondary" onclick="loadStaffAccountAccess(activeEditStaffId())">Повторити</button>';
        return { success: false, error: 'Не вдалося завантажити доступ до CRM.' };
    }
    staffAccountRows = rows.filter(user => Number(user.staff_id) === numericStaffId);
    if (!staffAccountRows.length) {
        root.innerHTML = staffAccountCreationActions(numericStaffId);
        return { success: true };
    }
    root.innerHTML = staffAccountRows.map(user => {
        const id = Number(user.id);
        const canReset = currentAccountCanMutateTarget(user);
        return `<article class="hr-account-detail-card">
            <span>Логін</span><strong>${escapeHtml(user.username || '')}</strong>
            <span>${user.is_active === false ? 'Акаунт деактивовано — вхід заборонено' : 'Акаунт активний'}</span>
            <span>${user.telegram_connected === true ? 'Telegram підключено' : 'Telegram не підключено'}</span>
            <div class="hr-account-detail-actions">
                ${window.BusinessMembershipManager?.canManage(AppState.currentUser) ? `<a class="btn-secondary" href="/hr?tab=accounts&open=organization-members&assignAccount=${id}#organizationMembersTitle">Керувати доступом</a>` : ''}
                <button type="button" class="btn-secondary" onclick="copyStaffAccountLogin(${id}, this)">Скопіювати логін</button>
                <button type="button" class="btn-secondary" onclick="openStaffAccountPasswordModal(${id}, this)"${canReset ? '' : ' disabled'}>Новий пароль</button>
            </div>
            ${canReset ? '' : '<small>Зміна пароля цього акаунта недоступна для вашої ролі.</small>'}
        </article>`;
    }).join('');
    return { success: true };
}

function staffAccountCreationActions(staffId) {
    return `<p>Акаунт у CRM ще не привʼязано.</p><div class="hr-account-detail-actions">${canRunAccountOnboarding() ? `<button type="button" class="btn-primary" onclick="createCrmFromStaffCard(${Number(staffId)}, this)">Створити CRM-акаунт</button>` : ''}${canLinkAccounts() ? `<button type="button" class="btn-secondary" onclick="linkCrmFromStaffCard(${Number(staffId)})">Привʼязати наявний акаунт</button>` : ''}</div>`;
}

async function createCrmFromStaffCard(staffId, button) {
    const context = teamAccessContext();
    if (!canRunAccountOnboarding() || Number(activeEditStaffId()) !== Number(staffId)) return;
    if (!await closeHrEditableModal('staffEditModal') || context !== teamAccessContext()) return;
    await openAccountOnboardingWizard(button, { staffId });
}

async function linkCrmFromStaffCard(staffId) {
    const context = teamAccessContext();
    if (!canLinkAccounts() || Number(activeEditStaffId()) !== Number(staffId)) return;
    if (!await closeHrEditableModal('staffEditModal') || context !== teamAccessContext()) return;
    await openAccountLinkForStaff(staffId);
}

function currentStaffAccount(userId) {
    if (!canManageAccountSecurity() || !isActiveStaffEditLoad(activeEditStaffId())) return null;
    return staffAccountRows.find(user => Number(user.id) === Number(userId)
        && Number(user.staff_id) === Number(activeEditStaffId())) || null;
}

async function copyStaffAccountLogin(userId, button) {
    const user = currentStaffAccount(userId);
    if (!user) return;
    if (button) button.disabled = true;
    try {
        await navigator.clipboard.writeText(user.username || '');
        showNotification('Логін скопійовано', 'success');
    } catch {
        showNotification('Не вдалося скопіювати логін. Виділіть його в картці.', 'warning');
    } finally {
        if (button) button.disabled = false;
    }
}

async function openStaffAccountPasswordModal(userId, button) {
    const user = currentStaffAccount(userId);
    if (!user) return;
    const staffId = Number(activeEditStaffId());
    const openSeq = staffEditOpenSeq;
    const context = teamAccessContext();
    const isCurrent = () => openSeq === staffEditOpenSeq && context === teamAccessContext()
        && isActiveStaffEditLoad(staffId) && Boolean(currentStaffAccount(userId));
    await openAccountPasswordModal(userId, button, {
        user,
        isCurrent,
        onSuccess: () => isCurrent() ? loadStaffAccountAccess(staffId) : undefined
    });
}
