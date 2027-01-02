'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const ROOT = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
function fragment(file, start, end) {
    const code = read(file);
    const begin = code.indexOf(start);
    const finish = end ? code.indexOf(end, begin) : code.length;
    assert.ok(begin >= 0 && finish > begin, `${file}: source boundary exists`);
    return code.slice(begin, finish);
}
const helperCode = fragment('js/api.js', 'const legacyBusinessSurfaceDenials', 'function getCrmBusinessProfileForContext');
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const settle = async () => { for (let index = 0; index < 16; index++) await Promise.resolve(); };

async function setup(html = '') {
    const dom = new JSDOM(html, { url: 'http://localhost/designs', runScripts: 'outside-only' });
    const w = dom.window;
    await new Promise(resolve => w.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    w.console = { warn() {}, error() {}, log() {} };
    w.AppState = { currentUser: { id: 3, username: 'synthetic.operator', role: 'director', accessContext: { status: 'ready' } } };
    w.fixtureProfile = { membershipMode: 'compatibility', accessContext: { status: 'ready' }, activeBusinessId: 'event_genix' };
    w.fixtureScope = { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] };
    w.getCrmBusinessOperatingProfile = () => w.fixtureProfile;
    w.getCrmBusinessScope = () => w.fixtureScope;
    w.apiAuthAuthorizationFingerprint = user => JSON.stringify(user);
    w.CRM_BUSINESS_SCOPE_SINGLE = 'single';
    w.CRM_BUSINESS_DEFAULT_CONTEXT = 'event_genix';
    w.getAuthHeaders = () => ({ 'X-Business-Context': w.fixtureScope.activeContext });
    w.showNotification = () => {};
    w.eval(helperCode);
    return {
        w,
        close: () => w.close(),
        switch(context = 'dar', mode = 'membership') {
            w.fixtureProfile = { ...w.fixtureProfile, activeBusinessId: context, membershipMode: mode };
            w.fixtureScope = { ...w.fixtureScope, activeContext: context, selectedContexts: [context] };
            w.dispatchEvent(new w.CustomEvent('crmBusinessContextChanged'));
        }
    };
}

async function warehouseActionsSetup() {
    const h = await setup(read('warehouse.html'));
    const w = h.w;
    const calls = [];
    w.escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    w.API_BASE = '/api';
    w.handleAuthError = () => false;
    w.apiNetworkFetch = async (url, options) => { calls.push({ url, ...options }); return response(200, { success: true }); };
    w.apiGetContractors = async () => ({ contractors: [] });
    w.apiGetProcurementLists = async () => ({ lists: [] });
    w.eval(fragment('js/api.js', 'async function apiCreateContractor(', 'async function apiUpdateContractor('));
    w.eval(fragment('js/api.js', 'async function apiCreateProcurementList(', 'async function apiUpdateProcurementList('));
    for (const name of ['suppliers-page', 'supplier-form', 'stock-picker', 'supplier-offers', 'procurement-needs', 'procurement-orders', 'warehouse-page']) w.eval(read(`js/${name}.js`));
    h.calls = calls;
    return h;
}

test('warehouse denies opening and submitting both legacy forms without requests and preserves drafts', async () => {
    const h = await warehouseActionsSetup();
    try {
        const w = h.w;
        w.fixtureProfile.membershipMode = 'membership';
        w.document.getElementById('cf-name').value = 'Synthetic draft';
        w.document.getElementById('pf-title').value = 'Synthetic list';
        w.syncWarehouseLegacyActions();
        assert.equal(w.document.querySelectorAll('[data-warehouse-legacy-action]:disabled').length, 5);
        w.openContractorForm();
        w.openProcForm();
        await w.saveContractor();
        await w.saveProcList();
        assert.equal(h.calls.length, 0);
        assert.equal(w.document.getElementById('cf-name').value, 'Synthetic draft');
        assert.equal(w.document.getElementById('pf-title').value, 'Synthetic list');
    } finally { h.close(); }
});

