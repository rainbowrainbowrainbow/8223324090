#!/usr/bin/env node
'use strict';

// Browser smoke for the chat header, "Ще" menu, pinned list, push self-check, forward and "Хто прочитав" (Package 2, stream C).
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const requirePlaywright = require('../helpers/playwright');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_HEADER_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_HEADER_SHOT_DIR || '';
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
    { name: 'phone-360', viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true },
    { name: 'tablet-768', viewport: { width: 768, height: 1024 }, isMobile: false, hasTouch: false },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false }
];

const USER = {
    id: 905,
    username: 'chat.header.qa',
    name: 'Chat Header QA',
    role: 'admin',
    businessContexts: ['event_genix'],
    business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix',
    activeBusinessContext: 'event_genix',
    default_business_context: 'event_genix',
    pageAllowlist: ['/chat'],
    page_allowlist: ['/chat']
};
const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role,
        roles: [USER.role],
        pageAllowlist: ['/chat'],
        actionAllowlist: [],
        actionDenylist: [],
        pages: snapshot.pages,
        actions: snapshot.actions,
        capabilities: snapshot.decisions,
        capabilityCatalog: snapshot.catalog
    };
})();
const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix',
    activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { chat: true } } }]
};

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
        res.writeHead(200, {
            'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'cache-control': 'no-store'
        });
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

const LONG_CHANNEL = 'Дуже довга назва каналу відділу організації свят та позашкільних подій для всієї команди';
// The list shows the full stored name. The DM header uses the short form.
const LONG_DM = 'Тестова-Довгопрізвищенко Олександра-Вікторія';
const LONG_DM_SHORT = 'Олександра-Вікторія Т.';
const CHANNELS = [
    { id: 1, name: LONG_CHANNEL, type: 'group', unreadCount: 0, memberCount: 3, isDm: false },
    { id: 3, name: LONG_DM, type: 'dm', unreadCount: 0, isDm: true, dmOtherUserId: 2 },
    { id: 9, name: 'Помічник', type: 'assistant', unreadCount: 0, isDm: false }
];
const CHAT_USERS = [
    { id: 905, username: 'chat.header.qa', name: 'Chat Header QA', fullName: 'Chat Header QA' },
    { id: 2, username: 'anna', name: 'Анна', fullName: 'Анна Тестова' },
    { id: 4, username: 'ivan', name: 'Іван', fullName: 'Іван Тестовий' }
];

function messagesFor(channelId) {
    const at = n => new Date(Date.now() - (6 - n) * 60000).toISOString();
    return [
        { id: channelId * 1000 + 1, seq: 1, channelId, userId: 2, username: 'anna', senderName: 'Анна', displayName: 'Анна', content: 'Привіт, команда', createdAt: at(1) },
        { id: channelId * 1000 + 2, seq: 2, channelId, userId: 905, username: 'chat.header.qa', displayName: 'Chat Header QA', content: 'Бронь | {label}', createdAt: at(2) },
        {
            id: channelId * 1000 + 3, seq: 3, channelId, userId: 905, username: 'chat.header.qa', displayName: 'Chat Header QA', content: '', createdAt: at(3),
            metadata: { file: { url: '/api/chat/uploads/fixture-plan', name: 'plan-sezonu.pdf', size: 2621440 } }
        }
    ];
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const method = request.method();
        if (method === 'DELETE' && /\/pinned\/\d+$/.test(url.pathname)) {
            state.writes.push(`${method} ${url.pathname}`);
            state.pinned = state.pinned.filter(p => !url.pathname.endsWith(`/${p.id}`));
            return json(route, { success: true });
        }
        if (url.pathname === '/api/chat/push/check') return json(route, { ready: true, publicKey: 'AQID', saved: state.pushSaved });
        if (url.pathname === '/api/chat/push/test') {
            state.writes.push(`${method} ${url.pathname}`);
            return json(route, state.pushTest);
        }
        if (url.pathname === '/api/chat/push/status') {
            state.pushStatusReads += 1;
            return json(route, { ready: true, problem: null, temporaryKeys: true, users: [{ name: 'Анна Тестова', devices: 2 }] });
        }
        if (url.pathname === '/api/chat/messages/forward') {
            const { messageIds } = request.postDataJSON();
            state.writes.push(`${method} ${url.pathname} ${messageIds.join(',')}`);
            return json(route, { sent: messageIds.map(messageId => ({ messageId, message: { id: 9000 + messageId } })), failed: [] });
        }
        if (method !== 'GET') {
            state.writes.push(`${method} ${url.pathname}`);
            return json(route, { success: true });
        }
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname === '/api/chat/users') return json(route, CHAT_USERS);
        const messages = url.pathname.match(/^\/api\/chat\/channels\/(\d+)\/messages$/);
        if (messages) return json(route, messagesFor(Number(messages[1])));
        if (/^\/api\/chat\/channels\/\d+\/pinned$/.test(url.pathname)) return json(route, state.pinned);
        if (/^\/api\/chat\/channels\/\d+\/members$/.test(url.pathname)) return json(route, CHAT_USERS.map(u => ({ userId: u.id, id: u.id, username: u.username, displayName: u.name })));
        const readers = url.pathname.match(/^\/api\/chat\/messages\/(\d+)\/readers$/);
        if (readers) {
            return json(route, {
                messageId: Number(readers[1]), total: 2,
                readBy: [{ userId: 2, username: 'anna', displayName: 'Анна Тестова' }],
                unreadBy: [{ userId: 4, username: 'ivan', displayName: 'Іван Тестовий' }]
            });
        }
        if (url.pathname === '/api/guardian/mutes/active') return json(route, []);
        if (url.pathname.startsWith('/api/chat/')) return json(route, []);
        return json(route, { success: true });
    });
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

