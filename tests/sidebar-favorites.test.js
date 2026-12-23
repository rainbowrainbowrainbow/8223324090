'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MAX_FAVORITES, getFavorites, normalizeHrefs, saveFavorites } = require('../services/sidebarFavorites');

const source = fs.readFileSync(path.join(__dirname, '../js/components/sidebar.js'), 'utf8');

// Minimal in-memory stand-in for the user_sidebar_favorites table.
function fakePool() {
    const rows = new Map();
    const statements = [];
    const db = {
        rows,
        statements,
        async query(sql, params = []) {
            const text = sql.trim();
            statements.push(text.split(/\s+/)[0]);
            const key = `${params[0]}:${params[1]}`;
            const row = rows.get(key);
            if (text.startsWith('INSERT') && text.includes('DO NOTHING')) {
                if (!row) rows.set(key, { hrefs: [], source: 'import' });
                return { rows: [] };
            }
            if (text.startsWith('INSERT')) {
                rows.set(key, { hrefs: JSON.parse(params[2]), source: 'manual' });
                return { rows: [rows.get(key)] };
            }
            if (text.startsWith('UPDATE')) {
                row.hrefs = JSON.parse(params[2]);
                return { rows: [row] };
            }
            return { rows: text.startsWith('SELECT') && row ? [row] : [] };
        },
        async connect() { return { query: db.query, release() {} }; }
    };
    return db;
}

test('favorites accept only ordered unique page paths and web links', () => {
    assert.deepEqual(normalizeHrefs(['/tasks', ' /chat ', '/tasks', 'https://example.com/a']), ['/tasks', '/chat', 'https://example.com/a']);
    for (const bad of ['javascript:alert(1)', '//evil.example', '/\\evil.example', 'tasks', '', 'https://', `/${'a'.repeat(500)}`]) {
        assert.throws(() => normalizeHrefs([bad]), { statusCode: 400 }, bad);
    }
    assert.throws(() => normalizeHrefs('/tasks'), { statusCode: 400 });
    assert.throws(() => normalizeHrefs([{ href: '/tasks' }]), { statusCode: 400 });
    assert.throws(() => normalizeHrefs(Array.from({ length: MAX_FAVORITES + 1 }, (_, i) => `/p${i}`)), { code: 'SIDEBAR_FAVORITES_LIMIT' });
});

test('imports from several browsers add up until the first edit by hand', async () => {
    const pool = fakePool();
    assert.equal(await getFavorites(pool, 7, 'event_genix'), null);
    await saveFavorites(pool, 7, 'event_genix', { source: 'import', hrefs: ['/tasks', '/chat'] });
    const merged = await saveFavorites(pool, 7, 'event_genix', { source: 'import', hrefs: ['/staff', '/chat'] });
    assert.deepEqual(merged, { hrefs: ['/tasks', '/chat', '/staff'], source: 'import' });
    await saveFavorites(pool, 7, 'event_genix', { hrefs: ['/staff'] });
    const late = await saveFavorites(pool, 7, 'event_genix', { source: 'import', hrefs: ['/tasks'] });
    assert.deepEqual(late, { hrefs: ['/staff'], source: 'manual' }, 'an old browser must not bring removed pages back');
    assert.equal(await getFavorites(pool, 7, 'dar'), null, 'another business has its own list');
    assert.equal(await getFavorites(pool, 8, 'event_genix'), null, 'another person has their own list');
    await assert.rejects(saveFavorites(pool, 7, 'event_genix', { source: 'admin', hrefs: [] }), { statusCode: 400 });
});

test('a failed import is rolled back', async () => {
    const pool = fakePool();
    const connect = pool.connect;
    let released = false;
    pool.connect = async () => {
        const client = await connect();
        return {
            query: (sql, params) => sql.trim().startsWith('UPDATE') ? Promise.reject(new Error('synthetic')) : client.query(sql, params),
            release() { released = true; }
        };
    };
    await assert.rejects(saveFavorites(pool, 7, 'event_genix', { source: 'import', hrefs: ['/tasks'] }), /synthetic/);
    assert.equal(pool.statements.at(-1), 'ROLLBACK');
    assert.equal(released, true);
});

const SELECTABLE = ['/', '/tasks', '/chat', '/staff', '/training'];