test('compatible warehouse forms save normally and a fresh server denial disables further submission', async () => {
    const h = await warehouseActionsSetup();
    try {
        const w = h.w;
        w.syncWarehouseLegacyActions();
        assert.equal(w.document.querySelectorAll('[data-warehouse-legacy-action]:disabled').length, 0);
        w.openContractorForm();
        w.document.getElementById('cf-name').value = 'Synthetic contractor';
        await w.saveContractor();
        w.openProcForm();
        w.document.getElementById('pf-title').value = 'Synthetic list';
        await w.saveProcList();
        assert.deepEqual(h.calls.filter(item => item.method !== 'GET').map(item => [item.method, item.url]), [['POST', '/api/contractors'], ['POST', '/api/procurement']]);
        let deniedCalls = 0;
        w.apiNetworkFetch = async (url, options) => { if (options.method === 'POST') deniedCalls++; return response(403, { success: false, code: 'contractors_procurement_not_migrated', error: 'Synthetic denied' }); };
        w.openContractorForm();
        w.document.getElementById('cf-name').value = 'Retained after denial';
        await w.saveContractor();
        await w.saveContractor();
        assert.equal(deniedCalls, 1);
        assert.equal(w.document.querySelectorAll('[data-warehouse-legacy-action]:disabled').length, 5);
        assert.equal(w.document.getElementById('cf-name').value, 'Retained after denial');
    } finally { h.close(); }
});

test('warehouse ignores a stale list response after changing business', async () => {
    const h = await warehouseActionsSetup();
    try {
        const pending = deferred();
        h.w.apiGetContractors = () => pending.promise;
        const request = h.w.loadWarehouseContractors();
        h.switch('dar');
        pending.resolve({ contractors: [{ id: 1, name: 'Stale private contractor' }] });
        await request;
        assert.doesNotMatch(h.w.document.getElementById('contractorCards').textContent, /Stale private/);
        assert.equal(h.w.document.querySelectorAll('[data-warehouse-legacy-action]:disabled').length, 5);
    } finally { h.close(); }
});

test('a finished purchase made by the old rules is only read, an open one keeps its buttons, a refused tick is said', async () => {
    const h = await warehouseActionsSetup();
    try {
        const { w } = h;
        const el = id => w.document.getElementById(id);
        const said = [];
        w.canAccess = () => true;
        w.showNotification = text => said.push(text);
        const show = async status => {
            w.apiGetProcurementList = async () => ({ id: 1, title: 'Synthetic', departmentLabel: 'Synthetic', status, statusLabel: status, requiresApproval: false, items: [
                { id: 2, name: 'Synthetic linked', quantity: 3, unit: 'шт', receivedQuantity: 1, warehouseStockId: 5, estimatedPrice: 10, isPurchased: false },
                { id: 3, name: 'Synthetic manual', quantity: 1, unit: 'шт', triggerSource: 'manual', isPurchased: true }
            ] });
            await w.openProcDetail(1);
            return [el('procDetailItems').querySelectorAll('button, input:not([disabled])').length, el('procOrder').hidden, el('procAddItem').hidden, el('procCompleteBtn').style.display];
        };
        assert.deepEqual(await show('delivered'), [0, false, true, 'none']);
        assert.match(el('procOrder').textContent, /Закупівлю вже отримано, змінити її не можна/);
        assert.deepEqual(await show('cancelled'), [0, false, true, 'none']);
        assert.match(el('procOrder').textContent, /Закупівлю скасовано/);
        // Two ticks, a receipt, a choice of an item and two removals.
        assert.deepEqual(await show('in_progress'), [6, true, false, '']);
        for (const answer of [{ success: false, error: 'Synthetic refusal' }, null]) {
            w.apiUpdateProcurementItem = w.apiDeleteProcurementItem = async () => answer;
            el('procDetailItems').querySelector('input').checked = true;
            await w.toggleProcItem(1, 2, true);
            assert.equal(el('procDetailItems').querySelector('input').checked, false, 'the tick shows what is saved');
            await w.removeProcItem(1, 2);
        }
        assert.deepEqual(said, ['Synthetic refusal', 'Synthetic refusal', 'Немає відповіді від сервера. Перевірте закупівлю й повторіть.', 'Немає відповіді від сервера. Перевірте закупівлю й повторіть.']);
    } finally { h.close(); }
});

