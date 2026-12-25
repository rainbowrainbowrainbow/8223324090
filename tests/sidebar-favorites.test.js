'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MAX_FAVORITES, getFavorites, normalizeHrefs, saveFavorites } = require('../services/sidebarFavorites');
const { getPosition } = require('../services/sidebarPosition');
const { getTiles, normalizeTiles, saveTiles } = require('../services/sidebarTiles');

const source = fs.readFileSync(path.join(__dirname, '../js/components/sidebar.js'), 'utf8');

// Minimal in-memory stand-in for the user_sidebar_favorites and user_sidebar_tiles tables.
function fakePool() {
    const rows = new Map();
    const tiles = new Map();
    const statements = [];
    const db = {
        rows,
        tiles,
        statements,
        async query(sql, params = []) {
            const text = sql.trim();
            if (text.includes('user_sidebar_tiles')) {
                if (text.startsWith('INSERT')) tiles.set(params[0], JSON.parse(params[1]));
                return { rows: tiles.has(params[0]) ? [{ tiles: tiles.get(params[0]) }] : [] };
            }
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
    const page = { online, preview: false, business: 'event_genix', renders: 0, tileChanges: 0, captions: 0, position: undefined, requests, timers, storage };
    const context = vm.createContext({
        console, URL, Set, Map, JSON, Date, Number, Boolean, Array, encodeURIComponent,
        localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
        window: { CrmBusinessContext: { current: () => page.business }, dispatchEvent: () => { page.tileChanges += 1; } },
        CustomEvent: class {}, _syncFocusDeckAccess: () => {},
        TILES_STORAGE_PREFIX: 'eg_sidebar_tiles_v1', SIDEBAR_TILES: ['tasks', 'overdue', 'alerts', 'leads'].map(key => ({ key })),
        document: { getElementById: () => ({ id: 'sidebarLinks' }), querySelector: () => null },
        setTimeout: callback => timers.push(callback), clearTimeout: () => { timers.length = 0; },
        _state: { favoritesEditing: false },
        POSITION_STORAGE_PREFIX: 'eg_sidebar_position_v1', _hydrateCommandDeckUser: () => { page.captions += 1; },
        FAVORITES_STORAGE_PREFIX: 'eg_sidebar_favorites_v4', FAVORITES_PUSH_DELAY_MS: 400, FAVORITES_SYNC_INTERVAL_MS: 60000,
        _getCurrentSidebarUser: () => ({ id: 7 }), _getSidebarActiveRole: () => 'manager', _sidebarAuthHeaders: () => ({}),
        _useRoleQuickAccessDefaults: () => page.preview,
        _isAuthenticatedSidebarRuntimeReady: () => true,
        _getSelectableExtraMenuItems: () => access.map(href => ({ href })),
        FAVORITES_LIMIT: 7,
        _getStartingFavorites: () => (legacy || ['/tasks', '/chat']).filter(href => access.includes(href)).map(href => ({ href })),
        _hasSavedExtraMenuSelection: () => legacy !== null, _getSavedExtraMenuHrefs: () => legacy || [],
        _isSidebarTimelineItem: item => item.href === '/', render: () => { page.renders += 1; },
        fetch: async (url, options = {}) => {
            if (!page.online) throw new Error('offline');
            const business = new URLSearchParams(url.split('?')[1]).get('businessContext');
            requests.push({ method: options.method || 'GET', business });
            const reply = body => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify({ success: true, ...body })) });
            if (url.includes('/tiles?')) return reply({ tiles: await saveTiles(pool, 7, JSON.parse(options.body).tiles) });
            const favorites = options.method === 'PUT'
                ? await saveFavorites(pool, 7, business, JSON.parse(options.body))
                : await getFavorites(pool, 7, business);
            return reply(options.method === 'PUT' ? { favorites } : { favorites, tiles: await getTiles(pool, 7), position: page.position });
        }
    });
    vm.runInContext(source.slice(start, end), context);
    page.sync = () => context._syncFavorites();
    page.tiles = () => [...context._readTiles()];
    page.saveTile = (key, enabled) => context.saveTile(key, enabled);
    page.toggle = href => context._toggleFavorite(href);
    page.shown = () => [...context._getExtraMenuModel('manager').items].map(item => item.href);
    page.position = undefined;
    page.caption = () => context._readPosition()?.position;
    page.record = () => JSON.parse(storage.get(`eg_sidebar_favorites_v4:7:${page.business}`) || 'null');
    page.expire = () => storage.set(`eg_sidebar_favorites_v4:7:${page.business}`, JSON.stringify({ ...page.record(), checkedAt: 0 }));
    page.flush = async () => { const due = timers.splice(0); for (const run of due) run(); await new Promise(resolve => setImmediate(resolve)); };
    return page;
}

