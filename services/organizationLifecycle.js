'use strict';

const { canUseAction, revokeAllUserTokens } = require('../middleware/auth');
const {
    ROLE_HIERARCHY, NON_DELEGABLE_ACTIONS, CAPABILITY_TYPES, CapabilityValidationError,
    normalizeCapabilityList, assertNoCapabilityConflicts, normalizePageAllowlist, editableActionOverrides
} = require('./accountAccessPolicy');
const {
    ACTION_PERMISSIONS: ACTION_PERMISSION_ENTRIES, ACTION_PERMISSION_BY_KEY, PAGE_PERMISSION_BY_KEY, getPublicPagePermissionMetadata
} = require('../config/permissionRegistry');
const { SESSION_REVOCATION_CUTOFF_SQL } = require('./sessionRevocation');
const { normalizeBusinessContext, normalizeKnownBusinessContext, normalizeBusinessScopeMode, BUSINESS_SCOPE_SINGLE } = require('./businessContext');
const { recordAccountSecurityEvent } = require('./accountSecurity');
const { lockOrganizationOwnership } = require('./organizationOwnership');
const { resolveAuthBusinessContext } = require('./authBusinessProfile');
const { prepareHrQaMembership, prepareHrQaRevocation, registerHrQaEntity } = require('./hrFixtureQa');
const { validateBusinessModules, businessModuleCatalog, configuredBusinessModuleEnabled } = require('./businessModuleRegistry');

function failure(status, code, message, details) {
    const error = new Error(message);
    Object.assign(error, { status, code }, details ? { details } : {});
    return error;
}

// Membership saves use the same strict rules as account saves (routes/users.js
// updateAccountAccess). Codes are shared with the account editor; messages are
// shown to the owner as is, so they are Ukrainian.
const MAX_MEMBERSHIP_EXTRA_ROLES = 3;
const MAX_MEMBERSHIP_PAGE_OVERRIDES = 50;
const MEMBERSHIP_ERROR_MESSAGES = Object.freeze({
    business_membership_invalid: 'Некоректні дані членства в бізнесі',
    business_membership_extra_roles_limit: `Можна призначити не більше ${MAX_MEMBERSHIP_EXTRA_ROLES} додаткових ролей`,
    UNKNOWN_CAPABILITY_KEYS: 'Невідомі ключі доступу',
    EXPLICIT_ALLOW_DISABLED_CAPABILITY: 'Цей доступ дає лише роль, окремо його дозволити не можна',
    DEPRECATED_CAPABILITY_KEYS: 'Застарілі ключі доступу більше не налаштовуються',
    NON_CONFIGURABLE_CAPABILITY_KEYS: 'Цей доступ не налаштовується вручну',
    NON_DELEGABLE_CAPABILITY_KEYS: 'Це право не можна делегувати окремо, лише через основну роль',
    CAPABILITY_ALLOW_DENY_CONFLICT: 'Той самий доступ не можна одночасно дозволити й заборонити'
});

function capabilityLabel(key) {
    const definition = PAGE_PERMISSION_BY_KEY[key] || ACTION_PERMISSION_BY_KEY[key];
    return definition?.label ? `${definition.label} (${key})` : String(key);
}

function membershipError(code, keys = [], details = {}) {
    const base = MEMBERSHIP_ERROR_MESSAGES[code] || MEMBERSHIP_ERROR_MESSAGES.business_membership_invalid;
    const list = [...new Set(keys)].map(capabilityLabel);
    return failure(400, code, list.length ? `${base}: ${list.join(', ')}` : base, details);
}

function capabilityErrorKeys(error) {
    const details = error.details || {};
    return details.unknownKeys || details.explicitAllowDisabledKeys || details.deprecatedKeys
        || details.nonConfigurableKeys || details.conflicts || [];
}

function strictCapabilities(operation) {
    try {
        return operation();
    } catch (error) {
        if (error instanceof CapabilityValidationError) throw membershipError(error.code, capabilityErrorKeys(error), error.details);
        throw error;
    }
}

const MEMBERSHIP_LIST_RULES = Object.freeze({
    pageAllowlist: { type: CAPABILITY_TYPES.PAGE, options: { excludeNonConfigurable: true }, newOnly: { excludeExplicitAllowDisabled: true, excludeDeprecated: true }, limit: MAX_MEMBERSHIP_PAGE_OVERRIDES },
    pageDenylist: { type: CAPABILITY_TYPES.PAGE, options: { excludeNonConfigurable: true }, limit: MAX_MEMBERSHIP_PAGE_OVERRIDES },
    actionAllowlist: { type: CAPABILITY_TYPES.ACTION, options: { excludeExplicitAllowDisabled: true, excludeDeprecated: true }, nonDelegable: true },
    actionDenylist: { type: CAPABILITY_TYPES.ACTION, options: { excludeDeprecated: true } }
});