async function chatActionsSetup() {
    const h = await setup(read('chat.html'));
    const w = h.w;
    const calls = [];
    w._headers = () => ({});
    w._esc = value => String(value ?? '');
    for (const name of ['_closeChatTransientPanels', '_renderChannels', '_rememberPendingDialogOpen', '_showDialogLoadingState', '_renderDialogEmptyState', '_chatBootStep',
        '_syncChannelSubscriptions', '_scheduleHistorySave', '_startShiftRefresh']) w[name] = () => {};
    w._openCachedChat = async () => false;
    w._selectChannel = async () => {};
    w._ensureAssistantDialogChannelFromBridge = async () => null;
    w._resolveInitialChannelTarget = () => null;
    w._getInitialDialogEmptyState = () => ({});
    w.fetch = async (url, options) => { calls.push({ url, ...options }); return response(200, options.method === 'GET' ? [] : { id: 1 }); };
    w.eval("var API_BASE = '/api/chat'; var _chatActionError = null; var _channels = []; var _chatUsers = []; var _chatContextEpoch = 0;");
    w.eval('var _currentChannel = null; var _pendingPushLookup = null; var _pushDelivery = null;');
    w.eval(fragment('js/chat-page.js', '    function _chatScopeKey()', '    var _chatBoundScope'));
    w.eval(fragment('js/chat-page.js', '    async function _api(', '    function _clampNumber('));
    w.eval(fragment('js/chat-page.js', '    function _setChatActionError(', '    function _handleChatInitError('));
    w.eval(fragment('js/chat-page.js', '    function _setChatComposerEnabled(', '    function _showDialogLoadingState('));
    w.eval(fragment('js/chat-page.js', '    // Create channel modal', '    // DM MODAL'));
    w.eval(fragment('js/chat-page.js', '    async function _init()', '    function _renderChannels()'));
    h.calls = calls;
    return h;
}

test('fatal chat initialization disables creation and retry restores the valid create flow', async () => {
    const h = await chatActionsSetup();
    try {
        const w = h.w;
        w._renderChatFatalError(new Error('Synthetic chat unavailable'));
        assert.equal(w.document.getElementById('chatNewChannel').disabled, true);
        assert.equal(w.document.getElementById('chatNewChannelCreate').disabled, true);
        await assert.rejects(w._api('POST', '/channels', { name: 'Blocked' }), /Synthetic chat unavailable/);
        assert.equal(h.calls.length, 0);
        await w._init();
        assert.equal(w.document.getElementById('chatNewChannel').disabled, false);
        w.document.getElementById('chatNewChannel').click();
        await settle();
        w.document.getElementById('chatNewChannelName').value = 'Synthetic channel';
        w.document.getElementById('chatNewChannelCreate').click();
        await settle();
        assert.equal(h.calls.filter(item => item.method === 'POST').length, 1);
        assert.equal(w.document.getElementById('chatNewChannelOverlay').style.display, 'none');
    } finally { h.close(); }
});

test('chat namespace denial keeps create disabled but a per-channel mute does not disable the whole chat', async () => {
    const h = await chatActionsSetup();
    try {
        const w = h.w;
        w.fetch = async () => response(403, { error: 'Synthetic muted', code: 'muted' });
        await assert.rejects(w._api('POST', '/channels/1/messages', { content: 'Synthetic' }), /Synthetic muted/);
        assert.equal(w.document.getElementById('chatNewChannel').disabled, false);
        w.fetch = async () => response(403, { error: 'Synthetic namespace denied', code: 'chat_not_migrated' });
        w.document.getElementById('chatNewChannelName').value = 'Retained draft';
        w.document.getElementById('chatNewChannelCreate').click();
        await settle();
        assert.equal(w.document.getElementById('chatNewChannelCreate').disabled, true);
        assert.equal(w.document.getElementById('chatNewChannel').disabled, true);
        assert.equal(w.document.getElementById('chatNewChannelName').value, 'Retained draft');
    } finally { h.close(); }
});