async function openList(page) {
    const drawer = await page.evaluate(() => {
        const sidebar = document.getElementById('chatSidebar');
        const toggle = document.getElementById('chatToggleSidebar');
        return { isDrawer: !!toggle && !!toggle.getClientRects().length, open: !!sidebar && sidebar.classList.contains('open') };
    });
    if (drawer.isDrawer && !drawer.open) await page.click('#chatToggleSidebar');
    await page.waitForTimeout(450);
}

async function openChat(page, name, { channelId, headerName = name } = {}) {
    await openList(page);
    const rows = page.locator('#chatChannelsList .chat-channel-item', { hasText: name });
    if (channelId != null) {
        assert.equal(await rows.count(), 1, 'the full name identifies a single conversation');
        assert.equal(await rows.getAttribute('data-channel-id'), String(channelId));
        const title = rows.locator('.chat-channel-name');
        assert.ok(await title.isVisible(), 'the full DM name is visible in the list');
        assert.equal(await title.innerText(), name);
        assert.ok(await title.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1),
            'the long DM name wraps without clipping');
    }
    await rows.first().click();
    await page.waitForFunction(n => document.getElementById('chatHeaderName').textContent.indexOf(n) === 0, headerName);
    if (channelId != null) {
        assert.equal(await page.locator('#chatChannelsList .chat-channel-item.active').getAttribute('data-channel-id'), String(channelId));
        const header = page.locator('#chatHeaderName');
        assert.ok(await header.isVisible());
        assert.equal(await header.innerText(), headerName);
    }
    await page.waitForSelector('.chat-message');
    await page.waitForTimeout(300);
}

function headerReport(page) {
    return page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const buttons = Array.from(document.querySelectorAll('.chat-header-actions button, .chat-header-actions a, .chat-header-toggle'))
            .filter(el => el.getClientRects().length)
            .map(el => {
                const r = el.getBoundingClientRect();
                return { id: el.id, w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right) };
            });
        const header = document.querySelector('.chat-header');
        return {
            kind: header.getAttribute('data-chat-kind'),
            vw,
            buttons,
            headerRight: Math.round(header.getBoundingClientRect().right),
            scrollW: document.documentElement.scrollWidth,
            visible: id => !!(document.getElementById(id) && document.getElementById(id).getClientRects().length)
        };
    });
}

const shown = (page, id) => page.evaluate(i => !!(document.getElementById(i) && document.getElementById(i).getClientRects().length), id);
const activeId = page => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.className));

// A right click where the text is. On hover the quick actions may already lie over a short message;
// they belong to the same message, so the menu must open from there as well.
async function openMessageMenu(page, messageId) {
    const text = page.locator(`.chat-message[data-message-id="${messageId}"] .chat-bubble-content`);
    await text.scrollIntoViewIfNeeded();
    const box = await text.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
    await page.waitForSelector('#chatContextMenu', { state: 'visible' });
}

