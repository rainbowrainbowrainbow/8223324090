'use strict';

// Clients/leads audit stream S9: customer-side integration after wave 1
// (source filter from the catalogue, card owns ?open=, lead stage in the list).
// Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { sourceCatalogForBusiness, listFilterSources } = require('../services/sourceCatalog');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'js/customers-page.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'customers.html'), 'utf8');

function block(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `${start} .. ${end}`);
    return source.slice(from, to);
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

test('source catalogue exposes filter options per business, unknown first, system sources included', () => {
    const eg = sourceCatalogForBusiness('event_genix');
    assert.equal(eg.filterOptions[0].key, 'unknown');
    const egKeys = eg.filterOptions.map(option => option.key);
    for (const key of ['instagram', 'turbo', 'manual', 'lead', 'booking']) assert.ok(egKeys.includes(key), key);
    assert.ok(!egKeys.includes('maysternya_site'), 'business-only sources stay with their business');
    const md = listFilterSources('maysternya_doli').map(option => option.key);
    assert.ok(md.includes('maysternya_site') && md.includes('maysternya_bot'));
    assert.equal(new Set(egKeys).size, egKeys.length, 'no duplicates');
    // The form list is unchanged: system-only sources are never offered.
    assert.ok(!eg.options.some(option => option.key === 'turbo' || option.key === 'unknown'));
});

test('source filter is rebuilt from the catalogue, keeps the chosen value and uses «Усі»', async t => {
    const dom = new JSDOM(`<select id="editSource"><option value="">Оберіть</option></select>
        <select id="sourceFilter"><option value="">Усі джерела</option><option value="instagram">Instagram</option></select>`,
    { runScripts: 'outside-only', url: 'https://crm.test/customers' });
    t.after(() => dom.window.close());
    dom.window.localStorage.setItem('pzp_token', 'synthetic-token');
    const context = dom.getInternalVMContext();
    const catalog = sourceCatalogForBusiness('event_genix');
    let renders = 0;
    Object.assign(context, {
        escapeHtml,
        CrmState: { filters: { source: 'walk-in' } },
        customerBusinessContext: () => 'event_genix',
        customerApiUrl: value => value,
        getCustomerSourceLabel: value => value,
        renderCustomerFilterControls: () => { renders += 1; },
        fetch: async () => ({ ok: true, json: async () => ({ success: true, ...catalog }) })
    });
    vm.runInContext(block(page, '// X-09: the source list comes', 'function customerBookingProgramText('), context);
    const select = dom.window.document.getElementById('sourceFilter');
    select.innerHTML += '<option value="walk-in">walk-in</option>';
    select.value = 'walk-in';
    assert.equal(await context.refreshCustomerSourceCatalog(), true);
    const values = [...select.options].map(option => option.value);
    assert.deepEqual(values, ['', ...catalog.filterOptions.map(option => option.key)]);
    assert.equal(select.options[0].textContent, 'Усі джерела');
    assert.equal(select.value, 'walk-in');
    assert.equal(context.customerSourceFilterLabel('walk-in'), 'Прийшли особисто');
    assert.equal(renders, 1);
});

test('customer page uses «Усі» consistently in filter defaults', () => {
    assert.ok(!/Всі/.test(html), 'customers.html');
    assert.ok(!/Всі/.test(page), 'customers-page.js');
});

test('showCustomerDetail goes through openCustomerCard, which owns ?open=', async () => {
    const calls = [];
    const context = vm.createContext({
        CrmState: { openCustomerId: null },
        syncCustomerUrl: () => calls.push(['url', context.CrmState.openCustomerId]),
        Number, Promise
    });
    vm.runInContext(block(page, '// The card owns ?open=', 'function openCustomerDeepLink(')
        + block(page, 'async function showCustomerDetail(', 'async function renderCustomerDetail('), context);
    context.renderCustomerDetail = async id => calls.push(['render', id]);
    await context.showCustomerDetail(42);
    assert.deepEqual(calls, [['url', 42], ['render', 42]]);
    await context.showCustomerDetail('bad');
    assert.equal(calls.length, 2, 'invalid ids open nothing');
});

test('dead renderSocialIdentities is gone', () => {
    assert.ok(!page.includes('renderSocialIdentities'));
});

test('customer list shows the funnel stage of the linked lead', t => {
    const dom = new JSDOM('<table><tbody id="customerTableBody"></tbody></table>', { runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    Object.assign(context, {
        escapeHtml,
        CrmState: {
            openCustomerId: null,
            customers: [
                { id: 1, name: 'Synthetic One', leadId: 11, leadPipelineStage: 'new', totalBookings: 0, tags: [] },
                { id: 2, name: 'Synthetic Two', leadId: null, leadPipelineStage: null, totalBookings: 0, tags: [] }
            ]
        },
        CUSTOMER_PIPELINE_STAGE_MAP: { new: { label: 'Новий лід', cls: 'new' } },
        isMaysternyaCustomerContext: () => false, canViewCustomerRevenue: () => false,
        syncCustomerPresentationUi() {}, renderCustomerFilterControls() {}, customerEmptyHtml: () => '',
        getCustomerSourceBadgeKey: () => 'unknown', getCustomerSourceLabel: () => 'Не вказано',
        isCustomerSystemTag: () => false, renderCustomerTagPill: () => '', customerChildrenListHtml: () => '',
        formatDateOnly: () => '—', formatMoney: String, renderCustomerPhoneLink: () => '', renderCustomerChannelIcons: () => ''
    });
    // S10: stage names come from the shared lead dictionary (js/lead-dictionary.js).
    vm.runInContext(fs.readFileSync(path.join(root, 'js/lead-dictionary.js'), 'utf8'), context, { filename: 'js/lead-dictionary.js' });
    vm.runInContext(block(page, 'function customerLeadDictionary(', 'function getCustomerSourceLabel(')
        + block(page, 'function customerPipelineStageMeta(', 'function customerInitials(')
        + block(page, 'function renderCustomerTable(', 'function bindCustomerTableActions('), context);
    context.renderCustomerTable();
    const rows = dom.window.document.querySelectorAll('tr.customer-list-row');
    assert.equal(rows.length, 2);
    const stage = rows[0].querySelector('.customer-list-lead-stage');
    assert.ok(stage, 'linked customer shows its lead stage');
    assert.match(stage.textContent, /Новий лід/);
    assert.equal(rows[1].querySelector('.customer-list-lead-stage'), null, 'no stage without a lead');
});