test('legacy availability requires a fresh ready compatibility Park profile and a single scope', async () => {
    const h = await setup();
    try {
        for (const surface of ['catalogs', 'booking_templates', 'recurring', 'finance_salary']) {
            assert.equal(h.w.getLegacyBusinessSurfaceAvailability(surface).available, true);
        }
        for (const profile of [null, {}, { membershipMode: 'compatibility', activeBusinessId: 'event_genix' },
            { ...h.w.fixtureProfile, membershipMode: 'membership' }, { ...h.w.fixtureProfile, activeBusinessId: 'dar' }]) {
            h.w.fixtureProfile = profile;
            assert.equal(h.w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        }
        h.switch('event_genix', 'compatibility');
        h.w.fixtureProfile.accessContext = { status: 'ready' };
        for (const mode of ['all', 'multi']) {
            h.w.fixtureScope.mode = mode;
            assert.equal(h.w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        }
        h.w.fixtureScope.mode = 'single';
        h.w.AppState.currentUser.accessContext.status = 'selection_required';
        assert.equal(h.w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
    } finally { h.close(); }
});

test('enabled Park membership catalogs match the registry while other legacy namespaces remain unavailable', async () => {
    const h = await setup();
    try {
        const w = h.w;
        w.fixtureProfile.membershipMode = 'membership';
        w.fixtureProfile.activeProfile = { modules: { source: 'business_registry', enabled: { catalogs: true } } };
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, true);
        for (const surface of ['staff', 'chat', 'booking_templates', 'recurring', 'finance_salary', 'contractors_procurement']) {
            assert.equal(w.getLegacyBusinessSurfaceAvailability(surface).available, false, surface);
        }
        w.fixtureProfile.activeProfile.modules.enabled.catalogs = false;
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        w.fixtureProfile.activeProfile.modules.enabled.catalogs = true;
        for (const mode of ['all', 'multi']) {
            w.fixtureScope.mode = mode;
            assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        }
        w.fixtureScope.mode = 'single';
        for (const context of ['dar', 'maysternya_doli', 'crm']) {
            h.switch(context);
            assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false, context);
        }
        h.switch('event_genix');
        w.fixtureProfile.accessContext.status = 'loading';
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        w.fixtureProfile.accessContext.status = 'ready';
        w.AppState.currentUser.accessContext.status = 'unavailable';
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
    } finally { h.close(); }
});

test('purchases of a Park member open only by the flag of the server', async () => {
    const h = await setup();
    try {
        const w = h.w;
        const available = () => w.getLegacyBusinessSurfaceAvailability('contractors_procurement').available;
        w.fixtureProfile.membershipMode = 'membership';
        w.fixtureProfile.activeProfile = { legacySurfaces: { contractors_procurement: { available: true } } };
        assert.equal(available(), true);
        w.fixtureScope.mode = 'all';
        assert.equal(available(), false);
        w.fixtureScope.mode = 'single';
        w.fixtureProfile.activeProfile.legacySurfaces.contractors_procurement.available = false;
        assert.equal(available(), false);
        w.fixtureProfile.activeProfile.legacySurfaces.contractors_procurement.available = true;
        h.switch('dar');
        assert.equal(available(), false);
    } finally { h.close(); }
});

test('module and recovery-flag refresh invalidates old denials and stale responses without changing other surface access', async () => {
    const h = await setup();
    try {
        const w = h.w;
        w.fixtureProfile.membershipMode = 'membership';
        w.fixtureProfile.activeProfile = { modules: { source: 'business_registry', enabled: { catalogs: false } }, legacySurfaces: { art: { available: false } } };
        const deniedContext = w.getLegacyBusinessSurfaceContextKey('catalogs');
        w.noteLegacyBusinessSurfaceUnavailable('catalogs', { code: 'catalogs_not_migrated', message: 'Old disabled catalog' }, deniedContext);
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        w.fixtureProfile.activeProfile.modules.enabled.catalogs = true;
        assert.notEqual(w.getLegacyBusinessSurfaceContextKey('catalogs'), deniedContext);
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, true);
        w.noteLegacyBusinessSurfaceUnavailable('catalogs', { code: 'catalogs_not_migrated', message: 'Stale denial' }, deniedContext);
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, true);
        const oldArt = w.getLegacyBusinessSurfaceContextKey('art');
        w.noteLegacyBusinessSurfaceUnavailable('art', { code: 'art_not_migrated' }, oldArt);
        w.fixtureProfile.activeProfile.legacySurfaces.art.available = true;
        assert.equal(w.getLegacyBusinessSurfaceAvailability('art').available, true);
        assert.equal(w.getLegacyBusinessSurfaceAvailability('staff').available, false);
    } finally { h.close(); }
});

