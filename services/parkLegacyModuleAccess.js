'use strict';

const { BUSINESS_SCOPE_SINGLE, DEFAULT_BUSINESS_CONTEXT, resolveBusinessScope } = require('./businessContext');
const { resolveCapability } = require('./accountAccessPolicy');
const { userBusinessModuleState } = require('./businessModuleRegistry');

const SURFACE_PAGES = Object.freeze({ certificates: ['/certificates', '/certificates/new', '/certificates/batch', '/certificates/check'], art: ['/art'], chat: ['/chat'],
    contractors_procurement: ['/warehouse'] });

// The authorized recovery keeps these existing namespaces exclusive to Park.
// Fresh server-resolved membership identity remains mandatory; it never enables
// another business or changes the configured module registry or route roles.
function hasCurrentParkMembership(user, context) {
    const access = user?.businessMembershipAccess;
    if (context !== DEFAULT_BUSINESS_CONTEXT || !access || access.invalid || access.membershipEnabled !== true) return false;
    const registry = access.registry?.filter(item => item.businessContext === context) || [];
    const memberships = access.memberships?.filter(item => item.businessContext === context) || [];
    if (registry.length !== 1 || memberships.length !== 1) return false;
    const business = registry[0];
    if (business.active !== true || business.accessMode !== 'membership'
        || !Number.isInteger(business.businessId) || business.businessId <= 0
        || !Number.isInteger(business.organizationId) || business.organizationId <= 0) return false;
    return [memberships[0], user.activeBusinessMembership, access.activeMembership].every(member => member
        && member.businessContext === context && member.accessMode === 'membership'
        && member.businessId === business.businessId && member.organizationId === business.organizationId);
}

function parkLegacySurfaceAvailability(user, context) {
    const member = hasCurrentParkMembership(user, context);
    const surfaces = Object.fromEntries(Object.entries(SURFACE_PAGES).map(([surface, pages]) => {
        const available = member && (surface !== 'chat' || userBusinessModuleState(user, context, 'chat').available)
            && pages.some(page => resolveCapability(user, page, { type: 'page' }).allowed);
        return [surface, { available, code: available ? null : `${surface}_not_migrated` }];
    }));
    // Advertise the already-authorized schedule read lane to navigation only.
    // Do not add staff to SURFACE_PAGES: that would open unrelated legacy APIs.
    const scheduleAvailable = member && resolveCapability(user, '/staff', { type: 'page' }).allowed
        && resolveCapability(user, 'hr.schedule.view').allowed;
    return { ...surfaces, staff: { available: scheduleAvailable,
        code: scheduleAvailable ? null : 'staff_not_migrated', scope: 'schedule' } };
}

function canUseParkLegacySurface(req, surface, scope = resolveBusinessScope(req)) {
    if (!Object.hasOwn(SURFACE_PAGES, surface) || scope.invalid || scope.mode !== BUSINESS_SCOPE_SINGLE
        || !hasCurrentParkMembership(req.user, scope.activeContext)) return false;
    const method = String(req.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return false;
    if (!['GET', 'HEAD'].includes(method) && scope.canWrite === false) return false;
    if (surface === 'chat') return userBusinessModuleState(req.user, scope.activeContext, 'chat').available
        && resolveCapability(req.user, '/chat', { type: 'page' }).allowed;
    const path = String(req.path || '/').toLowerCase().replace(/\/$/, '') || '/';
    const page = surface === 'art' ? '/art'
        : surface === 'contractors_procurement' ? '/warehouse'
        : method === 'POST' && path === '/' ? '/certificates/new'
            : method === 'POST' && path === '/batch' ? '/certificates/batch'
                : (['GET', 'HEAD'].includes(method) && path.startsWith('/code/'))
                    || (method === 'POST' && /^\/\d+\/redeem$/.test(path)) ? '/certificates/check'
                    : '/certificates';
    return resolveCapability(req.user, page, { type: 'page' }).allowed;
}

module.exports = { hasCurrentParkMembership, parkLegacySurfaceAvailability, canUseParkLegacySurface };
