'use strict';

// Access audit 2026-12-11, stream S8 (AC-28 UI, AC-31..AC-35).
//
// One readable capability catalog for every access editor, and an "explain" view of one
// user's effective access in one business. The explain view runs the same pipeline as an
// authenticated request (account row -> business membership -> capability resolution, see
// services/effectiveAccess.js) and adds what the registry alone cannot show: schedule and
// task scope narrowing from HR data, implications, missing prerequisites, ignored or
// redundant per-user grants and the HR tabs the person will see.
//
// The editor shows only this server result as the truth; its own client resolver is used
// only as a labelled forecast for unsaved changes.

const {
    PAGE_PERMISSIONS,
    ACTION_PERMISSIONS,
    ACTION_PERMISSION_BY_KEY,
    PAGE_PERMISSION_BY_KEY,
    PAGE_PERMISSION_GROUP_LABELS,
    HR_TABS,
    getPublicPagePermissionMetadata
} = require('../config/permissionRegistry');
const { NON_DELEGABLE_ACTIONS } = require('./accountAccessPolicy');
const { applyMembershipAccess, loadMembershipAccess } = require('./businessMembership');
const { ACCOUNT_ACCESS_COLUMNS, EFFECTIVE_ACCESS_REASON_LABELS, buildEffectiveAccess } = require('./effectiveAccess');
const { DEFAULT_BUSINESS_CONTEXT, businessContextCatalog, normalizeBusinessContext } = require('./businessContext');
const { loadStaffScheduleScope } = require('./staffScheduleScope');
const { isSeparateCopy } = require('./separateCopy');
const { combineParkScheduleResponsibilities } = require('./parkScheduleResponsibilities');

// Groups follow the person's work, not registry modules (AC-35). First match wins.
const TASK_GROUPS = Object.freeze([
    { key: 'schedule', label: 'Графік і відвідуваність', pages: ['/staff', '/checkin'],
        action: key => /^hr\.(schedule|attendance|today)\./.test(key) || /^hermes\.(schedule|attendance)\./.test(key) },
    { key: 'team', label: 'Команда та персонал', pages: ['/hr', '/training'],
        action: key => /^hr\.(staff|discipline)\./.test(key) || ['hermes.staff.manage', 'training.manage', 'manage_staff'].includes(key) },
    { key: 'hr_reports', label: 'HR-звіти', action: key => /^hr\.reports\./.test(key) },
    { key: 'payroll', label: 'Зарплата', actionGroups: ['payroll'] },
    { key: 'events', label: 'Події та бронювання',
        pages: ['/', '/maysternya-doli', '/kitchen-queue', '/timeline-settings', '/booking-summary.html'], actionGroups: ['bookings'] },
    { key: 'tasks', label: 'Задачі', pages: ['/tasks'], actionGroups: ['tasks'] },
    { key: 'chat', label: 'Чат і комунікації', pages: ['/chat', '/chat-settings', '/omni'], actionGroups: ['chat'] },
    { key: 'sales', label: 'Клієнти, продажі та звіти',
        pages: ['/customers', '/sales-funnel', '/reports', '/report-agent', '/certificates', '/certificates/new', '/certificates/batch', '/certificates/check'] },
    { key: 'finance', label: 'Фінанси та каса', pages: ['/finance', '/cashier-payments', '/accounting-deposits'], actionGroups: ['finance', 'payments'] },
    { key: 'product', label: 'Продукт і контент', pageGroups: ['product'] },
    { key: 'data', label: 'Дані та експорт', actionGroups: ['data', 'record_scope'] },
    { key: 'system', label: 'Акаунти та система', pageGroups: ['system'], actionGroups: ['accounts', 'system'] },
    { key: 'personal', label: 'Особисте', pageGroups: ['personal'] }
]);