// Validate one requested override list. Input-only checks run before the
// transaction; checks that compare with the stored list run inside it.
function strictMembershipList(field, value, currentValues = null) {
    const rule = MEMBERSHIP_LIST_RULES[field];
    const result = strictCapabilities(() => normalizeCapabilityList(value, rule.type, {
        ...rule.options, strict: true, fieldName: field, excludeNonDelegable: rule.nonDelegable === true
    }));
    const values = result.values;
    if (currentValues) {
        const current = new Set(normalizeCapabilityList(currentValues, rule.type).values);
        if (rule.nonDelegable) {
            // Like account saves, a stored non-delegable grant is dropped; a new one is refused.
            const added = result.nonDelegableKeys.filter(key => !current.has(key));
            if (added.length) throw membershipError('NON_DELEGABLE_CAPABILITY_KEYS', added, { field, nonDelegableKeys: added });
        }
        if (rule.newOnly) {
            const added = normalizeCapabilityList(value, rule.type).values.filter(key => !current.has(key));
            strictCapabilities(() => normalizeCapabilityList(added, rule.type, { ...rule.newOnly, strict: true, fieldName: field }));
        }
    }
    return rule.limit ? values.slice(0, rule.limit) : values;
}

function membershipExtraRoles(value, role) {
    const roles = stringArray(value).filter(item => item !== role);
    if (roles.length > MAX_MEMBERSHIP_EXTRA_ROLES) {
        throw membershipError('business_membership_extra_roles_limit', [], { limit: MAX_MEMBERSHIP_EXTRA_ROLES });
    }
    return roles;
}

function sameMembershipList(left = [], right = []) {
    const a = [...new Set(left || [])].sort();
    const b = [...new Set(right || [])].sort();
    return a.length === b.length && a.every((item, index) => item === b[index]);
}

function membershipChanged(current, next, previousOrganizationRole, organizationRole) {
    if (!current || current.is_active !== true) return true;
    return current.role !== next.role
        || previousOrganizationRole !== organizationRole
        || (current.is_default === true) !== next.isDefault
        || !sameMembershipList(current.extra_roles, next.extraRoles)
        || !sameMembershipList(current.page_allowlist, next.pageAllowlist)
        || !sameMembershipList(current.page_denylist, next.pageDenylist)
        || !sameMembershipList(editableActionOverrides(current).actionAllowlist, next.actionAllowlist)
        || !sameMembershipList(editableActionOverrides(current).actionDenylist, next.actionDenylist);
}

// Same revocation as an account access change: refresh tokens and every JWT
// issued before the cutoff stop working, so the next request re-reads access.
async function revokeMemberSessions(client, userId) {
    await client.query(`UPDATE users SET session_revoked_at = ${SESSION_REVOCATION_CUTOFF_SQL} WHERE id = $1`, [userId]);
    await revokeAllUserTokens(userId, client);
}

function positiveId(value, code = 'business_membership_invalid') {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) throw failure(400, code, 'A valid positive ID is required');
    return id;
}

function has(input, key) {
    return Object.prototype.hasOwnProperty.call(input, key);
}

function stringArray(value) {
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
        throw failure(400, 'business_membership_invalid', 'Очікується список текстових значень');
    }
    return [...new Set(value.map(item => item.trim()).filter(Boolean))];
}

function validateMembershipInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure(400, 'business_membership_invalid', 'Потрібні поля членства в бізнесі');
    positiveId(input.businessId);
    if (has(input, 'role') && (typeof input.role !== 'string' || !ROLE_HIERARCHY.includes(input.role.trim()) || input.role.trim() === 'creator')) {
        throw failure(400, 'business_membership_invalid', 'Оберіть дійсну бізнес-роль без платформного creator-доступу');
    }
    if (has(input, 'organizationRole') && !['owner', 'admin', 'member'].includes(input.organizationRole)) {
        throw failure(400, 'organization_role_invalid', 'Некоректна роль в організації');
    }
    if (has(input, 'isDefault') && typeof input.isDefault !== 'boolean') throw failure(400, 'business_membership_invalid', 'Ознака основного бізнесу має бути так або ні');
    for (const key of ['extraRoles', 'pageAllowlist', 'pageDenylist', 'actionAllowlist', 'actionDenylist']) {
        if (has(input, key)) stringArray(input[key]);
    }
    if (has(input, 'extraRoles') && stringArray(input.extraRoles).some(role => role === 'creator' || !ROLE_HIERARCHY.includes(role))) {
        throw failure(400, 'business_membership_invalid', 'Додаткові ролі мають бути дійсними ролями без платформного creator-доступу');
    }
    if (has(input, 'extraRoles') && typeof input.role === 'string') {
        // Without a requested role the stored role is needed; the write checks it again.
        membershipExtraRoles(input.extraRoles, input.role.trim());
    }
    for (const field of Object.keys(MEMBERSHIP_LIST_RULES)) {
        if (has(input, field)) strictMembershipList(field, input[field]);
    }
    if (has(input, 'actionAllowlist') && has(input, 'actionDenylist')) {
        strictCapabilities(() => assertNoCapabilityConflicts(input.actionAllowlist, input.actionDenylist, CAPABILITY_TYPES.ACTION));
    }
    if (has(input, 'pageAllowlist') && has(input, 'pageDenylist')) {
        strictCapabilities(() => assertNoCapabilityConflicts(input.pageAllowlist, input.pageDenylist, CAPABILITY_TYPES.PAGE));
    }
}