test('server denial is remembered for its exact identity/scope and stale denial cannot contaminate another business', async () => {
    const h = await setup();
    try {
        const w = h.w;
        const old = w.getLegacyBusinessSurfaceContextKey('catalogs');
        let events = 0;
        w.addEventListener('legacyBusinessSurfaceUnavailable', () => events++);
        w.noteLegacyBusinessSurfaceUnavailable('catalogs', { code: 'catalogs_not_migrated', message: 'Synthetic unavailable' }, old);
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, false);
        assert.equal(events, 1);
        w.AppState.currentUser.id = 4;
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, true);
        w.noteLegacyBusinessSurfaceUnavailable('catalogs', { code: 'catalogs_not_migrated' }, old);
        assert.equal(events, 1);
        assert.equal(w.getLegacyBusinessSurfaceAvailability('catalogs').available, true);
    } finally { h.close(); }
});

const templateHtml = '<section id="bookingPanel" class="hidden"><select id="templateSelect"></select><button id="saveTemplateBtn">Save</button><textarea id="bookingNotes">Untouched</textarea><select id="roomSelect"><option value="room">Room</option></select><select id="selectedProgram"></select><input id="kidsCountInput"></section>';
async function templateSetup() {
    const h = await setup(templateHtml);
    h.w.BookingForm = { getFormData: () => ({}) };
    h.w.promptModal = async () => 'Synthetic template';
    h.w.eval(fragment('js/booking-form.js', '// v30.3: BOOKING TEMPLATES'));
    h.w.document.dispatchEvent(new h.w.Event('DOMContentLoaded'));
    return h;
}
const templates = [{ id: 1, name: 'Synthetic template', notes: 'Private legacy note', room: 'room' }];

test('templates clear immediately on context change and an old response cannot repopulate the select', async () => {
    const h = await templateSetup();
    try {
        h.w.fetch = async () => response(200, templates);
        await h.w.BookingTemplates.load();
        assert.equal(h.w.document.getElementById('templateSelect').options.length, 2);
        const wait = deferred();
        h.w.fetch = () => wait.promise;
        const old = h.w.BookingTemplates.load();
        h.switch();
        const select = h.w.document.getElementById('templateSelect');
        assert.equal(select.disabled, true);
        assert.equal(select.options.length, 1);
        assert.equal(h.w.document.getElementById('saveTemplateBtn').disabled, true);
        wait.resolve(response(200, templates));
        await old;
        assert.equal(select.options.length, 1);
        assert.equal(h.w.document.getElementById('bookingNotes').value, 'Untouched');
        assert.match(h.w.document.getElementById('bookingTemplateAvailability').textContent, /недоступний/);
    } finally { h.close(); }
});

test('template application revalidates before any field change; same-session denial never applies cached data or use writes', async () => {
    const h = await templateSetup();
    try {
        const w = h.w;
        let calls = [];
        w.fetch = async (url, options) => { calls.push([url, options?.method || 'GET']); return response(200, templates); };
        await w.BookingTemplates.load();
        const wait = deferred();
        w.fetch = (url, options) => { calls.push([url, options?.method || 'GET']); return wait.promise; };
        const select = w.document.getElementById('templateSelect');
        select.value = '1';
        select.dispatchEvent(new w.Event('change'));
        assert.equal(w.document.getElementById('bookingNotes').value, 'Untouched');
        wait.resolve(response(403, { code: 'booking_templates_not_migrated', message: 'Synthetic access revoked' }));
        await settle();
        assert.equal(w.document.getElementById('bookingNotes').value, 'Untouched');
        assert.equal(calls.filter(call => call[1] === 'POST').length, 0);
        assert.equal(select.disabled, true);
        assert.match(w.document.getElementById('bookingTemplateAvailability').textContent, /Synthetic access revoked/);
    } finally { h.close(); }
});