// Registry labels that are still English. Kept here (the editor's projection) so the
// registry stays owned by its stream; a registry label in Ukrainian always wins.
const UKRAINIAN_LABELS = Object.freeze({
    'payments.view': 'Перегляд платіжних доручень',
    'payments.create': 'Створення платіжних доручень',
    'payments.confirm_received': 'Підтвердження ручної оплати',
    'fiscal.terminal.launch': 'Відкриття спільного касового термінала',
    'fiscal.shift.open': 'Відкриття фіскальної зміни',
    'fiscal.shift.close': 'Закриття фіскальної зміни',
    'fiscal.service_in': 'Службове внесення готівки',
    'fiscal.service_out.request': 'Запит на службову видачу готівки',
    'fiscal.service_out.approve': 'Погодження службової видачі готівки',
    'fiscal.refund': 'Погодження фіскального повернення',
    'fiscal.reconcile': 'Звірка фіскальної готівки',
    'fiscal.audit.view': 'Перегляд фіскального журналу',
    'fiscal.incident.manage': 'Керування фіскальними інцидентами',
    'fiscal.configure': 'Налаштування фіскальних профілів і кас',
    'fiscal.test.cashier.use': 'Робота з власною тестовою касою',
    'fiscal.test.pin.manage': 'Керування PIN тестової каси'
});

// Prerequisites the registry does not declare yet; merged with registry dependsOn.
const EXTRA_DEPENDS_ON = Object.freeze({
    'hr.schedule.scope.business': ['hr.schedule.manage'],
    'hr.schedule.manage': ['hr.schedule.view'],
    'hr.staff.manage': ['hr.staff.view'],
    'hr.reports.export': ['hr.reports.view']
});

// Server rules outside the registry that narrow a grant (notes-ui.md §2). Shown as text.
const STATIC_NARROWING = Object.freeze({
    'page:/certificates/check': 'Погасити сертифікат може лише основна роль рецепції, адміністратора або керівника; також потрібне членство в Парку.',
    'action:manage_accounts': 'Привʼязувати акаунти до персоналу може лише основна роль creator або director.',
    'action:hr.staff.accounts.onboard': 'Також потрібні членство в Парку, «Керування HR-даними персоналу» і додавання співробітників.',
    'action:tasks.scope.team': 'Підрозділ визначає вузол структури в HR-картці; без нього видно лише свої задачі.'
});

const FISCAL_NARROWING = 'Також потрібна привʼязка до каси, у якій увімкнено цю дію.';

const DATA_NARROWER_LABELS = Object.freeze({
    'data:company_structure_node': 'вузол структури в HR-картці',
    'data:business_membership': 'членство в бізнесі'
});

const EXTRA_REASON_LABELS = Object.freeze({
    implied_by_action: 'Входить у ширше право'
});

const ROLE_ONLY_REASONS = Object.freeze({
    non_delegable: 'Дає лише основна роль: окремо делегувати це право не можна.',
    explicit_allow_disabled: 'Дає лише роль: окремий дозвіл для цього доступу не діє.'
});

const HISTORY_EVENT_LABELS = Object.freeze({
    account_access_updated: 'Змінено доступ акаунта',
    business_membership_updated: 'Змінено членство в бізнесі',
    business_membership_deactivated: 'Вимкнено членство в бізнесі',
    account_created: 'Створено акаунт',
    account_created_with_staff_link: 'Створено акаунт із привʼязкою до персоналу',
    bulk_account_created_with_staff_link: 'Створено акаунт (масово)',
    account_activated: 'Акаунт увімкнено',
    account_deactivated: 'Акаунт вимкнено',
    account_profile_updated: 'Змінено профіль акаунта',
    account_profile_staff_linked: 'Привʼязано до картки персоналу',
    account_profile_staff_unlinked: 'Відвʼязано від картки персоналу',
    password_reset_by_admin: 'Пароль скинуто адміністратором',
    password_one_time_reissued: 'Видано новий одноразовий пароль',
    password_changed: 'Пароль змінено',
    sessions_revoked: 'Сесії завершено',
    login_success: 'Успішний вхід',
    login_failed: 'Невдала спроба входу',
    session_logout: 'Вихід із системи',
    qa_creator_lease_started: 'Видано тимчасовий QA-доступ',
    qa_creator_lease_revoked: 'Відкликано тимчасовий QA-доступ',
    account_impersonation_started: 'Почато вхід від імені акаунта',
    account_onboarding_created: 'Оформлено акаунт працівника',
    account_onboarding_staff_linked: 'Акаунт працівника привʼязано до картки'
});

