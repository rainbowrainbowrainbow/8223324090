'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildMembershipAccess, applyMembershipAccess } = require('../services/businessMembership');
const { requireParkHrPayrollAccess, parkHrPayrollCapabilities } = require('../services/parkHrPayrollAccess');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');

const contexts = ['event_genix', 'dar', 'foreign_business'];
const actor = { id: 91, role: 'creator', business_contexts: contexts, default_business_context: 'event_genix' };
const registry = context => ({ business_id: contexts.indexOf(context) + 1,
    organization_id: context === 'foreign_business' ? 2 : 1, context_key: context,
    access_mode: 'membership', business_status: 'active', organization_status: 'active' });
function request(path = '/payroll-profiles', method = 'GET', options = {}) {
    const context = options.context || 'event_genix';
    const memberships = contexts.filter(key => key !== options.revoked).map(key => ({ ...registry(key),
        role: 'creator', organization_role: 'owner', is_default: key === 'event_genix',
        action_denylist: options.deny || [] }));
    const user = applyMembershipAccess(actor, buildMembershipAccess(actor, memberships, context, contexts.map(registry)));
    return { user, method, path, headers: { 'x-business-context': context }, query: {}, body: options.body || {} };
}
async function invoke(req, options = {}) {
    let calls = 0, passed = false, status = 200, body;
    const db = { query: async (sql, values) => {
        calls++;
        assert.match(sql, /business_context IS DISTINCT FROM \$1/); assert.deepEqual(values, ['event_genix']);
        if (options.error) throw Error('private connection details');
        return { rows: [{ ownership_conflict: options.conflict === true }] };
    } };
    const routerId = options.routerId || 'hr';
    const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
    await requireParkHrPayrollAccess(routerId, requireLegacyBusinessSurface(routerId === 'hr' ? 'staff' : 'payroll'), db)(req, res, () => {
        passed = true;
        if (options.response) res.json(options.response);
    });
    return { passed, status, body, calls };
}

test('custom freelance amount requires payroll access and verified Park ownership', async () => {
    const req = options => request('/schedule', 'PUT', { body: { customFreelanceAmount: 1250 }, ...options });
    const options = { routerId: 'staff' };
    assert.equal(parkHrPayrollCapabilities(request('/schedule', 'PUT'), 'staff'), null);
    assert.equal((await invoke(req(), options)).passed, true);
    for (const action of ['hr.payroll.view', 'manage_payroll_rules']) {
        assert.equal((await invoke(req({ deny: [action] }), options)).status, 403);
    }
    assert.equal((await invoke(req(), { ...options, conflict: true })).status, 409);
});

test('fresh Park membership opens only the enumerated conditions, profiles and attendance methods', async () => {
    for (const [method, path, body] of [
        ['GET','/payroll-profiles'], ['GET','/staff/12/payroll-conditions'], ['GET','/salary'],
        ['GET','/today'], ['GET','/professions/workspace/animator'],
        ['POST','/payroll-profiles'], ['POST','/payroll-profiles/4/versions'],
        ['PUT','/staff/12/payroll-day-exception'], ['PUT','/staff/12/payroll-profile-assignments'],
        ['PUT','/staff/12', { profession_rates: [] }], ['POST','/clock-in'], ['PUT','/records/7/correct']
    ]) {
        const result = await invoke(request(path, method, { body }));
        assert.equal(result.passed, true, `${method} ${path}: ${JSON.stringify(result)}`);
        assert.equal(result.calls, 1);
    }
    assert.equal((await invoke(request('/preview'), { routerId: 'payroll' })).passed, true);
});

test('approved compensation mapping opens ten exact operations and retains capability, context and ownership denials', async () => {
    const routes = [['GET', '/payroll-rules/defaults'], ['GET', '/payroll-rules/levels'],
        ['GET', '/staff/12/payroll-rules'], ['GET', '/vacancies/12/payroll-template'],
        ['POST', '/payroll-rules/defaults'], ['POST', '/payroll-rules/levels'],
        ['POST', '/staff/12/payroll-rules/qualification'], ['POST', '/staff/12/payroll-rules/vacancy'],
        ['PUT', '/staff/12/payroll-rules/component-input'], ['PUT', '/vacancies/12/payroll-template']];
    for (const [method, path] of routes) {
        assert.equal((await invoke(request(path, method))).passed, true, path);
        const capabilities = method === 'GET' ? ['hr.payroll.view'] : ['hr.payroll.view', 'hr.payroll.manage', 'manage_payroll_rules'];
        assert.deepEqual(parkHrPayrollCapabilities(request(path, method), 'hr'), capabilities);
        for (const options of [...capabilities.map(action => ({ deny: [action] })), { context: 'dar' },
            { context: 'all' }, { revoked: 'event_genix' }]) {
            const denied = await invoke(request(path, method, options));
            assert.equal(denied.status, 403, `${method} ${path} ${JSON.stringify(options)}`);
            assert.equal(denied.calls, 0);
        }
        assert.equal((await invoke(request(path, method), { conflict: true })).status, 409);
    }
    for (const [method, path] of [['DELETE', '/payroll-rules/levels'], ['PUT', '/payroll-rules/defaults'],
        ['POST', '/staff/0/payroll-rules/qualification'], ['GET', '/staff/12/payroll-rules/history'],
        ['PUT', '/staff/12/payroll-rules/unknown'], ['POST', '/vacancies/12/payroll-template'],
        ['PUT', '/vacancies/0/payroll-template'], ['POST', '/staff/12/payroll-rules/qualification/extra']]) {
        assert.equal(parkHrPayrollCapabilities(request(path, method), 'hr'), null, path);
        assert.equal((await invoke(request(path, method))).status, 403);
    }
});

