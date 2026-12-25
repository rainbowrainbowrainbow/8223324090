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
// CHAT_COMPOSER_ENGINE=webkit repeats the check in the engine of iPhones.
const ENGINE = process.env.CHAT_COMPOSER_ENGINE || 'chromium';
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
    { name: 'phone-320', viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true },
    { name: 'phone-360', viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true },
    { name: 'tablet-768', viewport: { width: 768, height: 1024 }, isMobile: false, hasTouch: false },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false }
];

// css/chat.css: up to this width the attachment and emoji live in the «+» menu.
const NARROW = 480;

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
        if (url.pathname === '/api/guardian/mutes/active') return json(route, state.mutes || []);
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
    const narrow = device.viewport.width <= NARROW;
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
        for (const [id, box] of Object.entries(row.boxes)) {
            // The microphone and send share one slot: one of them is always there.
            if (id === 'chatVoiceBtn' || id === 'chatSendBtn') continue;
            // A narrow phone keeps the attachment and emoji in the «+» menu.
            if (narrow && (id === 'chatFileBtn' || id === 'chatEmojiToggle')) {
                assert.equal(box.width, 0, `${label}: ${id} is not in the row`);
                continue;
            }
            assert.ok(box && box.width > 0, `${label}: ${id} is visible`);
        }
        assert.ok(row.voiceShown && !row.sendShown, `${label}: empty box shows the microphone, not send`);
        const mid = box => (box.top + box.bottom) / 2;
        const textareaMid = mid(row.boxes.chatInput);
        for (const id of narrow ? ['chatPlusBtn', 'chatVoiceBtn'] : ['chatPlusBtn', 'chatFileBtn', 'chatEmojiToggle', 'chatVoiceBtn']) {
            assert.ok(Math.abs(mid(row.boxes[id]) - textareaMid) < 30, `${label}: ${id} sits on the same row as the text box`);
            assert.ok(row.boxes[id].right <= row.innerW + 0.5, `${label}: ${id} is inside the window`);
        }
        assert.ok(row.rowHeight < 100, `${label}: composer row stays one line high (${Math.round(row.rowHeight)}px)`);
        assert.ok(row.boxes.chatInput.width >= 200, `${label}: text box is wide enough (${Math.round(row.boxes.chatInput.width)}px)`);
        assert.ok(row.scrollW <= row.innerW, `${label}: no horizontal scroll (${row.scrollW} > ${row.innerW})`);
        assert.ok(row.hiddenInRow.every(item => !item.visible), `${label}: sticker/GIF/delay are not in the row while the menu is closed`);
        await shot(page, `${label}-1-row`);

        // 2. «+» menu from the keyboard.
        await page.focus('#chatPlusBtn');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#chatPlusMenu:not([hidden])');
        assert.equal(await page.getAttribute('#chatPlusBtn', 'aria-expanded'), 'true', `${label}: menu reports expanded`);
        const items = await page.$$eval('#chatPlusMenu [role="menuitem"]', els => els.filter(el => el.getClientRects().length).map(el => el.id));
        assert.deepEqual(items, [...(narrow ? ['chatFileMenuBtn', 'chatEmojiMenuBtn'] : []), 'chatStickerBtn', 'chatGifBtn', 'chatScheduleBtn', 'chatPollBtn'], `${label}: the actions in the menu`);
        const menuBox = await page.$eval('#chatPlusMenu', el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top }; });
        assert.ok(menuBox.left >= 0 && menuBox.right <= device.viewport.width && menuBox.top >= 0, `${label}: the menu fits in the window`);
        await shot(page, `${label}-2-menu`);
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), items[0], `${label}: first item gets focus`);
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.id), items[1], `${label}: ArrowDown moves on`);
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'chatPollBtn', `${label}: ArrowUp wraps around`);
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.getElementById('chatPlusMenu').hidden), true, `${label}: Escape closes the menu`);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'chatPlusBtn', `${label}: focus returns to «+»`);
        if (narrow) {
            // From the keyboard and by touch: the emoji panel and the file window open, a picked file is attached.
            await page.keyboard.press('Enter');
            await page.waitForSelector('#chatPlusMenu:not([hidden])');
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
            await page.waitForSelector('#chatEmojiPanel', { state: 'visible' });
            await page.keyboard.press('Escape');
            await page.waitForSelector('#chatEmojiPanel', { state: 'hidden' });
            assert.equal(await page.evaluate(() => document.activeElement.id), 'chatPlusBtn', `${label}: focus returns to «+» from emoji`);
            await page.tap('#chatPlusBtn');
            await page.tap('#chatEmojiMenuBtn');
            await page.locator('#chatEmojiPanel .chat-emoji-panel-btn').first().tap();
            assert.ok(await page.inputValue('#chatInput'), `${label}: an emoji from «+» reaches the text`);
            await page.fill('#chatInput', '');
            await page.mouse.click(device.viewport.width / 2, 130);
            await page.waitForSelector('#chatEmojiPanel', { state: 'hidden' });
            for (const open of [
                async () => { await page.focus('#chatPlusBtn'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); },
                async () => { await page.tap('#chatPlusBtn'); await page.tap('#chatFileMenuBtn'); }
            ]) {
                const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open()]);
                await chooser.setFiles(QA_FILE);
                await page.waitForSelector('#chatFilePreview', { state: 'visible' });
                assert.ok(await page.isVisible('#chatSendBtn'), `${label}: a file from «+» can be sent`);
                await page.click('#chatFilePreviewClose');
            }
        }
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
        assert.equal(typed.voice, false, `${label}: the microphone makes room for send`);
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

