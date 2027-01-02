'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../routes/graduation.js'), 'utf8');
const validate = vm.runInNewContext(source.slice(source.indexOf('function quoteInputIssue('), source.indexOf('async function requireGraduationQuoteReferences(')) + '\nquoteInputIssue');
test('graduation inputs reject invalid numbers and preserve explicit zero, fractional discounts and loss', () => {
    assert.equal(validate({ kidsCount: 27, discountPercent: 7.5, totalProfit: -50, totalAll: 25068.75 }, true), null);
    assert.equal(validate({ discountPercent: 100, totalAll: 0, selectedServices: [{ serviceId: 1, price: 0 }] }), null);
    assert.equal(validate({ notes: 'A' }), null);
    for (const value of [0, 1.1, -1, '5', null, NaN, 100]) assert.equal(validate({ kidsCount: value })[0], 'kidsCount');
    for (const value of [101, -1, null, '50', Infinity]) assert.equal(validate({ discountPercent: value })[0], 'discountPercent');
    for (const value of [-1, '10', null, true]) assert.equal(validate({ totalAll: value })[0], 'totalAll');
    for (const item of [{ serviceId: 22, price: -1 }, { serviceId: 'bad' }, { id: 1, overridePrice: -2 }]) {
        assert.equal(validate({ selectedServices: [item] })[0], 'selectedServices');
    }
});
test('delayed quote response does not replace the active tab', async () => {
    const dom = new JSDOM('<div id="gradContent"></div>', { url: 'http://localhost/graduation', runScripts: 'outside-only' });
    try {
        const w = dom.window;
        w.resolveCapability = () => ({ allowed: true });
        w.AppState = { currentUser: { username: 'QA', role: 'creator' } };
        let answer;
        w.apiCall = async (method, url) => url.includes('/quotes') ? new Promise(resolve => { answer = resolve; }) : [];
        w.eval(fs.readFileSync(path.join(__dirname, '../js/graduation.js'), 'utf8'));
        w.GradPage.switchTab('quotes');
        w.GradPage.switchTab('packages');
        answer([]);
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(w.document.querySelector('#gradPkgKids'));
        assert.equal(w.document.querySelector('.grad-quotes-filter'), null);
    } finally { dom.window.close(); }
});
