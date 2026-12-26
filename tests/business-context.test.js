const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BUSINESS_CONTEXT_SWITCH_ROLES,
  BUSINESS_SCOPE_ALL,
  BUSINESS_SCOPE_MULTI,
  BUSINESS_SCOPE_SINGLE,
  businessContextCatalog,
  businessContextFromRequest,
  businessContextHasModule,
  businessScopeContextsFromRequest,
  businessScopeModeFromRequest,
  canAccessBusinessContext,
  isBusinessScopeReadOnly,
  normalizeBusinessContext,
  normalizeBusinessContextList,
  pushBusinessScopeCondition,
  resolveBusinessContextPolicy,
  resolveBusinessScope
} = require('../services/businessContext');
const { businessScopeWriteGuard } = require('../middleware/businessScopeGuard');

function runBusinessScopeWriteGuard(req) {
  return new Promise(resolve => {
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        resolve({ next: false, statusCode: this.statusCode, body });
      }
    };
    businessScopeWriteGuard(req, res, () => resolve({ next: true, statusCode: res.statusCode, body: res.body }));
  });
}

test('business context normalizes legacy product aliases to the canonical CRM context', () => {
  assert.equal(normalizeBusinessContext('park_zakrevsky'), 'event_genix');
  assert.equal(normalizeBusinessContext('dar'), 'dar');
  assert.equal(normalizeBusinessContext('maysternya_doli'), 'maysternya_doli');
  assert.equal(normalizeBusinessContext('crm_sales'), 'crm');
  assert.equal(normalizeBusinessContext('unknown'), 'unknown');
});

test('business context can be read from query, body, or header input', () => {
  assert.equal(businessContextFromRequest({ query: { businessContext: 'maysternya_doli' } }), 'maysternya_doli');
  assert.equal(businessContextFromRequest({ body: { business_context: 'park_zakrevsky' } }), 'event_genix');
  assert.equal(businessContextFromRequest({ headers: { 'x-business-context': 'dar' } }), 'dar');
});

test('business scope request contract supports single, multi, and all-business modes', () => {
  assert.equal(businessScopeModeFromRequest({ query: { businessContext: 'maysternya_doli' } }), BUSINESS_SCOPE_SINGLE);
  assert.equal(businessScopeModeFromRequest({ query: { businessScope: 'all' } }), BUSINESS_SCOPE_ALL);
  assert.equal(businessScopeModeFromRequest({ headers: { 'x-business-scope': 'multi' } }), BUSINESS_SCOPE_MULTI);
  assert.deepEqual(
    businessScopeContextsFromRequest({ headers: { 'x-business-contexts': 'park,maysternya_doli,crm' } }),
    ['event_genix', 'maysternya_doli', 'crm']
  );
});

test('business switch policy lets creator grants and director switch contexts while lower roles stay on Park', () => {
  assert.ok(BUSINESS_CONTEXT_SWITCH_ROLES.includes('creator'));
  assert.ok(BUSINESS_CONTEXT_SWITCH_ROLES.includes('director'));

  const creatorPolicy = resolveBusinessContextPolicy({ role: 'creator' });
  assert.equal(creatorPolicy.canSwitch, true);
  assert.deepEqual(creatorPolicy.allowed.sort(), ['crm', 'dar', 'event_genix', 'maysternya_doli'].sort());
  assert.equal(canAccessBusinessContext({ role: 'creator' }, 'maysternya_doli'), true);

  const directorPolicy = resolveBusinessContextPolicy({ role: 'director', business_contexts: ['event_genix', 'dar'] });
  assert.equal(directorPolicy.canSwitch, true);
  assert.deepEqual(directorPolicy.allowed, ['event_genix', 'dar']);
  assert.equal(canAccessBusinessContext({ role: 'director', business_contexts: ['event_genix', 'dar'] }, 'dar'), true);

  const extraCreator = {
    role: 'manager',
    extra_roles: ['creator'],
    business_contexts: ['event_genix', 'maysternya_doli'],
    default_business_context: 'maysternya_doli'
  };
  const extraCreatorPolicy = resolveBusinessContextPolicy(extraCreator);
  assert.equal(extraCreatorPolicy.canSwitch, true);
  assert.deepEqual(extraCreatorPolicy.allowed, ['event_genix', 'maysternya_doli']);
  assert.equal(extraCreatorPolicy.defaultContext, 'maysternya_doli');
  assert.equal(canAccessBusinessContext(extraCreator, 'maysternya_doli'), true);
});

