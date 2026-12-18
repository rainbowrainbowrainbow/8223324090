#!/usr/bin/env node
'use strict';

// Browser smoke for the chat composer (Package 2, stream B): one row on a phone, the «+» menu works from
// the keyboard, every chat keeps its own draft, and Escape never erases typed text.
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_COMPOSER_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_COMPOSER_SHOT_DIR || '';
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
    username: 'chat.composer.qa',
    name: 'Chat Composer QA',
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

const CHANNELS = [
    { id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false },
    { id: 2, name: 'Аніматори', type: 'group', unreadCount: 0, memberCount: 3, isDm: false }
];
const CHAT_USERS = [
    { id: 905, username: 'chat.composer.qa', name: 'Chat Composer QA', fullName: 'Chat Composer QA' },
    { id: 2, username: 'anna', name: 'Анна', fullName: 'Анна Тестова' },
    { id: 3, username: 'andriy', name: 'Андрій', fullName: 'Андрій Тестовий' }
];

function messagesFor(channelId) {
    return [1, 2].map(seq => ({
        id: channelId * 1000 + seq,
        seq,
        channelId,
        userId: seq === 1 ? 2 : 905,
        username: seq === 1 ? 'anna' : 'chat.composer.qa',
        senderName: seq === 1 ? 'Анна' : 'Chat Composer QA',
        content: `Fixture message ${seq} in chat ${channelId}`,
        createdAt: new Date(Date.now() - (3 - seq) * 60000).toISOString()
    }));
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const method = request.method();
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

async function runViewport(chromium, fixture, device) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = { writes: [] };
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block',
        locale: 'uk-UA',
        viewport: device.viewport,
        isMobile: device.isMobile,
        hasTouch: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-composer-fixture');
        localStorage.setItem('pzp_access_token', 'chat-composer-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(error.message));
    const label = device.name;
    try {
        await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.waitForSelector('.chat-message');

        // 1. One row, nothing overflowing.
        const row = await page.evaluate(() => {
            const ids = ['chatPlusBtn', 'chatFileBtn', 'chatEmojiToggle', 'chatInput', 'chatVoiceBtn', 'chatSendBtn'];
            const shown = id => { const el = document.getElementById(id); return !!(el && el.getClientRects().length); };
            const boxes = {};
            ids.forEach(id => {
                const el = document.getElementById(id);
                const r = el && el.getBoundingClientRect();
                boxes[id] = r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null;
            });
            const rr = document.querySelector('.chat-input-row').getBoundingClientRect();
            return {
                boxes,
                voiceShown: shown('chatVoiceBtn'),
                sendShown: shown('chatSendBtn'),
                rowHeight: rr.height,
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
                hiddenInRow: ['chatStickerBtn', 'chatGifBtn', 'chatScheduleBtn'].map(id => {
                    const el = document.getElementById(id);
                    return { id, visible: !!(el && el.getClientRects().length) };
                })
            };
        });
        const narrow = device.viewport.width <= 480;
        for (const [id, box] of Object.entries(row.boxes)) {
            // On a narrow phone the microphone and send share one slot: one of them is always there.
            if (narrow && (id === 'chatVoiceBtn' || id === 'chatSendBtn')) continue;
            assert.ok(box && box.width > 0, `${label}: ${id} is visible`);
        }
        if (narrow) {
            assert.ok(row.voiceShown && !row.sendShown, `${label}: empty box shows the microphone, not send`);
        } else {
            assert.ok(row.voiceShown && row.sendShown, `${label}: microphone and send are both visible`);
        }
        const mid = box => (box.top + box.bottom) / 2;
        const textareaMid = mid(row.boxes.chatInput);
        for (const id of ['chatPlusBtn', 'chatFileBtn', 'chatEmojiToggle', narrow ? 'chatVoiceBtn' : 'chatSendBtn']) {
            assert.ok(Math.abs(mid(row.boxes[id]) - textareaMid) < 30, `${label}: ${id} sits on the same row as the text box`);
            assert.ok(row.boxes[id].right <= row.innerW + 0.5, `${label}: ${id} is inside the window`);
        }
        assert.ok(row.rowHeight < 100, `${label}: composer row stays one line high (${Math.round(row.rowHeight)}px)`);
        assert.ok(row.boxes.chatInput.width >= (device.viewport.width <= 400 ? 120 : 200), `${label}: text box is wide enough (${Math.round(row.boxes.chatInput.width)}px)`);
        assert.ok(row.scrollW <= row.innerW, `${label}: no horizontal scroll (${row.scrollW} > ${row.innerW})`);
        assert.ok(row.hiddenInRow.every(item => !item.visible), `${label}: sticker/GIF/delay are not in the row while the menu is closed`);
        await shot(page, `${label}-1-row`);

        // 2. «+» menu from the keyboard.
        await page.focus('#chatPlusBtn');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#chatPlusMenu:not([hidden])');
        assert.equal(await page.getAttribute('#chatPlusBtn', 'aria-expanded'), 'true', `${label}: menu reports expanded`);
        const items = await page.$$eval('#chatPlusMenu [role="menuitem"]', els => els.map(el => el.id));
        assert.deepEqual(items, ['chatStickerBtn', 'chatGifBtn', 'chatScheduleBtn'], `${label}: three actions live in the menu`);
        const menuBox = await page.$eval('#chatPlusMenu', el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top }; });
        assert.ok(menuBox.left >= 0 && menuBox.right <= device.viewport.width && menuBox.top >= 0, `${label}: the menu fits in the window`);
        await shot(page, `${label}-2-menu`);
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'chatStickerBtn', `${label}: first item gets focus`);
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'chatGifBtn', `${label}: ArrowDown moves on`);
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'chatScheduleBtn', `${label}: ArrowUp wraps around`);
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.getElementById('chatPlusMenu').hidden), true, `${label}: Escape closes the menu`);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'chatPlusBtn', `${label}: focus returns to «+»`);
        // a real click opens it as well, and choosing an action closes it
        await page.click('#chatPlusBtn');
        await page.waitForSelector('#chatPlusMenu:not([hidden])');
        await page.click('#chatPlusMenu #chatGifBtn');
        await page.waitForSelector('.chat-gif-panel');
        assert.equal(await page.evaluate(() => document.getElementById('chatPlusMenu').hidden), true, `${label}: choosing an action closes the menu`);
        await shot(page, `${label}-3-gif`);
        await page.keyboard.press('Escape');

        // 3. Drafts per chat; Escape keeps the text.
        const channelButtons = page.locator('#chatChannelsList .chat-channel-item');
        assert.ok((await channelButtons.count()) >= 2, `${label}: two fixture chats are listed`);
        await page.click('#chatInput');
        await page.fill('#chatInput', 'draft in the first chat');
        await page.keyboard.press('Escape');
        assert.equal(await page.inputValue('#chatInput'), 'draft in the first chat', `${label}: Escape does not erase the text`);
        const firstItem = channelButtons.nth(0);
        const secondItem = channelButtons.nth(1);
        // On narrow screens the chat list is a drawer: open it with the header button first.
        const openList = async () => {
            const drawer = await page.evaluate(() => {
                const sidebar = document.getElementById('chatSidebar');
                const toggle = document.getElementById('chatToggleSidebar');
                return { isDrawer: !!toggle && !!toggle.getClientRects().length, open: !!sidebar && sidebar.classList.contains('open') };
            });
            if (drawer.isDrawer && !drawer.open) await page.click('#chatToggleSidebar');
            await page.waitForTimeout(450);
        };
        await openList();
        await secondItem.click();
        await page.waitForFunction(() => document.getElementById('chatInput').value === '');
        await page.fill('#chatInput', 'draft in the second chat');
        await page.waitForTimeout(500);
        await openList();
        await firstItem.click();
        await page.waitForFunction(() => document.getElementById('chatInput').value === 'draft in the first chat');
        await shot(page, `${label}-4-draft`);
        const typed = await page.evaluate(() => ({
            voice: !!document.getElementById('chatVoiceBtn').getClientRects().length,
            send: !!document.getElementById('chatSendBtn').getClientRects().length
        }));
        assert.equal(typed.send, true, `${label}: send is visible once there is text`);
        if (narrow) assert.equal(typed.voice, false, `${label}: the microphone makes room for send`);
        await openList();
        await secondItem.click();
        await page.waitForFunction(() => document.getElementById('chatInput').value === 'draft in the second chat');

        // 4. Writing and switching never sent anything by itself.
        assert.deepEqual(state.writes.filter(w => /messages/.test(w)), [], `${label}: switching chats sent no message`);
        assert.deepEqual(pageErrors, [], `${label}: no uncaught errors: ${pageErrors.join('; ')}`);
        console.log(`${label}: one row, «+» menu by keyboard, per-chat drafts, Escape keeps text - ok`);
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
