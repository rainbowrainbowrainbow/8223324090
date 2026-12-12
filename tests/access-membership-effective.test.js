'use strict';

// Access audit 2026-12-11, stream S7: AC-28 (server effective access) and
// AC-30 (compatibility switching, private timeline, business-aware recipients).

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { buildMembershipAccess } = require('../services/businessMembership');
const { buildEffectiveAccess, computeEffectiveBusinessAccess, EFFECTIVE_ACCESS_REASON_LABELS } = require('../services/effectiveAccess');
const { resolveBusinessContextPolicy, canAccessBusinessContext } = require('../services/businessContext');
const { businessRecipientSql } = require('../services/businessUserAccess');
const { canAccessTimelineContext, canUseTimelineAction, canViewTimelinePage } = require('../services/timelineContext');
const { resolveCapability } = require('../services/accountAccessPolicy');

const UKRAINIAN = /[А-Яа-яІіЇїЄєҐґ]/;

function account(overrides = {}) {
    return {
        id: 5, username: 'fixture', role: 'director', extra_roles: [], page_allowlist: [], page_denylist: [],
        action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'], default_business_context: 'event_genix',
        is_active: true, ...overrides
    };
}

function membershipRow(overrides = {}) {
    return {
        organization_id: 1, organization_slug: 'fixture', organization_name: 'Fixture', organization_role: 'member',
        business_id: 1, context_key: 'event_genix', business_label: 'Park', access_mode: 'membership', role: 'animator',
        extra_roles: [], page_allowlist: [], page_denylist: [], action_allowlist: [], action_denylist: [],
        is_default: true, business_status: 'active', organization_status: 'active', ...overrides
    };
}

test('AC-28: in a membership business the membership replaces the account and the result says so', () => {
    const user = account();
    const rows = [membershipRow({ action_denylist: ['create_booking'] })];
    const result = buildEffectiveAccess(user, buildMembershipAccess(user, rows, 'event_genix', rows), 'event_genix');
    assert.equal(result.accessMode, 'membership');
    assert.equal(result.membershipOverridesAccount, true);
    assert.equal(result.status.state, 'ready');
    assert.equal(result.account.role, 'director');
    assert.equal(result.membership.role, 'animator');
    assert.equal(result.effective.role, 'animator');
    const decision = result.decisions['action:create_booking'];
    assert.equal(decision.allowed, false);
    assert.equal(decision.reason, 'listed_in_explicit_deny');
    assert.equal(decision.origin, 'business_membership');
    assert.match(decision.reasonLabel, UKRAINIAN);
    assert.equal(result.accountOnly.actions.create_booking, true, 'the account level alone would allow it');
    assert.ok(result.differsFromAccount.includes('action:create_booking'));
});

test('AC-28: a compatibility business uses the account; no active membership denies everything with a reason', () => {
    const user = account({ action_allowlist: ['view_revenue'] });
    const compat = buildEffectiveAccess(user, { configured: false, membershipEnabled: false, memberships: [] }, 'event_genix');
    assert.equal(compat.accessMode, 'compatibility');
    assert.equal(compat.membershipOverridesAccount, false);
    assert.deepEqual(compat.differsFromAccount, []);
    assert.equal(compat.decisions['action:create_booking'].origin, 'account');

    const registry = [membershipRow()];
    const revoked = buildEffectiveAccess(user, buildMembershipAccess(user, [], 'event_genix', registry), 'event_genix');
    assert.equal(revoked.membershipOverridesAccount, true);
    assert.equal(revoked.status.state, 'unavailable');
    assert.equal(revoked.status.reason, 'business_context_unavailable');
    assert.match(revoked.status.label, UKRAINIAN);
    assert.equal(Object.values(revoked.actions).some(Boolean), false);
    assert.equal(Object.values(revoked.pages).some(Boolean), false);
});

test('AC-28: an inactive account has no effective access and every reason has a Ukrainian label', () => {
    const result = buildEffectiveAccess(account({ is_active: false }), { configured: false, membershipEnabled: false, memberships: [] }, 'event_genix');
    assert.equal(result.status.reason, 'account_inactive');
    assert.equal(Object.values(result.actions).some(Boolean), false);
    for (const label of Object.values(EFFECTIVE_ACCESS_REASON_LABELS)) assert.match(label, UKRAINIAN);
});

test('AC-28: computeEffectiveBusinessAccess loads the account and membership through the request pipeline', async () => {
    const queries = [];
    const db = { async query(sql, params) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        queries.push(text);
        if (text.startsWith('SELECT id, username, name, role, extra_roles')) return { rows: Number(params[0]) === 5 ? [account()] : [] };
        if (text.includes('FROM organization_memberships om')) return { rows: [membershipRow({ context_key: 'dar', business_id: 2, role: 'reception' })] };
        if (text.includes('FROM businesses b JOIN organizations o')) return { rows: [membershipRow({ context_key: 'dar', business_id: 2 })] };
        throw new Error('Unexpected query: ' + text);
    } };
    const result = await computeEffectiveBusinessAccess(db, 5, 'dar');
    assert.equal(result.businessContext, 'dar');
    assert.equal(result.effective.role, 'reception');
    await assert.rejects(computeEffectiveBusinessAccess(db, 99, 'dar'), { status: 404, code: 'business_member_not_found' });
});

