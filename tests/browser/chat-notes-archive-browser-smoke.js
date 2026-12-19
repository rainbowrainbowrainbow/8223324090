#!/usr/bin/env node
'use strict';

// Browser smoke: the «Нотатки» tab and the «Архів» panel of the chat on phones, a tablet and a computer.
// All API calls are answered from an in-memory fixture: nothing here talks to a real chat or a real person.
// CHAT_NOTES_ENGINE=webkit runs the same checks in Safari's engine (an emulation, not a physical phone).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_NOTES_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_NOTES_SHOT_DIR || '';
const ENGINE = process.env.CHAT_NOTES_ENGINE || 'chromium';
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
    { name: 'phone-landscape', viewport: { width: 844, height: 390 }, hasTouch: true },
    { name: 'tablet-768', viewport: { width: 768, height: 1024 }, hasTouch: true },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, hasTouch: false }
];
const LONG_URL = 'https://example.test/' + 'very-long-path-without-spaces-'.repeat(8) + '?a=1';

const USER = {
    id: 905, username: 'chat.notes.qa', name: 'Chat Notes QA', role: 'admin',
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
const MEMBERS = [
    { id: 905, userId: 905, username: 'chat.notes.qa', name: 'Chat Notes QA', displayName: 'Chat Notes QA' },
    { id: 2, userId: 2, username: 'person', name: 'Олександра-Вікторія Тестова-Довгопрізвищенко', displayName: 'Олександра-Вікторія Тестова-Довгопрізвищенко' }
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
    const at = '2026-12-10T10:00:00.000Z';
    const note = (id, text, visibility, isOwn) => ({
        id, text, content: text, title: text, pinned: false, createdAt: at, updatedAt: at, channelId: 1,
        isShared: visibility === 'channel', visibility, isOwn, authorName: isOwn ? 'Chat Notes QA' : MEMBERS[1].name
    });
    const channel = (id, name) => ({ id, name, type: 'group', unreadCount: 0, memberCount: 2, isDm: false, canManage: true });
    return {
        note,
        nextId: 50,
        fail: new Set(),
        notes: [note(11, 'Код від складу\nдва рядки', 'private', true), note(12, 'Чужа нотатка ' + LONG_URL, 'channel', false)],
        channels: [channel(1, 'Загальний'), channel(2, 'Зміна')],
        archived: [
            { id: 7, name: 'Новорічні ялинки 2025', description: 'Підготовка свят', type: 'group', archivedAt: at, canRestore: true },
            { id: 8, name: 'Закрита кімната', description: '', type: 'room', archivedAt: at, canRestore: false }
        ]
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
        if (state.fail.has(key)) return json(route, { error: 'Помилка сервера' }, 500);
        if (key === 'GET /api/notes') return json(route, state.notes);
        if (key === 'POST /api/notes') {
            const body = request.postDataJSON();
            state.lastBody = body;
            const created = state.note(state.nextId++, body.content, body.is_shared ? 'channel' : 'private', true);
            state.notes.unshift(created);
            return json(route, created);
        }
        const noteId = Number((url.pathname.match(/^\/api\/notes\/(\d+)$/) || [])[1]);
        if (noteId && method === 'PUT') {
            const target = state.notes.find(item => item.id === noteId);
            const body = request.postDataJSON();
            Object.assign(target, { text: body.content, content: body.content, visibility: body.is_shared ? 'channel' : 'private', updatedAt: new Date().toISOString() });
            return json(route, { success: true, note: target });
        }
        if (noteId && method === 'DELETE') {
            state.notes = state.notes.filter(item => item.id !== noteId);
            return json(route, { success: true });
        }
        if (key === 'GET /api/chat/archived-channels') return json(route, state.archived);
        if (key === 'POST /api/chat/channels/7/restore') {
            const restored = state.archived.find(item => item.id === 7);
            state.archived = state.archived.filter(item => item.id !== 7);
            state.channels.push({ id: 7, name: restored.name, type: 'group', unreadCount: 0, memberCount: 2, isDm: false });
            return json(route, { success: true, restored: true });
        }
        if (method !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, state.channels);
        if (url.pathname === '/api/chat/users' || /\/members$/.test(url.pathname)) return json(route, MEMBERS);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.waitForFunction(() => document.getElementById('chatInfoPanel').getAnimations().every(a => a.playState !== 'running'));
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

const liveEvent = (page, eventType, payload) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('ws:chat', { detail }));
}, { eventType, payload });