const LAYOUTS = [
    { name: 'width-1920', viewport: { width: 1920, height: 1000 } },
    { name: 'width-1280', viewport: { width: 1280, height: 800 } },
    { name: 'width-1024', viewport: { width: 1024, height: 768 } },
    { name: 'width-1024-menu', viewport: { width: 1024, height: 768 }, menuOpen: true },
    { name: 'width-1024-dark', viewport: { width: 1024, height: 768 }, dark: true },
    { name: 'width-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    { name: 'width-390-dark', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, dark: true },
    { name: 'width-320', viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }
];

// Package 4: every button of the message field can be pressed with the members panel open, with the
// "turn on notifications" card shown and under a long text; a block notice stays in its own chat.
async function runReachable(chromium, fixture, device) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = { writes: [], mutes: [] };
    const label = device.name;
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', viewport: device.viewport, isMobile: !!device.isMobile, hasTouch: !!device.hasTouch
    });
    await context.addInitScript(({ user, permissions, dark, menuOpen }) => {
        localStorage.setItem('pzp_token', 'chat-composer-fixture');
        localStorage.setItem('pzp_access_token', 'chat-composer-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', String(dark));
        localStorage.setItem('crm:push:banner-dismissed-at', String(Date.now())); // the check shows the card itself
        localStorage.setItem('pzp_sidebar_collapsed', String(!menuOpen));
    }, { user: USER, permissions: AUTH_PERMISSIONS, dark: !!device.dark, menuOpen: !!device.menuOpen });
    await installRoutes(context, fixture.baseUrl, state);
    const longText = 'Довгий план свята. '.repeat(90).trim();
    await context.route(url => url.pathname === '/api/chat/channels/1/messages', route => json(route, [
        ...messagesFor(1),
        { ...messagesFor(1)[0], id: 1003, seq: 3, content: longText },
        { ...messagesFor(1)[1], id: 1004, seq: 4, content: longText }
    ]));
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const unreachable = ids => page.evaluate(list => list.filter(id => {
        const r = document.getElementById(id).getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !(r.width > 0 && r.right <= innerWidth + 0.5 && top && top.closest('#' + id));
    }), ids);
    const ROW = device.viewport.width <= NARROW ? ['chatPlusBtn', 'chatInput'] : ['chatPlusBtn', 'chatFileBtn', 'chatEmojiToggle', 'chatInput'];
    const EMPTY = [...ROW, 'chatVoiceBtn'];
    const TYPED = [...ROW, 'chatSendBtn'];
    const wide = device.viewport.width > 768;
    const failures = [];
    const check = (value, message) => { if (!value) failures.push(message); };
    try {
        await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.waitForSelector('.chat-message');
        await page.evaluate(() => window.CrmPush.showHint({
            id: 'push', text: 'Увімкніть сповіщення, щоб не пропускати повідомлення і нові задачі.', actionLabel: 'Увімкнути'
        }));
        await page.waitForSelector('.pwa-hint');
        await page.waitForTimeout(400);
        await shot(page, `${label}-5-hint`);
        let bad = await unreachable(EMPTY);
        check(!bad.length, `the notification card covers ${bad}`);
        const hint = await page.$eval('.pwa-hint', el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
        check(hint, 'the notification card fits in the window');
        await page.locator('.pwa-hint__btn', { hasText: 'Не зараз' }).click();

        assert.equal(await page.locator('.chat-message .chat-long-toggle, .chat-message [aria-expanded="false"]').count() > 0, true, `${label}: long messages are collapsed`);
        await shot(page, `${label}-6-collapsed`);
        await page.fill('#chatInput', longText);
        await page.waitForSelector('#chatLongRow:not([hidden])');
        bad = await unreachable(TYPED);
        check(!bad.length, `with a long text: ${bad}`);
        await shot(page, `${label}-7-long-text`);
        await page.fill('#chatInput', 'а'.repeat(4100));
        await page.waitForFunction(() => document.getElementById('chatLongError').textContent.trim());
        await shot(page, `${label}-8-over-limit`);
        await page.fill('#chatInput', 'Готово');

        if (wide) {
            await page.click('#chatInfoBtn');
            await page.waitForSelector('#chatInfoPanel.open');
            await page.waitForTimeout(400);
            await shot(page, `${label}-9-members`);
            bad = await unreachable(TYPED);
            check(!bad.length, `with the members panel: ${bad}`);
            const sizes = await page.evaluate(() => {
                const width = selector => document.querySelector(selector).getBoundingClientRect();
                const main = width('.chat-main');
                return ['.chat-header', '.chat-input-area'].filter(selector => width(selector).right > main.right + 0.5 || width(selector).width > main.width + 0.5);
            });
            check(await page.$eval('#chatInput', el => el.getBoundingClientRect().width) >= 180, 'no room to type beside the members panel');
            check(!sizes.length, `wider than the conversation: ${sizes}`);
            await page.click('#chatInfoPanelClose');
        }

        // Blocked in the first chat only.
        state.mutes = [{ userId: USER.id, channelId: 1, mutedUntil: new Date(Date.now() + 600000).toISOString(), reason: 'Тест' }];
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatMuteOverlay');
        if (await page.locator('#chatToggleSidebar').isVisible()) {
            await page.click('#chatToggleSidebar');
            await page.waitForTimeout(450);
        }
        await page.locator('#chatChannelsList .chat-channel-item').nth(1).click();
        await page.waitForSelector('#chatMessages [data-message-id="2002"]');
        await page.waitForTimeout(500);
        check(await page.locator('#chatMuteOverlay').count() === 0, 'the block notice of one chat stays over another');
        check(await page.isEnabled('#chatInput'), 'the other chat can be written to');
        assert.deepEqual(failures, [], `${label}: ${failures.join('; ')}`);
        console.log(`${label}: buttons reachable beside panels and cards, long text, block notice - ok`);
    } finally {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

const QA_FILE = { name: 'qa-attachment-with-a-long-name.txt', mimeType: 'text/plain', buffer: Buffer.from('qa') };
const FOCUS_LAYOUTS = [
    { name: 'focus-phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    { name: 'focus-desktop', viewport: { width: 1280, height: 800 } }
];
const LOW_LAYOUTS = [
    { name: 'low-320', viewport: { width: 320, height: 640 } },
    { name: 'low-360', viewport: { width: 360, height: 740 } },
    { name: 'low-390', viewport: { width: 390, height: 844 } },
    { name: 'low-568', viewport: { width: 568, height: 240 } },
    { name: 'low-844', viewport: { width: 844, height: 390 } }
];

async function openChat(browserType, fixture, device, state, url = '/chat') {
    const browser = await browserType.launch({ headless: HEADLESS });
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', viewport: device.viewport, isMobile: !!device.isMobile, hasTouch: !!device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-composer-fixture');
        localStorage.setItem('pzp_access_token', 'chat-composer-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
        // The call itself opens the keyboard, even if the focus moves away a moment later.
        window.__focused = 0;
        const focus = HTMLElement.prototype.focus;
        HTMLElement.prototype.focus = function () {
            if (this.id === 'chatInput') window.__focused += 1;
            return focus.apply(this, arguments);
        };
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(fixture.baseUrl + url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
    await page.waitForSelector('.chat-message', { state: 'attached' });
    await page.waitForTimeout(500);
    return { browser, page };
}

const quoteLast = page => page.locator('.chat-message').last().evaluate(el => el.querySelector('[data-action="reply"]').click());

// Opening a conversation shows its messages: on a touch screen the keyboard waits for a tap on the box.
async function runFocus(browserType, fixture, device) {
    const label = device.name;
    const touch = !!device.hasTouch;
    const { browser, page } = await openChat(browserType, fixture, device, { writes: [] }, '/chat?channelId=2');
    const opened = async how => {
        await page.waitForTimeout(500);
        const got = await page.evaluate(() => ({ calls: window.__focused, active: document.activeElement === document.getElementById('chatInput') }));
        if (touch) assert.deepEqual(got, { calls: 0, active: false }, `${label}: ${how} opens the keyboard`);
        else assert.ok(got.active, `${label}: ${how} leaves the box without focus`);
        await page.evaluate(() => { document.activeElement.blur(); window.__focused = 0; });
    };
    const pick = async index => {
        if (await page.isVisible('#chatToggleSidebar')) {
            await page.click('#chatToggleSidebar');
            await page.waitForTimeout(450);
        }
        await page.locator('#chatChannelsList .chat-channel-item').nth(index).click();
        await page.waitForSelector(`#chatMessages [data-message-id="${(index + 1) * 1000 + 2}"]`);
    };
    try {
        await opened('a link to the conversation');
        await pick(0);
        await opened('a tap in the list');
        await page.fill('#chatInput', 'draft');
        await quoteLast(page);
        assert.ok(await page.evaluate(() => window.__focused > 0), `${label}: «Відповісти» goes to the box`);
        await page.waitForTimeout(600);
        await page.evaluate(() => { document.activeElement.blur(); });
        await pick(1);
        await page.evaluate(() => { document.activeElement.blur(); window.__focused = 0; });
        await pick(0);
        await opened('a draft with a quote');
        assert.equal(await page.inputValue('#chatInput'), 'draft', `${label}: the draft is back`);
        assert.ok(await page.isVisible('#chatReplyPreview'), `${label}: the quote is back`);
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('crm:push-open-chat', { cancelable: true, detail: { url: '/chat?channelId=2', channelId: 2 } })));
        await page.waitForSelector('#chatMessages [data-message-id="2002"]');
        await opened('a notification');
        await page.click('#chatInput');
        assert.ok(await page.evaluate(() => document.activeElement.id === 'chatInput'), `${label}: a tap on the box focuses it`);
        console.log(`${label}: ${touch ? 'the keyboard waits for a tap' : 'the box is ready to type'} - ok`);
    } finally {
        await browser.close().catch(() => {});
    }
}

// A quote, a file or both under a long text: the send row stays above the keyboard.
async function runLowHeight(browserType, fixture, device) {
    const label = device.name;
    const failures = [];
    for (const mode of ['quote', 'file', 'both']) {
        const { browser, page } = await openChat(browserType, fixture, { ...device, isMobile: true, hasTouch: true }, { writes: [] });
        try {
            if (mode !== 'file') await quoteLast(page);
            if (mode !== 'quote') await page.locator('#chatFileInput').setInputFiles(QA_FILE);
            await page.fill('#chatInput', 'Довгий текст перевірки, щоб поле виросло на кілька рядків. '.repeat(6));
            const check = async when => {
                const bad = await page.evaluate(() => ['chatPlusBtn', 'chatInput', 'chatSendBtn', 'chatReplyPreview', 'chatFilePreview'].filter(id => {
                    const el = document.getElementById(id);
                    if (!el.getClientRects().length) return false;
                    const r = el.getBoundingClientRect();
                    const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
                    return r.bottom > window.visualViewport.height + 0.5 || r.right > innerWidth + 0.5 || !top || !top.closest('#' + id);
                }));
                if (bad.length) failures.push(`${mode}, ${when}: ${bad} out of reach`);
                const seen = await page.evaluate(() => document.getElementById('chatMessages').clientHeight);
                if (seen < 1) failures.push(`${mode}, ${when}: no message is seen`);
                await shot(page, `${label}-${mode}-${when}`);
            };
            await check('screen');
            if (device.viewport.height > 380) {
                // The keyboard: only the visual viewport gets shorter, js/viewport-frame.js does the rest.
                await page.evaluate(() => {
                    const height = Math.round(innerHeight * 0.55);
                    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => height });
                    window.visualViewport.dispatchEvent(new Event('resize'));
                });
                await page.waitForSelector('.eg-viewport-inset');
                await page.waitForTimeout(900);
                await check('keyboard');
            }
        } finally {
            await browser.close().catch(() => {});
        }
    }
    assert.deepEqual(failures, [], `${label}: ${failures.join('; ')}`);
    console.log(`${label}: quote, file and both leave the send row reachable - ok`);
}

async function main() {
    const browserType = requirePlaywright()[ENGINE];
    const fixture = await createStaticServer();
    try {
        let failed = false;
        const only = process.env.CHAT_COMPOSER_ONLY; // the start of a layout name for a quick local run
        for (const device of VIEWPORTS) if (!only || device.name.startsWith(only)) await runViewport(browserType, fixture, device);
        for (const device of LAYOUTS) {
            if (only && !device.name.startsWith(only)) continue;
            await runReachable(browserType, fixture, device).catch(error => { failed = true; console.error(error.message); });
        }
        for (const device of FOCUS_LAYOUTS) {
            if (only && !device.name.startsWith(only)) continue;
            await runFocus(browserType, fixture, device).catch(error => { failed = true; console.error(error.message); });
        }
        for (const device of LOW_LAYOUTS) {
            if (only && !device.name.startsWith(only)) continue;
            await runLowHeight(browserType, fixture, device).catch(error => { failed = true; console.error(error.message); });
        }
        if (failed) process.exitCode = 1;
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