test('AC-30: compatibility switching honors users.business_contexts for every role', () => {
    const manager = account({ role: 'manager', business_contexts: ['event_genix', 'dar'] });
    const policy = resolveBusinessContextPolicy(manager);
    assert.equal(policy.canSwitch, true);
    assert.deepEqual(policy.allowed, ['event_genix', 'dar']);
    assert.equal(canAccessBusinessContext(manager, 'dar'), true);
    assert.equal(canAccessBusinessContext(manager, 'crm'), false);

    const darOnly = account({ role: 'manager', business_contexts: ['dar'], default_business_context: 'dar' });
    assert.deepEqual(resolveBusinessContextPolicy(darOnly).allowed, ['dar']);
    assert.equal(canAccessBusinessContext(darOnly, 'event_genix'), false);

    const unassigned = account({ role: 'manager', business_contexts: [] });
    assert.deepEqual(resolveBusinessContextPolicy(unassigned).allowed, ['event_genix']);
    const director = account({ role: 'director', business_contexts: [] });
    assert.equal(resolveBusinessContextPolicy(director).allowed.length > 1, true);
});

test('AC-30: the Maysternya timeline follows its page capability in both modes', () => {
    const page = '/maysternya-doli';
    const compatUser = role => account({ role, business_contexts: ['event_genix', 'maysternya_doli'] });
    for (const role of ['creator', 'director', 'manager', 'admin', 'animator', 'accountant']) {
        const user = compatUser(role);
        const expected = resolveCapability({ ...user, activeBusinessContext: 'maysternya_doli' }, page, { type: 'page' }).allowed;
        assert.equal(canAccessTimelineContext(user, 'maysternya_doli'), expected, role);
        assert.equal(canViewTimelinePage(user, 'maysternya_doli'), expected, role);
        assert.equal(canUseTimelineAction(user, 'maysternya_doli', 'create'),
            expected && resolveCapability(user, 'create_booking', { type: 'action' }).allowed, role);
    }
    const denied = compatUser('director');
    denied.page_denylist = [page];
    assert.equal(canAccessTimelineContext(denied, 'maysternya_doli'), false, 'an explicit page deny closes the timeline');

    const user = account({ role: 'director', business_contexts: [] });
    const rows = [membershipRow({ context_key: 'maysternya_doli', business_id: 3, role: 'manager', business_modules: ['timeline'] })];
    const access = buildMembershipAccess(user, rows, 'maysternya_doli', rows);
    const { applyMembershipAccess } = require('../services/businessMembership');
    const member = applyMembershipAccess(user, access);
    assert.equal(canAccessTimelineContext(member, 'maysternya_doli'), true);
    assert.equal(canUseTimelineAction(member, 'maysternya_doli', 'view'), true);
});

test('AC-30: notification recipients are filtered by the event business and use the role there', () => {
    const params = ['existing'];
    const sql = businessRecipientSql('md', params, 'u');
    assert.deepEqual(params, ['existing', 'maysternya_doli']);
    assert.match(sql.condition, /recipient_bm\.user_id = u\.id/);
    assert.match(sql.condition, /access_mode = 'membership'/);
    assert.match(sql.condition, /u\.business_contexts @> ARRAY\[\$2\]::text\[\]/);
    assert.match(sql.roleSql, /SELECT recipient_bm\.role/);
    assert.match(sql.roleSql, /ELSE u\.role END/);
    assert.throws(() => businessRecipientSql('event_genix', [], 'u; DROP'), /Invalid user SQL alias/);
    const defaults = [];
    businessRecipientSql(null, defaults);
    assert.deepEqual(defaults, ['event_genix']);
});

test('AC-30: lead, omni, graduation and guardian recipient queries are business-aware', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    for (const file of ['leadNotifier.js', 'omni-hub.js', 'omniLeadAssistant.js', 'graduationOpsAutomation.js', 'guardianDelivery.js', 'guardian.js']) {
        const source = fs.readFileSync(path.join(__dirname, '../services', file), 'utf8');
        assert.match(source, /businessRecipientSql|guardianRecipientQuery/, file);
        assert.doesNotMatch(source, /WHERE role = 'admin' AND is_active = true/, file);
    }
    const { guardianRecipientQuery } = require('../services/guardianDelivery');
    const query = guardianRecipientQuery();
    assert.deepEqual(query.params, ['event_genix']);
    assert.match(query.text, /= 'admin' AND is_active = true/);
});