test('account business_contexts decide compatibility switching for every role (AC-30)', () => {
  const creatorPolicy = resolveBusinessContextPolicy({ role: 'creator', business_contexts: ['event_genix', 'dar'] });
  assert.equal(creatorPolicy.canSwitch, true);
  assert.deepEqual(creatorPolicy.allowed, ['event_genix', 'dar']);
  assert.equal(canAccessBusinessContext({ role: 'creator', business_contexts: ['event_genix', 'dar'] }, 'dar'), true);
  assert.equal(canAccessBusinessContext({ role: 'creator', business_contexts: ['event_genix', 'dar'] }, 'crm'), false);

  const directorPolicy = resolveBusinessContextPolicy({ role: 'director', business_contexts: ['event_genix', 'crm'] });
  assert.equal(directorPolicy.canSwitch, true);
  assert.deepEqual(directorPolicy.allowed, ['event_genix', 'crm']);
  assert.equal(canAccessBusinessContext({ role: 'director', business_contexts: ['event_genix', 'crm'] }, 'crm'), true);

  const policy = resolveBusinessContextPolicy({ role: 'manager', business_contexts: ['event_genix', 'dar'] });
  assert.equal(policy.canSwitch, true);
  assert.deepEqual(policy.allowed, ['event_genix', 'dar']);
  assert.equal(canAccessBusinessContext({ role: 'manager', business_contexts: ['event_genix', 'dar'] }, 'dar'), true);
  assert.equal(canAccessBusinessContext({ role: 'manager', business_contexts: ['event_genix', 'dar'] }, 'crm'), false);
  assert.equal(canAccessBusinessContext({ role: 'manager', business_contexts: ['event_genix', 'dar'] }, 'event_genix'), true);

  // Without an assignment lower roles stay on Park; creator/director see all.
  const unassigned = resolveBusinessContextPolicy({ role: 'manager', business_contexts: [] });
  assert.equal(unassigned.canSwitch, false);
  assert.deepEqual(unassigned.allowed, ['event_genix']);
  const single = resolveBusinessContextPolicy({ role: 'manager', business_contexts: ['dar'] });
  assert.equal(single.canSwitch, false);
  assert.deepEqual(single.allowed, ['dar']);
  assert.equal(single.forced, 'dar');
});

test('default_business_context is honored for every role with that business assigned', () => {
  const user = {
    role: 'creator',
    business_contexts: ['event_genix', 'maysternya_doli'],
    default_business_context: 'maysternya_doli'
  };
  const policy = resolveBusinessContextPolicy(user);
  assert.equal(policy.canSwitch, true);
  assert.deepEqual(policy.allowed, ['event_genix', 'maysternya_doli']);
  assert.equal(policy.defaultContext, 'maysternya_doli');
  assert.equal(canAccessBusinessContext(user, 'event_genix'), true);
  assert.equal(canAccessBusinessContext(user, 'maysternya_doli'), true);

  const director = { ...user, role: 'director' };
  const directorPolicy = resolveBusinessContextPolicy(director);
  assert.equal(directorPolicy.canSwitch, true);
  assert.deepEqual(directorPolicy.allowed, ['event_genix', 'maysternya_doli']);
  assert.equal(directorPolicy.defaultContext, 'maysternya_doli');
  assert.equal(canAccessBusinessContext(director, 'maysternya_doli'), true);

  const manager = { ...user, role: 'manager' };
  const managerPolicy = resolveBusinessContextPolicy(manager);
  assert.equal(managerPolicy.canSwitch, true);
  assert.deepEqual(managerPolicy.allowed, ['event_genix', 'maysternya_doli']);
  assert.equal(managerPolicy.defaultContext, 'maysternya_doli');
  assert.equal(canAccessBusinessContext(manager, 'maysternya_doli'), true);
});

