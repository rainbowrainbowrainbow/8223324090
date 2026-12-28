'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { calculateEffect, createRecord, decideRecord, loadWorkspace, resolveDeductionSource, saveSettings } = require('../services/depremiumTest');
const { parkHrPayrollCapabilities } = require('../services/parkHrPayrollAccess');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadClient(overrides = {}) {
    const context = vm.createContext({
        window: {}, console, URL, Intl, Date,
        escapeHtml: value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
        hrFetch: async () => ({ success: true, data: {} }),
        formModal: async () => null,
        showNotification() {},
        document: { getElementById: () => null },
        ...overrides
    });
    vm.runInContext(read('js/hr-depremium-test.js'), context);
    return context.window.HrDepremiumTest;
}

const FIXED = { id: 1, title: 'Fixed', official_reason: 'Правило', amount: '100.00', can_be_edited: false };
const FREE = { id: 2, title: 'Free', official_reason: 'Без суми', amount: null, can_be_edited: true };

test('the source is the record choice, then the violation, then the setting, then the salary', () => {
    const settings = { defaultSource: 'premium', templateSources: { 7: 'salary' } };
    assert.equal(resolveDeductionSource({ choice: 'premium', templateId: 7, settings }), 'premium');
    assert.equal(resolveDeductionSource({ templateId: 7, settings }), 'salary');
    assert.equal(resolveDeductionSource({ templateId: 8, settings }), 'premium');
    assert.equal(resolveDeductionSource(), 'salary');
});

test('the premium covers first and only its shortage comes from the salary', () => {
    const effect = values => {
        const { premiumTaken, salaryTaken, testNet } = calculateEffect({ currentNet: 1200, premiumAvailable: 200, ...values });
        return [premiumTaken, salaryTaken, testNet];
    };
    assert.deepEqual(effect({ fromPremium: 150 }), [150, 0, 1050]);
    assert.deepEqual(effect({ fromPremium: 250 }), [200, 50, 950]);
    assert.deepEqual(effect({ fromPremium: 100, premiumAvailable: 0 }), [0, 100, 1100]);
    assert.deepEqual(effect({ fromSalary: 40, fromPremium: 100 }), [100, 40, 1060]);
    assert.deepEqual(effect({ fromSalary: 1500 }), [0, 1500, -300]);
});