test('the position from the employee card comes with the menu and survives an answer without it', async () => {
    const page = browser(fakePool());
    page.position = 'Керівник парку';
    await page.sync();
    assert.equal(page.caption(), 'Керівник парку');
    assert.equal(page.captions, 1, 'the caption under the name is drawn again once');
    page.position = undefined;
    page.expire();
    page.storage.set('eg_sidebar_position_v1:7', JSON.stringify({ position: 'Керівник парку', checkedAt: 0 }));
    await page.sync();
    assert.equal(page.caption(), 'Керівник парку', 'the server could not read it: the known caption stays');
    page.position = '';
    page.expire();
    await page.sync();
    assert.equal(page.caption(), '', 'no position in the card any more');
});

test('the position is read from the active employee card of the person', async () => {
    const queries = [];
    const answer = rows => ({ query: async (sql, params) => { queries.push({ sql, params }); return { rows }; } });
    assert.equal(await getPosition(answer([{ position: ' Аніматор ' }]), 7), 'Аніматор');
    assert.equal(await getPosition(answer([]), 7), null);
    assert.deepEqual(queries[0].params, [7]);
    assert.match(queries[0].sql, /employee_profiles[\s\S]*staff/);
});

test('menu counters are off for everyone until the person switches one on', async () => {
    const pool = fakePool();
    assert.deepEqual(await getTiles(pool, 7), []);
    assert.deepEqual(await saveTiles(pool, 7, ['leads', 'overdue', 'leads']), ['overdue', 'leads']);
    assert.deepEqual(await getTiles(pool, 7), ['overdue', 'leads']);
    assert.deepEqual(await getTiles(pool, 8), [], 'another person has their own choice');
    for (const bad of [null, 'tasks', ['salary'], [{ key: 'tasks' }]]) {
        assert.throws(() => normalizeTiles(bad), { statusCode: 400, code: 'SIDEBAR_TILES_INVALID' });
    }
    const deck = source.slice(source.indexOf('id="sidebarFocusDeck"'), source.indexOf('id="focusChipFunnelLabel"'));
    assert.equal((deck.match(/class="sbn-counter"[^>]* hidden>/g) || []).length, 4, 'no counter flashes before the choice is known');
});

test('a counter switched on here is switched on on the other device', async () => {
    const pool = fakePool();
    const computer = browser(pool);
    await computer.sync();
    assert.deepEqual(computer.tiles(), []);
    await computer.saveTile('overdue', true);
    assert.deepEqual(computer.tiles(), ['overdue']);

    const phone = browser(pool);
    await phone.sync();
    assert.deepEqual(phone.tiles(), ['overdue']);
    assert.equal(phone.tileChanges, 1, 'an open profile page is told to redraw its switches');
});

test('a counter that could not be saved goes back and the page hears about it', async () => {
    const pool = fakePool();
    const computer = browser(pool);
    await computer.saveTile('tasks', true);
    computer.online = false;
    await assert.rejects(computer.saveTile('leads', true), /offline/);
    assert.deepEqual(computer.tiles(), ['tasks']);
    computer.online = true;
    await computer.saveTile('tasks', false);
    assert.deepEqual(await getTiles(pool, 7), []);
});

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
