'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function editor(apiFetch) {
    const dom = new JSDOM('<div id="inlineCatalogView"></div>', { runScripts: 'outside-only' });
    const { window } = dom;
    const html = fs.readFileSync(path.join(__dirname, '../designs.html'), 'utf8');
    const start = html.indexOf('function renderCatalogPagesEditor()');
    const end = html.indexOf('window.openCatalogPages =', start);
    window.HTMLElement.prototype.scrollIntoView = () => {};
    Object.assign(window, {
        _pagesCatalogId: 'qa', _pagesCatalogDef: null, apiFetch, esc: String,
        _pagesData: [{ catalog_id: 'qa', page_number: 1, id: 42, version: 1, title: 'QA', price: 0 }],
        showNotification() {}, rememberEditableOverlay() {}, openCatalogPages() {}
    });
    window.eval(html.slice(start, end));
    window.renderCatalogPagesEditor();
    return dom;
}

test('catalog editor separates numeric zero, empty amounts, and price labels', async t => {
    const requests = [];
    const dom = editor(async (url, options) => {
        const changes = JSON.parse(options.body);
        requests.push(changes);
        return Response.json({ page: { ...dom.window._pagesData[0], ...changes, version: changes.version + 1 } });
    });
    t.after(() => dom.window.close());
    const { window: win } = dom;
    const query = selector => win.document.querySelector(selector);
    assert.equal(query('[data-field="price_label"]').textContent, '0 ₴');
    win.openFullEditModal('qa', 1);
    assert.equal(query('#_feAmount').value, '0');
    assert.equal(query('#_fePrice').value, '');
    query('#_feAmount').value = '-1';
    await win._saveFullEdit('qa');
    assert.equal(requests.length, 0);
    query('#_feAmount').value = '';
    query('#_fePrice').value = 'За запитом';
    await win._saveFullEdit('qa');
    assert.deepEqual(requests[0], { price: null, price_label: 'За запитом', pageId: 42, version: 1 });
    win.openFullEditModal('qa', 1);
    query('#_feAmount').value = '0';
    await win._saveFullEdit('qa');
    assert.deepEqual(requests[1], { price: 0, pageId: 42, version: 2 });
});

test('conflict reload preserves the draft, follows stable identity and never replays untouched fields', async t => {
    const requests = [];
    const fresh = { catalog_id: 'qa', page_number: 3, id: 42, version: 2, title: 'Previous', subtitle: 'Remote' };
    const dom = editor(async (url, options) => {
        if (!options) return Response.json({ pages: [fresh] });
        requests.push({ url, body: JSON.parse(options.body) });
        if (requests.length === 1) return Response.json({ page: fresh }, { status: 409 });
        return Response.json({ page: { ...fresh, title: 'Draft', version: 3 } });
    });
    t.after(() => dom.window.close());
    const { window: win } = dom;
    const query = selector => win.document.querySelector(selector);
    win.openFullEditModal('qa', 1);
    query('#_feTitle').value = 'Draft';
    await win._saveFullEdit('qa');
    await query('.catalog-conflict button').onclick();
    assert.match(query('.catalog-conflict').textContent, /Remote/);
    assert.equal(query('#_feTitle').value, 'Draft');
    query('.catalog-conflict button').click();
    assert.equal(requests.length, 1);
    await win._saveFullEdit('qa');
    assert.deepEqual(requests[1], { url: '/api/catalogs/qa/pages/3', body: { title: 'Draft', pageId: 42, version: 2 } });
    assert.equal(win._pagesData[0].subtitle, 'Remote');
    assert.equal(query('#_feTitle'), null);
});