async function authorizeManager(client, actor, organizationId, ownerOnly) {
    const membership = await client.query(
        `SELECT om.role, om.is_active, u.is_active AS user_active
         FROM organization_memberships om JOIN users u ON u.id = om.user_id
         WHERE om.organization_id = $1 AND om.user_id = $2`, [organizationId, actor.id]
    );
    if (actor.platformRole === 'creator' && canUseAction(actor, 'manage_accounts')) {
        const account = await client.query('SELECT role, is_active FROM users WHERE id = $1', [actor.id]);
        if (account.rows[0]?.role === 'creator' && account.rows[0]?.is_active) return { platform: true, role: 'owner' };
    }
    const current = membership.rows[0];
    if (!current?.is_active || !current.user_active || !(ownerOnly ? ['owner'] : ['owner', 'admin']).includes(current.role)) {
        throw failure(403, 'organization_management_denied', 'Потрібен доступ до керування організацією');
    }
    return { platform: false, role: current.role };
}

async function authorizeOrganization(client, actor, id, ownerOnly) {
    // All organization lifecycle writers take this lock before checking
    // authority or counting owners, including concurrent self-demotions.
    const organization = await client.query('SELECT id, status FROM organizations WHERE id = $1 FOR UPDATE', [id]);
    if (!organization.rows[0]) throw failure(404, 'organization_not_found', 'Organization not found');
    if (organization.rows[0].status !== 'active') throw failure(403, 'organization_management_denied', 'Organization is inactive');
    return authorizeManager(client, actor, id, ownerOnly);
}

async function transaction(db, actor, organizationId, ownerOnly, operation) {
    const id = positiveId(organizationId, 'organization_id_invalid');
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await lockOrganizationOwnership(client);
        const manager = await authorizeOrganization(client, actor, id, ownerOnly);
        const result = await operation(client, manager, id);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally { client.release(); }
}

async function targetState(client, targetUserId, organizationId, businessId) {
    const account = await client.query('SELECT id, role, is_active FROM users WHERE id = $1', [targetUserId]);
    if (!account.rows[0]) throw failure(404, 'business_member_not_found', 'User not found');
    const organization = await client.query('SELECT role, is_active FROM organization_memberships WHERE organization_id = $1 AND user_id = $2', [organizationId, targetUserId]);
    const business = await client.query(
        `SELECT role, extra_roles, page_allowlist, page_denylist, action_allowlist, action_denylist, is_default, is_active
         FROM business_memberships WHERE organization_id = $1 AND user_id = $2 AND business_id = $3`,
        [organizationId, targetUserId, businessId]
    );
    return { account: account.rows[0], organization: organization.rows[0] || null, business: business.rows[0] || null };
}

function authorizeTarget(manager, actor, target, nextOrganizationRole) {
    if (manager.role !== 'admin') return;
    if (Number(actor.id) === Number(target.account.id) || target.account.role === 'creator'
        || (target.organization && target.organization.role !== 'member') || nextOrganizationRole !== 'member') {
        throw failure(403, 'organization_management_denied', 'Адміністратор організації може керувати лише іншими звичайними учасниками');
    }
}

