'use strict';

const {
  BUSINESS_SCOPE_SINGLE,
  DEFAULT_BUSINESS_CONTEXT,
  businessScopeModeFromRequest,
  isBusinessScopeReadOnly,
  resolveBusinessScope
} = require('../services/businessContext');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_PATHS = new Set([
  '/api/auth/log-action',
  '/auth/log-action'
]);

function normalizedApiPath(req) {
  const raw = String(req.path || req.url || '/').split('?')[0];
  return raw.startsWith('/') ? raw : `/${raw}`;
}

function businessScopeWriteGuard(req, res, next) {
  const method = String(req.method || 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) return next();
  if (!req.user) return next();
  const path = normalizedApiPath(req);
  if (EXEMPT_PATHS.has(path)) return next();
  // This changes only the authenticated recipient's read state; the route still checks the selected businesses.
  if (method === 'POST' && ['/tasks/control-completions/read', '/api/tasks/control-completions/read',
    '/tasks/hr-reminders/hide', '/api/tasks/hr-reminders/hide'].includes(path)) return next();

  const requestedMode = businessScopeModeFromRequest(req);
  if (requestedMode === BUSINESS_SCOPE_SINGLE) return next();

  const scope = resolveBusinessScope(req);
  if (scope.invalid) {
    return res.status(403).json({
      success: false,
      error: 'Business scope is not available for this user',
      code: scope.reason || 'business_scope_unavailable'
    });
  }
  if (isBusinessScopeReadOnly(scope)) {
    return res.status(403).json({
      success: false,
      error: 'All-business and multi-business scopes are read-only. Select one active business before changing data.',
      code: 'business_scope_read_only'
    });
  }
  return next();
}

// Records of tables without a business column belong to Park, like the event poster
// and like an empty business_context in pushBusinessScopeCondition.
function includesParkRecords(req) {
  const scope = resolveBusinessScope(req);
  return !scope.invalid && scope.selectedContexts.includes(DEFAULT_BUSINESS_CONTEXT);
}

/**
 * Keeps Park-owned records inside Park.
 * `sharedRead`  - the records are common reference data: everyone reads, only Park changes them.
 * `emptyRead`   - `(req) => body` for reads made by common screens; the other business gets
 *                 this empty answer instead of a refusal. `undefined` still refuses.
 */
function requireParkRecords({ sharedRead = false, emptyRead = null } = {}) {
  return (req, res, next) => {
    const reads = ['GET', 'HEAD'].includes(req.method);
    // Common reference data also has pages without sign-in, such as the list of demonstrations.
    if ((reads && sharedRead) || includesParkRecords(req)) return next();
    if (reads && !resolveBusinessScope(req).invalid) {
      const empty = emptyRead?.(req);
      if (empty !== undefined) return res.json(empty);
    }
    return res.status(403).json({
      success: false,
      error: 'Ці дані належать ПАРК. Оберіть ПАРК, щоб працювати з ними.',
      code: 'park_records_only'
    });
  };
}

module.exports = {
  businessScopeWriteGuard,
  includesParkRecords,
  normalizedApiPath,
  requireParkRecords
};