test('test mode writes only its own table and settings and cannot send messages', () => {
    const service = read('services/depremiumTest.js');
    const written = [...service.matchAll(/\b(?:INSERT INTO|DELETE FROM|UPDATE(?! SET))\s+([a-z_]+)/g)].map(match => match[1]);
    assert.deepEqual([...new Set(written)].sort(), ['depremium_test_records', 'settings']);
    const modules = [...service.matchAll(/require\('([^']+)'\)/g)].map(match => match[1]);
    assert.deepEqual(modules, ['./hrPayrollPeriod', './payroll', './staffOperationalFilters', './businessContext']);
    for (const file of ['services/payroll.js', 'services/payrollSettlement.js', 'services/profileEmployeeMonths.js', 'routes/payroll.js']) {
        assert.doesNotMatch(read(file), /depremium_test_records/, file);
    }
});

test('another business is refused before the database is asked', async () => {
    const db = { query: async () => assert.fail('no query is expected') };
    const context = { businessContext: 'dar', actor: { id: 1, username: 'x' } };
    for (const run of [
        () => loadWorkspace(db, { ...context, month: '2025-03' }),
        () => createRecord(db, { ...context, input: {} }),
        () => decideRecord(db, { ...context, id: 1, decision: 'approve' }),
        () => saveSettings(db, { ...context, input: { defaultSource: 'salary', repeatWindowDays: 90 } })
    ]) await assert.rejects(run(), { statusCode: 403, code: 'DEPREMIUM_TEST_OTHER_BUSINESS' });
});

test('Park membership opens only the exact test-mode routes and leaves live adjustments closed', () => {
    const rights = (method, route) => parkHrPayrollCapabilities({ method, path: route, body: {} }, 'hr');
    const manage = ['hr.payroll.view', 'hr.payroll.manage'];
    assert.deepEqual(rights('GET', '/salary/depremium-test'), ['hr.payroll.view']);
    assert.deepEqual(rights('POST', '/salary/depremium-test'), manage);
    assert.deepEqual(rights('PUT', '/salary/depremium-test/settings'), [...manage, 'manage_payroll_rules']);
    for (const step of ['approve', 'reject', 'void']) {
        assert.deepEqual(rights('PUT', `/salary/depremium-test/5/${step}`), [...manage, 'payroll.adjustments.approve']);
    }
    for (const [method, route] of [['POST', '/salary/adjustment'], ['PUT', '/salary/adjustment/5/approve'],
        ['PUT', '/salary/depremium-test/5/commit'], ['PUT', '/salary/depremium-test/0/approve'],
        ['DELETE', '/salary/depremium-test'], ['POST', '/salary/commit']]) {
        assert.equal(rights(method, route), null, `${method} ${route}`);
    }
});

test('the form refuses incomplete or impossible values', () => {
    const { validateForm } = loadClient();
    const ok = { staffId: '1', templateId: '1', amount: '', violationDate: '2020-01-01' };
    const key = values => validateForm({ ...ok, ...values }, [FIXED, FREE])?.key ?? null;
    assert.equal(key({}), null);
    assert.equal(key({ amount: '100' }), null);
    assert.equal(key({ staffId: '' }), 'staffId');
    assert.equal(key({ templateId: '' }), 'templateId');
    assert.equal(key({ templateId: 'custom', amount: '5' }), 'reason');
    assert.equal(key({ templateId: '2' }), 'amount');
    assert.equal(key({ amount: '99' }), 'amount');
    assert.equal(key({ templateId: '2', amount: '1.5' }), 'amount');
    assert.equal(key({ violationDate: '' }), 'violationDate');
    assert.equal(key({ violationDate: '2999-01-01' }), 'violationDate');
    assert.equal(key({ evidenceUrl: 'javascript:alert(1)' }), 'evidenceUrl');
});

test('the form says where the sum would be taken from', () => {
    const { describeChoice } = loadClient();
    const text = (values, settings) => describeChoice(values, [FIXED, FREE], { templateSources: {}, ...settings });
    assert.match(text({ templateId: '1' }, { defaultSource: 'salary' }), /^Правило[\s\S]*Рахуємо із зарплати/);
    assert.match(text({ templateId: '1' }, { defaultSource: 'premium' }), /Рахуємо з премії/);
    assert.match(text({ templateId: '1' }, { defaultSource: 'premium', templateSources: { 1: 'salary' } }), /Рахуємо із зарплати/);
    assert.match(text({ templateId: '1', source: 'salary' }, { defaultSource: 'premium' }), /Рахуємо із зарплати/);
});

test('the panel escapes names, marks everything as a test and drops a stale answer', async () => {
    const panel = { innerHTML: '', dataset: {}, querySelector: () => null, querySelectorAll: () => [] };
    const data = {
        month: '2025-03', settings: {}, templates: [], staff: [], access: {},
        records: [{ id: 1, staff_name: '<b>X</b>', amount: 100, deduction_source: 'premium', reason: '<i>', status: 'applied',
            created_by: 'a', rule_note: 'self_approval' }],
        effects: [{ staffName: '<b>X</b>', inPayroll: true, currentNet: 50, testNet: -50, premiumTaken: 0, salaryTaken: 100 }]
    };
    const client = loadClient({ hrFetch: async () => ({ success: true, data }), document: { getElementById: () => panel } });
    await client.load({ month: '2025-03', isCurrent: () => false });
    assert.equal(panel.innerHTML, '');
    await client.load({ month: '2025-03' });
    assert.doesNotMatch(panel.innerHTML, /<b>X|<i>/);
    assert.match(panel.innerHTML, /Зарплата й виплати не зміняться/);
    assert.match(panel.innerHTML, /До виплати було б 0/);
    assert.match(panel.innerHTML, /погодити мала б інша людина/);
    assert.equal(panel.innerHTML.match(/hr-test-badge/g).length, 3);
});
