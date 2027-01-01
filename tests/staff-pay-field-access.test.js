'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripStaffPayFields, shapeStaffPayFields, installStaffPayFieldAccess } = require('../services/staffPayFieldAccess');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const mark = () => ({ success: true, data: { staff_id: 7, clock_in: new Date('2026-01-02T08:00:00Z'), late_minutes: 5,
    compensationAllocations: [{ rate: 321 }], compensation_allocations: [{ rate: 321 }],
    compensation_snapshot: { conditions: { rate: 321 } }, compensationManualReview: false,
    allocation_issues: [{ code: 'GAP' }], segments: [{ additionalRoles: [{ professionKey: 'host', payMultiplier: 0.5 }] }] } });

test('a mark keeps its facts and loses every pay field', () => {
    const source = mark();
    const shaped = stripStaffPayFields(source);
    assert.doesNotMatch(JSON.stringify(shaped), /321|compensationAllocations|compensation_allocations|snapshot/);
    assert.equal(shaped.data.late_minutes, 5);
    assert.equal(shaped.data.clock_in, source.data.clock_in);
    assert.deepEqual(shaped.data.allocation_issues, [{ code: 'GAP' }]);
    // The planner saves this share back with the shift; without it a save would change the plan.
    assert.equal(shaped.data.segments[0].additionalRoles[0].payMultiplier, 0.5);
    assert.deepEqual(source, mark(), 'the record used for calculation is not changed');
});

test('the answer depends on the payroll right, not on the role name', () => {
    const seen = user => {
        let sent;
        const res = { json: value => { sent = value; } };
        installStaffPayFieldAccess({ user }, res, () => {});
        res.json(mark());
        return /321/.test(JSON.stringify(sent));
    };
    assert.equal(seen({ role: 'admin' }), false);
    assert.equal(seen({ role: 'hr' }), true);
    assert.equal(seen({ role: 'hr', action_denylist: ['hr.payroll.view'] }), false);
    assert.equal(seen(undefined), false);
    assert.doesNotMatch(JSON.stringify(shapeStaffPayFields(mark(), { role: 'security' })), /321/);
});

test('staff and HR routers share this one list', () => {
    assert.match(read('routes/staff.js'), /router\.use\(require\('\.\.\/services\/staffPayFieldAccess'\)\.installStaffPayFieldAccess\)/);
    assert.match(read('routes/hr.js'), /require\('\.\.\/services\/staffPayFieldAccess'\)/);
    assert.doesNotMatch(read('routes/staff.js') + read('routes/hr.js'), /redactAttendanceCompensation|HR_PAYROLL_RESPONSE_FIELDS/);
});

test('saving hours without the payroll right leaves the rate unchanged', () => {
    const page = read('js/hr-page.js');
    assert.match(page, /const rateEditable = canViewPayrollWorkspace\(\) &&/);
    assert.match(page, /draft\.rateMode === 'unchanged' \? \{\} : \{ rateUnit/);
});