async function writeBusinessMembership(client, actor, manager, orgId, userId, businessId, input, req, onboardingQa, options = {}) {
    const qa = await prepareHrQaMembership(client, req, orgId, businessId, userId, input, onboardingQa);
    const business = await client.query('SELECT id FROM businesses WHERE id = $1 AND organization_id = $2 AND status = \'active\'', [businessId, orgId]);
    if (!business.rows[0]) throw failure(404, 'business_not_found', 'Активний бізнес в організації не знайдено');
    const target = await targetState(client, userId, orgId, businessId);
    if (!target.account.is_active) throw failure(409, 'business_member_inactive', 'Потрібен активний акаунт користувача');
    const current = target.business || {};
    const currentOverrides = editableActionOverrides(current);
    const organizationRole = has(input, 'organizationRole') ? input.organizationRole : target.organization?.role || 'member';
    authorizeTarget(manager, actor, target, organizationRole);
    if (target.organization?.is_active && target.organization.role === 'owner' && organizationRole !== 'owner') {
        const owners = await client.query(
            `SELECT COUNT(*)::int AS count FROM organization_memberships om JOIN users u ON u.id = om.user_id
             WHERE om.organization_id = $1 AND om.role = 'owner' AND om.is_active IS TRUE AND u.is_active IS TRUE`, [orgId]
        );
        if (owners.rows[0].count <= 1) throw failure(409, 'organization_last_owner', 'Не можна понизити останнього активного власника організації');
    }
    const role = has(input, 'role') ? input.role.trim() : current.role;
    if (!role) throw failure(400, 'business_membership_invalid', 'Для нового членства потрібна бізнес-роль');
    const next = {
        role,
        extraRoles: membershipExtraRoles(has(input, 'extraRoles') ? input.extraRoles : current.extra_roles || [], role),
        pageAllowlist: has(input, 'pageAllowlist')
            ? strictMembershipList('pageAllowlist', input.pageAllowlist, normalizePageAllowlist(current.page_allowlist || []))
            : current.page_allowlist || [],
        pageDenylist: has(input, 'pageDenylist') ? strictMembershipList('pageDenylist', input.pageDenylist) : current.page_denylist || [],
        actionAllowlist: has(input, 'actionAllowlist')
            ? strictMembershipList('actionAllowlist', input.actionAllowlist, currentOverrides.actionAllowlist)
            : currentOverrides.actionAllowlist,
        actionDenylist: has(input, 'actionDenylist') ? strictMembershipList('actionDenylist', input.actionDenylist) : currentOverrides.actionDenylist,
        isDefault: has(input, 'isDefault') ? input.isDefault : current.is_default === true
    };
    strictCapabilities(() => {
        assertNoCapabilityConflicts(next.pageAllowlist, next.pageDenylist, CAPABILITY_TYPES.PAGE);
        assertNoCapabilityConflicts(next.actionAllowlist, next.actionDenylist, CAPABILITY_TYPES.ACTION);
    });
    const previousOrganizationRole = target.organization?.is_active ? target.organization.role : null;
    const revokeSessions = options.revokeSessions === true
        && membershipChanged(target.business, next, previousOrganizationRole, organizationRole);
    await client.query(
        `INSERT INTO organization_memberships (organization_id, user_id, role, is_active, created_by_user_id)
         VALUES ($1, $2, $3, true, $4)
         ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role, is_active = true`,
        [orgId, userId, organizationRole, actor.id]
    );
    if (next.isDefault) await client.query('UPDATE business_memberships SET is_default = false WHERE user_id = $1 AND organization_id = $2 AND business_id <> $3', [userId, orgId, businessId]);
    const updated = await client.query(
        `INSERT INTO business_memberships (business_id, organization_id, user_id, role, extra_roles, page_allowlist, page_denylist, action_allowlist, action_denylist, is_default, is_active, created_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, $11)
         ON CONFLICT (business_id, user_id) DO UPDATE SET role = EXCLUDED.role, extra_roles = EXCLUDED.extra_roles,
             page_allowlist = EXCLUDED.page_allowlist, page_denylist = EXCLUDED.page_denylist,
             action_allowlist = EXCLUDED.action_allowlist, action_denylist = EXCLUDED.action_denylist,
             is_default = EXCLUDED.is_default, is_active = true
         RETURNING business_id, user_id, role, is_default, is_active`,
        [businessId, orgId, userId, next.role, next.extraRoles, next.pageAllowlist, next.pageDenylist, next.actionAllowlist, next.actionDenylist, next.isDefault, actor.id]
    );
    if (revokeSessions) await revokeMemberSessions(client, userId);
    await recordAccountSecurityEvent({ actor, target: { id: userId }, eventType: 'business_membership_updated',
        details: { organizationId: orgId, businessId, membershipRole: next.role, organizationRole,
            previousOrganizationRole: target.organization?.role || null, before: current, after: next, sessionsRevoked: revokeSessions }, req, client, strict: true });
    await registerHrQaEntity(client, qa, 'hr_membership', userId, { organizationId: orgId, businessId });
    return updated.rows[0];
}

async function updateBusinessMembership(db, actor, organizationId, targetUserId, input, req) {
    validateMembershipInput(input);
    const userId = positiveId(targetUserId);
    const businessId = positiveId(input.businessId);
    return transaction(db, actor, organizationId, false, (client, manager, orgId) =>
        writeBusinessMembership(client, actor, manager, orgId, userId, businessId, input, req, undefined, { revokeSessions: true }));
}