async function checkHeader(page, label, kind) {
    const rep = await headerReport(page);
    assert.equal(rep.kind, kind, `${label}: header is in ${kind} mode`);
    assert.ok(rep.scrollW <= rep.vw, `${label}: no horizontal page scroll (${rep.scrollW} > ${rep.vw})`);
    rep.buttons.forEach(b => {
        assert.ok(b.right <= rep.vw + 0.5 && b.left >= -0.5, `${label}: header button ${b.id} stays on screen (${b.left}..${b.right} of ${rep.vw})`);
        assert.ok(b.w >= 44 && b.h >= 44, `${label}: header button ${b.id} is at least 44x44 (${b.w}x${b.h})`);
    });
    const dm = kind === 'dm';
    assert.equal(await shown(page, 'chatProfileBtn'), dm, `${label}: profile button only in a DM`);
    assert.equal(await shown(page, 'chatPinBtn'), true, `${label}: pinned button in every chat`);
    assert.equal(await shown(page, 'chatInfoBtn'), !dm, `${label}: members button only in a channel`);
    assert.equal(await shown(page, 'chatSearchMsgBtn'), true, `${label}: search is always there`);
    assert.equal(await shown(page, 'chatMoreBtn'), true, `${label}: the more menu is always there`);
    assert.equal(await page.locator('#chatSummaryBtn, #chatStatsBtn').count(), 0, `${label}: no statistics or AI summary entries`);
}

async function checkMoreMenu(page, label, kind) {
    await page.focus('#chatMoreBtn');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#chatMoreMenu:not([hidden])');
    assert.equal(await page.getAttribute('#chatMoreBtn', 'aria-expanded'), 'true', `${label}: aria-expanded is true`);
    await page.waitForFunction(() => document.getElementById('chatMoreMenu').contains(document.activeElement));
    const items = await page.evaluate(() => Array.from(document.querySelectorAll('#chatMoreMenu [role="menuitem"]'))
        .filter(el => el.getClientRects().length)
        .map(el => { const r = el.getBoundingClientRect(); return { text: el.textContent.trim(), h: Math.round(r.height), w: Math.round(r.width) }; }));
    assert.ok(items.length >= 3, `${label}: the menu lists its items`);
    items.forEach(i => assert.ok(i.h >= 44, `${label}: menu item "${i.text}" is at least 44px tall (${i.h})`));
    const texts = items.map(i => i.text).join('|');
    assert.doesNotMatch(texts, /Резюме|Помічник|Статистик/, `${label}: no AI or statistics items in the menu`);
    assert.equal(/Закріплені/.test(texts), false, `${label}: pinned is a header button, not a menu item`);
    await shot(page, `${label}-${kind}-more-menu`);
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.getElementById('chatMoreMenu').contains(document.activeElement)), true, `${label}: arrows move inside the open menu`);
    await page.keyboard.press('Tab');
    await page.waitForSelector('#chatMoreMenu', { state: 'hidden' });
    assert.equal(await page.evaluate(() => document.getElementById('chatMoreMenu').contains(document.activeElement)), false, `${label}: Tab leaves the menu and closes it, no focus trap`);
    await page.focus('#chatMoreBtn');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#chatMoreMenu:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#chatMoreMenu', { state: 'hidden' });
    assert.equal(await activeId(page), 'chatMoreBtn', `${label}: Escape returns focus to the opener`);
    // Mouse/touch open (no hover needed).
    await page.click('#chatMoreBtn');
    await page.waitForSelector('#chatMoreMenu:not([hidden])');
    // The feed scrolls by itself when sent photos load. The menu hangs on the header, so it stays.
    await page.evaluate(() => document.getElementById('chatMessages').dispatchEvent(new Event('scroll')));
    assert.equal(await shown(page, 'chatMoreMenu'), true, `${label}: a scroll of the feed leaves the more menu open`);
    await page.mouse.click(5, 5);
    await page.waitForSelector('#chatMoreMenu', { state: 'hidden' });
}

