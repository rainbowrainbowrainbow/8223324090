'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { birthdayInYear, ageOnDate, greetingTiming, validateGreetingTemplate } = require('../services/birthdayDates');
const { birthdayChildrenSql, selectedBirthdayChildren } = require('../services/customerBirthdaySegments');
const read = file => fs.readFileSync(require.resolve('../' + file), 'utf8');
const customerRoute = read('routes/customers.js');
const leads = read('routes/leads.js');

test('EG-L16/17/19 changes to children use Kyiv dates and privacy-safe events', () => {
    const { normalizeLeadChildEdits, childChangeSummary } = require('../services/leadChildEdits');
    const today = '2027-01-01';
    assert.throws(() => normalizeLeadChildEdits([{ birthday: '2027-01-02' }], today), /майбутн/);
    assert.throws(() => normalizeLeadChildEdits([{ birthday: '2026-02-29' }], today));
    const edited = normalizeLeadChildEdits([{ name: 'PRIVATE', birthday: today, age: 13 }], today);
    assert.equal(edited[0].age, 0);
    assert.equal(ageOnDate('2017-03-01', '2026-02-28'), 8);
    assert.equal(ageOnDate('2017-03-01', '2026-03-01'), 9);
    assert.match(childChangeSummary([], edited), /Додано/);
    assert.match(childChangeSummary(edited, []), /Прибрано/);
    assert.match(childChangeSummary(edited, [{name:'B'}]), /Змінено/);
    assert.doesNotMatch(childChangeSummary([], edited), /PRIVATE|2027/);
    assert.equal(childChangeSummary(edited, edited), '');
    assert.ok(leads.includes('normalizeLeadChildEdits'));
});

test('EG-C13/14/15 birthday message reflects the actual calendar date', () => {
    assert.equal(greetingTiming(['2020-01-30'], '2026-01-31'), 'past');
    assert.equal(greetingTiming(['2020-01-31'], '2026-01-31'), 'today');
    assert.equal(greetingTiming(['2020-02-01'], '2026-01-31'), 'future');
    assert.equal(greetingTiming(['2020-01-30', '2021-02-01'], '2026-01-31'), 'mixed');
    assert.equal(greetingTiming(['2020-01-01'], '2026-12-31'), 'future');
    assert.equal(greetingTiming(['2020-12-31'], '2027-01-01'), 'past');
    assert.equal(validateGreetingTemplate('Добрий день! {name} {childName} {childBirthday} {phone}'), '');
    for (const token of ['{childname}', '{name', '{{phone}}', '{x}']) assert.ok(validateGreetingTemplate(token));
    assert.match(customerRoute, /validateGreetingTemplate\(template\)/);
});

test('EG-C37/42 skip future birthdays even when legacy and canonical data coexist', () => {
    const children = [{birthday:'2020-05-01'}, {birthday:'2030-05-01'}];
    assert.deepEqual(selectedBirthdayChildren(children, {months:[5]}, null, '2026-05-01'), children.slice(0, 1));
    assert.match(birthdayChildrenSql(), /cc\.birthday <=/);
    assert.match(birthdayChildrenSql(), /c\.child_birthday <=/);
    assert.match(customerRoute, /birthday_future/);
});

test('EG-C55 age uses the target year and leap-day rule with no delivery', () => {
    assert.equal(ageOnDate('2018-12-24', '2026-12-24'), 8);
    assert.equal(ageOnDate('2018-01-03', '2027-01-03'), 9);
    assert.equal(ageOnDate('2020-02-29', '2027-02-28'), 7);
    assert.equal(ageOnDate('2020-02-29', '2028-02-29'), 8);
    assert.equal(birthdayInYear('2020-02-29', 2027).getUTCDate(), 28);
    assert.match(read('services/scheduler.js'), /ageOnDate\(c\.child_birthday/);
});

test('EG-C31/32/33/36 incompatible and duplicate contacts rejected by API and browser', () => {
    const validate = require('../services/customerChannelValidation');
    const test = (channel, handle) => validate([{channel,handle}], '');
    assert.ok(test('email', '@qa_demo'));
    assert.ok(test('phone', '12ab'));
    assert.ok(test('instagram', 'bad@example.com'));
    assert.equal(test('email','a@example.com'), '');
    assert.ok(validate([{ channel:'phone',handle:'+380501234567' }],'050 123 45 67'));
    assert.ok(validate([{channel:'instagram',handle:'@Qa'},{channel:'instagram',handle:'qa'}], ''));
    assert.equal(validate([{channel:'phone',handle:'0501234567'},{channel:'phone',handle:'0501234568'}], ''), '');
    assert.ok(customerRoute.includes('validateCustomerChannels('));
    const js = read('js/customers-page.js');
    const context = {window:{PhoneNormalize:require('../js/phone-normalize')}};
    for (const name of ['customerPhoneInfo','customerDialHref','customerDialablePhone']) {
        const start = js.indexOf('function ' + name + '(');
        vm.runInNewContext(js.slice(start,js.indexOf('\n}', start)+2), context);
    }
    for (const phone of ['abc12','abc0501234567','123','+380501234567','0501234567']) {
        assert.equal(Boolean(context.customerDialHref(phone)),Boolean(context.customerDialablePhone(phone)));
        assert.equal(Boolean(context.customerDialHref(phone)),Boolean(context.window.PhoneNormalize.normalizePhone(phone).valid));
    }
});
