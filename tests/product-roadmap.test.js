'use strict';

const { describe, it, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { JSDOM } = require('jsdom');
const { ROLE_HIERARCHY, resolveCapability } = require('../services/accountAccessPolicy');
const { KEY, normalizeRoadmap } = require('../services/productRoadmap');
const { validateSettingKey } = require('../services/booking');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SECRET = 'product-roadmap-test-secret';
const originalSecret = process.env.JWT_SECRET;
const MODULES = ['../db', '../middleware/auth', '../routes/roadmap', '../routes/settings', '../services/adminAudit'];
const ROLES = Object.fromEntries(ROLE_HIERARCHY.map((role, index) => [index + 1, role]));
const idOf = role => Number(Object.keys(ROLES).find(id => ROLES[id] === role));

const sample = (title = 'Перша фішка', status = 'done') => ({
    updated: '2026-12-28', version: '0.0.1',
    sections: [
        { id: 'one', title: 'Перший розділ', items: [{ title, text: 'Опис.', status, version: '0.0.1' }] },
        { id: 'two', title: 'Другий розділ', items: [{ title: 'Ще одна', text: 'Опис.', status: 'planned' }] }
    ]
});

describe('roadmap API', () => {
    let server;
    let baseUrl;
    let stored;
    let audits;

    async function query(sql, params = []) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        const answer = rows => ({ rows, rowCount: rows.length });
        const access = parkChatFixtureQuery(text, params);
        if (access) {
            if (text.includes('FROM organization_memberships om')) access.rows = access.rows.map(row => ({ ...row, role: ROLES[Number(params[0])] }));
            return access;
        }
        if (/SELECT is_active, session_revoked_at,/i.test(text)) return answer([{ is_active: true, session_revoked_at: null }]);
        if (/SELECT id, username, role, extra_roles/i.test(text)) {
            const id = Number(params[0]);
            return answer([{
                id, username: `user-${id}`, name: `User ${id}`, role: ROLES[id], extra_roles: [], page_allowlist: [], page_denylist: [],
                // A personal grant must not open the roadmap either.
                action_allowlist: ['roadmap.view', 'roadmap.manage'], action_denylist: [], business_contexts: ['event_genix'],
                default_business_context: 'event_genix', is_active: true
            }]);
        }
        if (/^SELECT value FROM settings/.test(text)) return answer(params[0] === KEY && stored ? [{ value: stored }] : []);
        if (/^INSERT INTO settings/.test(text)) { stored ||= params[1]; return answer([]); }
        if (/^UPDATE settings/.test(text)) { stored = params[1]; return answer([]); }
        return answer([]);
    }

    async function call(method, address, role, body) {
        const headers = { 'Content-Type': 'application/json' };
        if (role) headers.Authorization = `Bearer ${jwt.sign({ id: idOf(role), username: `user-${idOf(role)}`, role }, SECRET, { expiresIn: '1h' })}`;
        const response = await fetch(baseUrl + address, { method, headers, body: body && JSON.stringify(body) });
        return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json().catch(() => null) };
    }

    before(async () => {
        process.env.JWT_SECRET = SECRET;
        const mock = (modulePath, exports) => {
            const id = require.resolve(modulePath);
            require.cache[id] = { id, filename: id, loaded: true, exports };
        };
        MODULES.forEach(modulePath => delete require.cache[require.resolve(modulePath)]);
        mock('../db', { pool: { query, connect: async () => ({ query, release() {} }) } });
        mock('../services/adminAudit', { logAdminAction: (...args) => audits.push(args) });
        const app = express();
        app.use(express.json());
        app.use('/api/roadmap', require('../routes/roadmap'));
        app.use('/api', require('../middleware/auth').authenticateToken, require('../routes/settings'));
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    after(async () => {
        await new Promise(resolve => server.close(resolve));
        MODULES.forEach(modulePath => delete require.cache[require.resolve(modulePath)]);
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    });
    beforeEach(() => { stored = null; audits = []; });

    const REQUESTS = [['GET', '/api/roadmap'], ['PUT', '/api/roadmap'], ['POST', '/api/roadmap/restore']];

    it('refuses a signed-out person and every role except the creator', async () => {
        stored = JSON.stringify({ current: sample('Таємна назва'), previous: null });
        const untouched = stored;
        for (const role of [null, ...ROLE_HIERARCHY.filter(name => name !== 'creator')]) {
            for (const [method, address] of REQUESTS) {
                const answer = await call(method, address, role, method === 'PUT' ? sample() : undefined);
                assert.equal(answer.status, role ? 403 : 401, `${role} ${method} ${address}`);
                assert.doesNotMatch(JSON.stringify(answer.body), /Таємна/);
            }
        }
        assert.equal(stored, untouched);
        assert.deepEqual(audits, []);
    });

    it('stores a file, keeps the version before it and swaps them back', async () => {
        const empty = await call('GET', '/api/roadmap', 'creator');
        assert.deepEqual([empty.status, empty.body.roadmap, empty.body.hasPrevious, empty.body.canManage], [200, null, false, true]);
        assert.match(empty.cache, /no-store/);
        assert.equal((await call('POST', '/api/roadmap/restore', 'creator')).status, 409);

        await call('PUT', '/api/roadmap', 'creator', sample('Стара'));
        const second = await call('PUT', '/api/roadmap', 'creator', sample('Нова'));
        assert.deepEqual([second.body.roadmap.sections[0].items[0].title, second.body.hasPrevious], ['Нова', true]);
        await call('PUT', '/api/roadmap', 'creator', sample('Нова'));
        assert.equal(JSON.parse(stored).previous.sections[0].items[0].title, 'Стара', 'the same file twice keeps the previous version');

        const title = async () => (await call('GET', '/api/roadmap', 'creator')).body.roadmap.sections[0].items[0].title;
        await call('POST', '/api/roadmap/restore', 'creator');
        assert.equal(await title(), 'Стара');
        await call('POST', '/api/roadmap/restore', 'creator');
        assert.equal(await title(), 'Нова');
        assert.doesNotMatch(JSON.stringify(audits), /Стара|Нова/, 'the audit log does not repeat the text');
    });

    it('a wrong file changes nothing', async () => {
        await call('PUT', '/api/roadmap', 'creator', sample());
        const kept = stored;
        for (const wrong of [{}, { ...sample(), updated: '2026-02-31' }, sample('Назва', 'toString'), sample('')]) {
            const answer = await call('PUT', '/api/roadmap', 'creator', wrong);
            assert.equal(answer.status, 400);
            assert.ok(answer.body.error);
        }
        assert.equal(stored, kept);
    });

    it('the generic settings API neither returns nor overwrites the row', async () => {
        stored = JSON.stringify({ current: sample('Таємна назва'), previous: null });
        for (const role of ['creator', 'director', 'admin']) {
            const answer = await call('GET', `/api/settings/${KEY}`, role);
            assert.equal(answer.status, 403, role);
            assert.doesNotMatch(JSON.stringify(answer.body), /Таємна/);
        }
        assert.equal(validateSettingKey(KEY), false, 'POST /api/settings refuses this key');
    });
});

test('only known fields of a file are kept', () => {
    const input = sample();
    input.secret = 'x';
    input.sections[0].items[0].note = 'x';
    assert.deepEqual(normalizeRoadmap(input), sample());
});

test('the text of the roadmap is not in the public files, and the login page knows nothing of it', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'js/roadmap-data.js')), false);
    assert.doesNotMatch(read('js/roadmap.js'), /sections:\s*\[/);
    assert.doesNotMatch(read('index.html'), /roadmap|login-secret/i);
});