// Prepare at transaction entry so account and staff writes take the same locks as lifecycle operations.
async function prepareNewAccountMembership(client, actor, businessContext, access, req) {
    await lockOrganizationOwnership(client);
    const { rows: [account] } = await client.query(
        `SELECT id, username, role, is_active, extra_roles, page_allowlist, page_denylist,
                action_allowlist, action_denylist, business_contexts, default_business_context
         FROM users WHERE id = $1 FOR SHARE`, [actor.id]
    );
    const current = account?.is_active ? await resolveAuthBusinessContext(client, account, req) : null;
    if (!current || current.scope.invalid || !canUseAction(current.user, 'manage_accounts')) {
        throw failure(403, 'organization_management_denied', 'Право керувати акаунтами більше недоступне');
    }
    const principal = current.user;
    const business = await client.query(
        `SELECT id, organization_id FROM businesses
         WHERE context_key = $1 AND status = 'active' AND access_mode = 'membership'`,
        [businessContext]
    );
    if (!business.rows[0]) {
        throw failure(409, 'business_not_available', 'Вибраний бізнес не приймає нові членства');
    }
    const businessId = positiveId(business.rows[0].id);
    const organizationId = positiveId(business.rows[0].organization_id);
    const manager = await authorizeOrganization(client, principal, organizationId, false);
    const input = { ...access, businessId, isDefault: true };
    validateMembershipInput(input);
    return {
        businessId,
        organizationId,
        actor: principal,
        activate: (userId, onboardingQa) => writeBusinessMembership(client, principal, manager, organizationId,
            positiveId(userId), businessId, input, req, onboardingQa)
    };
}

async function deactivateBusinessMembership(db, actor, organizationId, targetUserId, businessId, req) {
    const userId = positiveId(targetUserId);
    const id = positiveId(businessId);
    return transaction(db, actor, organizationId, false, async (client, manager, orgId) => {
        await prepareHrQaRevocation(client, req, orgId, id, userId);
        const target = await targetState(client, userId, orgId, id);
        authorizeTarget(manager, actor, target, target.organization?.role || 'member');
        if (!target.business) throw failure(404, 'business_membership_not_found', 'Членство в цьому бізнесі не знайдено');
        await client.query(
            `UPDATE business_memberships SET is_active = false, is_default = false
             WHERE organization_id = $1 AND user_id = $2 AND business_id = $3`, [orgId, userId, id]
        );
        const sessionsRevoked = target.business.is_active === true;
        if (sessionsRevoked) await revokeMemberSessions(client, userId);
        await recordAccountSecurityEvent({ actor, target: { id: userId }, eventType: 'business_membership_deactivated',
            details: { organizationId: orgId, businessId: id, wasActive: target.business.is_active, sessionsRevoked }, req, client, strict: true });
        return { success: true };
    });
}

async function createBusiness(db, actor, organizationId, input, req) {
    const rawContext = String(input?.contextKey || input?.businessContext || '').trim();
    const contextKey = normalizeBusinessContext(rawContext);
    const label = String(input?.label || '').trim();
    const shortLabel = String(input?.shortLabel || label).trim();
    // Built-in data partitions belong to explicit bootstrap/cutover workflows;
    // an organization owner must not claim a legacy partition through creation.
    if (!rawContext || contextKey !== rawContext || normalizeKnownBusinessContext(contextKey)
        || normalizeBusinessScopeMode(contextKey) !== BUSINESS_SCOPE_SINGLE
        || !label || label.length > 160 || !shortLabel || shortLabel.length > 80) {
        throw failure(400, 'business_invalid', 'Valid contextKey, label and shortLabel are required');
    }
    const modules = validateBusinessModules(has(input, 'modules') ? input.modules : [], { contextKey });
    return transaction(db, actor, organizationId, true, async (client, manager, orgId) => {
        const result = await client.query(
            `INSERT INTO businesses (organization_id, context_key, label, short_label, modules, access_mode, created_by_user_id)
             VALUES ($1, $2, $3, $4, $5::jsonb, 'membership', $6)
             RETURNING id, organization_id, context_key, label, short_label, status, access_mode, modules`,
            [orgId, contextKey, label, shortLabel, JSON.stringify(modules), actor.id]
        );
        await recordAccountSecurityEvent({ actor, target: actor, eventType: 'business_created',
            details: { organizationId: orgId, businessId: result.rows[0].id, contextKey }, req, client, strict: true });
        return result.rows[0];
    });
}

