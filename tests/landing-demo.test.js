'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '../landing/index.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../landing/script.js'), 'utf8');

function demo(t) {
    const { window } = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.invalid/landing/' });
    t.after(() => window.close());
    const events = [];
    window.gtag = (kind, name, data) => events.push([kind, name, data.package]);
    window.eval(script);
    const document = window.document;
    const byId = id => document.getElementById(id);
    const open = pkg => document.querySelector('[data-package="' + pkg + '"]').click();
    const submit = () => {
        byId('formName').value = 'Test Owner';
        byId('formPhone').value = '+380000000099';
        byId('formConsent').checked = true;
        byId('demoForm').dispatchEvent(new window.Event('submit', { cancelable: true }));
    };
    return { document, window, byId, open, submit, conversions: () => events.filter(event => event[1] === 'generate_lead') };
}

test('landing describes a guided example, current limitations and unchanged monthly terms', t => {
    const { document, open, byId } = demo(t);
    const pricing = document.getElementById('pricing').textContent.replace(/\s+/g, ' ');
    const faq = document.getElementById('faq').textContent;
    assert.match(pricing, /2 000 ₴\/міс/);
    assert.match(pricing, /\+2 000 ₴\/міс/);
    assert.match(pricing, /Ціна фіксується в доларах на 2 роки/);
    assert.match(pricing, /Поки недоступні графік змін, командний чат, сертифікати й каса з Checkbox/);
    assert.match(faq, /Усі дані для показу вигадані/);
    assert.doesNotMatch(html, /на справжніх даних нашого парку|на справжніх святах Парку Закревського/i);
    open('hr');
    assert.match(byId('modalPriceHint').textContent, /HR поки недоступний/);
});

test('only a newly stored request counts as a conversion, even when a retry succeeds', async t => {
    const { window, byId, open, submit, conversions } = demo(t);
    const calls = [];
    window.fetch = async (url, options) => {
        calls.push([url, JSON.parse(options.body).package]);
        return { ok: true, json: async () => ({ success: true, created: calls.length === 1 }) };
    };
    for (let i = 0; i < 2; i++) {
        open('basic');
        submit();
        submit();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(byId('modalSuccess').hidden, false);
        byId('modalDone').click();
    }
    assert.deepEqual(calls, Array(2).fill(['/api/leads/landing', 'Базовий']));
    assert.deepEqual(conversions(), [['event', 'generate_lead', 'basic']]);
});

test('a delayed response counts the original package without hiding a reopened form', async t => {
    const { window, byId, open, submit, conversions } = demo(t);
    let finish;
    window.fetch = () => new Promise(resolve => { finish = resolve; });
    open('basic');
    submit();
    byId('modalClose').click();
    open('hr');
    finish({ ok: true, json: async () => ({ success: true, created: true }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(byId('demoForm').hidden, false);
    assert.equal(byId('formPackageDisplay').value, 'hr');
    assert.equal(byId('demoSubmit').disabled, false);
    assert.deepEqual(conversions(), [['event', 'generate_lead', 'basic']]);
});