const ACCESS_EVENT_TYPES = new Set(['account_access_updated', 'business_membership_updated', 'business_membership_deactivated']);

const HISTORY_FIELDS = Object.freeze([
    { field: 'role', label: 'Основна роль', kind: 'role', before: ['oldRole', 'before.role'], after: ['newRole', 'after.role'] },
    { field: 'extraRoles', label: 'Додаткові ролі', kind: 'roles', before: ['oldExtraRoles', 'before.extraRoles', 'before.extra_roles'], after: ['newExtraRoles', 'after.extraRoles', 'after.extra_roles'] },
    { field: 'pageAllowlist', label: 'Окремо дозволені розділи', kind: 'pages', before: ['oldPageAllowlist', 'before.pageAllowlist', 'before.page_allowlist'], after: ['newPageAllowlist', 'after.pageAllowlist', 'after.page_allowlist'] },
    { field: 'pageDenylist', label: 'Окремо заборонені розділи', kind: 'pages', before: ['oldPageDenylist', 'before.pageDenylist', 'before.page_denylist'], after: ['newPageDenylist', 'after.pageDenylist', 'after.page_denylist'] },
    { field: 'actionAllowlist', label: 'Окремо дозволені дії', kind: 'actions', before: ['oldActionAllowlist', 'before.actionAllowlist', 'before.action_allowlist'], after: ['newActionAllowlist', 'after.actionAllowlist', 'after.action_allowlist'] },
    { field: 'actionDenylist', label: 'Окремо заборонені дії', kind: 'actions', before: ['oldActionDenylist', 'before.actionDenylist', 'before.action_denylist'], after: ['newActionDenylist', 'after.actionDenylist', 'after.action_denylist'] },
    { field: 'businessContexts', label: 'Бізнеси акаунта', kind: 'businesses', before: ['oldBusinessContexts'], after: ['newBusinessContexts'] },
    { field: 'defaultBusinessContext', label: 'Бізнес за замовчуванням', kind: 'business', before: ['oldDefaultBusinessContext'], after: ['newDefaultBusinessContext'] },
    { field: 'isDefault', label: 'Основний бізнес організації', kind: 'flag', before: ['before.isDefault', 'before.is_default'], after: ['after.isDefault', 'after.is_default'] },
    { field: 'organizationRole', label: 'Роль в організації', kind: 'text', before: ['previousOrganizationRole'], after: ['organizationRole'] }
]);

function hasCyrillic(value) {
    return /[А-Яа-яІіЇїЄєҐґ]/.test(String(value || ''));
}

// Labels that name the first business are said without it in a buyer's separate copy.
const COPY_ACTION_LABELS = Object.freeze({ 'hr.staff.accounts.onboard': 'Оформляти CRM-акаунти працівників' });

/** The registry label of an action as this installation shows it. */
function publicActionLabel(action) {
    return (isSeparateCopy() && COPY_ACTION_LABELS[action.key]) || action.label;
}

function capabilityLabel(type, key) {
    const definition = type === 'page' ? PAGE_PERMISSION_BY_KEY[key] : ACTION_PERMISSION_BY_KEY[key];
    if (!definition) return key;
    if (type === 'action' && isSeparateCopy() && COPY_ACTION_LABELS[key]) return COPY_ACTION_LABELS[key];
    if (type === 'action' && !hasCyrillic(definition.label) && UKRAINIAN_LABELS[key]) return UKRAINIAN_LABELS[key];
    return definition.label || key;
}

function actionRef(key) {
    return { key, label: capabilityLabel('action', key) };
}