function sidebarPage(t, role) {
    const dom = new JSDOM('<!doctype html><button id="sidebarToggle" type="button">Меню</button><aside id="sidebarNav"><div id="sidebarLinks" class="sidebar-links"></div></aside><div id="sidebarOverlay" class="hidden"></div>',
        { url: 'https://roadmap.test/', runScripts: 'outside-only' });
    const { window } = dom;
    t.after(async () => {
        await new Promise(resolve => setTimeout(resolve, 350));
        window.close();
    });
    window.AppState = { currentUser: { id: 7, username: 'roadmap_fixture', role, roles: [role] } };
    window.RolePreview = { getPreviewRole: () => null, getEffectiveRole: () => role };
    window.resolveCapability = resolveCapability;
    window.canAccessPage = page => resolveCapability(window.AppState.currentUser, page, { type: 'page' }).allowed;
    window.CSS = { escape: String };
    window.requestAnimationFrame = () => 0;
    window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    window.eval(`${read('js/components/sidebar.js')};window.Sidebar = Sidebar;`);
    window.eval("Sidebar.render('#sidebarLinks', { refreshOperational: false })");
    window.document.getElementById('sidebarIdentityCard').click();
    return window.document.querySelector('[data-sidebar-menu="roadmap"]');
}

test('the profile menu shows the roadmap to the creator only', t => {
    assert.equal(sidebarPage(t, 'creator').hidden, false);
    for (const role of ['director', 'admin', 'animator']) assert.equal(sidebarPage(t, role).hidden, true, role);
});