// One browser: the favorites part of js/components/sidebar.js with its own localStorage.
function browser(pool, { legacy = null, online = true, access = SELECTABLE } = {}) {
    const start = source.indexOf('    // Browser copy of the favorites:');
    const end = source.indexOf('    function _getSavedProductivityHrefs(', start);
    assert.ok(start >= 0 && end > start);
    const storage = new Map([['pzp_token', 'synthetic']]);
    const requests = [];
    const timers = [];
    const page = { online, preview: false, business: 'event_genix', renders: 0, requests, timers, storage };
    const context = vm.createContext({
        console, URL, Set, Map, JSON, Date, Number, Boolean, Array, encodeURIComponent,
        localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
        window: { CrmBusinessContext: { current: () => page.business } },
        document: { getElementById: () => ({ id: 'sidebarLinks' }), querySelector: () => null },
        setTimeout: callback => timers.push(callback), clearTimeout: () => { timers.length = 0; },
        _state: { favoritesEditing: false },
        FAVORITES_STORAGE_PREFIX: 'eg_sidebar_favorites_v4', FAVORITES_PUSH_DELAY_MS: 400, FAVORITES_SYNC_INTERVAL_MS: 60000,
        _getCurrentSidebarUser: () => ({ id: 7 }), _getSidebarActiveRole: () => 'manager', _sidebarAuthHeaders: () => ({}),
        _useRoleQuickAccessDefaults: () => page.preview,
        _isAuthenticatedSidebarRuntimeReady: () => true,
        _getSelectableExtraMenuItems: () => access.map(href => ({ href })),
        _getSelectedExtraMenuHrefs: () => (legacy || ['/tasks', '/chat']).filter(href => access.includes(href)),
        _hasSavedExtraMenuSelection: () => legacy !== null, _getSavedExtraMenuHrefs: () => legacy || [],
        _isSidebarTimelineItem: item => item.href === '/', render: () => { page.renders += 1; },
        fetch: async (url, options = {}) => {
            if (!page.online) throw new Error('offline');
            const business = new URLSearchParams(url.split('?')[1]).get('businessContext');
            requests.push({ method: options.method || 'GET', business });
            const favorites = options.method === 'PUT'
                ? await saveFavorites(pool, 7, business, JSON.parse(options.body))
                : await getFavorites(pool, 7, business);
            return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify({ success: true, favorites })) };
        }
    });
    vm.runInContext(source.slice(start, end), context);
    page.sync = () => context._syncFavorites();
    page.toggle = href => context._toggleFavorite(href);
    page.shown = () => [...context._getExtraMenuModel('manager').items].map(item => item.href);
    page.record = () => JSON.parse(storage.get(`eg_sidebar_favorites_v4:7:${page.business}`) || 'null');
    page.expire = () => storage.set(`eg_sidebar_favorites_v4:7:${page.business}`, JSON.stringify({ ...page.record(), checkedAt: 0 }));
    page.flush = async () => { const due = timers.splice(0); for (const run of due) run(); await new Promise(resolve => setImmediate(resolve)); };
    return page;
}

test('the first open moves the browser list to the server, including closed pages and own links', async () => {
    const pool = fakePool();
    const computer = browser(pool, { legacy: ['/chat', '/staff', '/hr', 'https://example.com/docs'] });
    await computer.sync();
    assert.deepEqual(pool.rows.get('7:event_genix'), { hrefs: ['/chat', '/staff', '/hr', 'https://example.com/docs'], source: 'import' });
    assert.deepEqual(computer.shown(), ['/chat', '/staff']);

    const phone = browser(pool);
    await phone.sync();
    assert.deepEqual(phone.shown(), ['/chat', '/staff'], 'the phone shows the list from the computer');
    assert.equal(phone.requests.some(request => request.method === 'PUT'), false, 'defaults are not a saved list');
});

test('an edit reaches the other device and keeps pages that are closed right now', async () => {
    const pool = fakePool();
    const computer = browser(pool, { legacy: ['/chat', '/staff', '/hr'] });
    const phone = browser(pool);
    await computer.sync();
    await phone.sync();
    phone.toggle('/training');
    phone.toggle('/chat');
    await phone.flush();
    assert.deepEqual(pool.rows.get('7:event_genix'), { hrefs: ['/staff', '/training', '/hr'], source: 'manual' });
    assert.equal(phone.record().pending, false);

    await computer.sync();
    assert.deepEqual(computer.shown(), ['/chat', '/staff'], 'the server is asked at most once a minute');
    computer.expire();
    await computer.sync();
    assert.deepEqual(computer.shown(), ['/staff', '/training']);
});

test('an edit made without a connection is kept and sent later', async () => {
    const pool = fakePool();
    const phone = browser(pool, { legacy: ['/chat'] });
    await phone.sync();
    phone.online = false;
    phone.toggle('/staff');
    await phone.flush();
    assert.equal(phone.record().pending, true);
    assert.deepEqual(phone.shown(), ['/chat', '/staff']);
    phone.online = true;
    await phone.sync();
    assert.deepEqual(pool.rows.get('7:event_genix').hrefs, ['/chat', '/staff']);
    assert.equal(phone.record().pending, false);
});

test('each business has its own list and a role preview neither reads nor writes', async () => {
    const pool = fakePool();
    const computer = browser(pool);
    computer.toggle('/staff');
    await computer.flush();
    computer.business = 'dar';
    assert.deepEqual(computer.shown(), ['/tasks', '/chat']);
    await computer.sync();
    assert.deepEqual(computer.requests.map(request => request.business), ['event_genix', 'dar']);
    computer.preview = true;
    computer.toggle('/training');
    await computer.sync();
    assert.equal(computer.requests.length, 2);
    assert.equal(computer.timers.length, 0);
});