test('fresh compatibility templates still apply and suspended save cannot write after switching business', async () => {
    const h = await templateSetup();
    try {
        const calls = [];
        h.w.fetch = async (url, options) => { calls.push([url, options]); return response(200, templates); };
        await h.w.BookingTemplates.load();
        const select = h.w.document.getElementById('templateSelect');
        select.value = '1'; select.dispatchEvent(new h.w.Event('change'));
        await settle();
        assert.equal(h.w.document.getElementById('bookingNotes').value, 'Private legacy note');
        assert.equal(calls.at(-1)[0], '/api/booking-templates/1/use');
        assert.equal(calls.at(-1)[1].headers['X-Business-Context'], 'event_genix');
        const prompt = deferred();
        h.w.promptModal = () => prompt.promise;
        const saving = h.w.BookingTemplates.save();
        h.switch(); prompt.resolve('Late synthetic template'); await saving;
        assert.equal(calls.filter(([url, options]) => url === '/api/booking-templates' && options?.method === 'POST').length, 0);
    } finally { h.close(); }
});

test('a successful template GET followed by denied use leaves every form field and success notice untouched', async () => {
    const h = await templateSetup();
    try {
        const notices = [];
        h.w.showNotification = (...args) => notices.push(args);
        const calls = [];
        h.w.fetch = async (url, options) => {
            calls.push(url);
            return options?.method === 'POST'
                ? response(403, { code: 'booking_templates_not_migrated', message: 'Use denied' })
                : response(200, templates);
        };
        await h.w.BookingTemplates.load();
        const select = h.w.document.getElementById('templateSelect');
        select.value = '1'; select.dispatchEvent(new h.w.Event('change')); await settle();
        assert.equal(calls.at(-1), '/api/booking-templates/1/use');
        assert.equal(h.w.document.getElementById('bookingNotes').value, 'Untouched');
        assert.equal(notices.length, 0);
        assert.equal(select.disabled, true);
        assert.match(h.w.document.getElementById('bookingTemplateAvailability').textContent, /Use denied/);
    } finally { h.close(); }
});

test('designs legacy 403 presents unavailable without erasing the session or redirecting', async () => {
    const h = await setup();
    try {
        const w = h.w;
        w.localStorage.setItem('pzp_token', 'synthetic-session');
        let calls = 0;
        w.fetch = async () => { calls++; return response(403, { code: 'catalogs_not_migrated', message: 'Catalog isolation pending' }); };
        w.eval(fragment('js/designs-page.js', 'function authHeaders(', 'async function loadDesigns('));
        await assert.rejects(w.apiFetch('/api/catalogs/definitions'), error => error.code === 'catalogs_not_migrated');
        assert.equal(w.localStorage.getItem('pzp_token'), 'synthetic-session');
        assert.equal(w.location.pathname, '/designs');
        await assert.rejects(w.apiFetch('/api/catalogs/definitions'));
        assert.equal(calls, 1);
    } finally { h.close(); }
});

test('designs rejects JSON delivered after a business switch, even when headers arrived earlier', async () => {
    const h = await setup();
    try {
        const delayedBody = deferred();
        h.w.fetch = async () => ({ status: 200, ok: true, json: () => delayedBody.promise });
        h.w.eval(fragment('js/designs-page.js', 'function authHeaders(', 'async function loadDesigns('));
        const res = await h.w.apiFetch('/api/catalogs/definitions');
        const body = res.json();
        h.switch(); delayedBody.resolve({ catalogs: [{ name: 'Must not appear' }] });
        await assert.rejects(body, /Бізнес змінився/);
    } finally { h.close(); }
});

