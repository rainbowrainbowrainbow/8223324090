const {
    DEFAULT_BUSINESS_CONTEXT,
    businessContextCatalog,
    businessContextFromRequest,
    canAccessBusinessContext,
    normalizeKnownBusinessContext,
    normalizeBusinessContext
} = require('./businessContext');
const { resolveCapability } = require('./accountAccessPolicy');
const { userBusinessModuleState } = require('./businessModuleRegistry');

const DEFAULT_TIMELINE_CONTEXT = DEFAULT_BUSINESS_CONTEXT;
const VALID_TIMELINE_CONTEXTS = new Set(
    businessContextCatalog()
        .filter(context => Array.isArray(context.modules) && context.modules.includes('timeline'))
        .map(context => context.key)
);
const MAYSTERNYA_DOLI_PATH = '/maysternya-doli';
// AC-30: a private timeline is governed by its page capability in both
// membership and compatibility mode; its actions by the action capabilities.
const PRIVATE_TIMELINE_PAGES = Object.freeze({ maysternya_doli: MAYSTERNYA_DOLI_PATH });
const PRIVATE_TIMELINE_CONTEXTS = new Set(Object.keys(PRIVATE_TIMELINE_PAGES));
const TIMELINE_ACTION_CAPABILITIES = Object.freeze({
    create: 'create_booking', edit: 'edit_booking', delete: 'delete_booking',
    export: 'export_data', sales: 'view_revenue', settings: 'manage_settings'
});

function isKnownBusinessContextInput(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) return false;
    return Boolean(normalizeKnownBusinessContext(raw) || /^[a-z][a-z0-9_]{2,63}$/.test(raw));
}

function isTimelineContext(value) {
    const raw = String(value || '').trim();
    if (!raw) return false;
    if (!isKnownBusinessContextInput(raw)) return false;
    const known = normalizeKnownBusinessContext(raw);
    return known ? VALID_TIMELINE_CONTEXTS.has(known) : true;
}

function normalizeTimelineContext(value) {
    const raw = String(value || '').trim();
    if (!raw) return DEFAULT_TIMELINE_CONTEXT;
    if (isKnownBusinessContextInput(raw)) return normalizeBusinessContext(raw);
    const error = new Error('Invalid timeline business context');
    error.statusCode = 400;
    throw error;
}

function rawTimelineContextFromRequest(req) {
    return (
        req?.body?.businessContext
        || req?.body?.business_context
        || req?.query?.businessContext
        || req?.query?.business_context
        || req?.headers?.['x-business-context']
    );
}

function timelineContextFromRequest(req) {
    const raw = rawTimelineContextFromRequest(req);
    if (!raw) return businessContextFromRequest(req);
    return isKnownBusinessContextInput(raw)
        ? normalizeBusinessContext(raw)
        : String(raw).trim().toLowerCase();
}

// Resolve the private page for that business. A membership-backed user keeps
// its own active membership context; a compatibility user is evaluated in the
// requested business.
function canUsePrivateTimelinePage(user, context) {
    const page = PRIVATE_TIMELINE_PAGES[context];
    return Boolean(page && resolveCapability({ ...user, activeBusinessContext: context }, page, { type: 'page' }).allowed);
}

function canAccessTimelineContext(user, context) {
    if (!user) return false;
    const normalized = context ? normalizeBusinessContext(context) : DEFAULT_TIMELINE_CONTEXT;
    if (context && !isKnownBusinessContextInput(context)) return false;
    if (!userBusinessModuleState(user, normalized, 'timeline').available) return false;
    if (!canAccessBusinessContext(user, normalized)) return false;
    if (!PRIVATE_TIMELINE_CONTEXTS.has(normalized)) return true;
    return canUsePrivateTimelinePage(user, normalized);
}

function canUseTimelineAction(user, context, action) {
    const normalized = context ? normalizeBusinessContext(context) : DEFAULT_TIMELINE_CONTEXT;
    if (!canAccessTimelineContext(user, normalized)) return false;
    if (action === 'view') return true;
    const capability = TIMELINE_ACTION_CAPABILITIES[action];
    if (PRIVATE_TIMELINE_CONTEXTS.has(normalized)) {
        return Boolean(capability && resolveCapability(user, capability, { type: 'action' }).allowed);
    }
    return !capability || resolveCapability(user, capability, { type: 'action' }).allowed;
}

function requireTimelineContext(req, res, context) {
    if (canAccessTimelineContext(req.user, context)) return true;
    res.status(403).json({ success: false, error: 'Timeline context is not available for this user' });
    return false;
}

function canViewTimelinePage(user, context) {
    const normalized = context ? normalizeBusinessContext(context) : DEFAULT_TIMELINE_CONTEXT;
    if (PRIVATE_TIMELINE_CONTEXTS.has(normalized)) return canAccessTimelineContext(user, normalized);
    return canAccessTimelineContext(user, context) && resolveCapability(user, '/', { type: 'page' }).allowed;
}

function requireTimelineView(req, res, context) {
    if (canViewTimelinePage(req.user, context)) return true;
    res.status(403).json({ success: false, error: 'Timeline is not available for this user' });
    return false;
}

function requireTimelineAction(req, res, context, action) {
    if (canUseTimelineAction(req.user, context, action)) return true;
    res.status(403).json({ success: false, error: 'Timeline action is not available for this user' });
    return false;
}

module.exports = {
    VALID_TIMELINE_CONTEXTS,
    DEFAULT_TIMELINE_CONTEXT,
    MAYSTERNYA_DOLI_PATH,
    isTimelineContext,
    normalizeTimelineContext,
    timelineContextFromRequest,
    canAccessTimelineContext,
    canViewTimelinePage,
    canUseTimelineAction,
    requireTimelineContext,
    requireTimelineView,
    requireTimelineAction
};