function narrowerRef(key) {
    if (ACTION_PERMISSION_BY_KEY[key]) return actionRef(key);
    return { key, label: DATA_NARROWER_LABELS[key] || String(key).replace(/^data:/, '') };
}

function taskGroupFor(entry) {
    const order = TASK_GROUPS.findIndex(group => entry.type === 'page'
        ? (group.pages || []).includes(entry.key) || (group.pageGroups || []).includes(entry.group)
        : (typeof group.action === 'function' && group.action(entry.key)) || (group.actionGroups || []).includes(entry.group));
    if (order >= 0) return { groupKey: TASK_GROUPS[order].key, group: TASK_GROUPS[order].label, groupOrder: order };
    if (entry.type === 'page') {
        return { groupKey: `pages_${entry.group}`, group: PAGE_PERMISSION_GROUP_LABELS[entry.group] || 'Інші розділи', groupOrder: TASK_GROUPS.length };
    }
    return { groupKey: 'other', group: 'Інші дії', groupOrder: TASK_GROUPS.length + 1 };
}

function isConfigurable(entry) {
    return entry.deprecated !== true && entry.configurable !== false;
}

/**
 * The single capability catalog for access editors (AC-32): configurable entries only,
 * human labels, task groups, risk, grant mode and relations.
 */
// The page of the first owner's other business: a buyer's separate copy must not offer it.
const FIRST_OWNER_PAGES = new Set(['/maysternya-doli']);

/** Page list for the account screens, without the pages this installation does not have. */
function publicPagePermissions() {
    return getPublicPagePermissionMetadata().filter(entry => !(isSeparateCopy() && FIRST_OWNER_PAGES.has(entry.key)));
}

function buildAccessCatalog() {
    const configurableActions = ACTION_PERMISSIONS.filter(isConfigurable);
    const configurableActionKeys = new Set(configurableActions.map(entry => entry.key));
    const implies = {};
    for (const entry of configurableActions) {
        for (const parent of entry.impliedBy || []) (implies[parent] ||= []).push(entry.key);
    }
    const hrTabsFor = key => HR_TABS.filter(tab => (tab.frontendActions || []).includes(key) || (tab.additionalActions || []).includes(key))
        .map(tab => tab.label);
    const pagePermissions = PAGE_PERMISSIONS.filter(entry => isConfigurable(entry)
        && !(isSeparateCopy() && FIRST_OWNER_PAGES.has(entry.key)));
    const pages = pagePermissions.map(entry => ({
        id: `page:${entry.key}`,
        type: 'page',
        key: entry.key,
        label: capabilityLabel('page', entry.key),
        ...taskGroupFor(entry),
        risk: entry.risk || 'high',
        defaultRoles: [...entry.defaultRoles],
        canonicalPath: entry.canonicalPath || entry.key,
        aliases: [...(entry.aliases || [])],
        explicitAllow: entry.explicitAllow !== false,
        delegable: true,
        grantMode: entry.explicitAllow === false ? 'role_only' : 'toggle',
        roleOnlyReason: entry.explicitAllow === false ? ROLE_ONLY_REASONS.explicit_allow_disabled : null,
        impliedBy: [],
        implies: [],
        dependsOn: [],
        narrowedBy: [],
        narrowingNote: STATIC_NARROWING[`page:${entry.key}`] || null,
        hrTabs: entry.key === '/hr' ? ['усі вкладки HR'] : []
    }));
    const actions = configurableActions.map(entry => {
        const delegable = entry.delegable !== false && !NON_DELEGABLE_ACTIONS.has(entry.key);
        const explicitAllow = entry.explicitAllow !== false;
        const roleOnly = !delegable || !explicitAllow;
        const dependsOn = [...new Set([...(entry.dependsOn || []), ...(EXTRA_DEPENDS_ON[entry.key] || [])])]
            .filter(key => key !== entry.key && ACTION_PERMISSION_BY_KEY[key]);
        return {
            id: `action:${entry.key}`,
            type: 'action',
            key: entry.key,
            label: capabilityLabel('action', entry.key),
            ...taskGroupFor(entry),
            risk: entry.risk || 'high',
            defaultRoles: [...entry.defaultRoles],
            explicitAllow,
            delegable,
            grantMode: roleOnly ? 'role_only' : 'toggle',
            roleOnlyReason: !delegable ? ROLE_ONLY_REASONS.non_delegable : !explicitAllow ? ROLE_ONLY_REASONS.explicit_allow_disabled : null,
            impliedBy: (entry.impliedBy || []).filter(key => ACTION_PERMISSION_BY_KEY[key]).map(actionRef),
            implies: (implies[entry.key] || []).filter(key => configurableActionKeys.has(key)).map(actionRef),
            dependsOn: dependsOn.map(actionRef),
            narrowedBy: (entry.narrowedBy || []).map(narrowerRef),
            narrowingNote: STATIC_NARROWING[`action:${entry.key}`] || (entry.key.startsWith('fiscal.') ? FISCAL_NARROWING : null),
            hrTabs: hrTabsFor(entry.key)
        };
    });
    const items = [...pages, ...actions].sort((left, right) => left.groupOrder - right.groupOrder
        || (left.type === right.type ? 0 : left.type === 'page' ? -1 : 1)
        || left.label.localeCompare(right.label, 'uk'));
    const groups = [];
    for (const item of items) {
        if (!groups.some(group => group.key === item.groupKey)) groups.push({ key: item.groupKey, label: item.group, order: item.groupOrder });
    }
    return {
        version: 1,
        groups,
        items,
        hrTabs: HR_TABS.map(tab => ({ id: tab.id, label: tab.label, actions: [...(tab.frontendActions || [])] }))
    };
}