// Nothing in the panel sticks out sideways, and every button can be hit with a finger.
async function assertLayout(page, label, isPhone) {
    const report = await page.evaluate(() => {
        const panel = document.getElementById('chatInfoPanel');
        const box = panel.getBoundingClientRect();
        const shown = Array.from(panel.querySelectorAll('.chat-notes *, .chat-archive *')).filter(el => el.getClientRects().length);
        return {
            screen: document.documentElement.clientWidth,
            left: Math.round(box.left),
            right: Math.round(box.right),
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            outside: shown.filter(el => { const r = el.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1; }).map(el => el.className || el.tagName),
            small: shown.filter(el => el.tagName === 'BUTTON' && el.getBoundingClientRect().height < 43.5).map(el => el.textContent.trim())
        };
    });
    assert.deepEqual(report.outside, [], `${label}: content sticks out of the panel`);
    assert.deepEqual(report.small, [], `${label}: buttons lower than 44px`);
    assert.ok(report.pageOverflow <= 0, `${label}: the page scrolls sideways by ${report.pageOverflow}px`);
    if (isPhone) assert.deepEqual([report.left, report.right], [0, report.screen], `${label}: the panel takes the full phone width`);
}

async function focusedText(page) {
    return page.evaluate(() => (document.activeElement.getAttribute('aria-label') || document.activeElement.textContent || '').trim());
}

async function openNotes(page) {
    if (!await page.locator('#chatInfoPanel.open').count()) {
        if (await page.locator('#chatInfoBtn').isVisible()) await page.click('#chatInfoBtn');
        else {
            await page.click('#chatMoreBtn');
            await page.click('.chat-more-menu button:has-text("Інформація"), .chat-more-menu button:has-text("Про канал"), .chat-more-menu button:has-text("Учасники")');
        }
        await page.waitForSelector('#chatInfoPanel.open');
        await page.waitForFunction(() => document.activeElement.id === 'chatInfoPanelClose');
    }
    await page.click('.chat-info-tab[data-tab="notes"]');
    await page.waitForSelector('.chat-note-card, .chat-notes-state');
}

async function checkNotes(page, state, name, isPhone) {
    const card = text => page.locator('.chat-note-card', { hasText: text });

    // Error and retry.
    state.fail.add('GET /api/notes');
    await openNotes(page);
    await page.waitForSelector('.chat-notes-state--error[role="alert"]');
    state.fail.clear();
    await page.click('[data-notes-retry]');
    await card('Код від складу').waitFor();
    assert.equal(await card('Код від складу').locator('.chat-note-scope').textContent(), 'Тільки я');
    assert.equal(await card('Чужа нотатка').locator('.chat-note-scope').textContent(), 'Для каналу');
    await assertLayout(page, `${name} notes`, isPhone);
    await shot(page, `${ENGINE}-${name}-notes`);

    // Somebody else's note offers only copying; the menu works from the keyboard.
    await card('Чужа нотатка').locator('[data-note-menu]').click();
    assert.deepEqual(await page.locator('.chat-note-menu button').allTextContents(), ['Копіювати текст']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.chat-note-menu').count(), 0);
    assert.equal(await focusedText(page), 'Дії з нотаткою');
    await card('Код від складу').locator('[data-note-menu]').click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focusedText(page), 'Видалити');
    await assertLayout(page, `${name} menu`, isPhone);
    await shot(page, `${ENGINE}-${name}-menu`);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#chatInfoPanel.open').count(), 1, 'Escape closes the menu before the panel');

    // Over the limit: refused with a text, nothing is sent or cut.
    await page.click('[data-note-add]');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'chatNoteText');
    await page.fill('#chatNoteText', 'я'.repeat(4001));
    await page.click('.chat-note-editor [type="submit"]');
    assert.match(await page.locator('#chatNoteError').textContent(), /4001 із 4000/);
    assert.equal(state.lastBody, undefined);

    // A failed save keeps the text; Escape hides the editor and keeps it too.
    const text = 'Пароль від вітрини\n' + 'довгий текст '.repeat(30);
    await page.fill('#chatNoteText', text);
    await page.check('.chat-note-editor input[value="channel"]');
    state.fail.add('POST /api/notes');
    await page.click('.chat-note-editor [type="submit"]');
    await page.waitForFunction(() => /не збережено/.test(document.getElementById('chatNoteError').textContent));
    assert.equal(await page.inputValue('#chatNoteText'), text);
    await assertLayout(page, `${name} editor`, isPhone);
    await shot(page, `${ENGINE}-${name}-editor-error`);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.chat-note-editor').count(), 0);
    assert.equal(await page.locator('#chatInfoPanel.open').count(), 1);
    await page.click('[data-note-add]');
    assert.equal(await page.inputValue('#chatNoteText'), text);
    assert.equal(await page.isChecked('.chat-note-editor input[value="channel"]'), true);
    state.fail.clear();
    await page.click('.chat-note-editor [type="submit"]');
    await card('Пароль від вітрини').waitFor();
    assert.deepEqual(state.lastBody, { content: text.trim(), is_shared: true, channel_id: 1 });
    assert.equal(await page.locator('.chat-note-editor').count(), 0);

    // Edit, while a live event re-renders the list under the open editor.
    await card('Пароль від вітрини').locator('[data-note-menu]').click();
    await page.click('[data-note-action="edit"]');
    await page.fill('#chatNoteText', 'Виправлена нотатка');
    state.notes.unshift(state.note(90, 'Прийшла без перезавантаження', 'channel', false));
    await liveEvent(page, 'chat:note', { channelId: 1, noteId: 90, action: 'created' });
    await card('Прийшла без перезавантаження').waitFor();
    assert.equal(await page.inputValue('#chatNoteText'), 'Виправлена нотатка');
    await page.click('.chat-note-editor [type="submit"]');
    await card('Виправлена нотатка').waitFor();
    assert.match(await card('Виправлена нотатка').locator('.chat-note-meta').textContent(), /змінено/);

    // Delete asks first; a live deletion by the other author disappears by itself.
    await card('Виправлена нотатка').locator('[data-note-menu]').click();
    await page.click('[data-note-action="delete"]');
    await page.locator('button:visible', { hasText: /^Видалити$/ }).last().click();
    await card('Виправлена нотатка').waitFor({ state: 'detached' });
    state.notes = state.notes.filter(item => item.id !== 90);
    await liveEvent(page, 'chat:note', { channelId: 1, noteId: 90, action: 'deleted' });
    await card('Прийшла без перезавантаження').waitFor({ state: 'detached' });

    // The empty state, and losing access to the channel.
    const kept = state.notes;
    state.notes = [];
    await liveEvent(page, 'chat:note', { channelId: 1, noteId: 12, action: 'deleted' });
    await page.locator('.chat-notes-state', { hasText: 'Нотаток поки немає' }).waitFor();
    state.notes = kept;
    await page.click('#chatInfoPanelClose');
    await page.waitForFunction(() => !document.getElementById('chatInfoPanel').classList.contains('open'));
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