async function createOrganization(db, actor, input, req) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['sourceOrganizationId', 'name', 'slug'].includes(key))) {
        throw failure(400, 'organization_invalid', 'Organization details are required');
    }
    const sourceId = positiveId(input.sourceOrganizationId, 'organization_invalid');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
    if (!name || name.length > 160 || !/^[a-z][a-z0-9-]{1,78}[a-z0-9]$/.test(slug)) {
        throw failure(400, 'organization_invalid', 'A valid name and stable slug are required');
    }
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await lockOrganizationOwnership(client);
        const authority = await client.query(
            `SELECT o.id FROM organizations o
             JOIN organization_memberships om ON om.organization_id = o.id
             JOIN users u ON u.id = om.user_id
             WHERE o.id = $1 AND o.status = 'active' AND om.user_id = $2
               AND om.role = 'owner' AND om.is_active IS TRUE AND u.is_active IS TRUE
             FOR UPDATE OF o, om, u`, [sourceId, actor.id]
        );
        if (!authority.rows[0]) throw failure(403, 'organization_management_denied', 'Active organization ownership is required');
        const created = await client.query(
            `INSERT INTO organizations (slug, name, created_by_user_id)
             VALUES ($1, $2, $3) RETURNING id, slug, name, status`, [slug, name, actor.id]
        );
        const organization = created.rows[0];
        await client.query(
            `INSERT INTO organization_memberships (organization_id, user_id, role, created_by_user_id)
             VALUES ($1, $2, 'owner', $2)`, [organization.id, actor.id]
        );
        await recordAccountSecurityEvent({ actor, target: actor, eventType: 'organization_created',
            details: { organizationId: organization.id, sourceOrganizationId: sourceId, slug }, req, client, strict: true });
        await client.query('COMMIT');
        return { ...organization, role: 'owner', businesses: [] };
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally { client.release(); }
}

async function setBusinessStatus(db, actor, businessId, status, req) {
    const id = positiveId(businessId);
    if (!['active', 'inactive'].includes(status)) throw failure(400, 'business_status_invalid', 'Valid status is required');
    const lookup = await db.query('SELECT organization_id FROM businesses WHERE id = $1', [id]);
    if (!lookup.rows[0]) throw failure(404, 'business_not_found', 'Business not found');
    return transaction(db, actor, lookup.rows[0].organization_id, true, async (client, manager, orgId) => {
        const result = await client.query('UPDATE businesses SET status = $1 WHERE id = $2 AND organization_id = $3 RETURNING id, context_key, status', [status, id, orgId]);
        if (!result.rows[0]) throw failure(404, 'business_not_found', 'Business not found');
        await recordAccountSecurityEvent({ actor, target: actor, eventType: 'business_status_changed',
            details: { businessId: id, status }, req, client, strict: true });
        return result.rows[0];
    });
}

function businessConfiguration(row) {
    return {
        id: Number(row.id), organizationId: Number(row.organization_id), contextKey: row.context_key,
        label: row.label, shortLabel: row.short_label, status: row.status, accessMode: row.access_mode,
        modules: Array.isArray(row.modules) ? row.modules : []
    };
}

function configurationInput(input) {
    const fields = ['label', 'shortLabel', 'modules'];
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || !Object.keys(input).length || Object.keys(input).some(key => !fields.includes(key))) {
        throw failure(400, 'business_configuration_invalid', 'Only label, shortLabel and modules may be changed');
    }
    const next = {};
    for (const [key, max] of [['label', 160], ['shortLabel', 80]]) {
        if (!has(input, key)) continue;
        if (typeof input[key] !== 'string' || !input[key].trim() || input[key].trim().length > max) {
            throw failure(400, 'business_configuration_invalid', 'Valid business labels are required');
        }
        next[key] = input[key].trim();
    }
    if (has(input, 'modules')) next.modules = stringArray(input.modules);
    return next;
}

async function updateBusinessConfiguration(db, actor, businessId, input, req) {
    const id = positiveId(businessId, 'business_id_invalid');
    const next = configurationInput(input);
    const lookup = await db.query('SELECT organization_id FROM businesses WHERE id = $1', [id]);
    if (!lookup.rows[0]) throw failure(404, 'business_not_found', 'Business not found');
    return transaction(db, actor, lookup.rows[0].organization_id, true, async (client, manager, orgId) => {
        const current = await client.query('SELECT * FROM businesses WHERE id = $1 AND organization_id = $2 FOR UPDATE', [id, orgId]);
        if (!current.rows[0]) throw failure(404, 'business_not_found', 'Business not found');
        const before = businessConfiguration(current.rows[0]);
        const modules = has(next, 'modules')
            ? validateBusinessModules(next.modules, { contextKey: before.contextKey, existingModules: before.modules })
            : before.modules;
        const result = await client.query(
            `UPDATE businesses SET label = $1, short_label = $2, modules = $3::jsonb
             WHERE id = $4 AND organization_id = $5
             RETURNING id, organization_id, context_key, label, short_label, status, access_mode, modules`,
            [next.label || before.label, next.shortLabel || before.shortLabel, JSON.stringify(modules), id, orgId]
        );
        if (!result.rows[0]) throw failure(404, 'business_not_found', 'Business not found');
        const business = businessConfiguration(result.rows[0]);
        await recordAccountSecurityEvent({ actor, target: actor, eventType: 'business_configuration_updated',
            details: { organizationId: orgId, businessId: id, before, after: business }, req, client, strict: true });
        return business;
    });
}

