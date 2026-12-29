'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { calculateFinalInstallment, calculateMonthlyPayroll } = require('../services/payroll');
const { depremiumMessage, notifyDepremium, resolveDeductionSource } = require('../services/depremium');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function monthly(adjustments, hoursWorked = 10) {
    return calculateMonthlyPayroll(
        { id: 1, hourlyRate: 100, rateUnit: 'hour' },
        { schemeType: 'hourly', config: { hourlyRate: 100 } },
        { hoursWorked },
        adjustments,
        []
    );
}

const deductionLines = payroll => payroll.lines
    .filter(line => line.group === 'deduction')
    .map(line => [line.label, Math.abs(line.amount)]);

function loadClient(overrides = {}) {
    const context = vm.createContext({
        window: {}, console, URL, Intl, Date,
        escapeHtml: value => String(value ?? ''),
        hrFetch: async () => ({ success: true, data: [] }),
        formModal: async () => null,
        showNotification() {},
        loadSalary() {},
        hrCanUsePayrollAction: () => true,
        document: { getElementById: () => null },
        ...overrides
    });
    vm.runInContext(read('js/hr-depremium.js'), context);
    return context.window.HrDepremium;
}

const FIXED = { id: 1, title: 'Fixed', official_reason: 'Правило', amount: 100, can_be_edited: false };
const FREE = { id: 2, title: 'Free', official_reason: 'Без суми', amount: null, can_be_edited: true };

test('the source is the record choice, then the template, then the setting, then the salary', () => {
    const template = { deduction_source: 'premium' };
    const settings = { defaultSource: 'premium' };
    assert.equal(resolveDeductionSource({ choice: 'salary', template, settings }), 'salary');
    assert.equal(resolveDeductionSource({ template, settings: { defaultSource: 'salary' } }), 'premium');
    assert.equal(resolveDeductionSource({ template: { deduction_source: null }, settings }), 'premium');
    assert.equal(resolveDeductionSource(), 'salary');
});

test('a month without premium-sourced records keeps its lines and totals', () => {
    const payroll = monthly({ bonus: 200, penalty: 50, deduction: 30 });
    assert.deepEqual(deductionLines(payroll), [['HR deduction', 30], ['HR depremium', 50]]);
    assert.equal(payroll.summary.net, 1120);
});

test('a premium-sourced sum is taken from the premium and its shortage from the salary', () => {
    const covered = monthly({ bonus: 200, penalty: 150, premium_penalty: 150 });
    assert.deepEqual(deductionLines(covered), [['Депреміювання з премії', 150]]);
    assert.equal(covered.summary.net, 1050);

    const short = monthly({ kpi_bonus: 100, penalty: 150, premium_penalty: 150 });
    assert.deepEqual(deductionLines(short), [['Депреміювання з премії', 100], ['Депреміювання: залишок із зарплати', 50]]);
    assert.equal(short.summary.net, 950);
});

test('tips never cover a premium-sourced sum', () => {
    const payroll = monthly({ tip: 300, penalty: 80, premium_penalty: 80 });
    assert.deepEqual(deductionLines(payroll), [['Депреміювання: залишок із зарплати', 80]]);
});

test('salary and premium records of one month do not mix', () => {
    const payroll = monthly({ bonus: 100, penalty: 90, premium_penalty: 40, deduction: 20, premium_deduction: 0 });
    assert.deepEqual(deductionLines(payroll), [['HR deduction', 20], ['HR depremium', 50], ['Депреміювання з премії', 40]]);
});

test('the payout never goes below zero', () => {
    const payroll = monthly({ penalty: 500 }, 1);
    assert.equal(payroll.summary.net, -400);
    assert.equal(calculateFinalInstallment({ monthlyPayroll: payroll }).amount, 0);
});

test('messages name the person, the sum, the source and the reason', () => {
    const record = { amount: 100, deduction_source: 'premium', reason: 'Запізнення', repeat_index: 2, void_reason: 'Помилка' };
    const staff = { name: 'Тест' };
    const approved = depremiumMessage('approved', { record, staff });
    assert.match(approved, /Працівник: Тест\nСума: 100 ₴, з премії\nПричина: Запізнення\nЦе 2-й випадок$/);
    assert.match(depremiumMessage('voided', { record, staff }), /Чому: Помилка/);
    assert.match(depremiumMessage('pending', { record: { ...record, deduction_source: null }, staff }), /із зарплати/);
});

test('a failed message is logged and does not break the decision', async () => {
    const warnings = [];
    const db = { query: async sql => ({ rows: /FROM users/.test(sql) ? [{ telegram_chat_id: '1' }] : [{ telegram_id: '2' }] }) };
    await notifyDepremium(db, {
        kind: 'approved', record: { staff_id: 1, amount: 1, reason: 'x' }, staff: { name: 'Тест' },
        settings: { approverUserIds: [], copyUserIds: [1], notifyEmployee: true },
        sendTelegramMessage: async () => { throw new Error('offline'); },
        log: { warn: (...args) => warnings.push(args.join(' ')) }
    });
    assert.ok(warnings.length >= 1);
    assert.match(warnings[0], /offline/);
});