test('catalog widget drops late definitions and closes controls on business change', async () => {
    const h = await setup('<select id="catCatalogId"></select><div id="recentCatalogItems"></div><button id="publishBtn"></button>');
    try {
        h.w.eval(read('js/catalogs.js'));
        const old = deferred(); let calls = 0;
        h.w.apiCall = () => { calls++; return old.promise; };
        const load = h.w.loadCatalogDefinitions();
        h.switch();
        old.resolve({ catalogs: [{ id: 1, name: 'Private catalog', emoji: '' }] }); await load;
        assert.equal(h.w.document.getElementById('catCatalogId').disabled, true);
        assert.doesNotMatch(h.w.document.body.textContent, /Private catalog/);
        assert.equal(h.w.document.getElementById('publishBtn').disabled, true);
        h.w.openAddCatalogItem();
        assert.equal(calls, 1);
    } finally { h.close(); }
});

test('catalog widget reloads when a delayed compatibility profile becomes ready and refuses in-flight same-scope denial', async () => {
    const h = await setup('<select id="catCatalogId"></select><div id="recentCatalogItems"></div><button id="publishBtn"></button>');
    try {
        h.w.fixtureProfile.accessContext.status = 'unavailable';
        h.w.eval(read('js/catalogs.js'));
        let calls = 0;
        h.w.apiCall = async () => { calls++; return { catalogs: [{ id: 'fixture', name: 'Allowed catalog', emoji: '' }] }; };
        await h.w.loadCatalogDefinitions();
        assert.equal(calls, 0);
        h.w.fixtureProfile.accessContext.status = 'ready';
        h.w.dispatchEvent(new h.w.CustomEvent('crmBusinessProfileChanged')); await settle();
        assert.equal(h.w.document.getElementById('catCatalogId').disabled, false);
        assert.match(h.w.document.body.textContent, /Allowed catalog/);
        const late = deferred(); h.w.apiCall = () => late.promise;
        const pending = h.w.catalogSurfaceCall('GET', '/catalogs/image-job/fixture');
        h.w.noteLegacyBusinessSurfaceUnavailable('catalogs', { code: 'catalogs_not_migrated', message: 'Denied elsewhere' });
        late.resolve({ status: 'done', imageUrl: 'private.png' });
        await assert.rejects(pending, error => error.code === 'catalogs_not_migrated');
        assert.equal(h.w.document.getElementById('catCatalogId').disabled, true);
        assert.equal(h.w.document.getElementById('publishBtn').disabled, true);
        assert.doesNotMatch(h.w.document.body.textContent, /Allowed catalog/);
    } finally { h.close(); }
});

test('mixed product catalog response keeps scoped graduation count and constructor while hiding legacy entries', async () => {
    const h = await setup('<div id="catalogsGrid"></div>');
    try {
        const w = h.w;
        h.switch('event_genix', 'membership');
        w.escapeHtml = value => String(value || '');
        w.isParkProductsContext = () => true;
        w.productBusinessScope = () => w.fixtureScope;
        w.getPermissionLifecycle = () => ({ status: 'ready' });
        w.canAccessPage = () => true;
        w.getCatalogStatusLabel = () => 'Ready';
        w.apiCall = async () => [{ id: 1 }, { id: 2 }];
        w.apiGetProductCatalogs = async () => ({ catalogs: [{ id: 'graduation', title: 'Scoped graduation', href: '/designs#catalog-graduation' },
            { id: 'global', title: 'Private global catalog' }], legacyCatalogs: { available: false, code: 'catalogs_not_migrated', message: 'Shared catalogs unavailable' } });
        w.eval('var productCatalogRequest=0, productCatalogs=[], graduationCatalogPackageCount=null, catalogEntriesLoaded=false, productLegacyCatalogAvailability=null, productCatalogContext=null;');
        w.eval(fragment('js/programs-page.js', 'async function loadCatalogEntries()', '// PRODUCT FORM'));
        await w.loadCatalogEntries();
        assert.match(w.document.body.textContent, /недоступний/);
        assert.match(w.document.body.textContent, /Scoped graduation/);
        assert.match(w.document.body.textContent, /Пакетів: 2/);
        assert.doesNotMatch(w.document.body.textContent, /Private global catalog/);
        assert.ok(w.document.querySelector('a[href="/graduation"]'));
    } finally { h.close(); }
});