async function initializeBusinessResources(db, actor, businessId, input = {}, req) {
    const id = positiveId(businessId, 'business_id_invalid');
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'types')) {
        throw failure(400, 'business_resources_invalid', 'Only resource types may be supplied');
    }
    const types = has(input, 'types') ? stringArray(input.types) : ['cabinet', 'specialist', 'room'];
    if (!types.length || types.some(type => !['cabinet', 'specialist', 'room'].includes(type))) {
        throw failure(400, 'business_resources_invalid', 'Supported resource types are cabinet, specialist and room');
    }
    const lookup = await db.query('SELECT organization_id FROM businesses WHERE id = $1', [id]);
    if (!lookup.rows[0]) throw failure(404, 'business_not_found', 'Business not found');
    return transaction(db, actor, lookup.rows[0].organization_id, true, async (client, manager, orgId) => {
        const result = await client.query('SELECT * FROM businesses WHERE id = $1 AND organization_id = $2 FOR UPDATE', [id, orgId]);
        const business = result.rows[0];
        if (!business) throw failure(404, 'business_not_found', 'Business not found');
        if (business.status !== 'active') throw failure(409, 'business_inactive', 'Active business is required');
        if (!configuredBusinessModuleEnabled(business, 'timeline')) {
            throw failure(403, 'business_module_disabled', 'Timeline is unavailable for this business');
        }
        const { initializeTimelineResources } = require('./timelineResources');
        const initialization = await initializeTimelineResources(client, business.context_key, { types });
        await recordAccountSecurityEvent({ actor, target: actor, eventType: 'business_resources_initialized',
            details: { organizationId: orgId, businessId: id, ...initialization }, req, client, strict: true });
        return initialization;
    });
}

async function manageableOrganizations(db, actor) {
    const account = await db.query('SELECT id, role, is_active FROM users WHERE id = $1', [actor.id]);
    if (!account.rows[0]?.is_active) throw failure(403, 'organization_management_denied', 'Потрібен доступ до керування організацією');
    const platform = account.rows[0].role === 'creator' && actor.platformRole === 'creator' && canUseAction(actor, 'manage_accounts');
    const result = await db.query(
        `SELECT o.id, o.name, o.slug, om.role AS organization_role
         FROM organizations o
         LEFT JOIN organization_memberships om ON om.organization_id = o.id AND om.user_id = $1 AND om.is_active IS TRUE
         WHERE o.status = 'active' AND ($2::boolean OR om.role IN ('owner', 'admin'))
         ORDER BY o.id`, [actor.id, platform]
    );
    if (!result.rows.length) throw failure(403, 'organization_management_denied', 'Потрібен доступ до керування організацією');
    return { platform, organizations: result.rows.map(row => ({
        id: Number(row.id), name: row.name, slug: row.slug, role: platform ? 'owner' : row.organization_role,
        canCreateOrganization: row.organization_role === 'owner'
    })) };
}

async function getOrganizationManagement(db, actor) {
    const management = await manageableOrganizations(db, actor);
    const result = await db.query(
        `SELECT id, organization_id, context_key, label, short_label, status, access_mode, modules
         FROM businesses WHERE organization_id = ANY($1::int[]) ORDER BY organization_id, id`,
        [management.organizations.map(organization => organization.id)]
    );
    return {
        organizations: management.organizations.map(organization => {
            const owner = organization.role === 'owner';
            return {
                ...organization, canCreateBusiness: owner, canEditBusinesses: owner,
                businesses: result.rows.filter(row => Number(row.organization_id) === organization.id).map(row => ({
                    ...businessConfiguration(row),
                    moduleCatalog: businessModuleCatalog(row.context_key).map(module => ({
                        ...module, enabled: configuredBusinessModuleEnabled(row, module.key)
                    })),
                    canInitializeResources: owner && row.status === 'active' && configuredBusinessModuleEnabled(row, 'timeline')
                }))
            };
        }),
        moduleRegistry: businessModuleCatalog('custom_business')
    };
}

function mayManageTarget(manager, actor, account, organization) {
    try {
        authorizeTarget(manager, actor, { account, organization }, organization?.role || 'member');
        return true;
    } catch (error) {
        if (error.code === 'organization_management_denied') return false;
        throw error;
    }
}

async function listOrganizationMembers(db, actor) {
    const management = await manageableOrganizations(db, actor);
    const result = await db.query(
        `SELECT u.id, u.username, u.name, u.role AS account_role, om.organization_id, om.role AS organization_role
         FROM organization_memberships om JOIN users u ON u.id = om.user_id
         WHERE om.organization_id = ANY($1::int[]) AND om.is_active IS TRUE AND u.is_active IS TRUE
         ORDER BY u.name, u.id`, [management.organizations.map(organization => organization.id)]
    );
    const members = new Map();
    for (const row of result.rows) {
        const organization = management.organizations.find(item => item.id === Number(row.organization_id));
        if (mayManageTarget(organization, actor, { id: row.id, role: row.account_role }, { role: row.organization_role })) {
            members.set(Number(row.id), { id: Number(row.id), username: row.username, name: row.name });
        }
    }
    return { members: [...members.values()], organizations: management.organizations, canManageBusinesses: true };
}