async function checkArchive(page, state, name, isPhone) {
    state.fail.add('GET /api/chat/archived-channels');
    await openDrawer(page);
    await shot(page, `${ENGINE}-${name}-sidebar`);
    await page.click('#chatArchiveBtn');
    await page.waitForSelector('.chat-archive .chat-notes-state--error');
    state.fail.clear();
    await page.click('[data-archive-retry]');
    await page.waitForSelector('.chat-archive-card');
    assert.equal(await page.locator('.chat-archive-card').count(), 2);
    assert.equal(await page.locator('[data-archive-restore]').count(), 1, 'only a channel this person may restore has the button');
    await assertLayout(page, `${name} archive`, isPhone);
    await shot(page, `${ENGINE}-${name}-archive`);
    await page.fill('.chat-archive-search', 'ялинки');
    assert.equal(await page.locator('.chat-archive-card').count(), 1);
    await page.fill('.chat-archive-search', 'немає такого');
    await page.locator('.chat-notes-state', { hasText: 'не знайдено' }).waitFor();
    await page.fill('.chat-archive-search', '');

    // A refused restore says why and leaves the list as it was.
    state.fail.add('POST /api/chat/channels/7/restore');
    const confirmRestore = async () => {
        await page.click('[data-archive-restore="7"]');
        await page.locator('button:visible', { hasText: /^Відновити$/ }).last().click();
    };
    await confirmRestore();
    await page.getByText('Помилка сервера').first().waitFor();
    assert.equal(await page.locator('[data-archive-restore="7"]').isEnabled(), true);
    state.fail.clear();
    await confirmRestore();
    await page.waitForFunction(() => document.getElementById('chatHeaderName').textContent.includes('Новорічні ялинки 2025'));
    assert.equal(await page.locator('#chatChannelsList .chat-channel-item[data-channel-id="7"]').count(), 1);

    // Somebody else archives the open channel: the list and the conversation move on without a reload.
    state.channels = state.channels.filter(item => item.id !== 7);
    await liveEvent(page, 'chat:channel-archived', { channelId: 7 });
    await page.waitForFunction(() => !document.querySelector('#chatChannelsList [data-channel-id="7"]')
        && !document.getElementById('chatHeaderName').textContent.includes('ялинки'));
    state.channels.push({ id: 7, name: 'Новорічні ялинки 2025', type: 'group', unreadCount: 0, memberCount: 2, isDm: false });
    await liveEvent(page, 'chat:channel-restored', { channelId: 7 });
    await page.waitForFunction(() => document.querySelector('#chatChannelsList [data-channel-id="7"]'));
}

async function checkArchiveWording(page) {
    await openDrawer(page);
    await page.click('#chatChannelsList .chat-channel-item[data-channel-id="1"]');
    await openNotes(page);
    await page.click('.chat-info-tab[data-tab="members"]');
    await page.waitForSelector('#_infoPanelArchive');
    assert.deepEqual(await page.locator('.chat-info-danger button').allTextContents(), ['Архівувати']);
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
            const isPhone = viewport.width <= 600;
            try {
                await checkNotes(page, state, name, isPhone);
                await checkArchive(page, state, name, isPhone);
                await checkArchiveWording(page);
            } catch (error) {
                await shot(page, `FAIL-${ENGINE}-${name}`);
                throw error;
            }
            assert.deepEqual(errors, [], `${name}: page errors`);
            await context.close();
            console.log(`[chat-notes-archive] ${ENGINE} ${name}: ok`);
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
