'use strict';

// Audit GEN-01: every CRM page that loads Microsoft Clarity masks page text
// before the Clarity tag starts, so session recordings never show client data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderVersionedHtml } = require('../middleware/versionedHtml');

const root = path.join(__dirname, '..');
const CLARITY_TAG = 'https://www.clarity.ms/tag/';
const MASK_SETTER = 'e.setAttribute("data-clarity-mask","True")';

function rootPagesWithClarity() {
    return fs.readdirSync(root)
        .filter(name => name.endsWith('.html'))
        .map(name => ({ name, html: renderVersionedHtml(fs.readFileSync(path.join(root, name), 'utf8')) }))
        .filter(page => page.html.includes(CLARITY_TAG));
}

test('every root page with Clarity masks html and body before the tag loads', () => {
    const pages = rootPagesWithClarity();
    assert.ok(pages.length >= 20, `expected the CRM pages, got ${pages.length}`);
    for (const { name, html } of pages) {
        const maskAt = html.indexOf(MASK_SETTER);
        assert.ok(maskAt >= 0, `${name} must mask text for Clarity`);
        assert.ok(maskAt < html.indexOf(CLARITY_TAG), `${name} must mask before loading Clarity`);
        assert.match(html, /m\(d\.documentElement\)/, `${name} must mask the root element`);
        assert.match(html, /m\(d\.body\)/, `${name} must mask the body`);
    }
});

test('the masking snippet marks the document in a browser-like DOM', () => {
    const { html } = rootPagesWithClarity()[0];
    const script = html.slice(html.indexOf('(function(d){'), html.indexOf('(function(c,l,a,r,i,t,y)'));
    const element = () => ({ attrs: {}, hasAttribute(k) { return k in this.attrs; }, setAttribute(k, v) { this.attrs[k] = v; } });
    const listeners = {};
    const document = { documentElement: element(), body: null, addEventListener: (type, fn) => { listeners[type] = fn; } };
    new Function('document', script)(document);
    assert.equal(document.documentElement.attrs['data-clarity-mask'], 'True');
    document.body = element();
    listeners.DOMContentLoaded();
    assert.equal(document.body.attrs['data-clarity-mask'], 'True');
});

test('the public landing still does not load Clarity', () => {
    const landingIndex = path.join(root, 'landing', 'index.html');
    if (!fs.existsSync(landingIndex)) return;
    assert.equal(fs.readFileSync(landingIndex, 'utf8').includes(CLARITY_TAG), false);
});
