'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DEPARTMENT_LABELS, PROFESSION_LABELS, departmentLabel, staffPositionSql } = require('../services/staffPosition');
const { PROFESSION_OVERRIDES } = require('../services/professions');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r/g, '');

function clientDictionary(name) {
    const source = read('js/auth.js').match(new RegExp(`const ${name} = (?:Object\\.freeze\\()?(\\{[\\s\\S]*?\\n\\})`))?.[1];
    assert.ok(source, `${name} is declared in js/auth.js`);
    return { ...vm.runInNewContext(`(${source})`) };
}

test('server and client share the same department and profession names', () => {
    assert.deepEqual({ ...DEPARTMENT_LABELS }, clientDictionary('DEPARTMENT_NAMES'));
    const roles = clientDictionary('ROLE_NAMES');
    for (const [key, title] of Object.entries(PROFESSION_LABELS)) assert.equal(roles[key], title, key);
});

test('HR keeps no names of its own', () => {
    const hr = read('js/hr-page.js');
    assert.match(hr, /const ROLE_LABELS = [^\n]*ROLE_NAMES;/);
    assert.match(hr, /const STAFF_DEPARTMENT_LABELS = [^\n]*DEPARTMENT_NAMES;/);
});

test('department captions never show a raw key', () => {
    assert.equal(departmentLabel(' Admin '), 'Адміністрація');
    assert.equal(departmentLabel('Батутна зона'), 'Батутна зона');
    assert.equal(departmentLabel('constructor'), 'constructor');
    assert.equal(departmentLabel(''), null);
    assert.equal(departmentLabel(null), null);
});

test('the position is read from the profession and the old text comes last', () => {
    const sql = staffPositionSql('s');
    for (const { title } of Object.values(PROFESSION_OVERRIDES)) assert.ok(sql.includes(`'${title}'`), title);
    assert.ok(sql.indexOf('hr_professions') < sql.indexOf('s.position'));
    assert.match(sql, /s\.position\), ''\)\)$/);
    assert.throws(() => staffPositionSql('s; DROP TABLE staff'), /invalid alias/);
});
