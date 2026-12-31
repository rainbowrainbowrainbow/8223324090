'use strict';

// X-12: containers with customer/lead personal data on /customers and
// /sales-funnel carry data-clarity-mask so Clarity never records their text,
// independent of the page-level mask in the <head> snippet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const { renderVersionedHtml } = require('../middleware/versionedHtml');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function maskedIn(html, selector) {
    const { document } = new JSDOM(html).window;
    const el = document.querySelector(selector);
    assert.ok(el, `${selector} exists`);
    return el.getAttribute('data-clarity-mask') === 'true';
}

test('X-12: customers page masks list, tabs, card and edit form', () => {
    const html = read('customers.html');
    for (const selector of [
        '.customer-search-field',
        '.customer-list-table-wrap',
        '#tabRepeat', '#tabDuplicates', '#tabNps', '#tabChildrenReview', '#tabBulk',
        '#customerDetailModal', '#customerEditModal'
    ]) {
        assert.ok(maskedIn(html, selector), `${selector} is masked`);
    }
    assert.equal(maskedIn(html, '#customerTableBody'), false, 'mask sits on the container, not on rows');
});

test('X-12: sales funnel masks table, board, workspace and lead modals', () => {
    const html = read('leads.html');
    for (const selector of [
        '#leadsSearch', '.leads-table-wrap', '#kanbanView', '#leadWorkspace',
        '#leadModal', '#qualityCategoryModal', '#lostReasonModal'
    ]) {
        assert.ok(maskedIn(html, selector), `${selector} is masked`);
    }
});

test('X-12: lead link modals built in JS are masked', () => {
    const js = read('js/leads-page.js');
    for (const id of ['leadCustomerLinkModal', 'leadConversationLinkModal']) {
        const at = js.indexOf(`modal.id = '${id}';`);
        assert.ok(at >= 0, `${id} builder exists`);
        const block = js.slice(at, at + 400);
        assert.match(block, /modal\.setAttribute\('data-clarity-mask', 'true'\)/, `${id} is masked`);
    }
});

test('X-12: page-level Clarity mask snippet stays in place on both pages', () => {
    for (const file of ['customers.html', 'leads.html']) {
        const html = renderVersionedHtml(read(file));
        assert.ok(html.includes('setAttribute("data-clarity-mask","True")'), `${file} keeps the head mask`);
    }
});