test('all-business and multi-business scopes are read-only and sanitize to allowed contexts', () => {
  const user = {
    role: 'creator',
    business_contexts: ['event_genix', 'maysternya_doli', 'crm'],
    default_business_context: 'maysternya_doli'
  };

  const allScope = resolveBusinessScope({
    user,
    query: { businessScope: 'all' },
    headers: {}
  });
  assert.equal(allScope.mode, BUSINESS_SCOPE_ALL);
  assert.equal(allScope.activeContext, 'maysternya_doli');
  assert.deepEqual(allScope.selectedContexts, ['event_genix', 'maysternya_doli', 'crm']);
  assert.equal(isBusinessScopeReadOnly(allScope), true);
  assert.equal(allScope.canWrite, false);

  const multiScope = resolveBusinessScope({
    user,
    query: { businessScope: 'multi', businessContexts: 'crm,dar,event_genix' },
    headers: {}
  });
  assert.equal(multiScope.mode, BUSINESS_SCOPE_MULTI);
  assert.deepEqual(multiScope.selectedContexts, ['crm', 'event_genix']);
  assert.equal(multiScope.invalid, false);

  const params = [];
  const condition = pushBusinessScopeCondition(params, multiScope, 'l');
  assert.equal(condition, "COALESCE(l.business_context, 'event_genix') = ANY($1::text[])");
  assert.deepEqual(params, [['crm', 'event_genix']]);
});

test('global write guard blocks aggregate business scope mutations before routes run', async () => {
  const user = {
    role: 'creator',
    business_contexts: ['event_genix', 'maysternya_doli']
  };
  const allResult = await runBusinessScopeWriteGuard({
    method: 'POST',
    path: '/tasks',
    user,
    headers: { 'x-business-scope': BUSINESS_SCOPE_ALL },
    query: {},
    body: {}
  });

  assert.equal(allResult.next, false);
  assert.equal(allResult.statusCode, 403);
  assert.equal(allResult.body.code, 'business_scope_read_only');

  const completionRead = await runBusinessScopeWriteGuard({
    method: 'POST',
    path: '/tasks/control-completions/read',
    user,
    headers: { 'x-business-scope': BUSINESS_SCOPE_ALL },
    query: {},
    body: { all: true }
  });
  assert.equal(completionRead.next, true);

  const reminderHide = await runBusinessScopeWriteGuard({
    method: 'POST',
    path: '/tasks/hr-reminders/hide',
    user,
    headers: { 'x-business-scope': BUSINESS_SCOPE_ALL },
    query: {},
    body: {}
  });
  assert.equal(reminderHide.next, true);

  const multiResult = await runBusinessScopeWriteGuard({
    method: 'PATCH',
    path: '/leads/42',
    user,
    headers: {
      'x-business-scope': BUSINESS_SCOPE_MULTI,
      'x-business-contexts': 'event_genix,maysternya_doli'
    },
    query: {},
    body: {}
  });

  assert.equal(multiResult.next, false);
  assert.equal(multiResult.body.code, 'business_scope_read_only');
});

test('global write guard allows single-business writes and scope switch audit logs', async () => {
  const user = {
    role: 'manager',
    business_contexts: ['event_genix', 'maysternya_doli']
  };

  const singleResult = await runBusinessScopeWriteGuard({
    method: 'POST',
    path: '/tasks',
    user,
    headers: { 'x-business-scope': BUSINESS_SCOPE_SINGLE, 'x-business-context': 'event_genix' },
    query: {},
    body: {}
  });
  assert.equal(singleResult.next, true);

  const auditResult = await runBusinessScopeWriteGuard({
    method: 'POST',
    path: '/api/auth/log-action',
    user,
    headers: { 'x-business-scope': BUSINESS_SCOPE_ALL },
    query: {},
    body: {}
  });
  assert.equal(auditResult.next, true);

  const mountedAuditResult = await runBusinessScopeWriteGuard({
    method: 'POST',
    path: '/auth/log-action',
    user,
    headers: { 'x-business-scope': BUSINESS_SCOPE_ALL },
    query: {},
    body: {}
  });
  assert.equal(mountedAuditResult.next, true);
});