test('payments, close, settlements, bulk and unrelated HR writes remain denied even for creator', async () => {
    for (const [routerId, method, path, body] of [
        ['payroll','POST','/installments/1/payments/confirm'], ['payroll','POST','/payments/1/reverse'],
        ['payroll','POST','/period/close'], ['payroll','POST','/installments/calculate'],
        ['payroll','GET','/settlement'], ['payroll','GET','/payment-options'],
        ['hr','POST','/salary/commit'], ['hr','POST','/payroll-profiles/bulk/apply'],
        ['hr','PUT','/staff/12',{ hourly_rate: 120, hr_pool_status: 'terminated' }],
        ['hr','PUT','/staff/12',{ name: 'Unrelated edit' }], ['hr','DELETE','/staff/12'],
        ['hr','PATCH','/staff/12/payroll-day-exception'], ['hr','GET','/payroll-profiles/1/versions/unknown']
    ]) {
        const req = request(path, method, { body });
        assert.equal(parkHrPayrollCapabilities(req, routerId), null, path);
        const result = await invoke(req, { routerId });
        assert.equal(result.passed, false, path); assert.equal(result.status, 403, path);
        assert.equal(result.calls, 0, path);
    }
});

test('Park freelance finance uses exact routes, payroll visibility and the operation-specific capability', async () => {
    const routerId = 'payroll';
    for (const [method, path, action] of [
        ['GET', '/freelance/day', 'view_payroll'], ['GET', '/freelance/settlement', 'view_payroll'],
        ['GET', '/freelance/rates', 'manage_payroll_rules'], ['POST', '/freelance/rates', 'manage_payroll_rules'],
        ['POST', '/freelance/terms', 'manage_payroll_rules'], ['POST', '/freelance/attendance', 'manage_payroll_accrual'],
        ['POST', '/freelance/payments', 'confirm_payroll_payment'], ['POST', '/freelance/reversals', 'reverse_payroll_payment']
    ]) {
        assert.equal((await invoke(request(path, method), { routerId })).passed, true, path);
        for (const deny of [[action], ['hr.payroll.view']]) {
            const denied = await invoke(request(path, method, { deny }), { routerId });
            assert.equal(denied.status, 403, `${path} with ${deny} denied`);
            assert.equal(denied.calls, 0);
        }
    }
    for (const [method, path] of [['POST', '/freelance/day'], ['GET', '/freelance/payments'],
        ['GET', '/payment-options'], ['POST', '/freelance/payment-options'], ['GET', '/freelance/unknown']]) {
        assert.equal((await invoke(request(path, method), { routerId })).status, 403, path);
    }
});

test('freelance payment options accept either existing payment action', async () => {
    const path = '/freelance/payment-options';
    const routerId = 'payroll';
    for (const action of ['confirm_payroll_payment', 'reverse_payroll_payment']) {
        assert.equal((await invoke(request(path, 'GET', { deny: [action] }), { routerId })).passed, true);
    }
    for (const deny of [['confirm_payroll_payment', 'reverse_payroll_payment'], ['hr.payroll.view']]) {
        const denied = await invoke(request(path, 'GET', { deny }), { routerId });
        assert.equal(denied.status, 403);
        assert.equal(denied.calls, 0);
    }
});

test('Park freelance mutations reject other businesses, aggregate scope and revoked membership', async () => {
    for (const scope of [{ context: 'dar' }, { context: 'all' }, { revoked: 'event_genix' }]) {
        const denied = await invoke(request('/freelance/payments', 'POST', scope), { routerId: 'payroll' });
        assert.equal(denied.status, 403, JSON.stringify(scope));
        assert.equal(denied.calls, 0);
    }
});

test('another business, aggregate, revoked and inconsistent membership cannot use the Park lane', async () => {
    const stale = request(); stale.user.activeBusinessMembership.organizationId = 99;
    for (const req of [request(undefined, undefined, { context: 'dar' }),
        request(undefined, undefined, { context: 'foreign_business' }),
        request(undefined, undefined, { context: 'all' }),
        request(undefined, undefined, { revoked: 'event_genix' }), stale]) {
        const result = await invoke(req);
        assert.equal(result.passed, false); assert.equal(result.status, 403); assert.equal(result.calls, 0);
    }
});