async function getMemberAccessProfile(db, actor, targetUserId) {
    const userId = positiveId(targetUserId);
    const management = await manageableOrganizations(db, actor);
    const account = await db.query('SELECT id, role, is_active FROM users WHERE id = $1', [userId]);
    if (!account.rows[0]) throw failure(404, 'business_member_not_found', 'User not found');
    const targetOrganizations = await db.query(
        'SELECT organization_id, role, is_active FROM organization_memberships WHERE user_id = $1', [userId]
    );
    const activeTargetOrganizations = targetOrganizations.rows.filter(row => row.is_active);
    if (!management.platform && activeTargetOrganizations.length
        && !activeTargetOrganizations.some(row => management.organizations.some(organization => organization.id === Number(row.organization_id)))) {
        throw failure(403, 'organization_management_denied', 'Потрібен доступ до керування організацією');
    }
    const allowedOrganizations = management.organizations.filter(organization => {
        const targetOrganization = targetOrganizations.rows.find(row => Number(row.organization_id) === organization.id) || null;
        return mayManageTarget(organization, actor, account.rows[0], targetOrganization);
    });
    if (!allowedOrganizations.length) throw failure(403, 'organization_management_denied', 'Потрібен доступ до керування організацією');
    const result = await db.query(
        `SELECT b.id, b.organization_id, b.context_key, b.label, b.status, b.access_mode,
                bm.user_id AS member_user_id, bm.role, bm.extra_roles, bm.page_allowlist, bm.page_denylist,
                bm.action_allowlist, bm.action_denylist, bm.is_default, bm.is_active
         FROM businesses b LEFT JOIN business_memberships bm
           ON bm.business_id = b.id AND bm.organization_id = b.organization_id AND bm.user_id = $1
         WHERE b.organization_id = ANY($2::int[]) ORDER BY b.organization_id, b.id`,
        [userId, allowedOrganizations.map(organization => organization.id)]
    );
    const registry = await db.query(
        `SELECT context_key FROM businesses WHERE access_mode = 'membership'
         AND ($1::boolean OR organization_id = ANY($2::int[])) ORDER BY context_key`,
        [management.platform, allowedOrganizations.map(organization => organization.id)]
    );
    return {
        userId,
        organizations: allowedOrganizations.map(organization => ({
            ...organization,
            businesses: result.rows.filter(row => Number(row.organization_id) === organization.id).map(row => {
                const organizationMembership = targetOrganizations.rows.find(item => Number(item.organization_id) === organization.id);
                return {
                    id: Number(row.id), contextKey: row.context_key, label: row.label, status: row.status, accessMode: row.access_mode,
                    membership: row.member_user_id == null ? null : {
                        role: row.role, extraRoles: row.extra_roles || [], pageAllowlist: row.page_allowlist || [], pageDenylist: row.page_denylist || [],
                        ...editableActionOverrides(row),
                        isDefault: row.is_default === true, isActive: row.is_active === true,
                        organizationRole: organizationMembership?.role || 'member'
                    },
                    canEdit: row.status === 'active' && account.rows[0].is_active === true,
                    canDeactivate: row.member_user_id != null && row.is_active === true,
                    canManageOrganizationRole: organization.role === 'owner'
                };
            })
        })),
        membershipContextKeys: registry.rows.map(row => row.context_key),
        permissionCatalog: {
            roles: ROLE_HIERARCHY.filter(role => role !== 'creator'),
            pages: getPublicPagePermissionMetadata().map(page => ({
                key: page.key, canonicalPath: page.canonicalPath, aliases: page.aliases, label: page.label,
                group: page.groupLabel || page.group, defaultRoles: page.roles, explicitAllow: page.explicitAllow
            })),
            actions: ACTION_PERMISSION_ENTRIES.filter(action => action.deprecated !== true).map(action => ({
                key: action.key, label: action.label, group: action.group, defaultRoles: action.defaultRoles,
                delegable: !NON_DELEGABLE_ACTIONS.has(action.key), explicitAllow: action.explicitAllow !== false
            }))
        },
        canEditAccount: management.platform
    };
}

module.exports = { createBusiness, createOrganization, deactivateBusinessMembership, getMemberAccessProfile, getOrganizationManagement,
    initializeBusinessResources, listOrganizationMembers, prepareNewAccountMembership, setBusinessStatus, updateBusinessConfiguration, updateBusinessMembership };