test('business scope refuses disallowed aggregate or explicit tenant requests', () => {
  const lockedUser = { role: 'manager' };
  const allScope = resolveBusinessScope({
    user: lockedUser,
    query: { businessScope: 'all' },
    headers: {}
  });
  assert.equal(allScope.invalid, true);
  assert.equal(allScope.reason, 'all_business_scope_unavailable');

  const disallowed = resolveBusinessScope({
    user: lockedUser,
    query: { businessContext: 'maysternya_doli' },
    headers: {}
  });
  assert.equal(disallowed.invalid, true);
  assert.equal(disallowed.reason, 'business_context_unavailable');
});

test('locked roles ignore explicit or allowlisted business context and stay on Park', () => {
  const forced = resolveBusinessContextPolicy({ role: 'manager', forcedBusinessContext: 'maysternya_doli' });
  assert.equal(forced.canSwitch, false);
  assert.equal(forced.defaultContext, 'event_genix');
  assert.deepEqual(forced.allowed, ['event_genix']);
  assert.equal(canAccessBusinessContext({ role: 'manager', forcedBusinessContext: 'maysternya_doli' }, 'maysternya_doli'), false);
  assert.equal(canAccessBusinessContext({ role: 'manager', forcedBusinessContext: 'maysternya_doli' }, 'event_genix'), true);

  const allowlisted = resolveBusinessContextPolicy({ role: 'manager', pageAllowlist: ['/maysternya-doli'] });
  assert.equal(allowlisted.defaultContext, 'event_genix');
  assert.deepEqual(allowlisted.allowed, ['event_genix']);
});

test('ordinary locked roles stay in the default business context', () => {
  const policy = resolveBusinessContextPolicy({ role: 'manager' });
  assert.equal(policy.canSwitch, false);
  assert.equal(policy.defaultContext, 'event_genix');
  assert.deepEqual(policy.allowed, ['event_genix']);
  assert.equal(canAccessBusinessContext({ role: 'manager' }, 'maysternya_doli'), false);
});

test('business catalog exposes all four operator contexts and module boundaries', () => {
  const catalog = businessContextCatalog();
  assert.deepEqual(catalog.map(item => item.key).sort(), ['crm', 'dar', 'event_genix', 'maysternya_doli'].sort());
  assert.equal(catalog.find(item => item.key === 'crm').modules.includes('leads'), true);
  assert.equal(catalog.find(item => item.key === 'crm').modules.includes('warehouse'), false);
  assert.equal(catalog.find(item => item.key === 'dar').modules.includes('timeline'), true);
  assert.equal(catalog.find(item => item.key === 'event_genix').modules.includes('graduation'), true);
  assert.equal(catalog.find(item => item.key === 'dar').modules.includes('graduation'), false);
  assert.equal(businessContextHasModule('event_genix', 'graduation'), true);
  assert.equal(businessContextHasModule('dar', 'graduation'), false);
  assert.equal(catalog.find(item => item.key === 'maysternya_doli').modules.includes('omni'), true);
  assert.deepEqual(normalizeBusinessContextList(['park', 'dar', 'дар', 'crm']), ['event_genix', 'dar', 'crm']);
});

test('statistics-friendly business filters preserve parameter binding and multi-scope rules', () => {
  for (const scope of ['event_genix', 'dar', { mode: BUSINESS_SCOPE_MULTI, selectedContexts: ['event_genix', 'dar'] }]) {
    const before = ['query'];
    const after = [...before];
    const original = pushBusinessScopeCondition(before, scope, 'b');
    const sql = pushBusinessScopeCondition(after, scope, 'b', { exposeColumn: true });
    assert.deepEqual(after, before);
    if (typeof scope === 'string') {
      assert.equal(sql, "(b.business_context = $2 OR (b.business_context IS NULL AND $2 = 'event_genix'))");
      assert.equal(original, "COALESCE(b.business_context, 'event_genix') = $2");
    } else {
      assert.equal(sql, original);
    }
  }
});
