#!/usr/bin/env node
'use strict';

// Browser smoke: the conversation list, the new-channel form and member selection on phones, a tablet and a computer.
// All API calls are answered from an in-memory fixture: nothing here talks to a real chat or a real person.
// CHAT_LIST_ENGINE=webkit runs the same checks in Safari's engine (an emulation, not a physical phone).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_LIST_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_LIST_SHOT_DIR || '';
const ENGINE = process.env.CHAT_LIST_ENGINE || 'chromium';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const VIEWPORTS = [
    { name: 'phone-320', viewport: { width: 320, height: 568 }, hasTouch: true },
    { name: 'phone-390', viewport: { width: 390, height: 844 }, hasTouch: true },
    { name: 'tablet-1024', viewport: { width: 1024, height: 768 }, hasTouch: true },
    { name: 'desktop-1920', viewport: { width: 1920, height: 1080 }, hasTouch: false }
];

const USER = {
    id: 905, username: 'chat.list.qa', name: 'Chat List QA', role: 'admin',
    businessContexts: ['event_genix'], business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix', default_business_context: 'event_genix',
    activeBusinessContext: 'event_genix',
    pageAllowlist: ['/chat'], page_allowlist: ['/chat']
};
const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role, roles: [USER.role], pageAllowlist: ['/chat'], actionAllowlist: [], actionDenylist: [],
        pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
    };
})();
const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix',
    activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { chat: true } } }]
};
const person = (id, displayName) => ({ id, userId: id, username: `user${id}`, name: displayName, displayName });
const PEOPLE = [person(905, 'Chat List QA'), ...['Анна Кухар', 'Арсен Кухар', 'Алла Офіціант', 'Андрій Аніматор', 'Аліна Аніматор', 'Артем Касир',
    'Антон Охоронець', 'Анжела Адміністратор', 'Олександра-Вікторія Тестова-Довгопрізвищенко', 'Борис Технік'].map((name, i) => person(20 + i, name))];
const DEPARTMENTS = [
    { key: 'animators', label: 'Аніматори', parentKey: null, userIds: [23, 24] },
    { key: 'cafe', label: 'Кафе', parentKey: null, userIds: [20, 21, 22] },
    { key: 'cafe/kitchen', label: 'Кухня', parentKey: 'cafe', userIds: [20, 21] },
    { key: 'cafe/waiters', label: 'Офіціанти', parentKey: 'cafe', userIds: [22] }
];

function requirePlaywright() {
    try {
        return require('playwright');
    } catch (error) {
        for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
            const normalized = entry.replace(/[\\/]+$/, '');
            if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
            const packageDir = path.join(path.dirname(normalized), 'playwright');
            if (fs.existsSync(packageDir)) return require(packageDir);
        }
        throw error;
    }
}

function createStaticServer() {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://fixture');
        let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (relative === 'chat') relative = 'chat.html';
        const file = path.resolve(ROOT, relative);
        if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404);
            res.end();
            return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

function json(route, payload, status = 200) {
    return route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });
}

