/**
 * routes/users.js — User management (v20.1.0)
 * Creator + Director only: list users, change roles, reset passwords, deactivate
 */
const router = require('express').Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { hashAccountPassword, verifyAccountPassword } = require('../services/accountPassword');
const passwordQa = require('../services/passwordAccountQa');
const { pool } = require('../db');
const { SESSION_REVOCATION_CUTOFF_SQL } = require('../services/sessionRevocation');
const {
    requireAction,
    authenticateToken,
    ROLE_HIERARCHY,
    ROLE_LEVEL,
    PAGE_ACCESS,
    NON_DELEGABLE_ACTIONS,
    revokeAllUserTokens,
    canUseAction
} = require('../middleware/auth');
const {
    ACTION_PERMISSION_BY_KEY,
    getPublicPagePermissionMetadata
} = require('../config/permissionRegistry');
const {
    CAPABILITY_TYPES,
    normalizeCapabilityList,
    normalizePageAllowlist,
    editableActionOverrides,
    assertNoCapabilityConflicts
} = require('../services/accountAccessPolicy');
const { createLogger } = require('../utils/logger');
const { recordAccountSecurityEvent, listAccountSecurityEvents } = require('../services/accountSecurity');
const { buildAccessCatalog, explainEffectiveAccess, listAccessHistory } = require('../services/accessExplain');
const { lockOrganizationOwnership, assertCanDeactivateOrganizationOwners } = require('../services/organizationOwnership');
const { isValidInitialPassword, normalizeManualPassword } = require('../services/credentialInput');
const {
    BUSINESS_CONTEXTS,
    DEFAULT_BUSINESS_CONTEXT,
    businessContextCatalog,
    normalizeBusinessContext,
    normalizeBusinessContextList
} = require('../services/businessContext');
const {
    linkUserToStaffProfile,
    unlinkUserFromStaffProfiles,
    getAccountLinkConflicts,
    generateOneTimePassword,
    oneTimeCredential,
    verifyIssuedCredential,
    reserveUsernameIdentity
} = require('../services/accountLinking');
const {
    PROFESSION_ACCOUNT_ROLE_MAP,
    accountSystemStatus,
    isProtectedSystemAccount,
    assertLastActiveCreatorInvariant,
    canOnboardParkWorker,
    PARK_WORKER_ROLES,
    createAccountOnboarding,
    findCommittedAccountOnboarding,
    resolveCreatedAccountAccess
} = require('../services/accountOnboarding');
const { getOrganizationManagement, prepareNewAccountMembership } = require('../services/organizationLifecycle');
const {
    describeAccountCreationOperation, lockAccountCreationOperation, recordAccountCreationOperation
} = require('../services/accountCreationOperations');
const { normalizeStaffCompanyStructurePayload } = require('../services/staffDisplayGroups');
const { curateProfessionCatalogRows } = require('../services/professions');
const { canAccessParkStaffAccounts, requireParkStaffAccounts } = require('../services/legacyBusinessSurface');
const { telegramLinkedSql } = require('../services/telegramCrmIdentity');
const { loadAccountManagerScope } = require('../services/accountBusinessScope');
const { canManageStaffPayrollRules } = require('../services/parkHrPayrollAccess');
const {
    QA_CREATOR_ROLE,
    normalizeQaCreatorLeaseDuration,
    normalizeLeaseId,
    isQaLeaseCandidate
} = require('../services/qaCreatorLease');

const log = createLogger('Users');

const ACCOUNT_MANAGER_ROLES = ['creator', 'director'];

function qaCreatorLeaseError(message, code, statusCode = 400) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    return error;
}

function qaLeaseAccountId(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        throw qaCreatorLeaseError('Некоректний account id', 'QA_CREATOR_LEASE_ACCOUNT_INVALID');
    }
    return parsed;
}

async function assertPermanentCreatorForQaLease(client, actor) {
    const actorResult = await client.query(
        'SELECT id, username, role, is_active FROM users WHERE id = $1 FOR UPDATE',
        [actor?.id]
    );
    const permanentActor = actorResult.rows[0];
    if (!permanentActor || permanentActor.is_active === false || permanentActor.role !== QA_CREATOR_ROLE) {
        throw qaCreatorLeaseError('Лише постійний creator може керувати QA lease', 'QA_CREATOR_LEASE_ACTOR_FORBIDDEN', 403);
    }
    return permanentActor;
}

async function selectQaLeaseTarget(client, userId) {
    const result = await client.query(
        `SELECT u.id, u.username, u.name, u.role, u.extra_roles, u.is_active,
                u.qa_creator_lease_id::text AS qa_creator_lease_id, u.qa_creator_lease_expires_at,
                EXISTS (
                    SELECT 1
                    FROM employee_profiles ep
                    WHERE ep.user_id = u.id
                      AND COALESCE(ep.is_active, true) IS TRUE
                ) AS has_active_staff_profile
         FROM users u
         WHERE u.id = $1
         FOR UPDATE`,
        [userId]
    );
    return result.rows[0] || null;
}

function assertQaLeaseTarget(target, actorId) {
    if (!target) throw qaCreatorLeaseError('QA account не знайдено', 'QA_CREATOR_LEASE_TARGET_MISSING', 404);
    if (Number(target.id) === Number(actorId)) {
        throw qaCreatorLeaseError('Не можна видати QA lease самому собі', 'QA_CREATOR_LEASE_SELF_FORBIDDEN', 403);
    }
    if (target.is_active === false || accountRoles(target).includes(QA_CREATOR_ROLE)) {
        throw qaCreatorLeaseError('QA account не придатний для тимчасового creator lease', 'QA_CREATOR_LEASE_TARGET_FORBIDDEN', 403);
    }
    if (target.has_active_staff_profile || !isQaLeaseCandidate(target)) {
        throw qaCreatorLeaseError('Lease дозволений лише ізольованому QA account', 'QA_CREATOR_LEASE_TARGET_NOT_ISOLATED', 403);
    }
    assertAccountMutable(target, 'qa_creator_lease');
}
function normalizeRoleSet(...roleLists) {
    const roles = [];
    roleLists.flat().forEach(role => {
        if (typeof role !== 'string') return;
        const value = role.trim();
        if (value && !roles.includes(value)) roles.push(value);
    });
    return roles;
}

function accountRoles(account = {}) {
    return normalizeRoleSet([account.role], account.extra_roles, account.extraRoles);
}

function roleLevel(role) {
    return ROLE_LEVEL[String(role || '').trim()] ?? -1;
}

function accountMaxRoleLevel(account = {}) {
    return accountRoles(account).reduce((max, role) => Math.max(max, roleLevel(role)), -1);
}

function isAccountManager(actor) {
    return Boolean(actor) && canUseAction(actor, 'manage_accounts') && ACCOUNT_MANAGER_ROLES.includes(actor.role);
}

function actorCanManageRoleSet(actor, primaryRole, extraRoles = []) {
    if (!actor || !canUseAction(actor, 'manage_accounts') || !ACCOUNT_MANAGER_ROLES.includes(actor.role)) return false;
    if (actor.role === 'creator') return true;
    const maxTargetLevel = normalizeRoleSet([primaryRole], extraRoles).reduce(
        (max, role) => Math.max(max, roleLevel(role)),
        -1
    );
    return maxTargetLevel >= 0 && maxTargetLevel < roleLevel('director');
}

function actorCanManageTarget(actor, target) {
    if (!target || !isAccountManager(actor)) return false;
    if (actor.role === 'creator') return true;
    return accountMaxRoleLevel(target) < roleLevel('director');
}

function canToggleAccount(actor, target) {
    if (!actor || !target) return false;
    if (target.id === actor.id) return false;
    return actorCanManageTarget(actor, target);
}

function canMutateSensitiveAccount(actor, target) {
    if (!actor || !target) return false;
    return actorCanManageTarget(actor, target);
}

function canCreateAccount(actor, primaryRole, extraRoles = []) {
    return actorCanManageRoleSet(actor, primaryRole, extraRoles);
}

function protectedAccountError(target, action = 'change') {
    const err = new Error(`Системний акаунт ${target?.username || ''} захищений від дії: ${action}`.trim());
    err.statusCode = 403;
    err.code = 'PROTECTED_SYSTEM_ACCOUNT';
    return err;
}

function assertAccountMutable(target, action = 'change') {
    if (isProtectedSystemAccount(target)) throw protectedAccountError(target, action);
}

function normalizeActionOverrideList(value, options = {}) {
    return normalizeCapabilityList(value, CAPABILITY_TYPES.ACTION, options).values;
}

function accountPageDenylist(account = {}) {
    return normalizeCapabilityList(
        account.page_denylist || account.pageDenylist,
        CAPABILITY_TYPES.PAGE
    ).values;
}

function accountActionAllowlist(account = {}) {
    return editableActionOverrides(account).actionAllowlist;
}

function accountActionDenylist(account = {}) {
    return editableActionOverrides(account).actionDenylist;
}

function normalizePageDenylistInput(value, options = {}) {
    return normalizeCapabilityList(value, CAPABILITY_TYPES.PAGE, { ...options, excludeNonConfigurable: true }).values;
}

function normalizeActionAllowlist(value, options = {}) {
    return normalizeCapabilityList(value, CAPABILITY_TYPES.ACTION, {
        ...options,
        excludeNonDelegable: true,
        excludeExplicitAllowDisabled: true,
        excludeDeprecated: true
    }).values;
}

function normalizePageAllowlistInput(value, options = {}) {
    return normalizeCapabilityList(value, CAPABILITY_TYPES.PAGE, {
        ...options,
        excludeExplicitAllowDisabled: true,
        excludeDeprecated: true,
        excludeNonConfigurable: true
    }).values;
}

function normalizePageAllowlistUpdateInput(value, options = {}) {
    return normalizeCapabilityList(value, CAPABILITY_TYPES.PAGE, { ...options, excludeNonConfigurable: true }).values;
}