function reasonLabel(decision) {
    return decision?.reasonLabel || EXTRA_REASON_LABELS[decision?.reason] || EFFECTIVE_ACCESS_REASON_LABELS[decision?.reason] || null;
}

function roleGrants(item, effective) {
    if (item.type === 'action' && !item.delegable) return item.defaultRoles.includes(effective.role) ? effective.role : null;
    return (effective.roles || []).find(role => item.defaultRoles.includes(role)) || null;
}

function explainItem(item, result, narrowing) {
    const decision = result.decisions[item.id] || { allowed: false, source: 'default_deny', reason: 'unknown_capability' };
    const lists = result.effective;
    const listed = item.type === 'page'
        ? { allow: lists.pageAllowlist.includes(item.key), deny: lists.pageDenylist.includes(item.key) }
        : { allow: lists.actionAllowlist.includes(item.key), deny: lists.actionDenylist.includes(item.key) };
    const warnings = [];
    const notes = [];
    const ready = result.status.state === 'ready';
    if (ready && ['explicit_allow_disabled', 'non_delegable_explicit_allow_ignored'].includes(decision.reason)) {
        warnings.push({ code: 'ignored_allow', text: 'Окремий дозвіл збережено, але він не діє: цей доступ дає лише роль.' });
    }
    const grantingRole = ready ? roleGrants(item, lists) : null;
    if (ready && decision.source === 'explicit_allow' && grantingRole) {
        warnings.push({ code: 'redundant_allow', role: grantingRole, text: 'Окремий дозвіл зайвий: роль уже дає цей доступ. Якщо роль зміниться, дозвіл залишиться.' });
    }
    if (ready && decision.source === 'explicit_deny' && grantingRole) {
        notes.push({ code: 'deny_overrides_role', role: grantingRole, text: 'Окрема заборона перекриває доступ, який дає роль.' });
    }
    if (ready && decision.allowed && item.dependsOn.length) {
        const missing = item.dependsOn.filter(ref => result.actions[ref.key] !== true);
        if (missing.length) {
            warnings.push({ code: 'missing_dependency', keys: missing.map(ref => ref.key),
                text: `Не працює без: ${missing.map(ref => `«${ref.label}»`).join(', ')}.` });
        }
    }
    const accountAllowed = item.type === 'page' ? result.accountOnly.pages[item.key] : result.accountOnly.actions[item.key];
    return {
        id: item.id,
        allowed: decision.allowed === true,
        source: decision.source,
        sourceRole: decision.sourceRole || null,
        reason: decision.reason,
        reasonLabel: reasonLabel(decision),
        impliedBy: decision.impliedBy ? actionRef(decision.impliedBy) : null,
        origin: decision.origin || null,
        listed,
        accountAllowed: accountAllowed === true,
        differsFromAccount: result.differsFromAccount.includes(item.id),
        narrowing: decision.allowed ? (narrowing[item.id] || []) : [],
        warnings,
        notes
    };
}

