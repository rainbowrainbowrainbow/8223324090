'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planChildDuplicates, summarizePlan } = require('../services/customerChildDuplicates');
const { CONFIRM, connectionString, parseCommand } = require('../scripts/customer-child-duplicates');

let nextId = 0;
const row = (fields = {}) => ({
    id: String(++nextId), business_context: 'event_genix', customer_id: 1, lead_id: 10, booking_id: null,
    name: 'Fixture Dana', birthday: '2018-01-02', age_snapshot: null, note: null, source_kind: 'lead_celebrant',
    source_payload: {}, sort_order: 0, dietary_tags: [], dietary_note: null, in_education: false, ...fields
});
const plan = (...rows) => planChildDuplicates(rows);
const decided = (...rows) => {
    const result = plan(...rows);
    return { hide: result.certain.map(item => rows.findIndex(r => r.id === item.child.id)),
        keep: result.certain.map(item => rows.findIndex(r => r.id === item.keep.id)),
        doubt: result.doubtful.map(item => item.reason) };
};

test('a plain copy is hidden and the row with data of its own stays', () => {
    for (const own of [
        { dietary_tags: ['nuts'] }, { dietary_tags: ['невідомий тег'] }, { dietary_note: 'fixture' }, { booking_id: 'BK-1' }, { in_education: true },
        { source_kind: 'customer_api' }, { source_kind: 'manual_review' }, { source_kind: 'something_new' },
        { source_payload: { needs_review: true } }, { source_payload: { previous_manual_review: {} } }
    ]) {
        assert.deepEqual(decided(row({ lead_id: 11 }), row(own)), { hide: [0], keep: [1], doubt: [] }, JSON.stringify(own));
        assert.deepEqual(decided(row(own), row(own)), { hide: [], keep: [], doubt: ['several_rows_with_own_data'] }, JSON.stringify(own));
    }
});

test('a name is never guessed: only case, spaces, apostrophes and word order are ignored', () => {
    assert.deepEqual(decided(row({ name: 'Дар’я  Тест-Приклад' }), row({ name: "тест-приклад дар'я" })).hide, [1]);
    for (const other of ['Fixture Danna', 'Fixture D', 'Fixture']) {
        const result = plan(row(), row({ name: other }));
        assert.deepEqual([result.certain.length, result.doubtful.length, result.sameBirthdayOtherNames.length], [0, 0, 1], other);
    }
    for (const name of ['Дитина', 'дитина 1', 'Іменинник', '5', 'Fixture A, Fixture B', null]) {
        assert.equal(plan(row({ name }), row({ name })).certain.length, 0, String(name));
    }
});

test('notes and rows that would come back make a group doubtful', () => {
    assert.deepEqual(decided(row(), row({ note: 'a' })), { hide: [0], keep: [1], doubt: [] }, 'the row with the note stays');
    assert.deepEqual(decided(row({ note: 'a' }), row({ note: 'b' })).doubt, ['different_notes']);
    assert.deepEqual(decided(row({ note: 'a' }), row({ dietary_note: 'b' })).doubt, ['note_only_on_copy']);
    const legacy = { source_kind: 'legacy_customer_child' };
    assert.deepEqual(decided(row(), row(legacy)), { hide: [0], keep: [1], doubt: [] });
    assert.deepEqual(decided(row({ dietary_note: 'a' }), row(legacy)).doubt, ['old_form_would_restore_copy']);
    assert.deepEqual(decided(row({ source_kind: 'customer_api' }), row(legacy)).hide, [1]);
});

test('possible duplicates are only counted, with a reason', () => {
    assert.deepEqual(decided(row(), row({ birthday: null })).doubt, ['same_name_birthday_missing']);
    assert.deepEqual(decided(row(), row({ birthday: '2018-02-01' })).doubt, ['same_name_other_birthday']);
    assert.deepEqual(decided(row(), row({ name: null })).doubt, ['same_birthday_name_missing']);
    assert.deepEqual(decided(row(), row({ name: 'Дитина' })).doubt, ['same_birthday_name_missing']);
    assert.deepEqual(decided(row(), row({ name: 'Fixture Edited', source_kind: 'customer_api', source_payload: {
        previous_source_kind: 'lead_celebrant', previous_source_payload: { source_child: { name: 'Fixture Dana', birthday: '2018-01-02' } }
    } })).doubt, ['renamed_on_card']);
    assert.deepEqual(decided(row(), row({ name: 'Fixture Old', source_payload: { missing_in_source: true, needs_review: true } })).doubt, ['renamed_in_lead']);
    assert.deepEqual(decided(row(), row({ customer_id: 2 })), { hide: [], keep: [], doubt: [] }, 'another family');
    assert.deepEqual(decided(row(), row({ source_payload: { manual_review: { superseded: true } } })), { hide: [], keep: [], doubt: [] });
});

test('the summary has counts only', () => {
    const summary = summarizePlan(plan(row(), row(), row(), row({ customer_id: 2 }), row({ customer_id: 2, birthday: null })));
    assert.deepEqual(summary, { certainRows: 2, certainFamilies: 1, doubtfulCases: 1, doubtfulFamilies: 1,
        doubtfulByReason: { same_name_birthday_missing: 1 }, affectedFamilies: 2, sameBirthdayOtherNamesPairs: 0 });
});

test('writing needs the approved numbers, the exact phrase and its own connection', () => {
    const clean = ['clean', '--business-context', 'event_genix', '--apply', '--max-rows', '3', '--max-families', '2', '--actor', 'qa'];
    assert.equal(parseCommand([...clean, '--confirm', CONFIRM.clean]).maxRows, 3);
    assert.throws(() => parseCommand(clean), /--confirm/);
    assert.throws(() => parseCommand([...clean, '--confirm', CONFIRM.restore]), /--confirm/);
    assert.throws(() => parseCommand(clean.filter(arg => !['--max-rows', '3'].includes(arg))), /--max-rows/);
    assert.throws(() => parseCommand(['report', '--apply']), /never writes/);
    assert.throws(() => parseCommand(['clean']), /business-context/);
    assert.equal(parseCommand(['clean', '--business-context', 'dar']).apply, false);
    const env = { DATABASE_URL: 'postgres://main', CHILD_DUPLICATES_READONLY_DATABASE_URL: 'postgres://read' };
    assert.equal(connectionString(false, env), 'postgres://read');
    assert.throws(() => connectionString(true, env), /CHILD_DUPLICATES_WRITE_DATABASE_URL/);
});