test('graduation viewer remains usable while legacy catalogs are unavailable; switching clears the viewer', async () => {
    const h = await setup(read('designs.html'));
    try {
        h.switch('event_genix', 'membership');
        const w = h.w;
        const calls = [];
        w.apiFetch = async url => { calls.push(url); return response(200, [{ name: 'Scoped package A', services: [] }, { name: 'Scoped package B', services: [] }]); };
        w.buildCatalogPageHtml = row => `<p>${row.name}</p>`;
        w.buildAutoPageHtml = () => { throw Error('Legacy renderer must not execute'); };
        w.eval(fragment('js/designs-page.js', 'let catalogPackages =', 'function buildCatalogPageHtml('));
        await w.openCatalog('global');
        assert.equal(calls.length, 0);
        assert.match(w.document.getElementById('catalogPages').textContent, /недоступний/);
        await w.openCatalog('graduation');
        assert.match(w.document.getElementById('catalogPages').textContent, /Scoped package A/);
        w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight' }));
        assert.match(w.document.getElementById('catalogPages').textContent, /Scoped package B/);
        h.switch();
        assert.doesNotMatch(w.document.getElementById('catalogPages').textContent, /Scoped package/);
    } finally { h.close(); }
});

test('recurring controls cannot open or submit without availability and dynamic detail buttons become disabled', async () => {
    const h = await setup('<div id="bookingDetails"></div><div id="recurringModal" class="hidden"><form id="recurringForm"><input id="recurringBookingId"><input id="recurringEndDate"><select id="recurringPattern"><option value="weekly">Weekly</option></select><div id="recurringDaysSection"></div><button type="submit">Create</button></form></div>');
    try {
        const w = h.w;
        let reads = 0;
        w.getBookingsForDate = async () => { reads++; return [{ id: 'fixture', date: '2026-09-12' }]; };
        w.getBookingPackageFromBooking = () => null;
        w.formatDate = () => '2026-12-12';
        w.closeAllModals = () => {};
        w.eval(fragment('js/booking.js', 'let recurringSourceContext', '// v30.3: BULK OPERATIONS'));
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await w.showRecurringModal('fixture');
        assert.equal(w.document.getElementById('recurringModal').classList.contains('hidden'), false);
        h.switch();
        assert.equal(w.document.getElementById('recurringModal').classList.contains('hidden'), true);
        assert.equal(w.document.getElementById('recurringBookingId').value, '');
        await w.showRecurringModal('fixture');
        w.document.getElementById('recurringForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await settle();
        assert.equal(reads, 1);
        w.document.getElementById('bookingDetails').innerHTML = '<button onclick="showRecurringModal(\'fixture\')">Recurring</button>';
        await settle();
        assert.equal(w.document.querySelector('#bookingDetails button').disabled, true);
        assert.equal(w.document.querySelector('#bookingDetails button').getAttribute('aria-disabled'), 'true');
    } finally { h.close(); }
});

test('legacy inline catalog cleanup cancels owned polling, drops generated URLs, and preserves the graduation card', async () => {
    const h = await setup('<div id="catalogList"><div class="catalog-card" data-catalog="graduation">Graduation</div><div class="catalog-card" data-catalog="private">Private</div></div><div id="dynamicCatalogCards"></div><div id="inlineCatalogView">Private pages</div>');
    try {
        const w = h.w;
        const stopped = [];
        w.clearInterval = id => stopped.push(id);
        w.eval(fragment('designs.html', 'var legacyCatalogUiGeneration', 'async function loadDynamicCatalogCards()'));
        w.legacyCatalogPollTimers.add(123);
        w._refGenUrl = 'private-reference.png'; w._imgGenUrl = 'private-generated.png';
        h.switch();
        assert.deepEqual(stopped, [123]);
        assert.equal(w._refGenUrl, null); assert.equal(w._imgGenUrl, null);
        assert.ok(w.document.querySelector('[data-catalog="graduation"]'));
        assert.equal(w.document.querySelector('[data-catalog="private"]'), null);
        assert.equal(w.document.getElementById('inlineCatalogView').textContent, '');
    } finally { h.close(); }
});