async function loadActorStaff(db, userId) {
    const { rows } = await db.query(
        `SELECT s.id, s.role_type, s.company_structure_node_id
         FROM employee_profiles ep JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
         WHERE ep.user_id = $1 AND ep.is_active IS TRUE ORDER BY s.id`, [userId]
    );
    return rows;
}

function staffCount(count) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    const word = mod10 === 1 && mod100 !== 11 ? 'працівник'
        : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'працівники' : 'працівників';
    return `${count} ${word}`;
}

async function explainScheduleScope(db, user) {
    const scope = await loadStaffScheduleScope(db, user);
    if (scope.scope === 'business') return { scope: 'business', text: 'Графік: увесь бізнес.' };
    const count = Array.isArray(scope.editableStaffIds) ? scope.editableStaffIds.length : 0;
    if (scope.scope === 'profession') {
        const responsibility = combineParkScheduleResponsibilities(scope.scheduleResponsibilities || []);
        if (!responsibility) return { scope: 'profession', count, text: 'Графік своєї професії: у HR-картці немає професії з відповідальністю, тож редагувати нікого.' };
        return { scope: 'profession', count, label: responsibility.label,
            text: `Графік лише своєї професії: ${responsibility.label} (${staffCount(count)}). Інших у графіку не редагує.` };
    }
    if (scope.scope === 'team') {
        return { scope: 'team', count, text: count
            ? `Графік лише свого підрозділу і підпорядкованих вузлів (${staffCount(count)}).`
            : 'Графік свого підрозділу: у HR-картці немає вузла структури, тож редагувати нікого.' };
    }
    return { scope: scope.scope, count, text: 'Графік лише для перегляду.' };
}

async function explainTaskScope(db, user, actions) {
    if (actions['tasks.scope.business']) return { scope: 'business', text: 'Задачі: увесь бізнес.' };
    if (!actions['tasks.scope.team']) return { scope: 'own', text: 'Задачі: лише свої й призначені йому.' };
    const staff = await loadActorStaff(db, user.id);
    return staff.some(row => row.company_structure_node_id)
        ? { scope: 'team', text: 'Задачі свого підрозділу (вузол структури з HR-картки).' }
        : { scope: 'own', text: 'Задачі підрозділу: у HR-картці немає вузла структури, тому видно лише свої задачі.' };
}

async function explainScopes(db, user, result) {
    const scopes = {};
    const narrowing = {};
    if (result.status.state !== 'ready') return { scopes, narrowing };
    if (result.actions['hr.schedule.manage']) {
        try {
            scopes.schedule = await explainScheduleScope(db, user);
        } catch {
            scopes.schedule = { scope: 'unknown', text: 'Обсяг графіка зараз не вдалося перевірити.' };
        }
        const entry = { code: `schedule_${scopes.schedule.scope}`, text: scopes.schedule.text, narrowed: scopes.schedule.scope !== 'business' };
        for (const id of ['action:hr.schedule.manage', 'action:hr.schedule.scope.business', 'action:hr.schedule.scope.profession']) narrowing[id] = [entry];
    }
    try {
        scopes.tasks = await explainTaskScope(db, user, result.actions);
    } catch {
        scopes.tasks = { scope: 'unknown', text: 'Обсяг задач зараз не вдалося перевірити.' };
    }
    const taskEntry = { code: `tasks_${scopes.tasks.scope}`, text: scopes.tasks.text, narrowed: scopes.tasks.scope !== 'business' };
    for (const id of ['page:/tasks', 'action:tasks.scope.team', 'action:tasks.scope.business']) narrowing[id] = [taskEntry];
    return { scopes, narrowing };
}