test('the overlay loads, filters, reports a wrong file and closes with Back', async t => {
    const dom = new JSDOM('<!doctype html><button id="opener">Профіль</button>', { url: 'https://roadmap.test/', runScripts: 'outside-only' });
    const { window } = dom;
    const { document } = window;
    t.after(() => window.close());
    const { STATUSES } = require('../services/productRoadmap');
    const answers = [
        { status: 500, body: null },
        { status: 200, body: { success: true, statuses: STATUSES, roadmap: null, hasPrevious: false, canManage: true } },
        { status: 200, body: { success: true, statuses: STATUSES, roadmap: sample('<b>Назва</b>'), hasPrevious: true, canManage: true } }
    ];
    window.fetch = async () => {
        const { status, body } = answers.shift();
        return { ok: status === 200, status, json: async () => body };
    };
    window.eval(read('js/roadmap.js'));
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));
    const find = selector => document.querySelector(`#roadmap ${selector}`);
    const opener = document.getElementById('opener');

    window.EventGenixRoadmapView.open({ opener });
    await settle();
    assert.match(find('.rm-empty').textContent, /Не вдалося завантажити/);
    find('[data-tool="reload"]').click();
    await settle();
    assert.match(find('.rm-empty').textContent, /ще немає/);
    window.EventGenixRoadmapView.close();
    await settle();
    assert.equal(document.getElementById('roadmap'), null);
    assert.equal(document.activeElement, opener);
    assert.equal(opener.inert, false);

    window.EventGenixRoadmapView.open({ opener });
    await settle();
    assert.equal(document.querySelectorAll('.rm-sheet').length, 2);
    assert.equal(find('.rm-sheet h4 b'), null, 'text is escaped');
    find('[data-status="ready"]').click();
    assert.equal(document.querySelectorAll('.rm-sheet').length, 1);
    assert.ok(find('[data-tool="restore"]'));

    find('[data-tool="upload"]').click();
    const input = find('input[type="file"]');
    Object.defineProperty(input, 'files', { value: [{ text: async () => 'not a roadmap' }] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await settle();
    assert.match(find('.rm-tool-note').textContent, /не файл дорожньої карти/);
    assert.equal(document.querySelectorAll('.rm-sheet').length, 1, 'the map on the screen stays');

    // Larger than the server takes: said in Ukrainian, and nothing is sent (no answer is left for a request).
    const large = JSON.stringify({ ...sample('Назва'), extra: 'ї'.repeat(600 * 1024) });
    for (const file of [{ size: large.length, text: async () => large }, { size: 11 * 1024 * 1024, text: () => assert.fail('must not be read') }]) {
        find('[data-tool="upload"]').click();
        const field = find('input[type="file"]');
        Object.defineProperty(field, 'files', { value: [file] });
        field.dispatchEvent(new window.Event('change', { bubbles: true }));
        await settle();
        assert.match(find('.rm-tool-note').textContent, /Файл завеликий: карта має бути до 1 МБ/);
    }
});
