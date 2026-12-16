'use strict';

// AC-28: effective access of one user in one business, computed with the same
// pipeline as an authenticated request (account row -> business membership ->
// business scope -> capability resolution). The access editor and its
// "explain" endpoint (stream S8) read only this, never the raw account lists.

const { applyMembershipAccess, loadMembershipAccess } = require('./businessMembership');
const { normalizeBusinessContext, resolveBusinessScope } = require('./businessContext');
const {
    buildCapabilitySnapshot,
    normalizeRoleList,
    normalizePageAllowlist,
    normalizePageDenylist,
    editableActionOverrides
} = require('./accountAccessPolicy');

const ACCOUNT_ACCESS_COLUMNS = `id, username, name, role, extra_roles, page_allowlist, page_denylist,
    action_allowlist, action_denylist, business_contexts, default_business_context, is_active`;

// Ukrainian text for every capability decision reason and access status the
// pipeline can return. Keys are the codes in decisions[*].reason / status.reason.
const EFFECTIVE_ACCESS_REASON_LABELS = Object.freeze({
    granted_by_role_preset: 'Є за роллю',
    listed_in_explicit_allow: 'Дозволено окремо',
    listed_in_explicit_deny: 'Заборонено окремо',
    no_matching_grant: 'Немає ні в ролі, ні в окремих дозволах',
    explicit_allow_disabled: 'Окремий дозвіл не діє: цей доступ дає лише роль',
    non_delegable_explicit_allow_ignored: 'Окремий дозвіл не діє: право дає лише основна роль',
    unknown_capability: 'Невідомий або застарілий ключ доступу',
    user_missing: 'Користувача не знайдено',
    active_business_membership_required: 'Немає активного членства в цьому бізнесі',
    business_context_required: 'Доступно лише в іншому бізнесі',
    business_context_unavailable: 'Цей бізнес недоступний користувачу',
    business_membership_role_invalid: 'Бізнес-роль членства недійсна',
    account_inactive: 'Акаунт деактивовано'
});

function accountLists(account = {}) {
    const overrides = editableActionOverrides(account);
    const extraRoles = Array.isArray(account.extra_roles) ? account.extra_roles : (account.extraRoles || []);
    return {
        role: account.role || null,
        roles: normalizeRoleList({ ...account, extraRoles }),
        extraRoles: [...extraRoles],
        pageAllowlist: normalizePageAllowlist(account),
        pageDenylist: normalizePageDenylist(account),
        actionAllowlist: overrides.actionAllowlist,
        actionDenylist: overrides.actionDenylist
    };
}

function membershipView(membership) {
    if (!membership) return null;
    return {
        organizationId: membership.organizationId,
        organizationRole: membership.organizationRole || null,
        businessId: membership.businessId,
        businessContext: membership.businessContext,
        businessLabel: membership.businessLabel || null,
        accessMode: membership.accessMode,
        isDefault: membership.isDefault === true,
        ...accountLists(membership)
    };
}

function differingCapabilities(effective, account) {
    return Object.keys(effective.decisions)
        .filter(id => effective.decisions[id].allowed !== account.decisions[id]?.allowed)
        .sort();
}

/**
 * Pure part: effective access from an account row and its loaded membership
 * access (the result of loadMembershipAccess for the same business).
 *
 * @returns {{
 *   userId: number|null, requestedBusinessContext: string, businessContext: string|null,
 *   accessMode: 'membership'|'compatibility', membershipOverridesAccount: boolean,
 *   status: { state: 'ready'|'selection_required'|'unavailable', reason: string|null, label: string|null },
 *   account: object, membership: object|null, effective: object,
 *   pages: Object<string, boolean>, actions: Object<string, boolean>,
 *   decisions: Object<string, {allowed, source, sourceRole, reason, reasonLabel, origin, capability, type, key}>,
 *   accountOnly: { pages, actions }, differsFromAccount: string[]
 * }}
 */