function explainHrTabs(catalog, result) {
    const hrPage = result.pages['/hr'] === true;
    return catalog.hrTabs.map(tab => {
        const missing = tab.actions.filter(key => result.actions[key] !== true);
        return {
            id: tab.id,
            label: tab.label,
            visible: hrPage && !missing.length,
            missing: [...(hrPage ? [] : [{ key: '/hr', label: capabilityLabel('page', '/hr') }]), ...missing.map(actionRef)]
        };
    });
}

function businessOptions(account, membershipAccess) {
    const catalog = new Map(businessContextCatalog().map(item => [item.key, item]));
    const registry = new Map((membershipAccess.registry || []).map(item => [item.businessContext, item]));
    const memberships = new Map((membershipAccess.memberships || []).map(item => [item.businessContext, item]));
    const accountContexts = Array.isArray(account.business_contexts) ? account.business_contexts : [];
    const keys = [...new Set([...accountContexts, ...memberships.keys()].map(normalizeBusinessContext).filter(Boolean))];
    return keys.map(key => {
        const membership = memberships.get(key) || null;
        const accessMode = registry.get(key)?.accessMode === 'membership' ? 'membership' : 'compatibility';
        return {
            key,
            label: membership?.businessLabel || catalog.get(key)?.label || key,
            accessMode,
            hasMembership: Boolean(membership),
            isAccountDefault: key === account.default_business_context,
            isMembershipDefault: membership?.isDefault === true
        };
    });
}

async function loadAccount(db, userId) {
    const id = Number(userId);
    const { rows } = Number.isSafeInteger(id) && id > 0
        ? await db.query(`SELECT ${ACCOUNT_ACCESS_COLUMNS} FROM users WHERE id = $1`, [id])
        : { rows: [] };
    if (!rows[0]) {
        const error = new Error('Акаунт не знайдено');
        Object.assign(error, { statusCode: 404, code: 'account_not_found' });
        throw error;
    }
    return rows[0];
}

/**
 * Effective access of one user in one business with reasons (AC-31).
 * `businessContext` defaults to the account's default business.
 */
async function explainEffectiveAccess(db, userId, businessContext = null) {
    const account = await loadAccount(db, userId);
    const requested = normalizeBusinessContext(businessContext || account.default_business_context || DEFAULT_BUSINESS_CONTEXT);
    const membershipAccess = await loadMembershipAccess(db, account, requested);
    const result = buildEffectiveAccess(account, membershipAccess, requested);
    const user = applyMembershipAccess(account, membershipAccess);
    const catalog = buildAccessCatalog();
    const { scopes, narrowing } = await explainScopes(db, user, result);
    const items = catalog.items.map(item => explainItem(item, result, narrowing));
    const counts = {
        allowed: items.filter(item => item.allowed).length,
        denied: items.filter(item => !item.allowed).length,
        warnings: items.reduce((sum, item) => sum + item.warnings.length, 0),
        narrowed: items.filter(item => item.narrowing.some(entry => entry.narrowed)).length,
        differsFromAccount: items.filter(item => item.differsFromAccount).length
    };
    return {
        userId: Number(account.id),
        username: account.username,
        requestedBusinessContext: requested,
        businessContext: result.businessContext,
        accessMode: result.accessMode,
        membershipOverridesAccount: result.membershipOverridesAccount,
        status: result.status,
        account: { role: result.account.role, extraRoles: result.account.extraRoles },
        membership: result.membership ? {
            businessLabel: result.membership.businessLabel,
            businessContext: result.membership.businessContext,
            organizationRole: result.membership.organizationRole,
            role: result.membership.role,
            extraRoles: result.membership.extraRoles,
            isDefault: result.membership.isDefault
        } : null,
        effective: { role: result.effective.role, extraRoles: result.effective.extraRoles },
        items,
        scopes,
        hrTabs: explainHrTabs(catalog, result),
        counts,
        businessOptions: businessOptions(account, membershipAccess)
    };
}