function assertNoNewExplicitAllowDisabledPages(requestedAllowlist, currentAllowlist, fieldName = 'pageAllowlist') {
    if (!Array.isArray(requestedAllowlist)) return;
    const currentKeys = new Set(normalizePageAllowlist(currentAllowlist));
    const { explicitAllowDisabledKeys } = normalizeCapabilityList(requestedAllowlist, CAPABILITY_TYPES.PAGE, {
        excludeExplicitAllowDisabled: true
    });
    const newlyAddedKeys = explicitAllowDisabledKeys.filter(key => !currentKeys.has(key));
    if (!newlyAddedKeys.length) return;

    // Reuse the canonical validator so callers receive the existing 400 contract.
    normalizePageAllowlistInput(newlyAddedKeys, { strict: true, fieldName });
}

function assertSelfAccountAccessSafe(actor, prospectiveAccount) {
    if (!actor || !prospectiveAccount || Number(actor.id) !== Number(prospectiveAccount.id)) return;
    if (!canUseAction(prospectiveAccount, 'manage_accounts')) {
        const err = new Error('Не можна забрати в себе доступ до керування акаунтами');
        err.statusCode = 400;
        throw err;
    }
}

function normalizeUsername(value) {
    return String(value || '').trim();
}

function normalizeStaffId(value) {
    if (value === null || value === undefined || value === '') return null;
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
}

function normalizeStoredArray(value) {
    return Array.isArray(value) ? value.filter(Boolean).map(String) : [];
}

function canSwitchBusinessContextsForRole(primaryRole = '') {
    return ['creator', 'director'].includes(primaryRole);
}

function normalizeAccountBusinessContexts(value, primaryRole = '') {
    if (!canSwitchBusinessContextsForRole(primaryRole)) return [DEFAULT_BUSINESS_CONTEXT];
    const fallback = ['creator', 'director', 'vice_director', 'senior_manager'].includes(primaryRole)
        ? Object.keys(BUSINESS_CONTEXTS)
        : [DEFAULT_BUSINESS_CONTEXT];
    return normalizeBusinessContextList(value, fallback).slice(0, Object.keys(BUSINESS_CONTEXTS).length);
}

function defaultBusinessContextForSelection(value, contexts, primaryRole = '') {
    if (!canSwitchBusinessContextsForRole(primaryRole)) return DEFAULT_BUSINESS_CONTEXT;
    const selected = normalizeAccountBusinessContexts(contexts, primaryRole);
    const requested = value === undefined || value === null || value === ''
        ? null
        : normalizeBusinessContext(value);
    if (requested && BUSINESS_CONTEXTS[requested]) return requested;
    const nonDefault = selected.filter(ctx => ctx !== DEFAULT_BUSINESS_CONTEXT);
    if (nonDefault.length === 1) return nonDefault[0];
    return selected.includes(DEFAULT_BUSINESS_CONTEXT)
        ? DEFAULT_BUSINESS_CONTEXT
        : (selected[0] || DEFAULT_BUSINESS_CONTEXT);
}

function businessContextsWithDefault(contexts, defaultContext, primaryRole = '') {
    if (!canSwitchBusinessContextsForRole(primaryRole)) return [DEFAULT_BUSINESS_CONTEXT];
    const selected = normalizeAccountBusinessContexts(contexts, primaryRole);
    const key = normalizeBusinessContext(defaultContext || defaultBusinessContextForSelection(null, selected, primaryRole));
    if (BUSINESS_CONTEXTS[key] && !selected.includes(key)) selected.push(key);
    return selected.slice(0, Object.keys(BUSINESS_CONTEXTS).length);
}

function sameStringArray(left = [], right = []) {
    const a = normalizeStoredArray(left);
    const b = normalizeStoredArray(right);
    return a.length === b.length && a.every((item, index) => item === b[index]);
}

function resetPasswordFromPayload(body = {}) {
    const candidates = [body.newPassword, body.password, body.manualPassword];
    for (const candidate of candidates) {
        if (candidate === undefined || candidate === null) continue;
        const value = normalizeManualPassword(candidate);
        if (value.length > 0) return value;
    }
    return '';
}

function truthyResetFlag(value) {
    return value === true || value === 'true' || value === '1' || value === 1;
}

function shouldActivateAfterPasswordReset(body = {}) {
    return truthyResetFlag(body.activateOnReset) || truthyResetFlag(body.activate) || truthyResetFlag(body.reactivate);
}

// Every business of an account must be managed by the actor before the account changes;
// one shared business is enough to see it.
function accountManagerScope(db, actor) {
    return loadAccountManagerScope(db, actor, {
        unrestricted: canCreateAccount(actor, 'creator'),
        canManage: isAccountManager,
        // An organization owner or administrator already grants access to these businesses.
        organizationBusinesses: listGrantableAccountBusinesses
    });
}

function accountNotFoundError() {
    return Object.assign(new Error('Акаунт не знайдено'), { statusCode: 404, code: 'account_not_found' });
}

async function assertAccountInManagerScope(db, actor, userId, { write = false } = {}) {
    const scope = await accountManagerScope(db, actor);
    if (scope.unrestricted) return { scope, businesses: null, manages: true };
    const businesses = (await scope.loadBusinesses([userId])).get(Number(userId));
    if (!scope.sees(businesses)) throw accountNotFoundError();
    const manages = scope.manages(businesses);
    if (write && !manages) {
        throw Object.assign(new Error('Ця людина має доступ і до іншого бізнесу, яким ви не керуєте. Зверніться до власника CRM.'),
            { statusCode: 403, code: 'account_business_scope_denied' });
    }
    return { scope, businesses, manages };
}

function assertGrantedBusinessesInScope(scope, contexts, message = 'Доступ можна надати лише до бізнесу, яким ви керуєте') {
    if (scope.covers(contexts)) return;
    throw Object.assign(new Error(message),
        { statusCode: 403, code: 'account_business_scope_denied' });
}

// Accounts whose changes the actor may read in the history; null means all.
async function visibleAccountIds(scope) {
    if (scope.unrestricted) return null;
    return [...await scope.loadBusinesses()].filter(([, businesses]) => scope.sees(businesses)).map(([id]) => id);
}

function decorateManagedAccount(row = {}, actor = null, inManagerScope = true) {
    const systemStatus = accountSystemStatus(row);
    const protectedAccount = Boolean(systemStatus);
    const canMutate = inManagerScope && !protectedAccount && canMutateSensitiveAccount(actor, row);
    const canToggle = inManagerScope && !protectedAccount && canToggleAccount(actor, row);
    const hasStaff = Number.isInteger(Number(row.staff_id)) && Number(row.staff_id) > 0;
    const linkActive = row.profile_active !== false && row.staff_active !== false;
    return {
        ...row,
        page_allowlist: normalizePageAllowlist(row),
        pageAllowlist: normalizePageAllowlist(row),
        page_denylist: accountPageDenylist(row),
        pageDenylist: accountPageDenylist(row),
        action_allowlist: accountActionAllowlist(row),
        actionAllowlist: accountActionAllowlist(row),
        action_denylist: accountActionDenylist(row),
        actionDenylist: accountActionDenylist(row),
        system_status: systemStatus,
        is_system: protectedAccount,
        protected_account: protectedAccount,
        link_status: hasStaff ? (linkActive ? 'linked_active' : 'linked_inactive') : 'unlinked',
        can_mutate: canMutate,
        can_toggle: canToggle,
        can_unlink: canMutate && hasStaff
    };
}