test('existing salary and export denies apply before data queries', async () => {
    for (const [routerId, method, path, deny] of [
        ['hr','GET','/payroll-profiles','hr.payroll.view'],
        ['hr','PUT','/staff/1/payroll-day-exception','hr.payroll.manage'],
        ['hr','PUT','/staff/1/payroll-day-exception','manage_payroll_rules'],
        ['hr','POST','/clock-in','hr.schedule.manage'],
        ['payroll','GET','/export','export_data'], ['payroll','GET','/export','hr.payroll.export'], ['payroll','GET','/preview','view_payroll']
    ]) {
        const result = await invoke(request(path, method, { deny: [deny] }), { routerId });
        assert.equal(result.passed, false, deny); assert.equal(result.status, 403); assert.equal(result.calls, 0);
        assert.doesNotMatch(JSON.stringify(result.body), /hourly_rate|defaultRate|password/);
    }
});

test('foreign or unknown record ownership and unavailable database fail closed without details', async () => {
    assert.equal((await invoke(request(), { conflict: true })).status, 409);
    const failed = await invoke(request(), { error: true });
    assert.equal(failed.status, 503); assert.doesNotMatch(JSON.stringify(failed.body), /private|connection/);
});

test('Today keeps its projection and enables mutations only with the existing schedule capability', async () => {
    const response = { success: true, data: [{ id: 3, hourly_rate: 999, password_hash: 'private' }], summary: {} };
    const editor = await invoke(request('/today'), { response });
    assert.equal(editor.body.todayAccess.readOnly, false);
    assert.doesNotMatch(JSON.stringify(editor.body), /999|private|password_hash/);
    const reader = await invoke(request('/today','GET',{ deny: ['hr.schedule.manage'] }), { response });
    assert.equal(reader.body.todayAccess.readOnly, true);
});

test('cancelling an arrival uses the same writable Park scope as clock-in', async () => {
    const path = '/clock-in/cancel';
    assert.deepEqual(parkHrPayrollCapabilities(request(path, 'POST'), 'hr'), ['hr.schedule.manage']);
    assert.equal((await invoke(request(path, 'POST'))).passed, true);
    for (const options of [{ context: 'dar' }, { context: 'all' }, { deny: ['hr.schedule.manage'] }]) {
        assert.equal((await invoke(request(path, 'POST', options))).status, 403);
    }
    assert.equal((await invoke(request(path, 'POST'), { conflict: true })).status, 409);
});

test('salary preview advertises read-only settlement controls', async () => {
    const result = await invoke(request('/salary'), { response: { success: true,
        payroll_activation: { active: true, readOnly: false, calculateEndpoint: '/write' } } });
    assert.equal(result.body.payroll_activation.readOnly, true);
    assert.equal(result.body.payroll_activation.calculateEndpoint, null);
});

test('actual attendance OCR uses exactly six methods with existing management and membership guards', async () => {
    const id = '11111111-1111-1111-1111-111111111111';
    const routes = [['GET', '/attendance/ocr/status'], ['GET', `/attendance/ocr/previews/${id}`],
        ['POST', '/attendance/ocr/preview'], ['POST', '/attendance/ocr/recover'],
        ['POST', '/attendance/ocr/apply'], ['POST', `/attendance/ocr/previews/${id}/refresh`]];
    for (const [method, path] of routes) {
        assert.deepEqual(parkHrPayrollCapabilities(request(path, method), 'hr'), ['hr.schedule.manage']);
        assert.equal((await invoke(request(path, method))).passed, true);
        for (const options of [{ context: 'dar' }, { context: 'all' }, { revoked: 'event_genix' }, { deny: ['hr.schedule.manage'] }]) {
            const denied = await invoke(request(path, method, options));
            assert.equal(denied.passed, false); assert.equal(denied.status, 403); assert.equal(denied.calls, 0);
        }
        assert.equal((await invoke(request(path, method), { conflict: true })).status, 409);
        assert.equal((await invoke(request(path, method), { error: true })).status, 503);
    }
    for (const [method, path] of [['DELETE', '/attendance/ocr/apply'], ['PUT', '/attendance/ocr/preview'],
        ['GET', '/attendance/ocr/preview'], ['POST', '/attendance/ocr/status'],
        ['POST', '/attendance/ocr/anything'], ['GET', '/attendance/ocr/previews/not-a-uuid'],
        ['POST', `/attendance/ocr/previews/${id}/anything`]]) {
        assert.equal(parkHrPayrollCapabilities(request(path, method), 'hr'), null);
        assert.equal((await invoke(request(path, method))).passed, false);
    }
});