function readPath(details, path) {
    return path.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), details);
}

function firstDefined(details, paths) {
    for (const path of paths) {
        const value = readPath(details, path);
        if (value !== undefined) return value;
    }
    return undefined;
}

function listLabel(kind, key) {
    if (kind === 'pages') return capabilityLabel('page', key);
    if (kind === 'actions') return capabilityLabel('action', key);
    return key;
}

function historyChanges(details = {}) {
    const changes = [];
    for (const spec of HISTORY_FIELDS) {
        const before = firstDefined(details, spec.before);
        const after = firstDefined(details, spec.after);
        if (before === undefined && after === undefined) continue;
        if (Array.isArray(before) || Array.isArray(after)) {
            const left = new Set(Array.isArray(before) ? before : []);
            const right = new Set(Array.isArray(after) ? after : []);
            const added = [...right].filter(key => !left.has(key));
            const removed = [...left].filter(key => !right.has(key));
            if (!added.length && !removed.length) continue;
            changes.push({ field: spec.field, label: spec.label, kind: spec.kind,
                added: added.map(key => ({ key, label: listLabel(spec.kind, key) })),
                removed: removed.map(key => ({ key, label: listLabel(spec.kind, key) })) });
            continue;
        }
        if (before === after || (before == null && after == null)) continue;
        changes.push({ field: spec.field, label: spec.label, kind: spec.kind, before: before ?? null, after: after ?? null });
    }
    return changes;
}

function historyDirection(row, userId) {
    const actor = Number(row.actor_user_id) === userId;
    const target = Number(row.target_user_id) === userId;
    if (actor && target) return 'self';
    return actor ? 'actor' : 'target';
}

/**
 * Account history as "who · when · what changed" (AC-34).
 * direction: 'target' (changes made to this person), 'actor' (what this person changed), 'all'.
 */
async function listAccessHistory(db, userId, { direction = 'target', limit = 50, accessOnly = false, visibleUserIds = null } = {}) {
    const id = Number(userId);
    const mode = ['target', 'actor', 'all'].includes(direction) ? direction : 'target';
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const { rows } = await db.query(
        `SELECT id, actor_user_id, actor_username, target_user_id, target_username, event_type, reason, details, created_at
         FROM account_security_events
         WHERE ((($2 IN ('target', 'all')) AND target_user_id = $1)
            OR (($2 IN ('actor', 'all')) AND actor_user_id = $1))
           AND ($4::bigint[] IS NULL OR target_user_id IS NULL OR target_user_id = $1 OR target_user_id = ANY($4::bigint[]))
         ORDER BY created_at DESC, id DESC
         LIMIT $3`,
        [id, mode, safeLimit * (accessOnly ? 3 : 1), visibleUserIds]
    );
    return rows
        .filter(row => !accessOnly || ACCESS_EVENT_TYPES.has(row.event_type))
        .slice(0, safeLimit)
        .map(row => {
            const details = row.details && typeof row.details === 'object' ? row.details : {};
            return {
                id: Number(row.id),
                at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
                eventType: row.event_type,
                title: HISTORY_EVENT_LABELS[row.event_type] || 'Подія безпеки акаунта',
                accessChange: ACCESS_EVENT_TYPES.has(row.event_type),
                actor: row.actor_username || 'система',
                target: row.target_username || null,
                direction: historyDirection(row, id),
                sessionsRevoked: details.sessionsRevoked === true,
                businessId: details.businessId ?? null,
                changes: historyChanges(details)
            };
        });
}

module.exports = {
    TASK_GROUPS,
    UKRAINIAN_LABELS,
    HISTORY_EVENT_LABELS,
    buildAccessCatalog,
    explainEffectiveAccess,
    explainItem,
    historyChanges,
    listAccessHistory,
    publicActionLabel,
    publicPagePermissions
};