// GET /api/users — list all users for account management (creator/director)
// v39.8: Security — require authentication
router.use(authenticateToken);
router.get('/', requireAction('manage_accounts'), async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT u.id, u.username, u.name, u.role, u.extra_roles, u.page_allowlist, u.page_denylist, u.action_allowlist, u.action_denylist,
                    u.business_contexts, u.default_business_context, u.is_active, u.created_at, u.last_seen_at,
                    u.password_changed_at, u.session_revoked_at, ${telegramLinkedSql('u')} AS telegram_connected,
                    ep.staff_id, ep.id AS profile_id, ep.full_name AS profile_name, ep.is_active AS profile_active,
                    s.name AS staff_name, s.department AS staff_department, s.position AS staff_position,
                    s.role_type AS staff_role_type, s.is_active AS staff_active
             FROM users u
             LEFT JOIN LATERAL (
                 SELECT profile.id, profile.staff_id, profile.full_name, profile.is_active
                 FROM employee_profiles profile
                 WHERE profile.user_id = u.id AND $1::boolean
                 ORDER BY COALESCE(profile.is_active, true) DESC, profile.id DESC
                 LIMIT 1
             ) ep ON true
             LEFT JOIN staff s ON s.id = ep.staff_id
             ORDER BY COALESCE(u.is_active, true) DESC, lower(COALESCE(NULLIF(u.name, ''), u.username)), u.id`,
            [canAccessParkStaffAccounts(req)]
        );
        const scope = await accountManagerScope(pool, req.user);
        const businesses = await scope.loadBusinesses();
        res.json(result.rows
            .filter(row => scope.sees(businesses.get(Number(row.id))))
            .map(row => decorateManagedAccount(row, req.user, scope.manages(businesses.get(Number(row.id))))));
    } catch (err) {
        log.error('List users error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/users/roles — return role definitions and access matrix
router.get('/roles', requireAction('manage_accounts'), async (req, res) => {
    const configurableActions = Object.values(ACTION_PERMISSION_BY_KEY).filter(action => action.deprecated !== true);
    const configurableActionPermissions = Object.fromEntries(configurableActions.map(action => [action.key, action.defaultRoles]));
    const pages = getPublicPagePermissionMetadata();
    res.json({
        hierarchy: ROLE_HIERARCHY,
        rolePresets: {
            executive: ['creator', 'director', 'vice_director'],
            management: ['senior_manager', 'manager'],
            operations: ['admin', 'reception', 'security'],
            creative: ['art_director', 'marketer'],
            finance: ['accountant'],
            programs: ['senior_instructor', 'instructor', 'animator'],
            maysternyaDoli: ['director', 'manager', 'admin'],
            support: ['barista', 'wardrobe', 'cleaning', 'maintenance', 'dishwasher', 'waiter']
        },
        pageAccess: PAGE_ACCESS,
        pages,
        actionPermissions: configurableActionPermissions,
        nonDelegableActions: Array.from(NON_DELEGABLE_ACTIONS),
        professionRoleMap: PROFESSION_ACCOUNT_ROLE_MAP,
        actions: configurableActions.map(action => ({
            key: action.key,
            label: action.label,
            group: action.group,
            roles: action.defaultRoles,
            delegable: !NON_DELEGABLE_ACTIONS.has(action.key),
            explicitAllow: action.explicitAllow !== false,
            configurable: action.configurable !== false,
            risk: action.risk,
            deprecated: false
        })),
        businessContexts: businessContextCatalog()
    });
});

// GET /api/users/access-catalog — the one capability catalog for access editors (access audit AC-32/AC-35):
// configurable entries only, Ukrainian labels, task groups, risk, "only via role" reasons and relations.
router.get('/access-catalog', requireAction('manage_accounts'), (req, res) => {
    res.json({ success: true, catalog: buildAccessCatalog() });
});

// GET /api/users/staff-options — staff profiles available for account linking
router.get('/staff-options', requireAction('manage_accounts'), requireParkStaffAccounts, async (req, res) => {
    try {
        const canViewPayroll = canUseAction(req.user, 'hr.payroll.view');
        const result = await pool.query(
            `SELECT s.id, s.name, s.department, s.position, s.phone, s.hire_date,
                    s.role_type, COALESCE(s.secondary_professions, '[]'::jsonb) AS secondary_professions,
                    s.company_structure_node_id${canViewPayroll ? ", s.hourly_rate, COALESCE(s.rate_unit, 'hour') AS rate_unit" : ''},
                    COALESCE(s.is_active, true) AS staff_active,
                    ep.user_id AS linked_user_id,
                    ep.is_active AS profile_active,
                    u.username AS linked_username,
                    u.is_active AS linked_user_active
             FROM staff s
             LEFT JOIN LATERAL (
                 SELECT profile.user_id, profile.is_active
                 FROM employee_profiles profile
                 WHERE profile.staff_id = s.id
                 ORDER BY (profile.user_id IS NOT NULL) DESC, COALESCE(profile.is_active, true) DESC, profile.id DESC
                 LIMIT 1
             ) ep ON true
             LEFT JOIN users u ON u.id = ep.user_id
             WHERE COALESCE(s.is_active, true) = true
             ORDER BY s.department, lower(s.name), s.id`
        );
        res.json({ success: true, staff: result.rows });
    } catch (err) {
        log.error('List staff options error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/users/link-conflicts — account/person/staff linkage health summary
router.get('/link-conflicts', requireAction('manage_accounts'), requireParkStaffAccounts, async (req, res) => {
    try {
        const result = await getAccountLinkConflicts({ limit: req.query.limit || 25 });
        res.json({
            success: true,
            ...result,
            canonical: {
                accountTruth: 'users',
                bridgeTruth: 'employee_profiles',
                staffTruth: 'staff'
            }
        });
    } catch (err) {
        log.error('Account link conflict report error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

async function listGrantableAccountBusinesses(actor, db = pool) {
    try {
        const { organizations } = await getOrganizationManagement(db, actor);
        return organizations.flatMap(organization => organization.businesses)
            .filter(business => business.status === 'active' && business.accessMode === 'membership')
            .map(business => ({ key: business.contextKey, label: business.label }));
    } catch (error) {
        if (error.code === 'organization_management_denied') return [];
        throw error;
    }
}

const requireManageAccounts = requireAction('manage_accounts');

function requireAccountCreationAccess(req, res, next) {
    if (passwordQa.isFormRequest(req)) return next();
    return requireManageAccounts(req, res, next);
}

router.get('/creation-access', requireAccountCreationAccess, requireParkStaffAccounts, async (req, res) => {
    try {
        const context = DEFAULT_BUSINESS_CONTEXT;
        if (passwordQa.isFormRequest(req)) {
            res.set('Cache-Control', 'no-store');
            const fixture = await passwordQa.formAccess(pool, req);
            if (!fixture) return res.status(403).json({ success: false, error: 'QA-допуск недійсний' });
            return res.json({
                success: true, businessContext: context, businessLabel: BUSINESS_CONTEXTS[context].label,
                activateMembership: false, pendingMembership: false, passwordQaFixture: fixture
            });
        }
        const registry = req.user.businessMembershipAccess?.registry || [];
        const business = registry.find(item => item.businessContext === context);
        const requiresMembership = business?.accessMode === 'membership';
        const eligible = requiresMembership && business.active ? await listGrantableAccountBusinesses(req.user) : [];
        const grant = eligible.find(item => item.key === context);
        res.json({
            success: true, businessContext: context,
            businessLabel: grant?.label || BUSINESS_CONTEXTS[context].label,
            activateMembership: Boolean(grant),
            pendingMembership: requiresMembership && !grant
        });
    } catch (error) {
        log.error('Account creation access lookup failed', error);
        res.status(503).json({ success: false, error: 'Не вдалося перевірити можливість надати CRM-доступ' });
    }
});

// GET /api/users/onboarding/options — aggregate data for the controlled account onboarding wizard
function requireParkAccountOnboarding(req, res, next) {
    if (canUseAction(req.user, 'manage_accounts') && canUseAction(req.user, 'hr.staff.manage')) return next();
    if (canOnboardParkWorker(req)) return next();
    return res.status(403).json({ success: false, code: 'ACCOUNT_ONBOARDING_FORBIDDEN', error: 'Немає доступу до оформлення CRM-акаунтів' });
}

router.get('/onboarding/options', requireParkAccountOnboarding, requireParkStaffAccounts, async (req, res) => {
    try {
        const parkWorkerOnboarding = !canUseAction(req.user, 'manage_accounts');
        const canViewPayroll = !parkWorkerOnboarding && canUseAction(req.user, 'hr.payroll.view');
        const membershipRegistry = (req.user.businessMembershipAccess?.registry || [])
            .filter(business => business.active && business.accessMode === 'membership');
        const grantableBusinesses = !parkWorkerOnboarding && membershipRegistry.length
            ? listGrantableAccountBusinesses(req.user).then(rows => rows.filter(row => row.key === DEFAULT_BUSINESS_CONTEXT)) : [];
        const [staffResult, professionResult, structureResult, conditionResult, membershipBusinesses] = await Promise.all([
            pool.query(
                `SELECT s.id, s.name, s.department, s.position, s.phone, s.hire_date,
                        s.role_type, COALESCE(s.secondary_professions, '[]'::jsonb) AS secondary_professions,
                        s.company_structure_node_id${canViewPayroll ? ", s.hourly_rate, COALESCE(s.rate_unit, 'hour') AS rate_unit" : ''},
                        COALESCE(s.is_active, true) AS is_active,
                        COALESCE(assignments.items, '[]'::jsonb) AS role_assignments,
                        ep.user_id AS linked_user_id, ep.is_active AS profile_active,
                        u.username AS linked_username, u.is_active AS linked_user_active
                 FROM staff s
                 LEFT JOIN LATERAL (
                     SELECT profile.user_id, profile.is_active
                     FROM employee_profiles profile
                     WHERE profile.staff_id = s.id
                     ORDER BY (profile.user_id IS NOT NULL) DESC, COALESCE(profile.is_active, true) DESC, profile.id DESC
                     LIMIT 1
                 ) ep ON true
                 LEFT JOIN users u ON u.id = ep.user_id
                 LEFT JOIN LATERAL (
                     SELECT jsonb_agg(
                         jsonb_build_object(
                             'key', assignment.profession_key,
                             'isPrimary', assignment.is_primary,
                             'status', assignment.status,
                             'admissionStatus', assignment.admission_status,
                             'internshipStatus', assignment.internship_status
                         )
                         ORDER BY assignment.is_primary DESC, assignment.id
                     ) AS items
                     FROM staff_role_assignments assignment
                     WHERE assignment.staff_id = s.id
                 ) assignments ON true
                 WHERE COALESCE(s.is_active, true) = true
                 ORDER BY s.department, lower(s.name), s.id`
            ),
            pool.query(
                `SELECT id, key, title, department, short_info, responsibilities, checklist,
                        color, structure_node_id, sort_order, is_active
                 FROM hr_professions
                 ORDER BY sort_order, lower(title), id`
            ),
            pool.query("SELECT value FROM settings WHERE key = 'hr_company_structure'"),
            canViewPayroll ? pool.query(
                `SELECT keys.staff_id, keys.profession_key,
                        rate.hourly_rate AS explicit_rate,
                        COALESCE(
                            jsonb_agg(
                                jsonb_build_object(
                                    'dayType', pref.day_type,
                                    'startTime', to_char(pref.start_time, 'HH24:MI'),
                                    'endTime', to_char(pref.end_time, 'HH24:MI'),
                                    'isActive', COALESCE(pref.is_active, true)
                                )
                                ORDER BY CASE pref.day_type WHEN 'weekday' THEN 1 WHEN 'weekend' THEN 2 ELSE 3 END
                            ) FILTER (WHERE pref.day_type IS NOT NULL),
                            '[]'::jsonb
                        ) AS shift_preferences
                 FROM (
                     SELECT staff_id, profession_key FROM staff_role_assignments
                     UNION
                     SELECT staff_id, profession_key FROM staff_profession_rates
                     UNION
                     SELECT staff_id, profession_key FROM staff_shift_preferences
                 ) keys
                 JOIN staff s ON s.id = keys.staff_id AND COALESCE(s.is_active, true) IS TRUE
                 LEFT JOIN staff_profession_rates rate
                   ON rate.staff_id = keys.staff_id AND rate.profession_key = keys.profession_key
                 LEFT JOIN staff_shift_preferences pref
                   ON pref.staff_id = keys.staff_id AND pref.profession_key = keys.profession_key
                 GROUP BY keys.staff_id, keys.profession_key, rate.hourly_rate
                 ORDER BY keys.staff_id, keys.profession_key`
            ) : { rows: [] },
            grantableBusinesses
        ]);
        const structure = normalizeStaffCompanyStructurePayload(structureResult.rows[0]?.value || {});
        const conditionsByStaff = new Map();
        conditionResult.rows.forEach(row => {
            const staffId = Number(row.staff_id);
            if (!conditionsByStaff.has(staffId)) conditionsByStaff.set(staffId, []);
            conditionsByStaff.get(staffId).push({
                professionKey: row.profession_key,
                rateMode: row.explicit_rate == null ? 'fallback' : 'explicit',
                explicitRate: row.explicit_rate == null ? null : Number(row.explicit_rate),
                shiftPreferences: row.shift_preferences || []
            });
        });
        res.json({
            success: true,
            staff: staffResult.rows.map(staff => ({
                ...staff,
                profession_conditions: conditionsByStaff.get(Number(staff.id)) || []
            })),
            professions: curateProfessionCatalogRows(professionResult.rows).filter(row => row.is_active !== false),
            structureNodes: structure.nodes.map(node => ({
                id: node.id,
                title: node.title,
                parentId: node.parentId || null,
                archived: node.archived === true
            })),
            canManagePayrollRules: !parkWorkerOnboarding && canManageStaffPayrollRules(req.user),
            parkWorkerOnboarding,
            membershipBusinesses,
            parkMembershipRequired: membershipRegistry.some(business => business.businessContext === DEFAULT_BUSINESS_CONTEXT),
            allowedAccountRoles: parkWorkerOnboarding ? PARK_WORKER_ROLES : null,
            roleHierarchy: ROLE_HIERARCHY,
            rolePages: getPublicPagePermissionMetadata().map(({ label, roles }) => ({ label, roles })),
            rolePresets: {
                management: ['senior_manager', 'manager'],
                operations: ['admin', 'reception', 'security'],
                creative: ['art_director', 'marketer'],
                finance: ['accountant'],
                programs: ['senior_instructor', 'instructor', 'animator'],
                support: ['barista', 'wardrobe', 'cleaning', 'maintenance', 'dishwasher', 'waiter']
            },
            businessContexts: businessContextCatalog(),
            professionRoleMap: PROFESSION_ACCOUNT_ROLE_MAP,
            nonDelegableActions: Array.from(NON_DELEGABLE_ACTIONS)
        });
    } catch (err) {
        log.error('Account onboarding options error', err);
        res.status(500).json({ success: false, error: 'Не вдалося завантажити дані для створення акаунта' });
    }
});

router.get('/onboarding/operations/:key', requireParkAccountOnboarding, requireParkStaffAccounts, async (req, res) => {
    try {
        const result = await findCommittedAccountOnboarding(req, req.params.key);
        if (!result) return res.status(404).json({ success: false, code: 'STAFF_OPERATION_NOT_FOUND' });
        res.json({ success: true, ...result });
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
        log.error('Account onboarding operation lookup error', err);
        res.status(500).json({ success: false, error: 'Не вдалося перевірити результат створення акаунта' });
    }
});

// POST /api/users/onboarding — atomically create/link account and HR working setup
router.post('/onboarding', requireParkAccountOnboarding, requireParkStaffAccounts, async (req, res) => {
    try {
        const canViewPayroll = canUseAction(req.user, 'manage_accounts') && canUseAction(req.user, 'hr.payroll.view');
        const result = await createAccountOnboarding({
            payload: req.body || {},
            actor: req.user,
            req
        });
        log.info(`User ${req.user.username} completed controlled account onboarding for ${result?.receipt?.account?.username || 'new account'}`);
        if (!canViewPayroll && result.staff) {
            const { hourly_rate, rate_unit, ...staff } = result.staff;
            result.staff = staff;
        }
        res.json({ success: true, ...result });
    } catch (err) {
        log.error('Controlled account onboarding error', err);
        res.status(err.statusCode || 500).json({
            success: false,
            code: err.code || 'ACCOUNT_ONBOARDING_FAILED',
            error: err.statusCode ? err.message : 'Не вдалося завершити створення акаунта',
            candidates: err.candidates
        });
    }
});

// GET /api/users/:id/workspace — canonical account detail payload for master-detail UI
router.get('/:id/workspace', requireAction('manage_accounts'), async (req, res) => {
    try {
        const userId = parseInt(req.params.id, 10);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний account id' });
        }
        const result = await pool.query(
            `SELECT u.id, u.username, u.name, u.role, u.extra_roles, u.page_allowlist, u.page_denylist,
                    u.action_allowlist, u.action_denylist, u.business_contexts, u.default_business_context,
                    u.is_active, u.created_at, u.last_seen_at, u.password_changed_at, u.session_revoked_at,
                    ep.id AS profile_id, ep.staff_id, ep.full_name AS profile_name, ep.is_active AS profile_active,
                    s.name AS staff_name, s.department AS staff_department, s.position AS staff_position,
                    s.role_type AS staff_role_type, s.is_active AS staff_active, s.company_structure_node_id
             FROM users u
             LEFT JOIN LATERAL (
                 SELECT profile.id, profile.staff_id, profile.full_name, profile.is_active
                 FROM employee_profiles profile
                 WHERE profile.user_id = u.id AND $2::boolean
                 ORDER BY COALESCE(profile.is_active, true) DESC, profile.id DESC
                 LIMIT 1
             ) ep ON true
             LEFT JOIN staff s ON s.id = ep.staff_id
             WHERE u.id = $1`,
            [userId, canAccessParkStaffAccounts(req)]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Акаунт не знайдено' });
        const { scope, manages } = await assertAccountInManagerScope(pool, req.user, userId);
        const user = decorateManagedAccount(result.rows[0], req.user, manages);
        const history = await listAccountSecurityEvents(userId, 20, await visibleAccountIds(scope));
        const workReadiness = canAccessParkStaffAccounts(req)
            ? await require('../services/accountWorkReadiness').loadAccountWorkReadiness(pool, {
                userId, businessContext: req.user?.activeBusinessMembership?.businessContext || DEFAULT_BUSINESS_CONTEXT
            }).catch(() => ({ ready: false, status: 'unavailable', nextStep: 'Повторіть перевірку робочого доступу.' }))
            : null;
        res.json({
            success: true,
            user,
            history,
            workReadiness,
            actions: {
                canMutate: user.can_mutate,
                canToggle: user.can_toggle,
                canUnlink: user.can_unlink,
                protectedAccount: user.protected_account
            }
        });
    } catch (err) {
        if (err.statusCode === 404) return res.status(404).json({ success: false, code: err.code, error: err.message });
        log.error('Account workspace error', err);
        res.status(500).json({ success: false, error: 'Не вдалося завантажити картку акаунта' });
    }
});

// GET /api/users/:id/effective-access?business=<context> — what the person can do in one business and why
// (access audit AC-31, AC-28 UI). Same pipeline as an authenticated request plus scope narrowing; read-only.
router.get('/:id/effective-access', requireAction('manage_accounts'), async (req, res) => {
    try {
        const userId = parseInt(req.params.id, 10);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний account id' });
        }
        const business = typeof req.query.business === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(req.query.business)
            ? req.query.business : null;
        const { scope, businesses, manages } = await assertAccountInManagerScope(pool, req.user, userId);
        const shared = manages ? null : [...businesses].filter(context => scope.contexts.has(context));
        const effectiveAccess = await explainEffectiveAccess(pool, userId,
            shared && !shared.includes(business) ? shared[0] : business);
        if (shared) effectiveAccess.businessOptions = effectiveAccess.businessOptions.filter(item => shared.includes(item.key));
        res.json({ success: true, effectiveAccess });
    } catch (err) {
        if (err.statusCode === 404) return res.status(404).json({ success: false, code: err.code, error: err.message });
        log.error('Effective access explain error', err);
        res.status(500).json({ success: false, error: 'Не вдалося розрахувати фактичний доступ' });
    }
});

// GET /api/users/:id/access-history?direction=target|actor|all — "who · when · what changed" (access audit AC-34).
router.get('/:id/access-history', requireAction('manage_accounts'), async (req, res) => {
    try {
        const userId = parseInt(req.params.id, 10);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний account id' });
        }
        const direction = ['target', 'actor', 'all'].includes(req.query.direction) ? req.query.direction : 'target';
        const { scope } = await assertAccountInManagerScope(pool, req.user, userId);
        const history = await listAccessHistory(pool, userId, {
            visibleUserIds: await visibleAccountIds(scope),
            direction,
            limit: req.query.limit,
            accessOnly: req.query.accessOnly === '1' || req.query.accessOnly === 'true'
        });
        res.json({ success: true, direction, history });
    } catch (err) {
        if (err.statusCode === 404) return res.status(404).json({ success: false, code: err.code, error: err.message });
        log.error('Access history error', err);
        res.status(500).json({ success: false, error: 'Не вдалося завантажити історію доступу' });
    }
});

// PATCH /api/users/:id/profile — edit account identity and HR staff binding
router.patch('/:id/profile', requireAction('manage_accounts'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { name } = req.body;
        const staffId = normalizeStaffId(req.body.staffId);
        const changesStaffLink = Object.hasOwn(req.body, 'staffId');
        if (changesStaffLink && !canAccessParkStaffAccounts(req, { write: true })) {
            return requireParkStaffAccounts(req, res);
        }

        if (!name || !String(name).trim()) return res.status(400).json({ error: 'Імʼя обовʼязкове' });
        if (Number.isNaN(staffId)) {
            return res.status(400).json({ error: 'Некоректний staff-профіль' });
        }

        await client.query('BEGIN');
        const target = await client.query(
            'SELECT id, username, name, role, extra_roles, is_active FROM users WHERE id = $1 FOR UPDATE',
            [parseInt(id, 10)]
        );
        if (target.rows.length === 0) {
            const err = new Error('Користувача не знайдено');
            err.statusCode = 404;
            throw err;
        }
        const current = target.rows[0];
        await assertAccountInManagerScope(client, req.user, current.id, { write: true });
        assertAccountMutable(current, 'profile_update');
        if (!canMutateSensitiveAccount(req.user, current)) {
            const err = new Error('Цей акаунт не можна редагувати з поточного рівня доступу');
            err.statusCode = 403;
            throw err;
        }
        const requestedUsername = req.body.username == null
            ? current.username
            : normalizeUsername(req.body.username);
        if (!requestedUsername || requestedUsername.toLowerCase() !== String(current.username).toLowerCase()) {
            const err = new Error('Username є незмінним після створення акаунта');
            err.statusCode = 409;
            err.code = 'USERNAME_IMMUTABLE';
            throw err;
        }

        const updated = await client.query(
            `UPDATE users
             SET name = $1
             WHERE id = $2
             RETURNING id, username, name, role, extra_roles, page_allowlist, page_denylist, action_allowlist, action_denylist, business_contexts, default_business_context, is_active`,
            [String(name).trim(), parseInt(id, 10)]
        );

        let staffLink = null;
        if (staffId) {
            staffLink = await linkUserToStaffProfile(client, {
                userId: parseInt(id, 10),
                staffId,
                actor: req.user,
                req,
                eventType: 'account_profile_staff_linked',
                details: { source: 'users_profile_editor' }
            });
        } else if (changesStaffLink) {
            staffLink = await unlinkUserFromStaffProfiles(client, {
                userId: parseInt(id, 10),
                actor: req.user,
                req,
                eventType: 'account_profile_staff_unlinked',
                details: { source: 'users_profile_editor' }
            });
        }
        await recordAccountSecurityEvent({
            actor: req.user,
            target: target.rows[0],
            eventType: 'account_profile_updated',
            reason: 'account_management',
            details: {
                changedUsername: false,
                staffLinked: !!staffId
            },
            req,
            client,
            strict: true
        });
        await client.query('COMMIT');

        log.info(`User ${req.user.username} updated account profile for ${target.rows[0].username}`);
        res.json({ success: true, user: updated.rows[0], staff: staffLink?.staff || null, link: staffLink || null });
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch {}
        log.error('Update account profile error', err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal server error' });
    } finally {
        client.release();
    }
});

// PATCH /api/users/:id/role — change user role (creator + director only)
router.patch('/:id/access', requireAction('manage_accounts'), updateAccountAccess);
router.patch('/:id/role', requireAction('manage_accounts'), updateAccountAccess);

// A QA lease overlays creator access without ever changing the account's base role.
router.post('/:id/qa-creator-lease', requireAction('manage_accounts'), async (req, res) => {
    let client = null;
    try {
        const userId = qaLeaseAccountId(req.params.id);
        const durationSeconds = normalizeQaCreatorLeaseDuration(req.body?.durationSeconds);
        client = await pool.connect();
        await client.query('BEGIN');
        const actor = await assertPermanentCreatorForQaLease(client, req.user);
        const target = await selectQaLeaseTarget(client, userId);
        assertQaLeaseTarget(target, actor.id);

        const leaseId = crypto.randomUUID();
        const updated = await client.query(
            `UPDATE users
             SET qa_creator_lease_id = $1::uuid,
                 qa_creator_lease_expires_at = NOW() + ($2 * INTERVAL '1 second'),
                 qa_creator_lease_granted_by_user_id = $3
             WHERE id = $4
             RETURNING qa_creator_lease_id::text AS qa_creator_lease_id, qa_creator_lease_expires_at`,
            [leaseId, durationSeconds, actor.id, userId]
        );
        const lease = updated.rows[0];
        if (!lease) throw qaCreatorLeaseError('QA lease не вдалося створити', 'QA_CREATOR_LEASE_CREATE_FAILED', 500);
        await recordAccountSecurityEvent({
            actor,
            target,
            eventType: 'qa_creator_lease_started',
            reason: 'authenticated_live_qa',
            details: { durationSeconds, expiresAt: lease.qa_creator_lease_expires_at, leaseId },
            req,
            client,
            strict: true
        });
        await client.query('COMMIT');
        res.json({
            success: true,
            leaseId: lease.qa_creator_lease_id,
            expiresAt: lease.qa_creator_lease_expires_at,
            role: QA_CREATOR_ROLE
        });
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        log.error('Create QA creator lease error', err);
        res.status(err.statusCode || 500).json({
            error: err.statusCode ? err.message : 'Internal server error',
            ...(err.code ? { code: err.code } : {})
        });
    } finally {
        client?.release();
    }
});

router.delete('/:id/qa-creator-lease', requireAction('manage_accounts'), async (req, res) => {
    let client = null;
    try {
        const userId = qaLeaseAccountId(req.params.id);
        const leaseId = normalizeLeaseId(req.body?.leaseId);
        if (!leaseId) throw qaCreatorLeaseError('Некоректний QA lease id', 'QA_CREATOR_LEASE_ID_INVALID');
        client = await pool.connect();
        await client.query('BEGIN');
        const actor = await assertPermanentCreatorForQaLease(client, req.user);
        const target = await selectQaLeaseTarget(client, userId);
        assertQaLeaseTarget(target, actor.id);
        const revoked = await client.query(
            `UPDATE users
             SET qa_creator_lease_id = NULL,
                 qa_creator_lease_expires_at = NULL,
                 qa_creator_lease_granted_by_user_id = NULL
             WHERE id = $1 AND qa_creator_lease_id = $2::uuid
             RETURNING id`,
            [userId, leaseId]
        );
        if (!revoked.rowCount) {
            throw qaCreatorLeaseError('QA lease вже протух або був замінений', 'QA_CREATOR_LEASE_NOT_ACTIVE', 409);
        }
        await recordAccountSecurityEvent({
            actor,
            target,
            eventType: 'qa_creator_lease_revoked',
            reason: 'authenticated_live_qa',
            details: { leaseId },
            req,
            client,
            strict: true
        });
        await client.query('COMMIT');
        res.json({ success: true, leaseId });
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        log.error('Revoke QA creator lease error', err);
        res.status(err.statusCode || 500).json({
            error: err.statusCode ? err.message : 'Internal server error',
            ...(err.code ? { code: err.code } : {})
        });
    } finally {
        client?.release();
    }
});

// Capability validation errors come from services/accountAccessPolicy.js in English; the editor shows
// them to the owner as is, so map the shared codes to Ukrainian (same wording as membership saves).
const ACCOUNT_ACCESS_ERROR_MESSAGES = Object.freeze({
    UNKNOWN_CAPABILITY_KEYS: 'Невідомі ключі доступу',
    EXPLICIT_ALLOW_DISABLED_CAPABILITY: 'Цей доступ дає лише роль, окремо його дозволити не можна',
    DEPRECATED_CAPABILITY_KEYS: 'Застарілі ключі доступу більше не налаштовуються',
    NON_CONFIGURABLE_CAPABILITY_KEYS: 'Цей доступ не налаштовується вручну',
    NON_DELEGABLE_CAPABILITY_KEYS: 'Це право не можна делегувати окремо, лише через основну роль',
    CAPABILITY_ALLOW_DENY_CONFLICT: 'Той самий доступ не можна одночасно дозволити й заборонити'
});

function accountAccessErrorMessage(err) {
    const base = err?.code ? ACCOUNT_ACCESS_ERROR_MESSAGES[err.code] : null;
    if (!base) return err.message;
    const details = err.details || {};
    const keys = details.unknownKeys || details.explicitAllowDisabledKeys || details.deprecatedKeys
        || details.nonConfigurableKeys || details.nonDelegableKeys || details.conflicts || [];
    const labels = [...new Set(Array.isArray(keys) ? keys : [])].map(key => {
        const definition = ACTION_PERMISSION_BY_KEY[key];
        return definition?.label ? `${definition.label} (${key})` : String(key);
    });
    return labels.length ? `${base}: ${labels.join(', ')}` : base;
}

async function updateAccountAccess(req, res) {
    let client = null;
    try {
        const { id } = req.params;
        const { role, extraRoles, businessContexts } = req.body;
        const pageAllowlistInput = req.body.pageAllowlist ?? req.body.page_allowlist;
        const pageDenylistInput = req.body.pageDenylist ?? req.body.page_denylist;
        const actionAllowlistInput = req.body.actionAllowlist ?? req.body.action_allowlist;
        const actionDenylistInput = req.body.actionDenylist ?? req.body.action_denylist;
        const requestedDefaultBusinessContext = req.body.defaultBusinessContext ?? req.body.default_business_context;

        if (!role || !ROLE_HIERARCHY.includes(role)) {
            return res.status(400).json({ error: `Невалідна роль. Допустимі: ${ROLE_HIERARCHY.join(', ')}` });
        }

        const normalizedExtraRoles = Array.isArray(extraRoles)
            ? Array.from(new Set(extraRoles.filter(item => ROLE_HIERARCHY.includes(item) && item !== role))).slice(0, 3)
            : null;
        const normalizedPageAllowlist = pageAllowlistInput !== undefined
            ? normalizePageAllowlistUpdateInput(pageAllowlistInput, { strict: true, fieldName: 'pageAllowlist' }).slice(0, 50)
            : null;
        const normalizedPageDenylist = pageDenylistInput !== undefined
            ? normalizePageDenylistInput(pageDenylistInput, { strict: true, fieldName: 'pageDenylist' }).slice(0, 50)
            : null;
        let normalizedActionAllowlist = actionAllowlistInput !== undefined
            ? normalizeActionAllowlist(actionAllowlistInput, { strict: true, fieldName: 'actionAllowlist' })
            : null;
        let normalizedActionDenylist = actionDenylistInput !== undefined
            ? normalizeActionOverrideList(actionDenylistInput, { strict: true, fieldName: 'actionDenylist', excludeDeprecated: true })
            : null;

        client = await pool.connect();
        await client.query('BEGIN');
        const target = await client.query(
            `SELECT id, username, name, role, extra_roles, page_allowlist, page_denylist, action_allowlist,
                    action_denylist, business_contexts, default_business_context, is_active
             FROM users WHERE id = $1 FOR UPDATE`,
            [parseInt(id)]
        );
        if (target.rows.length === 0) {
            const err = new Error('Користувача не знайдено');
            err.statusCode = 404;
            throw err;
        }
        const current = target.rows[0];
        const { scope: managerScope } = await assertAccountInManagerScope(client, req.user, current.id, { write: true });
        assertAccountMutable(current, 'access_update');
        if (!canMutateSensitiveAccount(req.user, current)) {
            const err = new Error('Цей акаунт не можна змінити з поточного рівня доступу');
            err.statusCode = 403;
            throw err;
        }
        if (!canCreateAccount(req.user, role, normalizedExtraRoles || normalizeStoredArray(current.extra_roles))) {
            const err = new Error('Не можна призначити акаунту такий рівень доступу');
            err.statusCode = 403;
            throw err;
        }

        const oldRole = current.role;
        const oldExtraRoles = normalizeStoredArray(current.extra_roles);
        const oldPageAllowlist = normalizePageAllowlist(current);
        const oldPageDenylist = accountPageDenylist(current);
        assertNoNewExplicitAllowDisabledPages(normalizedPageAllowlist, oldPageAllowlist);
        const oldActionAllowlist = accountActionAllowlist(current);
        const oldActionDenylist = accountActionDenylist(current);
        // Materialize both sides together: an omitted legacy allow must not
        // reappear when the owner removes one of its expanded deny entries.
        normalizedActionAllowlist ??= oldActionAllowlist;
        normalizedActionDenylist ??= oldActionDenylist;
        const oldBusinessContexts = normalizeStoredArray(current.business_contexts);
        const oldDefaultBusinessContext = current.default_business_context
            || defaultBusinessContextForSelection(null, oldBusinessContexts, oldRole);
        const defaultNeedsUpdate = Object.prototype.hasOwnProperty.call(req.body, 'defaultBusinessContext')
            || Object.prototype.hasOwnProperty.call(req.body, 'default_business_context')
            || Array.isArray(businessContexts);
        let normalizedDefaultBusinessContext = defaultNeedsUpdate
            ? defaultBusinessContextForSelection(
                requestedDefaultBusinessContext || oldDefaultBusinessContext,
                Array.isArray(businessContexts) ? businessContexts : oldBusinessContexts,
                role
            )
            : null;
        let normalizedBusinessContexts = Array.isArray(businessContexts) || normalizedDefaultBusinessContext
            ? businessContextsWithDefault(
                Array.isArray(businessContexts) ? businessContexts : oldBusinessContexts,
                normalizedDefaultBusinessContext || oldDefaultBusinessContext,
                role
            )
            : null;
        const prospectiveAccount = {
            ...current,
            role,
            extra_roles: normalizedExtraRoles || oldExtraRoles,
            page_allowlist: normalizedPageAllowlist || oldPageAllowlist,
            page_denylist: normalizedPageDenylist || oldPageDenylist,
            action_allowlist: normalizedActionAllowlist || oldActionAllowlist,
            action_denylist: normalizedActionDenylist || oldActionDenylist,
            business_contexts: normalizedBusinessContexts || oldBusinessContexts,
            default_business_context: normalizedDefaultBusinessContext || oldDefaultBusinessContext
        };
        if (defaultNeedsUpdate) {
            // Migrated business access is managed through memberships. Legacy
            // clients may send the unchanged compatibility mirror with an edit.
            const registry = await client.query("SELECT context_key FROM businesses WHERE access_mode = 'membership'");
            const membershipKeys = new Set(registry.rows.map(row => row.context_key));
            const before = oldBusinessContexts.filter(key => membershipKeys.has(key)).sort();
            const requested = (Array.isArray(businessContexts) ? businessContexts : oldBusinessContexts)
                .filter(key => membershipKeys.has(key)).sort();
            const changesMembership = !sameStringArray(before, requested);
            const changesMembershipDefault = requestedDefaultBusinessContext !== oldDefaultBusinessContext
                && membershipKeys.has(requestedDefaultBusinessContext);
            if (changesMembership || changesMembershipDefault) {
                const err = new Error('Доступ і основний бізнес змінюються у членстві конкретного бізнесу');
                err.statusCode = 409;
                err.code = 'business_membership_required';
                throw err;
            }
            normalizedBusinessContexts = Array.from(new Set([
                ...(normalizedBusinessContexts || oldBusinessContexts).filter(key => !membershipKeys.has(key)),
                ...before
            ]));
            if ((!requestedDefaultBusinessContext || requestedDefaultBusinessContext === oldDefaultBusinessContext)
                && membershipKeys.has(oldDefaultBusinessContext)) {
                normalizedDefaultBusinessContext = oldDefaultBusinessContext;
            }
            prospectiveAccount.business_contexts = normalizedBusinessContexts;
            prospectiveAccount.default_business_context = normalizedDefaultBusinessContext || oldDefaultBusinessContext;
        }
        assertGrantedBusinessesInScope(managerScope, normalizeStoredArray(prospectiveAccount.business_contexts)
            .filter(context => !oldBusinessContexts.includes(context)));
        assertNoCapabilityConflicts(prospectiveAccount.page_allowlist, prospectiveAccount.page_denylist, CAPABILITY_TYPES.PAGE);
        assertNoCapabilityConflicts(prospectiveAccount.action_allowlist, prospectiveAccount.action_denylist);
        assertSelfAccountAccessSafe(req.user, prospectiveAccount);
        await assertLastActiveCreatorInvariant(client, current, {
            role,
            extraRoles: prospectiveAccount.extra_roles,
            actionDenylist: prospectiveAccount.action_denylist,
            isActive: current.is_active !== false
        });
        const updated = await client.query(
            `UPDATE users
             SET role = $1,
                 extra_roles = COALESCE($2::text[], extra_roles),
                 page_allowlist = COALESCE($3::text[], page_allowlist),
                 page_denylist = COALESCE($4::text[], page_denylist),
                 action_allowlist = COALESCE($5::text[], action_allowlist),
                 action_denylist = COALESCE($6::text[], action_denylist),
                 business_contexts = COALESCE($7::text[], business_contexts),
                 default_business_context = COALESCE($8::text, default_business_context),
                 session_revoked_at = ${SESSION_REVOCATION_CUTOFF_SQL}
             WHERE id = $9
             RETURNING id, username, role, extra_roles, page_allowlist, page_denylist, action_allowlist, action_denylist, business_contexts, default_business_context`,
            [role, normalizedExtraRoles, normalizedPageAllowlist, normalizedPageDenylist, normalizedActionAllowlist, normalizedActionDenylist, normalizedBusinessContexts, normalizedDefaultBusinessContext, parseInt(id)]
        );
        const updatedUser = updated.rows[0] || target.rows[0];
        const newExtraRoles = normalizeStoredArray(updatedUser.extra_roles);
        const newPageAllowlist = normalizePageAllowlist(updatedUser);
        const newPageDenylist = accountPageDenylist(updatedUser);
        const newActionAllowlist = accountActionAllowlist(updatedUser);
        const newActionDenylist = accountActionDenylist(updatedUser);
        const newBusinessContexts = normalizeStoredArray(updatedUser.business_contexts);
        const newDefaultBusinessContext = updatedUser.default_business_context
            || defaultBusinessContextForSelection(null, newBusinessContexts, updatedUser.role);
        await revokeAllUserTokens(parseInt(id), client);

        await recordAccountSecurityEvent({
            actor: req.user,
            target: current,
            eventType: 'account_access_updated',
            reason: 'account_management',
            details: {
                oldRole,
                newRole: updatedUser.role,
                oldExtraRoles,
                newExtraRoles,
                oldPageAllowlist,
                newPageAllowlist,
                oldPageDenylist,
                newPageDenylist,
                oldActionAllowlist,
                newActionAllowlist,
                oldActionDenylist,
                newActionDenylist,
                oldBusinessContexts,
                newBusinessContexts,
                oldDefaultBusinessContext,
                newDefaultBusinessContext,
                sessionsRevoked: true,
                changed: {
                    role: oldRole !== updatedUser.role,
                    extraRoles: !sameStringArray(oldExtraRoles, newExtraRoles),
                    pageAllowlist: !sameStringArray(oldPageAllowlist, newPageAllowlist),
                    pageDenylist: !sameStringArray(oldPageDenylist, newPageDenylist),
                    actionAllowlist: !sameStringArray(oldActionAllowlist, newActionAllowlist),
                    actionDenylist: !sameStringArray(oldActionDenylist, newActionDenylist),
                    businessContexts: !sameStringArray(oldBusinessContexts, newBusinessContexts),
                    defaultBusinessContext: oldDefaultBusinessContext !== newDefaultBusinessContext
                }
            },
            req,
            client,
            strict: true
        });
        await client.query('COMMIT');

        log.info(`User ${req.user.username} changed role of ${current.username}: ${oldRole} → ${updatedUser.role}`);
        res.json({
            success: true,
            username: current.username,
            oldRole,
            newRole: updatedUser.role,
            extraRoles: newExtraRoles,
            pageAllowlist: newPageAllowlist,
            pageDenylist: newPageDenylist,
            page_denylist: newPageDenylist,
            actionAllowlist: newActionAllowlist,
            actionDenylist: newActionDenylist,
            action_allowlist: newActionAllowlist,
            action_denylist: newActionDenylist,
            businessContexts: newBusinessContexts,
            defaultBusinessContext: newDefaultBusinessContext
        });
    } catch (err) {
        if (client) {
            try { await client.query('ROLLBACK'); } catch {}
        }
        log.error('Change role error', err);
        res.status(err.statusCode || 500).json({
            error: err.statusCode ? accountAccessErrorMessage(err) : 'Internal server error',
            ...(err.code ? { code: err.code } : {}),
            ...(err.details ? { details: err.details } : {})
        });
    } finally {
        client?.release();
    }
}

// POST /api/users/:id/reset-password — reset password (account admins, guarded)
router.post('/:id/reset-password', requireAction('manage_accounts'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const manualPassword = resetPasswordFromPayload(req.body || {});
        const issueOneTime = req.body?.issueOneTime === true || req.body?.generate === true;
        const activateOnReset = shouldActivateAfterPasswordReset(req.body || {});

        if (!manualPassword && !issueOneTime) {
            return res.status(400).json({ error: 'Потрібен новий пароль або one-time reissue' });
        }
        const finalPassword = issueOneTime ? generateOneTimePassword() : manualPassword;
        if (finalPassword.length < 6) {
            return res.status(400).json({ error: 'Пароль має бути не менше 6 символів' });
        }

        await client.query('BEGIN');
        const target = await client.query(
            'SELECT id, username, name, role, extra_roles, is_active, login_aliases FROM users WHERE id = $1 FOR UPDATE',
            [parseInt(id)]
        );
        if (target.rows.length === 0) {
            const err = new Error('Користувача не знайдено');
            err.statusCode = 404;
            throw err;
        }
        await assertAccountInManagerScope(client, req.user, target.rows[0].id, { write: true });
        assertAccountMutable(target.rows[0], 'password_reset');
        if (!canMutateSensitiveAccount(req.user, target.rows[0])) {
            const err = new Error('Цей акаунт не можна змінити з поточного рівня доступу');
            err.statusCode = 403;
            throw err;
        }
        if (activateOnReset && target.rows[0].is_active === false && !canToggleAccount(req.user, target.rows[0])) {
            const err = new Error('Цей акаунт не можна активувати з поточного рівня доступу');
            err.statusCode = 403;
            throw err;
        }

        const hash = await bcrypt.hash(finalPassword, 10);
        const hashVerified = await bcrypt.compare(finalPassword, hash);
        if (!hashVerified) {
            throw new Error('password_hash_verified_after_reset_failed');
        }
        const updated = await client.query(
            `UPDATE users
             SET password_hash = $1,
                 password_changed_at = NOW(),
                 session_revoked_at = ${SESSION_REVOCATION_CUTOFF_SQL},
                 is_active = CASE WHEN $3::boolean THEN true ELSE is_active END
             WHERE id = $2
             RETURNING id, username, is_active, password_changed_at, session_revoked_at`,
            [hash, parseInt(id), activateOnReset]
        );
        const activatedByReset = activateOnReset && target.rows[0].is_active === false && updated.rows[0]?.is_active !== false;
        if (activatedByReset) {
            await client.query('UPDATE employee_profiles SET is_active = true WHERE user_id = $1 AND staff_id IS NOT NULL', [parseInt(id)]);
        }
        const loginCheck = await verifyIssuedCredential({
            client,
            username: updated.rows[0]?.username || target.rows[0].username,
            password: finalPassword
        });
        if (updated.rows[0]?.is_active !== false && !loginCheck.loginReady) {
            throw new Error(`password_login_ready_check_failed_after_reset:${loginCheck.reason}`);
        }
        await revokeAllUserTokens(parseInt(id), client);
        await recordAccountSecurityEvent({
            actor: req.user,
            target: target.rows[0],
            eventType: issueOneTime ? 'password_one_time_reissued' : 'password_reset_by_admin',
            reason: 'account_management',
            details: { sessionsRevoked: true, oneTimeIssued: issueOneTime, activateOnReset, activatedByReset, loginReady: loginCheck.loginReady },
            req,
            client,
            strict: true
        });
        await client.query('COMMIT');

        log.info(`User ${req.user.username} reset password for ${target.rows[0].username}`);
        res.json({
            success: true,
            username: target.rows[0].username,
            login: target.rows[0].username,
            loginAliases: Array.isArray(target.rows[0].login_aliases) ? target.rows[0].login_aliases : [],
            isActive: updated.rows[0]?.is_active !== false,
            wasActive: target.rows[0].is_active !== false,
            activated: activatedByReset,
            loginReady: loginCheck.loginReady,
            loginReadyReason: loginCheck.reason,
            passwordChangedAt: updated.rows[0]?.password_changed_at || null,
            sessionRevokedAt: updated.rows[0]?.session_revoked_at || null,
            credential: issueOneTime ? oneTimeCredential(target.rows[0].username, finalPassword, 'password_reissue') : null
        });
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch {}
        log.error('Reset password error', err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal server error' });
    } finally {
        client.release();
    }
});

// PATCH /api/users/:id/active — activate/deactivate user (account admins, guarded)
router.patch('/:id/active', requireAction('manage_accounts'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const { isActive } = req.body;
        if (typeof isActive !== 'boolean') {
            return res.status(400).json({ error: 'isActive має бути boolean' });
        }

        await client.query('BEGIN');
        await lockOrganizationOwnership(client);
        const target = await client.query(
            'SELECT id, username, name, role, extra_roles, action_denylist, is_active FROM users WHERE id = $1 FOR UPDATE',
            [parseInt(id)]
        );
        if (target.rows.length === 0) {
            const err = new Error('Користувача не знайдено');
            err.statusCode = 404;
            throw err;
        }
        await assertAccountInManagerScope(client, req.user, target.rows[0].id, { write: true });
        assertAccountMutable(target.rows[0], 'active_status_update');

        if (!canToggleAccount(req.user, target.rows[0])) {
            const err = new Error('Цей акаунт не можна змінити з поточного рівня доступу');
            err.statusCode = 403;
            throw err;
        }

        await assertLastActiveCreatorInvariant(client, target.rows[0], {
            role: target.rows[0].role,
            extraRoles: normalizeStoredArray(target.rows[0].extra_roles),
            actionDenylist: normalizeStoredArray(target.rows[0].action_denylist),
            isActive: !!isActive
        });
        if (!isActive) await assertCanDeactivateOrganizationOwners(client, [target.rows[0].id]);
        await client.query(
            `UPDATE users
             SET is_active = $1,
                 session_revoked_at = CASE WHEN $1 = false THEN ${SESSION_REVOCATION_CUTOFF_SQL} ELSE session_revoked_at END
             WHERE id = $2`,
            [!!isActive, parseInt(id)]
        );
        if (!isActive) {
            await client.query('UPDATE employee_profiles SET is_active = false WHERE user_id = $1', [parseInt(id)]);
            await revokeAllUserTokens(parseInt(id), client);
        } else {
            await client.query('UPDATE employee_profiles SET is_active = true WHERE user_id = $1 AND staff_id IS NOT NULL', [parseInt(id)]);
        }

        await recordAccountSecurityEvent({
            actor: req.user,
            target: target.rows[0],
            eventType: isActive ? 'account_activated' : 'account_deactivated',
            reason: 'account_management',
            details: { sessionsRevoked: !isActive },
            req,
            client,
            strict: true
        });
        await client.query('COMMIT');

        log.info(`User ${req.user.username} ${isActive ? 'activated' : 'deactivated'} ${target.rows[0].username}`);
        res.json({ success: true, username: target.rows[0].username, isActive: !!isActive });
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch {}
        log.error('Toggle active error', err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal server error',
            ...(err.code === 'organization_last_owner' ? { code: err.code } : {}) });
    } finally {
        client.release();
    }
});

// The form grant enters only the fixture path with its transaction-scoped checks.
router.post('/', (req, res, next) => {
    if (!passwordQa.isFormRequest(req)) return next('route');
    return createAccount(req, res, { passwordQaForm: true });
});

// POST /api/users — create new user (account admins, guarded)
router.post('/', requireAction('manage_accounts'), async (req, res) => {
    return createAccount(req, res);
});

router.post('/qa/password-account', async (req, res) => {
    // The handler consumes the operator's single-use grant inside the create transaction.
    if (req.user?.id !== passwordQa.OPERATOR_ID || !req.get(passwordQa.HEADER)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
    }
    return createAccount(req, res, { passwordQaRequest: true });
});

async function createAccount(req, res, { passwordQaRequest = false, passwordQaForm = false } = {}) {
    const client = await pool.connect();
    try {
        const { password, name, role, extraRoles, businessContexts, activateMembership } = req.body;
        if (activateMembership !== undefined && typeof activateMembership !== 'boolean') {
            return res.status(400).json({ error: 'Некоректний режим надання доступу' });
        }
        const pageAllowlistInput = req.body.pageAllowlist ?? req.body.page_allowlist;
        const pageDenylistInput = req.body.pageDenylist ?? req.body.page_denylist;
        const actionAllowlistInput = req.body.actionAllowlist ?? req.body.action_allowlist;
        const actionDenylistInput = req.body.actionDenylist ?? req.body.action_denylist;
        const requestedDefaultBusinessContext = req.body.defaultBusinessContext ?? req.body.default_business_context;
        const issueOneTime = req.body?.issueOneTime === true || req.body?.generate === true || password === undefined;
        const username = normalizeUsername(req.body.username);
        const staffId = normalizeStaffId(req.body.staffId);
        if (staffId && !canAccessParkStaffAccounts(req, { write: true })) {
            return requireParkStaffAccounts(req, res);
        }

        if (!username || !name) {
            return res.status(400).json({ error: 'username та name обов\'язкові' });
        }
        if (username.length < 3 || username.length > 50 || !/^[a-zA-Z0-9._-]+$/.test(username)) {
            return res.status(400).json({ error: 'Логін має містити 3-50 символів: латиниця, цифри, крапка, дефіс або підкреслення' });
        }
        if (isProtectedSystemAccount({ username, name })) {
            return res.status(409).json({ error: 'Це імʼя зарезервоване для захищеного системного акаунта' });
        }
        const finalPassword = issueOneTime ? generateOneTimePassword() : password;
        if (!isValidInitialPassword(finalPassword)) {
            return res.status(400).json({ error: 'Вкажіть початковий пароль.' });
        }
        if (Number.isNaN(staffId)) {
            return res.status(400).json({ error: 'Некоректний staff-профіль' });
        }
        if (role && !ROLE_HIERARCHY.includes(role)) {
            return res.status(400).json({ error: `Невалідна роль. Допустимі: ${ROLE_HIERARCHY.join(', ')}` });
        }

        const primaryRole = role || 'admin';
        const normalizedExtraRoles = Array.isArray(extraRoles)
            ? Array.from(new Set(extraRoles.filter(item => ROLE_HIERARCHY.includes(item) && item !== primaryRole))).slice(0, 3)
            : [];
        const normalizedPageAllowlist = pageAllowlistInput !== undefined
            ? normalizePageAllowlistInput(pageAllowlistInput, { strict: true, fieldName: 'pageAllowlist' }).slice(0, 50)
            : [];
        const normalizedPageDenylist = pageDenylistInput !== undefined
            ? normalizePageDenylistInput(pageDenylistInput, { strict: true, fieldName: 'pageDenylist' }).slice(0, 50)
            : [];
        const normalizedActionAllowlist = actionAllowlistInput !== undefined
            ? normalizeActionAllowlist(actionAllowlistInput, { strict: true, fieldName: 'actionAllowlist' })
            : [];
        const normalizedActionDenylist = actionDenylistInput !== undefined
            ? normalizeActionOverrideList(actionDenylistInput, { strict: true, fieldName: 'actionDenylist', excludeDeprecated: true })
            : [];
        assertNoCapabilityConflicts(normalizedPageAllowlist, normalizedPageDenylist, CAPABILITY_TYPES.PAGE);
        assertNoCapabilityConflicts(normalizedActionAllowlist, normalizedActionDenylist);
        if (activateMembership && (typeof requestedDefaultBusinessContext !== 'string'
            || !/^[a-z][a-z0-9_]{2,63}$/.test(requestedDefaultBusinessContext)
            || (businessContexts !== undefined && (!Array.isArray(businessContexts)
                || businessContexts.length !== 1 || businessContexts[0] !== requestedDefaultBusinessContext)))) {
            return res.status(400).json({ error: 'Для активації членства оберіть один бізнес' });
        }
        if (staffId && activateMembership && requestedDefaultBusinessContext !== DEFAULT_BUSINESS_CONTEXT) {
            return res.status(403).json({ error: 'Картки співробітників можна прив’язувати лише до акаунтів ПАРК' });
        }
        const normalizedDefaultBusinessContext = activateMembership ? requestedDefaultBusinessContext : defaultBusinessContextForSelection(
            requestedDefaultBusinessContext,
            Array.isArray(businessContexts) ? businessContexts : [],
            primaryRole
        );
        const normalizedBusinessContexts = activateMembership ? [normalizedDefaultBusinessContext] : businessContextsWithDefault(
            Array.isArray(businessContexts) ? businessContexts : [],
            normalizedDefaultBusinessContext,
            primaryRole
        );

        const operation = describeAccountCreationOperation(req, 'manual_account_creation', {
            username, name: name.trim(), staffId, primaryRole, issueOneTime, activateMembership: Boolean(activateMembership),
            businessContext: normalizedDefaultBusinessContext, businessContexts: normalizedBusinessContexts,
            extraRoles: normalizedExtraRoles, pageAllowlist: normalizedPageAllowlist, pageDenylist: normalizedPageDenylist,
            actionAllowlist: normalizedActionAllowlist, actionDenylist: normalizedActionDenylist
        });
        await client.query('BEGIN');
        const passwordQaRun = passwordQaRequest || passwordQaForm
            ? await passwordQa.lockCreation(client, req, username, { form: passwordQaForm }) : null;
        if (!passwordQaRun && passwordQa.isFixture(username)) {
            throw Object.assign(new Error('QA fixture identity requires a registered run'), { statusCode: 403 });
        }
        if (!passwordQaRun && !canCreateAccount(req.user, primaryRole, normalizedExtraRoles)) {
            throw Object.assign(new Error('Не можна створити акаунт з таким рівнем доступу'), { statusCode: 403 });
        }
        // With an active membership the organization's own rule below decides.
        if (!passwordQaRun && !activateMembership) {
            assertGrantedBusinessesInScope(await accountManagerScope(client, req.user), normalizedBusinessContexts,
                'Новий акаунт працівника спершу отримує доступ до ПАРКУ, яким ви не керуєте. Попросіть власника CRM створити його.');
        }
        if (operation && activateMembership) await lockOrganizationOwnership(client);
        const saved = await lockAccountCreationOperation(client, operation);
        if (saved) {
            const { rows: [user] } = await client.query(
                `SELECT id, username, name, role, extra_roles, page_allowlist, page_denylist, action_allowlist,
                        action_denylist, business_contexts, default_business_context, is_active
                 FROM users WHERE id = $1`, [saved.userId]
            );
            if (!user || !canCreateAccount(req.user, user.role, user.extra_roles || [])) {
                throw Object.assign(new Error('Збережений акаунт більше недоступний'), { statusCode: 403 });
            }
            const access = await resolveCreatedAccountAccess(client, user, normalizedDefaultBusinessContext);
            await client.query('COMMIT');
            return res.json({ success: true, replayed: true, user, ...access, credential: null });
        }
        const membership = activateMembership
            ? await prepareNewAccountMembership(client, req.user, normalizedDefaultBusinessContext, {
                role: primaryRole, extraRoles: normalizedExtraRoles, pageAllowlist: normalizedPageAllowlist,
                pageDenylist: normalizedPageDenylist, actionAllowlist: normalizedActionAllowlist,
                actionDenylist: normalizedActionDenylist
            }, req)
            : null;
        if (membership && (!canCreateAccount(membership.actor, primaryRole, normalizedExtraRoles)
            || (staffId && !canAccessParkStaffAccounts({ ...req, user: membership.actor }, { write: true })))) {
            throw Object.assign(new Error('Право створювати акаунт із цією роллю більше недоступне'), { statusCode: 403 });
        }
        await reserveUsernameIdentity(client, username, {
            code: 'ACCOUNT_USERNAME_OCCUPIED',
            message: 'Акаунт або login alias з таким username вже існує'
        });
        const hash = issueOneTime ? await bcrypt.hash(finalPassword, 10) : await hashAccountPassword(finalPassword);
        if (!await verifyAccountPassword(finalPassword, hash)) {
            throw new Error('password_hash_verified_after_create_failed');
        }
        const result = await client.query(
            'INSERT INTO users (username, password_hash, name, role, extra_roles, page_allowlist, page_denylist, action_allowlist, action_denylist, business_contexts, default_business_context, password_changed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW()) RETURNING id, username, name, role, extra_roles, page_allowlist, page_denylist, action_allowlist, action_denylist, business_contexts, default_business_context, is_active',
            [username, hash, name.trim(), primaryRole, normalizedExtraRoles, normalizedPageAllowlist, normalizedPageDenylist, normalizedActionAllowlist, normalizedActionDenylist, normalizedBusinessContexts, normalizedDefaultBusinessContext]
        );
        const loginCheck = await verifyIssuedCredential({
            client,
            username: result.rows[0].username,
            password: finalPassword
        });
        if (!loginCheck.loginReady) {
            throw new Error(`password_login_ready_check_failed_after_create:${loginCheck.reason}`);
        }

        const user = result.rows[0];
        let access;
        if (membership) {
            await membership.activate(user.id);
            access = await resolveCreatedAccountAccess(client, user, normalizedDefaultBusinessContext);
            if (!access.businessAccessReady) {
                throw Object.assign(new Error('Не вдалося підтвердити CRM-доступ до вибраного бізнесу'), { statusCode: 409 });
            }
        }
        if (staffId) {
            await linkUserToStaffProfile(client, {
                userId: result.rows[0].id,
                staffId,
                actor: req.user,
                req,
                eventType: 'account_created_with_staff_link',
                details: { source: 'users_create', oneTimeIssued: issueOneTime }
            });
        }
        await recordAccountSecurityEvent({
            actor: req.user,
            target: user,
            eventType: 'account_created',
            reason: 'account_management',
            details: { role: primaryRole, extraRoles: normalizedExtraRoles, pageAllowlist: normalizedPageAllowlist, pageDenylist: normalizedPageDenylist, actionAllowlist: normalizedActionAllowlist, actionDenylist: normalizedActionDenylist, businessContexts: normalizedBusinessContexts, defaultBusinessContext: normalizedDefaultBusinessContext, staffLinked: !!staffId, oneTimeIssued: issueOneTime, loginReady: loginCheck.loginReady },
            req,
            client,
            strict: true
        });
        if (passwordQaRun) {
            await require('../services/trustedQaRuns').registerQaEntity(client, passwordQaRun, passwordQa.TYPE, user.id, { username });
        }
        await recordAccountCreationOperation(client, operation, { userId: user.id }, req);
        await client.query('COMMIT');

        log.info(`User ${req.user.username} created user ${username} (role: ${primaryRole})`);

        // Synthetic password QA accounts must not touch operational chat channels.
        if (!passwordQaRun) try {
            const newUserId = result.rows[0].id;
            const defaultChannels = await pool.query(
                'SELECT id FROM chat_channels WHERE is_default = true'
            );
            for (const ch of defaultChannels.rows) {
                await pool.query(
                    'INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                    [ch.id, newUserId]
                );
            }
        } catch (e) { /* non-critical */ }

        if (!access) {
            access = await resolveCreatedAccountAccess(pool, user, normalizedDefaultBusinessContext).catch(() => ({
                businessAccessReady: false, accessState: 'unknown', businessContext: normalizedDefaultBusinessContext
            }));
        }
        res.json({
            success: true,
            user,
            ...access,
            loginReady: loginCheck.loginReady,
            loginReadyReason: loginCheck.reason,
            credential: issueOneTime && access.businessAccessReady
                ? oneTimeCredential(user.username, finalPassword, 'account_create') : null
        });
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch {}
        log.error('Create user error', err);
        const status = err.statusCode || err.status;
        res.status(status || 500).json({ error: status ? err.message : 'Internal server error', ...(status && err.code ? { code: err.code } : {}) });
    } finally {
        client.release();
    }
}

module.exports = router;