function createState() {
    const channel = (id, name, extra = {}) => ({
        id, name, type: 'group', unreadCount: 0, memberCount: 2, isDm: false, canManage: true, listed: true, pinned: false,
        lastMessageAt: `2026-12-18T${20 - id}:00:00.000Z`, lastMessage: 'Останнє повідомлення в чаті', ...extra
    });
    return {
        channel,
        channels: [channel(1, 'Загальний'), channel(2, 'Зміна', { unreadCount: 3 }), channel(3, 'Дуже довга назва каналу на сорок символів'), channel(4, 'Кухня')],
        members: [PEOPLE[0], PEOPLE[1]],
        added: [],
        created: [],
        archived: []
    };
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const key = `${method} ${url.pathname}`;
        const channelId = Number((url.pathname.match(/^\/api\/chat\/channels\/(\d+)/) || [])[1]);
        if (key === 'POST /api/chat/channels') {
            const created = state.channel(9, request.postDataJSON().name, { lastMessageAt: '2026-12-18T21:00:00.000Z' });
            state.created.push(created.name);
            state.channels.push(created);
            return json(route, created);
        }
        if (method === 'POST' && /\/members$/.test(url.pathname)) {
            const { userId } = request.postDataJSON();
            state.added.push([channelId, userId]);
            if (channelId === 1) state.members.push(PEOPLE.find(item => item.id === userId));
            return json(route, { success: true });
        }
        if (method === 'PUT' && /\/list-pin$/.test(url.pathname)) {
            const { pinned } = request.postDataJSON();
            state.channels.find(item => item.id === channelId).pinned = pinned;
            return json(route, { pinned });
        }
        if (method === 'PATCH' && channelId) {
            state.archived.push([channelId, request.postDataJSON()]);
            state.channels = state.channels.filter(item => item.id !== channelId);
            return json(route, { success: true });
        }
        if (method !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, state.channels);
        if (url.pathname === '/api/chat/departments') return json(route, DEPARTMENTS);
        if (url.pathname === '/api/chat/users') return json(route, PEOPLE);
        if (/\/members$/.test(url.pathname)) return json(route, state.members);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

async function openDrawer(page) {
    if (await page.locator('#chatToggleSidebar').isVisible()) {
        await page.click('#chatToggleSidebar');
        await page.waitForFunction(() => {
            const el = document.getElementById('chatSidebar');
            return el.classList.contains('open') && el.getAnimations().every(a => a.playState !== 'running');
        });
    }
}

const headerName = page => page.textContent('#chatHeaderName');
const listed = page => page.locator('#chatChannelsList .chat-channel-item').evaluateAll(rows => rows.map(row => Number(row.dataset.channelId)));

async function checkList(page, name) {
    await openDrawer(page);
    await shot(page, `${ENGINE}-${name}-list`);
    const report = await page.evaluate(() => {
        const sidebar = document.getElementById('chatSidebar').getBoundingClientRect();
        const button = document.getElementById('chatNewChannel');
        const box = button.getBoundingClientRect();
        return {
            label: button.innerText.trim(),
            labelInside: box.left >= sidebar.left && box.right <= sidebar.right && box.height > 0 && button.scrollWidth <= button.clientWidth,
            titleOverlap: (() => {
                const range = document.createRange();
                range.selectNodeContents(document.querySelector('.chat-sidebar-title'));
                const title = range.getBoundingClientRect();
                const actions = document.querySelector('.chat-sidebar-top-actions').getBoundingClientRect();
                return title.right > actions.left && title.bottom > actions.top && title.top < actions.bottom;
            })(),
            rows: Array.from(document.querySelectorAll('#chatChannelsList .chat-channel-item')).map(row => {
                const r = row.getBoundingClientRect();
                return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, border: parseFloat(getComputedStyle(row).borderTopWidth) };
            })
        };
    });
    const dm = page.getByRole('button', { name: 'Новий діалог', exact: true });
    const dmBox = await dm.boundingBox();
    assert.ok(dmBox && dmBox.height >= 44 && dmBox.width >= 44, name + ': visible dialog button');
    assert.ok(await dm.evaluate(el => el.scrollWidth <= el.clientWidth), name + ': dialog label fits');
    assert.equal(report.label, 'Новий канал');
    assert.ok(report.labelInside, `${name}: «Новий канал» does not fit`);
    assert.equal(report.titleOverlap, false, `${name}: the buttons cover the title`);
    assert.equal(report.rows.length, 4);
    for (const row of report.rows) {
        assert.ok(row.bottom - row.top >= 60, `${name}: a row is only ${row.bottom - row.top}px high`);
        assert.ok(row.border >= 1, `${name}: a row has no border`);
    }

    // A click between two rows, or right beside a row, opens nothing.
    const before = await headerName(page);
    for (let i = 1; i < report.rows.length; i++) {
        // The labelled actions leave fewer visible rows on short phones. Bring each gap
        // into the list viewport before hit-testing it, never click the footer below it.
        const [above, below] = await page.locator('#chatChannelsList .chat-channel-item').evaluateAll((rows, index) => {
            rows[index].scrollIntoView({ block: 'nearest', behavior: 'instant' });
            return rows.slice(index - 1, index + 1).map(row => row.getBoundingClientRect().toJSON());
        }, i);
        assert.ok(below.top - above.bottom >= 4, `${name}: no gap between rows`);
        await page.mouse.click((above.left + above.right) / 2, (above.bottom + below.top) / 2);
        await page.mouse.click(above.left - 3, (above.top + above.bottom) / 2);
    }
    assert.equal(await headerName(page), before, `${name}: a click beside a row opened a chat`);

    await page.click('[data-channel-id="4"] .chat-channel-pin');
    await page.waitForFunction(() => document.querySelector('#chatChannelsList .chat-channel-item').dataset.channelId === '4');
    assert.equal(await headerName(page), before, `${name}: the pin opened the chat`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatChannelsList .chat-channel-item', { state: 'attached' });
    assert.deepEqual(await listed(page), [4, 1, 2, 3], `${name}: the pin is lost after a reload`);
}

async function assertPicker(page, listId, name) {
    await page.locator(`#${listId}`).scrollIntoViewIfNeeded();
    const report = await page.evaluate(id => {
        const list = document.getElementById(id);
        const modal = list.closest('.chat-modal');
        const box = list.getBoundingClientRect();
        const dialog = modal.getBoundingClientRect();
        const rows = Array.from(list.querySelectorAll('.chat-member-option')).map(row => row.getBoundingClientRect());
        return {
            visible: rows.filter(r => r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.top >= 0 && r.bottom <= innerHeight).length,
            low: rows.filter(r => r.height < 43.5).length,
            sideways: modal.scrollWidth - modal.clientWidth,
            inside: dialog.left >= 0 && dialog.right <= innerWidth && dialog.top >= 0 && dialog.bottom <= innerHeight,
            smallButtons: Array.from(modal.querySelectorAll('.chat-member-picker button')).filter(el => el.getClientRects().length && el.getBoundingClientRect().height < 43.5).length
        };
    }, listId);
    assert.ok(report.visible >= 6, `${name}: only ${report.visible} people are visible`);
    assert.equal(report.low, 0, `${name}: rows lower than 44px`);
    assert.equal(report.smallButtons, 0, `${name}: buttons lower than 44px`);
    assert.ok(report.sideways <= 0, `${name}: the dialog scrolls sideways`);
    assert.ok(report.inside, `${name}: the dialog leaves the screen`);
}

async function checkNewChannel(page, state, name) {
    await openDrawer(page);
    await page.click('#chatNewChannel');
    await page.waitForSelector('#chatNewChannelMemberList .chat-member-option');
    await page.click('#chatNewChannelCreate');
    assert.equal(await page.textContent('#chatNewChannelNameHint'), 'Введи назву каналу');
    assert.deepEqual(state.created, []);
    await shot(page, `${ENGINE}-${name}-empty-name`);
    await page.locator('#chatNewChannelName').pressSequentially('я'.repeat(43));
    assert.equal((await page.inputValue('#chatNewChannelName')).length, 40);
    assert.equal(await page.textContent('#chatNewChannelNameCount'), '40 з 40');
    assert.equal(await page.textContent('#chatNewChannelNameHint'), '');
    await page.fill('#chatNewChannelName', 'Нова команда');
    assert.equal(await page.textContent('#chatNewChannelNameCount'), '12 з 40');

    await page.fill('#chatNewChannelMemberSearch', 'а');
    await page.click('#chatNewChannelMemberList .chat-member-option >> nth=2');
    await assertPicker(page, 'chatNewChannelMemberList', `${name} new channel`);
    await shot(page, `${ENGINE}-${name}-people`);
    await page.click('#chatNewChannelMembers [data-pick="clear"]');
    await page.click('#chatNewChannelMembers [data-pick="departments"]');
    await page.waitForSelector('#chatNewChannelMembers [data-department="cafe/kitchen"]');
    await shot(page, `${ENGINE}-${name}-departments`);
    await page.click('#chatNewChannelMembers [data-department="cafe/kitchen"]');
    assert.deepEqual(await page.locator('#chatNewChannelMemberList [aria-checked="true"] .chat-member-option-name').allTextContents(), ['Анна Кухар', 'Арсен Кухар']);
    await page.click('#chatNewChannelCreate');
    await page.waitForFunction(() => document.getElementById('chatHeaderName').textContent.includes('Нова команда'));
    assert.deepEqual(state.created, ['Нова команда']);
    assert.deepEqual(state.added, [[9, 20], [9, 21]]);
}

async function openMembers(page) {
    if (await page.locator('#chatInfoBtn').isVisible()) await page.click('#chatInfoBtn');
    else {
        await page.click('#chatMoreBtn');
        await page.click('.chat-more-menu button:has-text("Учасники")');
    }
    await page.waitForSelector('#chatAddMemberBtn');
}

async function checkMembersAndArchive(page, state, name) {
    state.added.length = 0;
    await openDrawer(page);
    await page.click('#chatChannelsList .chat-channel-item[data-channel-id="1"]');
    await page.waitForFunction(() => document.getElementById('chatHeaderName').textContent.includes('Загальний'));
    await openMembers(page);
    assert.equal(await page.textContent('#_infoPanelNameCount'), '9 з 40');
    await page.click('#chatAddMemberBtn');
    await page.waitForSelector('#chatAddMemberList .chat-member-option');
    await page.click('#chatAddMemberPicker [data-pick="all"]');
    await assertPicker(page, 'chatAddMemberList', `${name} members`);
    await shot(page, `${ENGINE}-${name}-add-all`);
    assert.equal(await page.textContent('#chatAddMemberSubmit'), 'Додати: 9');
    await page.click('#chatAddMemberSubmit');
    await page.waitForSelector('#chatAddMemberOverlay', { state: 'hidden' });
    assert.deepEqual(state.added.map(([, userId]) => userId), [21, 22, 23, 24, 25, 26, 27, 28, 29]);

    await page.waitForFunction(() => document.getElementById('chatHeaderDesc').textContent.startsWith('11 '));
    await page.locator('#_infoPanelArchiveHint').scrollIntoViewIfNeeded();
    await shot(page, `${ENGINE}-${name}-archive-button`);
    await page.click('#_infoPanelArchive');
    await page.getByText('канал можна буде відновити').waitFor();
    await shot(page, `${ENGINE}-${name}-archive-confirm`);
    await page.locator('button:visible', { hasText: /^Архівувати$/ }).last().click();
    await page.waitForFunction(() => !document.querySelector('#chatChannelsList [data-channel-id="1"]'));
    assert.deepEqual(state.archived, [[1, { isArchived: true }]]);
}

async function run() {
    const playwright = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await playwright[ENGINE].launch({ headless: HEADLESS });
    try {
        for (const { name, viewport, hasTouch } of VIEWPORTS) {
            const state = createState();
            const context = await browser.newContext({ viewport, hasTouch, locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block' });
            await installRoutes(context, baseUrl, state);
            await context.addInitScript(user => {
                localStorage.setItem('pzp_token', 'fixture');
                localStorage.setItem('pzp_current_user', JSON.stringify(user));
            }, USER);
            const page = await context.newPage();
            page.setDefaultTimeout(20000);
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(`${baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#chatInput:not([disabled])');
            await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
            try {
                await checkList(page, name);
                await page.waitForSelector('#chatInput:not([disabled])');
                await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
                await checkNewChannel(page, state, name);
                await checkMembersAndArchive(page, state, name);
            } catch (error) {
                await shot(page, `FAIL-${ENGINE}-${name}`);
                throw error;
            }
            assert.deepEqual(errors, [], `${name}: page errors`);
            await context.close();
            console.log(`[chat-list-members] ${ENGINE} ${name}: ok`);
        }
    } finally {
        await browser.close();
        server.close();
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
