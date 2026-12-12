'use strict';

// Resolved on use: businessContext can still be loading (require cycle via
// taskExecution) when this module is first required.
const businessContext = () => require('./businessContext');

// Candidate directories and assignments use the same business as the acting
// membership. Global user roles remain relevant only on compatibility paths.
function businessUserAccessSql(actor, params, alias = 'users', businessScope = null) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid user SQL alias');
    const access = actor?.businessMembershipAccess;
    const active = actor?.activeBusinessMembership;
    const context = (typeof businessScope === 'string' ? businessScope
        : businessScope?.activeContext || businessScope?.businessContext) || active?.businessContext;
    const membershipMode = access?.membershipEnabled === true
        || access?.registry?.some(item => item.businessContext === context && item.accessMode === 'membership') === true;
    const denied = { condition: 'AND FALSE', roleSql: 'NULL::text', extraRolesSql: "'{}'::text[]", membershipMode: true };
    if (access?.invalid || businessScope?.invalid) return denied;
    if (!membershipMode && access?.configured && context && !businessContext().canAccessBusinessContext(actor, context)) return denied;
    if (!membershipMode) return { condition: '', roleSql: `${alias}.role`, extraRolesSql: `${alias}.extra_roles`, membershipMode: false };
    if (!active || active.businessContext !== context || !Number.isSafeInteger(active.businessId)
        || !Number.isSafeInteger(active.organizationId)) return denied;

    params.push(active.businessId, active.organizationId);
    const businessRef = `$${params.length - 1}`;
    const organizationRef = `$${params.length}`;
    const source = `FROM business_memberships candidate_bm
        JOIN businesses candidate_b ON candidate_b.id = candidate_bm.business_id
          AND candidate_b.organization_id = candidate_bm.organization_id
          AND candidate_b.status = 'active' AND candidate_b.access_mode = 'membership'
        JOIN organizations candidate_o ON candidate_o.id = candidate_b.organization_id AND candidate_o.status = 'active'
        JOIN organization_memberships candidate_om ON candidate_om.organization_id = candidate_o.id
          AND candidate_om.user_id = candidate_bm.user_id AND candidate_om.is_active IS TRUE
        WHERE candidate_bm.user_id = ${alias}.id AND candidate_bm.business_id = ${businessRef}
          AND candidate_bm.organization_id = ${organizationRef} AND candidate_bm.is_active IS TRUE
          AND (candidate_bm.role <> 'creator' OR ${alias}.role = 'creator')`;
    return {
        condition: `AND EXISTS (SELECT 1 ${source})`,
        roleSql: `(SELECT candidate_bm.role ${source})`,
        extraRolesSql: `(SELECT candidate_bm.extra_roles ${source})`,
        membershipMode: true
    };
}

// Recipients of system notifications (no acting user): members of the event's
// business. Membership businesses use the business membership and its role;
// compatibility businesses use users.business_contexts and the account role.
function recipientSwitchRolesSql() {
    return businessContext().BUSINESS_CONTEXT_SWITCH_ROLES.map(role => `'${role}'`).join(', ');
}

function businessRecipientSql(eventBusinessContext, params, alias = 'users') {
    const { DEFAULT_BUSINESS_CONTEXT, normalizeBusinessContext } = businessContext();
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid user SQL alias');
    if (!Array.isArray(params)) throw new Error('SQL params array is required');
    params.push(normalizeBusinessContext(eventBusinessContext || DEFAULT_BUSINESS_CONTEXT));
    const ref = `$${params.length}`;
    const membershipBusiness = `EXISTS (SELECT 1 FROM businesses recipient_mb
        WHERE recipient_mb.context_key = ${ref} AND recipient_mb.access_mode = 'membership')`;
    const inactiveBusiness = `EXISTS (SELECT 1 FROM businesses recipient_ib
        JOIN organizations recipient_io ON recipient_io.id = recipient_ib.organization_id
        WHERE recipient_ib.context_key = ${ref} AND (recipient_ib.status <> 'active' OR recipient_io.status <> 'active'))`;
    const source = `FROM business_memberships recipient_bm
        JOIN businesses recipient_b ON recipient_b.id = recipient_bm.business_id
          AND recipient_b.organization_id = recipient_bm.organization_id
          AND recipient_b.context_key = ${ref} AND recipient_b.status = 'active' AND recipient_b.access_mode = 'membership'
        JOIN organizations recipient_o ON recipient_o.id = recipient_b.organization_id AND recipient_o.status = 'active'
        JOIN organization_memberships recipient_om ON recipient_om.organization_id = recipient_o.id
          AND recipient_om.user_id = recipient_bm.user_id AND recipient_om.is_active IS TRUE
        WHERE recipient_bm.user_id = ${alias}.id AND recipient_bm.is_active IS TRUE
          AND (recipient_bm.role <> 'creator' OR ${alias}.role = 'creator')`;
    const legacyMember = `(${alias}.business_contexts @> ARRAY[${ref}]::text[]
        OR (COALESCE(cardinality(${alias}.business_contexts), 0) = 0
            AND (${ref} = '${DEFAULT_BUSINESS_CONTEXT}' OR ${alias}.role IN (${recipientSwitchRolesSql()}))))`;
    return {
        condition: `AND (CASE WHEN ${membershipBusiness} THEN EXISTS (SELECT 1 ${source})
            ELSE (NOT ${inactiveBusiness} AND ${legacyMember}) END)`,
        roleSql: `(CASE WHEN ${membershipBusiness} THEN (SELECT recipient_bm.role ${source} LIMIT 1) ELSE ${alias}.role END)`,
        extraRolesSql: `(CASE WHEN ${membershipBusiness} THEN (SELECT recipient_bm.extra_roles ${source} LIMIT 1) ELSE ${alias}.extra_roles END)`,
        businessContextRef: ref
    };
}

module.exports = { businessRecipientSql, businessUserAccessSql };