function buildEffectiveAccess(account, membershipAccess = {}, businessContext = null) {
    const requested = normalizeBusinessContext(businessContext || membershipAccess.defaultBusinessContext);
    const inactive = account?.is_active === false;
    let access = membershipAccess;
    let user = applyMembershipAccess(account || {}, access);
    const request = { headers: { 'x-business-context': requested }, user };
    let scope = resolveBusinessScope(request);
    if (scope.invalid && !access.invalid) {
        access = { ...access, invalid: true, reason: scope.reason || 'business_context_unavailable' };
        user = applyMembershipAccess(account || {}, access);
        scope = resolveBusinessScope({ ...request, user });
    }
    const membershipOverridesAccount = access.membershipEnabled === true || access.invalid === true;
    const snapshot = buildCapabilitySnapshot(inactive ? null : user);
    // The account level alone, as the account editor shows it today.
    const accountSnapshot = buildCapabilitySnapshot(inactive ? null : { ...account, businessMembershipAccess: undefined });
    const grantOrigin = membershipOverridesAccount ? 'business_membership' : 'account';
    const decisions = {};
    for (const [id, decision] of Object.entries(snapshot.decisions)) {
        decisions[id] = {
            ...decision,
            reason: inactive ? 'account_inactive' : decision.reason,
            reasonLabel: EFFECTIVE_ACCESS_REASON_LABELS[inactive ? 'account_inactive' : decision.reason] || null,
            origin: decision.allowed || decision.source === 'explicit_deny' ? grantOrigin : null
        };
    }
    const statusReason = inactive ? 'account_inactive' : (access.invalid ? access.reason || 'business_context_unavailable' : null);
    return {
        userId: account?.id ?? null,
        requestedBusinessContext: requested,
        businessContext: scope.invalid ? null : scope.activeContext || requested,
        accessMode: access.membershipEnabled === true ? 'membership' : 'compatibility',
        membershipOverridesAccount,
        status: {
            state: inactive || access.invalid
                ? (statusReason === 'business_context_required' ? 'selection_required' : 'unavailable')
                : 'ready',
            reason: statusReason,
            label: statusReason ? EFFECTIVE_ACCESS_REASON_LABELS[statusReason] || null : null
        },
        account: accountLists(account || {}),
        membership: membershipView(access.activeMembership),
        effective: accountLists(user),
        pages: snapshot.pages,
        actions: snapshot.actions,
        decisions,
        accountOnly: { pages: accountSnapshot.pages, actions: accountSnapshot.actions },
        differsFromAccount: differingCapabilities(snapshot, accountSnapshot)
    };
}

/**
 * Effective access of a user in a business, read from the database.
 * `user` is a user id or an already loaded users row (with the access columns).
 * Throws { status: 404, code: 'business_member_not_found' } for a missing user.
 */
async function computeEffectiveBusinessAccess(db, user, businessContext = null) {
    let account = user && typeof user === 'object' ? user : null;
    if (!account || !Object.hasOwn(account, 'action_denylist')) {
        const id = Number(account?.id ?? user);
        const result = Number.isSafeInteger(id) && id > 0
            ? await db.query(`SELECT ${ACCOUNT_ACCESS_COLUMNS} FROM users WHERE id = $1`, [id])
            : { rows: [] };
        account = result.rows[0] || null;
    }
    if (!account) {
        const error = new Error('Користувача не знайдено');
        Object.assign(error, { status: 404, code: 'business_member_not_found' });
        throw error;
    }
    const membershipAccess = await loadMembershipAccess(db, account, businessContext);
    return buildEffectiveAccess(account, membershipAccess, businessContext);
}

module.exports = {
    ACCOUNT_ACCESS_COLUMNS,
    EFFECTIVE_ACCESS_REASON_LABELS,
    buildEffectiveAccess,
    computeEffectiveBusinessAccess
};
