'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { activeProfessionKeys, acknowledgementState, normalizeDraft } = require('../services/jobInstructions');

const draft = (extra = {}) => ({ title: 'Інструкція', importance: 'minor', sections: [{ heading: 'Правила', body: 'Перший рядок\r\n\r\nДругий' }], ...extra });
const version = (number, importance) => ({ id: number, version_number: number, version_label: '', importance });
const signed = (...ids) => new Map(ids.map(id => [String(id), { acknowledgedAt: `day-${id}` }]));

test('draft text keeps line breaks and is refused instead of being cut', () => {
    assert.equal(normalizeDraft(draft()).sections[0].body, 'Перший рядок\n\nДругий');
    const longest = 'я'.repeat(30000);
    assert.equal(normalizeDraft(draft({ sections: [{ heading: 'A', body: longest }] })).sections[0].body, longest);
    for (const [extra, code] of [
        [{ sections: [{ heading: 'A', body: longest + 'я' }] }, 'JOB_INSTRUCTION_TOO_LONG'],
        [{ title: 'т'.repeat(201) }, 'JOB_INSTRUCTION_TOO_LONG'],
        [{ sections: Array(81).fill({ heading: 'A', body: 'B' }) }, 'JOB_INSTRUCTION_TOO_LONG'],
        [{ title: ' ' }, 'JOB_INSTRUCTION_INVALID'],
        [{ sections: [] }, 'JOB_INSTRUCTION_INVALID'],
        [{ sections: [{ heading: 'A', body: '' }] }, 'JOB_INSTRUCTION_INVALID'],
        [{ importance: 'urgent' }, 'JOB_INSTRUCTION_INVALID'],
        [{ changeNote: { text: 'x' } }, 'JOB_INSTRUCTION_INVALID']
    ]) assert.throws(() => normalizeDraft(draft(extra)), { status: 400, code });
});

test('a suspended assignment hides the position even when the card still lists it', () => {
    const staff = { role_type: 'animator', secondary_professions: ['waiter'] };
    assert.deepEqual(activeProfessionKeys(staff, []), ['animator', 'waiter']);
    assert.deepEqual(activeProfessionKeys(staff, [{ key: 'waiter', status: 'suspended' }, { key: 'barista', status: 'active' }]), ['animator', 'barista']);
});

test('only an important version asks for a new signature', () => {
    assert.equal(acknowledgementState([], new Map()).state, 'no_text');
    assert.equal(acknowledgementState([version(1, 'important')], new Map()).state, 'pending');
    assert.equal(acknowledgementState([version(1, 'important'), version(2, 'minor')], signed(1)).state, 'acknowledged');
    const outdated = acknowledgementState([version(1, 'important'), version(3, 'important'), version(2, 'minor')], signed(1, 2));
    assert.equal(outdated.state, 'pending');
    assert.equal(outdated.acknowledgement.versionNumber, 2, 'the old signature is still shown');
    assert.equal(acknowledgementState([version(1, 'important'), version(2, 'minor')], signed(2)).state, 'acknowledged');
});

test('the profile links to the page and the page stays outside the public texts', () => {
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.match(read('js/profile-page.js'), /href="\/job-instructions"/);
    assert.match(read('job-instructions.html'), /js\/job-instructions-page\.js/);
    assert.doesNotMatch(read('db/migrations/506_job_instructions.sql'), /INSERT INTO/i, 'the repository is public: no instruction text is seeded');
});