test('the employee gets a message only after it is turned on, and copies go to chosen people only', async () => {
    const run = async (kind, settings) => {
        const sent = [];
        const db = { query: async (sql, params) => ({ rows: /FROM users/.test(sql)
            ? params[0].map(id => ({ telegram_chat_id: `user-${id}` })) : [{ telegram_id: 'employee' }] }) };
        await notifyDepremium(db, { kind, record: { staff_id: 1, amount: 1, reason: 'x' }, staff: { name: 'Тест' }, settings,
            sendTelegramMessage: async chat => { sent.push(chat); }, log: { warn: assert.fail } });
        return sent;
    };
    const off = { approverUserIds: [], copyUserIds: [], notifyEmployee: false };
    for (const kind of ['pending', 'approved', 'rejected', 'voided']) assert.deepEqual(await run(kind, off), [], kind);
    const on = { approverUserIds: [7], copyUserIds: [8], notifyEmployee: true };
    assert.deepEqual(await run('pending', on), ['user-7', 'user-8']);
    assert.deepEqual(await run('approved', on), ['user-8', 'employee']);
    assert.deepEqual(await run('rejected', on), ['user-8']);
    // Every other salary adjustment stays silent, as it was before the sender was connected.
    assert.equal((read('routes/hr.js').match(/sendTelegramMessage/g) || []).length, 2);
});

test('Park membership accounts reach depremium only, other salary adjustments stay closed', () => {
    const { parkHrPayrollCapabilities } = require('../services/parkHrPayrollAccess');
    const caps = (method, url, body) => parkHrPayrollCapabilities({ method, path: url, originalUrl: `/api/hr${url}`, baseUrl: '/api/hr', body }, 'hr');
    assert.deepEqual(caps('GET', '/salary/depremium'), ['hr.payroll.view']);
    assert.deepEqual(caps('POST', '/salary/adjustment', { type: 'penalty' }), ['hr.payroll.view', 'hr.payroll.manage']);
    for (const type of ['bonus', 'kpi_bonus', 'tip', 'deduction', 'zrs', undefined]) {
        assert.equal(caps('POST', '/salary/adjustment', { type }), null, String(type));
    }
    for (const url of ['/salary/adjustment/5/approve', '/salary/adjustment/5/reject', '/salary/depremium/5/void']) {
        assert.ok(caps('PUT', url).includes('payroll.adjustments.approve'), url);
    }
    assert.ok(caps('PUT', '/salary/depremium-settings').includes('manage_payroll_rules'));
    assert.equal(caps('PUT', '/salary/adjustment/5/other'), null);
});

test('only the owner holds the right to choose approvers, and it cannot be delegated', () => {
    const { ACTION_PERMISSION_BY_KEY } = require('../config/permissionRegistry');
    const right = ACTION_PERMISSION_BY_KEY['payroll.depremium.approvers.manage'];
    assert.deepEqual([...right.defaultRoles], ['creator']);
    assert.equal(right.delegable, false);
    // The general settings route must not become a way around it.
    assert.equal(require('../services/booking').validateSettingKey('depremium_settings:event_genix'), false);
});

test('the form refuses incomplete or impossible values', () => {
    const { validateForm } = loadClient();
    const ok = { staffId: '1', templateId: '1', amount: '', violationDate: '2020-01-01' };
    const key = values => validateForm({ ...ok, ...values }, [FIXED, FREE])?.key ?? null;
    assert.equal(key({}), null);
    assert.equal(key({ amount: '100' }), null);
    assert.equal(key({ staffId: '' }), 'staffId');
    assert.equal(key({ templateId: '' }), 'templateId');
    assert.equal(key({ templateId: '2' }), 'amount');
    assert.equal(key({ amount: '99' }), 'amount');
    assert.equal(key({ templateId: '2', amount: '1.5' }), 'amount');
    assert.equal(key({ violationDate: '' }), 'violationDate');
    assert.equal(key({ violationDate: '2999-01-01' }), 'violationDate');
    assert.equal(key({ evidenceUrl: 'javascript:alert(1)' }), 'evidenceUrl');
});

test('the form says where the money will be taken from', () => {
    const { describeChoice } = loadClient();
    const text = (values, settings) => describeChoice(values, [FIXED, FREE], settings);
    assert.match(text({ templateId: '1' }, { defaultSource: 'salary' }), /зніметься із зарплати\./);
    assert.match(text({ templateId: '1' }, { defaultSource: 'premium' }), /решта зніметься із зарплати/);
    assert.match(text({ templateId: '1', source: 'salary' }, { defaultSource: 'premium' }), /^Правило[\s\S]*Сума зніметься із зарплати/);
});

test('a missing server answer is an error, not an empty form', async () => {
    const shown = [];
    const client = loadClient({
        hrFetch: async url => (url === '/depremium-templates' ? undefined : { success: true, data: [] }),
        showNotification: (...args) => shown.push(args),
        formModal: async () => assert.fail('the form must not open')
    });
    assert.equal(await client.open({ staff: [{ id: 1, name: 'Тест' }], staffId: 1, month: '2026-01' }), false);
    assert.equal(shown[0][1], 'error');
});

test('every decision button calls an existing route', () => {
    const routes = read('routes/hr.js');
    const decisions = [...read('js/hr-depremium.js').matchAll(/^\s+(approve|reject|void): \{ path: '([^']+)'/gm)];
    assert.equal(decisions.length, 3);
    for (const [, action, base] of decisions) {
        assert.ok(routes.includes(`router.put('${base}/:id/${action}', requireAction('payroll.adjustments.approve')`), `${base}/:id/${action}`);
    }
});