async function runViewport(chromium, fixture, device) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = {
        writes: [],
        pushSaved: true,
        pushTest: { accepted: true },
        pushStatusReads: 0,
        pinned: [
            { id: 1001, seq: 1, channelId: 1, userId: 2, username: 'anna', displayName: 'Анна', content: 'Привіт, команда', createdAt: new Date().toISOString() },
            { id: 1003, seq: 3, channelId: 1, userId: 905, username: 'chat.header.qa', displayName: 'Chat Header QA', content: '', createdAt: new Date().toISOString(), metadata: { file: { name: 'plan-sezonu.pdf', size: 2621440 } } }
        ]
    };
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block',
        locale: 'uk-UA',
        timezoneId: 'America/New_York',
        viewport: device.viewport,
        isMobile: device.isMobile,
        hasTouch: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-header-fixture');
        localStorage.setItem('pzp_access_token', 'chat-header-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
        // A granted device with the server's key [1, 2, 3]; no real push service is involved.
        const subscription = { endpoint: 'https://push.test/device', options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer } };
        Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
        navigator.serviceWorker.getRegistration = async () => ({ pushManager: { getSubscription: async () => subscription } });
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(error.message));
    const label = device.name;
    try {
        await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await openChat(page, LONG_CHANNEL.slice(0, 20));

        // 1. Channel header, «Ще» by keyboard and by click.
        await checkHeader(page, label, 'channel');
        await shot(page, `${label}-1-channel-header`);
        await checkMoreMenu(page, label, 'channel');
        assert.equal(await page.locator('#chatChannelsList .chat-channel-item', { hasText: 'Помічник' }).count(), 0, `${label}: the assistant channel is not listed`);
        assert.equal(await page.evaluate(() => /\{label\}/.test(document.getElementById('chatMessages').textContent)), false, `${label}: no literal {label} in the chat`);
        assert.match(await page.locator('.chat-file-size').first().textContent(), /2[.,]5 МБ/, `${label}: file size is shown`);

        // 2. Pinned list: opens, jumps, unpins, Escape returns focus.
        await page.click('#chatPinBtn');
        await page.waitForSelector('#chatInfoPanel.open #chatInfoPanelBody .chat-pinned-item');
        assert.equal(await page.locator('#chatInfoPanelBody .chat-pinned-item').count(), 2, `${label}: both pinned messages are listed`);
        await page.waitForTimeout(500);
        await shot(page, `${label}-2-pinned`);
        await page.locator('#chatInfoPanelBody .chat-pinned-item').first().locator('[data-pinned-jump]').click();
        await page.waitForSelector('.chat-message.search-highlight');
        assert.equal(await page.getAttribute('.chat-message.search-highlight', 'data-message-id'), '1001', `${label}: the jump highlights the pinned message`);
        if (!(await page.evaluate(() => document.getElementById('chatInfoPanel').classList.contains('open')))) await page.click('#chatPinBtn');
        await page.waitForSelector('#chatInfoPanel.open #chatInfoPanelBody .chat-pinned-item');
        await page.locator('#chatInfoPanelBody .chat-pinned-item').first().locator('[data-pinned-unpin]').click();
        await page.waitForFunction(() => document.querySelectorAll('#chatInfoPanelBody .chat-pinned-item').length === 1);
        assert.ok(state.writes.includes('DELETE /api/chat/channels/1/pinned/1001'), `${label}: unpin called the existing endpoint`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('chatInfoPanel').classList.contains('open'));
        assert.equal(await activeId(page), 'chatPinBtn', `${label}: closing the panel returns focus to the pin button`);

        // 2b. Pinned messages live only behind the header button, not in the members panel.
        await page.click('#chatInfoBtn');
        await page.waitForSelector('#chatInfoPanel.open .chat-info-tabs', { state: 'visible' });
        assert.equal(await page.locator('.chat-info-tab[data-tab="pinned"]').count(), 0, `${label}: the members panel has no pinned tab`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('chatInfoPanel').classList.contains('open'));
        await page.click('#chatPinBtn');
        await page.waitForSelector('#chatInfoPanel.open #chatInfoPanelBody .chat-pinned-item');
        assert.equal(await page.locator('#chatInfoPanel .chat-info-tabs').isVisible(), false, `${label}: the tab strip is hidden in the pinned panel`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('chatInfoPanel').classList.contains('open'));

        // 3. «Хто прочитав» in a channel, on our own message.
        await openMessageMenu(page, 1002);
        await page.waitForSelector('.chat-context-menu [data-action="readers"]', { state: 'visible' });
        await page.waitForTimeout(400);
        const menuBox = await page.evaluate(() => {
            const r = document.getElementById('chatContextMenu').getBoundingClientRect();
            return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), vw: document.documentElement.clientWidth, vh: window.innerHeight, scrollH: document.getElementById('chatContextMenu').scrollHeight, clientH: document.getElementById('chatContextMenu').clientHeight };
        });
        assert.ok(menuBox.left >= 0 && menuBox.top >= 0 && menuBox.right <= menuBox.vw && menuBox.bottom <= menuBox.vh, `${label}: the message menu stays inside the viewport ${JSON.stringify(menuBox)}`);
        await page.waitForTimeout(400);
        await shot(page, `${label}-3-context-menu`);
        await page.click('.chat-context-menu [data-action="readers"]');
        await page.waitForSelector('#chatInfoPanel.open .chat-readers');
        const readerRows = page.locator('#chatInfoPanel.open .chat-readers-item');
        assert.deepEqual(await readerRows.allInnerTexts(), ['Анна Тестова'], `${label}: only the exact reader is shown`);
        assert.ok(await readerRows.isVisible());
        assert.equal(await readerRows.filter({ hasText: 'Іван Тестовий' }).count(), 0, `${label}: no row for the non-reader`);
        const readersText = await page.textContent('.chat-readers');
        assert.match(readersText, /Анна Тестова/, `${label}: readers lists who read`);
        assert.match(readersText, /Прочитали \(1\)/, `${label}: count only readers`);
        assert.doesNotMatch(readersText, /Іван Тестовий|Ще не прочитали/, `${label}: omit non-readers and their section`);
        await page.waitForTimeout(500);
        await shot(page, `${label}-3-readers`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('chatInfoPanel').classList.contains('open'));

        // 4. Forward a file message without a caption.
        await page.click('.chat-message[data-message-id="1003"] .chat-file-attachment', { button: 'right' });
        await page.waitForSelector('.chat-context-menu [data-action="forward"]', { state: 'visible' });
        await page.click('.chat-context-menu [data-action="forward"]');
        await page.waitForSelector('#chatForwardOverlay .chat-forward-item');
        await page.waitForTimeout(500); // let the dialog finish its opening animation before measuring
        const fwd = await page.evaluate(() => ({
            preview: document.getElementById('chatForwardOverlay').textContent,
            heights: Array.from(document.querySelectorAll('#chatForwardOverlay .chat-forward-item')).map(el => Math.round(el.getBoundingClientRect().height)),
            focusInside: document.getElementById('chatForwardOverlay').contains(document.activeElement)
        }));
        assert.match(fwd.preview, /plan-sezonu\.pdf/, `${label}: the dialog previews the file name`);
        assert.doesNotMatch(fwd.preview, /Помічник/, `${label}: the assistant channel is not a forward target`);
        assert.ok(fwd.heights.every(h => h >= 44), `${label}: forward targets are at least 44px tall (${fwd.heights})`);
        assert.equal(fwd.focusInside, true, `${label}: focus moves into the forward dialog`);
        await shot(page, `${label}-4-forward`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('#chatForwardOverlay', { state: 'hidden' });
        await page.click('.chat-message[data-message-id="1003"] .chat-file-attachment', { button: 'right' });
        await page.click('.chat-context-menu [data-action="forward"]');
        await page.waitForSelector('#chatForwardOverlay .chat-forward-item');
        await page.locator('#chatForwardOverlay .chat-forward-item', { hasText: 'Олександра-Вікторія' }).first().click();
        assert.ok(!state.writes.some(write => write.includes('/messages/forward')), `${label}: choosing a chat sends nothing`);
        await shot(page, `${label}-4b-forward-chosen`);
        await page.click('#chatForwardSend');
        await page.waitForFunction(() => document.getElementById('chatForwardOverlay').style.display === 'none' || !document.getElementById('chatForwardOverlay').getClientRects().length);
        assert.ok(state.writes.includes('POST /api/chat/messages/forward 1003'), `${label}: a file without caption is forwarded through the file endpoint`);

        // 5. DM header: profile instead of members, no «Хто прочитав».
        await openChat(page, LONG_DM, { channelId: 3, headerName: LONG_DM_SHORT });
        await checkHeader(page, label, 'dm');
        await shot(page, `${label}-5-dm-header`);
        await checkMoreMenu(page, label, 'dm');
        await openMessageMenu(page, 3002);
        await page.waitForSelector('.chat-context-menu .chat-context-item[data-action="forward"]', { state: 'visible' });
        assert.equal(await page.locator('.chat-context-menu [data-action="readers"]').isVisible(), false, `${label}: DMs keep checkmarks, no readers list`);
        await page.keyboard.press('Escape');

        // 6. Custom time is Kyiv time on a device set to New York.
        const kyiv = await page.evaluate(() => {
            const h = window.ChatUiHelpers;
            const d = h.kyivWallToDate('2026-12-20T09:30');
            return { iso: d.toISOString(), back: h.dateToKyivWall(d) };
        });
        assert.equal(kyiv.iso, '2026-12-20T07:30:00.000Z', `${label}: 09:30 Kyiv in winter is 07:30 UTC regardless of the device zone`);
        assert.equal(kyiv.back, '2026-12-20T09:30', `${label}: and reads back as Kyiv wall time`);

        // 7. «Перевірити сповіщення» (opened from the profile, the chat menu has no entry): device facts, test push to this device, administrator block only with the capability.
        assert.equal(await page.locator('#chatMoreMenu').getByText(/Звук|Перевірити сповіщення|Налаштування/).count(), 0, `${label}: sound and device settings live in the profile`);
        await page.addScriptTag({ url: '/js/push-check.js' });
        const openCheck = async () => {
            await page.evaluate(() => { window.CrmPushCheck.open(); });
            await page.waitForSelector('#pushCheckDialog[open] .push-check__row');
        };
        await openCheck();
        const dialog = page.locator('#pushCheckDialog');
        assert.match(await dialog.textContent(), /Дозвілнадано[\s\S]*збережено[\s\S]*збігається/, `${label}: the self-check lists the device facts`);
        assert.equal(await page.locator('.push-check__admin').isVisible(), false, `${label}: no administrator block without manage_settings`);
        assert.equal(state.pushStatusReads, 0, `${label}: and its data is not requested`);
        const box = await page.evaluate(() => {
            const d = document.getElementById('pushCheckDialog');
            const r = d.getBoundingClientRect();
            return {
                left: r.left, right: r.right, top: r.top, bottom: r.bottom, sideways: d.scrollWidth > d.clientWidth,
                vw: document.documentElement.clientWidth, vh: window.innerHeight,
                buttons: Array.from(d.querySelectorAll('button')).map(b => b.getBoundingClientRect().height),
                focusInside: d.contains(document.activeElement)
            };
        });
        assert.ok(box.left >= 0 && box.top >= 0 && box.right <= box.vw && box.bottom <= box.vh && !box.sideways, `${label}: the self-check fits the screen ${JSON.stringify(box)}`);
        assert.ok(box.buttons.every(h => h >= 44), `${label}: self-check buttons are at least 44px tall (${box.buttons})`);
        assert.equal(box.focusInside, true, `${label}: focus is inside the self-check`);
        await shot(page, `${label}-7-push-check`);
        await dialog.getByRole('button', { name: 'Надіслати тест' }).click();
        await dialog.getByRole('button', { name: 'Ні', exact: true }).click();
        assert.ok(state.writes.includes('POST /api/chat/push/test'), `${label}: the test went through the endpoint`);
        assert.equal(await dialog.locator('.push-check__steps li').count(), 3, `${label}: accepted but not shown gives the next steps`);
        await shot(page, `${label}-7-push-not-shown`);
        state.pushTest = { accepted: false, step: 'subscription_gone' };
        await dialog.getByRole('button', { name: 'Надіслати тест' }).click();
        await dialog.getByRole('button', { name: 'Підключити знову' }).waitFor();
        await page.keyboard.press('Escape');
        await page.waitForSelector('#pushCheckDialog', { state: 'detached' });

        state.pushSaved = false;
        await page.evaluate(() => {
            const real = window.resolveCapability;
            window.resolveCapability = (user, key, context) => (key === 'manage_settings' ? { allowed: true } : real(user, key, context));
            document.body.classList.add('dark-mode');
        });
        await openCheck();
        await dialog.getByRole('button', { name: 'Підключити знову' }).waitFor();
        await page.waitForSelector('.push-check__users');
        assert.match(await page.textContent('.push-check__admin'), /тимчасові, підписки зникають після перезапуску/, `${label}: temporary keys are named`);
        await shot(page, `${label}-7-push-admin-dark`);
        await dialog.getByRole('button', { name: 'Закрити' }).click();
        await page.waitForSelector('#pushCheckDialog', { state: 'detached' });

        assert.deepEqual(state.writes.filter(w => /\/messages$/.test(w)), [], `${label}: nothing was sent as a plain message`);
        assert.deepEqual(pageErrors, [], `${label}: no uncaught errors: ${pageErrors.join('; ')}`);
        console.log(`${label}: header per kind, Ще menu by keyboard, pinned jump/unpin, readers, forward file, Kyiv time - ok`);
    } finally {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

async function main() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    try {
        for (const device of VIEWPORTS) await runViewport(chromium, fixture, device);
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
