#!/usr/bin/env node
'use strict';

// Browser smoke for the chat screen: what a unit test cannot see (sizes, focus, scroll, the phone keyboard).
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const zlib = require('node:zlib');
const path = require('node:path');
const requirePlaywright = require('../helpers/playwright');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
// CHAT_SCREEN_ENGINE=webkit repeats the checks in the engine of iPhones; CHAT_SCREEN_ONLY=name runs one check.
const ENGINE = process.env.CHAT_SCREEN_ENGINE || 'chromium';
const ONLY = process.env.CHAT_SCREEN_ONLY || '';
const SHOT_DIR = process.env.CHAT_SCREEN_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};

const USER = {
    id: 905,
    username: 'chat.screen.qa',
    name: 'Сергій Тестовий',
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

// Runs in the page. `__phone.show` does what a phone does: changes the visible area and fires the event.
// The pan stays until the page scrolls the document, as in iOS Safari.
function installPhone({ user, permissions, dark }) {
    localStorage.setItem('pzp_token', 'chat-screen-fixture');
    localStorage.setItem('pzp_access_token', 'chat-screen-fixture');
    localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
    localStorage.setItem('pzp_crm_business_context', 'event_genix');
    localStorage.setItem('pzp_dark_mode', String(Boolean(dark)));
    localStorage.setItem('pzp_sidebar_collapsed', 'true');
    const state = { covered: 0, pan: 0 };
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => window.innerHeight - state.covered });
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, get: () => state.pan });
    const nativeScrollTo = window.scrollTo.bind(window);
    window.scrollTo = (...args) => { state.pan = 0; nativeScrollTo(...args); };
    window.__phone = {
        show(covered, pan = state.pan) {
            Object.assign(state, { covered, pan });
            window.visualViewport.dispatchEvent(new Event('resize'));
        },
        visibleBottom: () => state.pan + window.innerHeight - state.covered
    };
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
const CHAT_USERS = [
    { id: 905, username: 'chat.screen.qa', displayName: 'Сергій Тестовий' },
    { id: 2, username: 'anna', displayName: 'Анна Тестова' },
    { id: 3, username: 'andriy', displayName: 'Андрій Тестовий' }
];

function makeChannels() {
    return [
        { id: 1, name: '#Загальний', type: 'group', unreadCount: 0, isDm: false, canManage: true, lastMessageContent: 'Останнє', lastMessageAt: new Date().toISOString() },
        { id: 2, name: '#Аніматори', type: 'group', unreadCount: 3, isDm: false, canManage: true, lastMessageContent: 'Привіт', lastMessageAt: new Date(Date.now() - 60000).toISOString() }
    ];
}

function makeMessages(count, channelId = 1) {
    return Array.from({ length: count }, (_, i) => ({
        id: channelId * 1000 + i + 1,
        seq: i + 1,
        channelId,
        userId: i % 2 ? 905 : 2,
        username: i % 2 ? 'chat.screen.qa' : 'anna',
        displayName: i % 2 ? 'Сергій Тестовий' : 'Анна Тестова',
        content: `Повідомлення ${i + 1}`,
        createdAt: new Date(Date.now() - (count - i) * 60000).toISOString()
    }));
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        for (const [pattern, handler] of state.routes) {
            if (pattern.test(`${request.method()} ${url.pathname}`)) return handler(route, request, url, state);
        }
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (request.method() !== 'GET') {
            state.writes.push({ call: `${request.method()} ${url.pathname}`, body: request.postData() });
            return json(route, { success: true });
        }
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, state.channels);
        if (url.pathname === '/api/chat/users') return json(route, CHAT_USERS);
        const messages = url.pathname.match(/^\/api\/chat\/channels\/(\d+)\/messages$/);
        if (messages) return json(route, state.messages[messages[1]] || []);
        if (/^\/api\/chat\/channels\/\d+\/members$/.test(url.pathname)) return json(route, CHAT_USERS.slice(0, 2));
        if (url.pathname.startsWith('/api/chat/') || url.pathname.startsWith('/api/guardian/')) return json(route, []);
        return json(route, { success: true });
    });
}

async function openChat(browser, baseUrl, device, options = {}) {
    const state = {
        writes: [], errors: [], routes: options.routes || [],
        channels: options.channels || makeChannels(),
        messages: options.messages || { 1: makeMessages(3), 2: makeMessages(2, 2) }
    };
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', reducedMotion: options.reducedMotion || 'no-preference', ...device
    });
    await context.addInitScript(installPhone, { user: USER, permissions: AUTH_PERMISSIONS, dark: options.dark });
    // Keep the delayed push banner from resizing the feed during geometry checks.
    // chat-composer-layout-browser-smoke covers the banner itself.
    if (options.dismissPush) {
        await context.addInitScript(() => localStorage.setItem('crm:push:banner-dismissed-at', String(Date.now())));
    }
    await installRoutes(context, baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => state.errors.push(error.message));
    await page.goto(`${baseUrl}/chat${options.query || ''}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatInput:not([disabled])');
    await page.waitForSelector(options.waitFor || '.chat-message');
    return { page, state, close: () => context.close() };
}

// A plain grey PNG of the given size.
function greyPng(width, height) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(data.length);
        const sum = Buffer.alloc(4);
        sum.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([size, body, sum]);
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head[8] = 8; // bits per pixel, greyscale
    const rows = Buffer.alloc((width + 1) * height, 150);
    for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0; // no filter
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))
    ]);
}

const CHECKS = {
    // A reaction or a longer edit makes the last message taller: it stays whole for whoever reads the end.
    async grow(browser, baseUrl) {
        for (const [name, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            const chat = await openChat(browser, baseUrl, device, { messages: { 1: makeMessages(40) } });
            const { page } = chat;
            const send = (eventType, payload) => page.evaluate(detail => {
                window.dispatchEvent(new CustomEvent('ws:chat', { detail }));
            }, { eventType, payload });
            const look = () => page.evaluate(() => {
                const list = document.getElementById('chatMessages');
                return { top: Math.round(list.scrollTop), below: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight) };
            });
            const last = await page.locator('#chatMessages .chat-message').last().getAttribute('data-message-id');
            const react = emoji => send('chat:reaction', { channelId: 1, messageId: Number(last), reactions: [{ emoji, count: 1, users: ['anna'] }] });
            const rewrite = content => send('chat:edit', { channelId: 1, messageId: Number(last), content });
            await page.waitForTimeout(400);
            assert.ok((await look()).below < 2, `${name}: opened at the end`);
            await react('👍');
            await page.locator('#chatMessages .chat-reaction-chip').waitFor();
            await page.waitForTimeout(200);
            await shot(page, `grow-${name}`);
            assert.ok((await look()).below < 2, `${name}: the reaction is whole`);
            await rewrite('Перший рядок\nДругий\nТретій\nЧетвертий');
            await page.waitForTimeout(200);
            assert.ok((await look()).below < 2, `${name}: the edited text is whole`);
            // Whoever scrolled up a little is left alone.
            await page.evaluate(() => { document.getElementById('chatMessages').scrollTop -= 60; });
            await page.waitForTimeout(200);
            const above = await look();
            await rewrite('Перший рядок\nДругий\nТретій\nЧетвертий\nПʼятий');
            await page.waitForTimeout(200);
            assert.equal((await look()).top, above.top, `${name}: reading above the end does not jump`);
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        }
    },
    // Typing (mine or somebody else's) moves neither the messages nor the background; «друкує» stands in the header and the list.
    async typing(browser, baseUrl) {
        const zoomed = { ...DESKTOP, viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1.25 };
        const cases = [
            ['desktop', DESKTOP, false], ['desktop-dark', DESKTOP, true], ['zoom125', zoomed, false],
            ['phone', PHONE, false], ['phone-dark', PHONE, true], ['narrow', { ...PHONE, viewport: { width: 320, height: 640 } }, false]
        ];
        const check = async ([name, device, dark]) => {
            const channels = makeChannels();
            channels.push({ ...channels[1], id: 3, name: 'Анна Тестова', isDm: true, dmOtherUserId: 2, unreadCount: 0 });
            const chat = await openChat(browser, baseUrl, device, { dark, channels, dismissPush: true, messages: { 1: makeMessages(40) } });
            const { page } = chat;
            const look = () => page.evaluate(() => {
                const box = selector => {
                    const r = document.querySelector(selector).getBoundingClientRect();
                    return [r.top, r.height].map(value => Math.round(value * 10) / 10).join('/');
                };
                return {
                    feed: box('#chatMessages'), last: box('#chatMessages .chat-message:last-of-type'), header: box('.chat-header'),
                    input: box('.chat-input-area'), wallpaper: box('#chatWallpaper'),
                    desc: document.getElementById('chatHeaderDesc').textContent
                };
            });
            const say = (channelId, userId, username) => page.evaluate(payload => {
                window.dispatchEvent(new CustomEvent('ws:chat', { detail: { eventType: 'chat:typing', payload } }));
            }, { channelId, userId, username });
            const still = (now, before, when) => {
                for (const part of ['feed', 'last', 'header', 'input', 'wallpaper']) assert.equal(now[part], before[part], `${name}: ${part} ${when}`);
            };
            const input = page.locator('#chatInput');
            await input.focus();
            await page.waitForTimeout(500);
            const before = await look();
            for (const theme of ['party', 'calm', 'park']) {
                await page.evaluate(id => document.getElementById('chatWallpaper').setAttribute('data-wallpaper', id), theme);
                for (const letter of 'пʼятнадцять літ') {
                    await page.keyboard.type(letter);
                    still(await look(), before, `after a letter on ${theme}`);
                }
                await input.fill('');
                still(await look(), before, 'after the text is erased');
            }
            await say(1, 2, 'anna');
            await say(3, 2, 'anna');
            const typing = await look();
            assert.equal(typing.desc, 'Анна Т. друкує');
            still(typing, before, 'while somebody types');
            await shot(page, `typing-${name}`);
            // Several lines: the feed gets shorter, the background keeps its place and size.
            await input.fill('Один\nДва\nТри\nЧотири');
            await page.waitForTimeout(150);
            const tall = await look();
            assert.notEqual(tall.input, before.input);
            assert.equal(tall.wallpaper, before.wallpaper, `${name}: the background with a tall input`);
            await page.waitForFunction(() => !/друку/.test(document.getElementById('chatHeaderDesc').textContent), null, { timeout: 5000 });
            if (device.isMobile) {
                await say(3, 2, 'anna');
                await page.click('#chatToggleSidebar');
                await page.waitForTimeout(400);
                await shot(page, `typing-list-${name}`);
            }
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        };
        // Independent pages: three at a time.
        const worker = async () => { while (cases.length) await check(cases.shift()); };
        await Promise.all([worker(), worker(), worker()]);
    },

    // The buttons of a message leave its text readable, and every one of them can be pressed.
    async actions(browser, baseUrl) {
        const tablet = { ...PHONE, viewport: { width: 768, height: 1024 } };
        const cases = [
            ['narrow', { ...PHONE, viewport: { width: 320, height: 640 } }, false], ['phone', PHONE, false], ['phone-dark', PHONE, true],
            ['tablet', tablet, false], ['desktop', DESKTOP, false], ['desktop-dark', DESKTOP, true]
        ];
        for (const [name, device, dark] of cases) {
            const messages = makeMessages(30);
            messages[28].content = 'Добре';
            messages[29].content = 'Ок';
            const chat = await openChat(browser, baseUrl, device, { dark, dismissPush: true, messages: { 1: messages } });
            const { page } = chat;
            await page.waitForTimeout(500);
            const show = async (message) => {
                const text = message.locator('.chat-bubble-content');
                if (device.hasTouch) await text.tap();
                else await text.hover();
                await message.locator('.chat-msg-actions').waitFor();
                await page.waitForTimeout(300);
                return message.evaluate(el => {
                    const rect = node => node.getBoundingClientRect();
                    const bar = rect(el.querySelector('.chat-msg-actions'));
                    const text = rect(el.querySelector('.chat-bubble-content'));
                    const feed = rect(document.getElementById('chatMessages'));
                    const buttons = [...el.querySelectorAll('.chat-msg-action-btn')];
                    return {
                        covered: Math.max(0, Math.min(bar.bottom, text.bottom) - Math.max(bar.top, text.top)) > 0 &&
                            Math.min(bar.right, text.right) > Math.max(bar.left, text.left),
                        inside: bar.top >= feed.top && bar.bottom <= feed.bottom && bar.left >= feed.left && bar.right <= feed.right,
                        smallest: Math.min(...buttons.map(button => Math.min(button.offsetWidth, button.offsetHeight))),
                        pressable: buttons.every(button => {
                            const r = rect(button);
                            return button.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
                        })
                    };
                });
            };
            const close = async () => {
                await page.mouse.move(1, 1);
                await page.locator('.chat-header').dispatchEvent('pointerdown');
                await page.waitForTimeout(200);
            };
            const own = page.locator('.chat-message[data-message-id="1030"]');
            const other = page.locator('.chat-message[data-message-id="1029"]');
            for (const [who, message] of [['own', own], ['other', other]]) {
                const seen = await show(message);
                await shot(page, `actions-${who}-${name}`);
                assert.equal(seen.covered, false, `${name}: the buttons cover the ${who} text`);
                assert.ok(seen.inside, `${name}: the buttons of the ${who} message are on the screen`);
                assert.ok(seen.smallest >= (device.hasTouch ? 42 : 30), `${name}: buttons are ${seen.smallest}px`);
                assert.ok(seen.pressable, `${name}: every button of the ${who} message can be pressed`);
                await close();
            }
            // At the very top there is no room above: the buttons go under the message.
            await page.evaluate(() => { document.getElementById('chatMessages').scrollTop = 0; });
            await page.waitForTimeout(300);
            const first = await show(page.locator('.chat-message[data-message-id="1002"]'));
            await shot(page, `actions-first-${name}`);
            assert.ok(first.inside && first.pressable, `${name}: the first message's buttons are on the screen`);
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        }
    },

    // With one to three messages the phone keyboard must not hide them.
    async keyboard(browser, baseUrl) {
        for (const count of [1, 2, 3, 50]) {
            const chat = await openChat(browser, baseUrl, PHONE, { dismissPush: true, messages: { 1: makeMessages(count) } });
            const { page } = chat;
            const look = () => page.evaluate(() => {
                const rows = [...document.querySelectorAll('.chat-message')].map(el => el.getBoundingClientRect());
                const input = document.querySelector('.chat-input-area').getBoundingClientRect();
                const round = Math.round;
                return {
                    first: round(rows[0].top), last: round(rows[rows.length - 1].bottom), lastTop: round(rows[rows.length - 1].top),
                    input: round(input.top), inputBottom: round(input.bottom),
                    pan: window.visualViewport.offsetTop, bottom: window.__phone.visibleBottom()
                };
            });
            const before = await look();
            for (const pan of [0, 160, 336]) {
                await page.evaluate(value => window.__phone.show(336, value), pan);
                await page.waitForTimeout(900); // after the last settle pass
                const open = await look();
                await shot(page, `keyboard-${count}-pan${pan}`);
                const label = `${count} messages, pan ${pan} ${JSON.stringify(open)}`;
                assert.ok(open.inputBottom <= open.bottom + 1, `the input is above the keyboard: ${label}`);
                assert.ok(open.last <= open.input + 1, `the last message is above the input: ${label}`);
                assert.ok(open.lastTop >= open.pan, `the last message is on the visible part: ${label}`);
                if (count <= 3) assert.ok(open.input - open.last < 40, `the messages sit next to the input: ${label}`);
            }
            await page.evaluate(() => window.__phone.show(0, 0));
            await page.waitForTimeout(1000);
            const after = await look();
            assert.ok(Math.abs(after.first - before.first) < 2 && Math.abs(after.input - before.input) < 2, `${count}: everything is back`);
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        }
    },

    // Archiving goes back to the list: nothing opens by itself, on a computer and on a phone.
    async archive(browser, baseUrl) {
        for (const [name, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            const channels = makeChannels();
            const routes = [[/^PATCH \/api\/chat\/channels\/1$/, (route, request, url, state) => {
                state.channels = state.channels.filter(row => row.id !== 1);
                return json(route, { success: true });
            }]];
            const chat = await openChat(browser, baseUrl, device, { channels, routes, query: '?channelId=1' });
            const { page, state } = chat;
            await page.click('#chatInfoBtn');
            await page.click('.chat-info-danger button');
            await page.click('.confirm-ok');
            await page.waitForSelector('#chatDialogState:not(.hidden)', { state: 'attached' });
            await page.waitForTimeout(700);
            await shot(page, `archive-${name}`);
            const row = page.locator('.chat-channel-item[data-channel-id="2"]');
            const box = await row.boundingBox();
            assert.ok(box && box.x >= 0, `${name}: the list is on the screen`);
            assert.match(await row.innerText(), /3/, 'the unread count stays');
            assert.equal(await page.locator('.chat-channel-item.active').count(), 0);
            assert.notEqual(await page.evaluate(() => document.activeElement.id), 'chatInput');
            assert.equal(new URL(page.url()).search, '');
            assert.equal(state.writes.filter(write => /channels\/2\/read/.test(write.call)).length, 0);
            assert.deepEqual(state.errors, []);
            await chat.close();
        }
    },

    async mention(browser, baseUrl) {
        for (const [name, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            const chat = await openChat(browser, baseUrl, { ...device }, { dark: name === 'phone' });
            const { page } = chat;
            await page.click('#chatInput');
            await page.keyboard.type('@');
            await page.waitForSelector('.chat-mention-item.outside');
            await shot(page, `mention-${name}`);
            const names = await page.locator('.chat-mention-popup-header').allInnerTexts();
            assert.deepEqual(names.map(text => text.toLowerCase()), ['учасники', 'не в каналі']);
            await page.click('.chat-mention-item.outside');
            await page.waitForSelector('.confirm-cancel');
            await shot(page, `mention-ask-${name}`);
            await page.keyboard.press('Enter');
            await page.waitForTimeout(200);
            assert.equal(chat.state.writes.filter(write => /members/.test(write.call)).length, 0, 'Enter by accident adds nobody');
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        }
    },

    // The chat opens at its end also when the last messages are slow photos; a reader above is not moved.
    async photo(browser, baseUrl) {
        let settled;
        const photo = async (route, request, url) => {
            await settled;
            const [width, height] = url.pathname.match(/(\d+)x(\d+)/).slice(1);
            return route.fulfill({
                contentType: 'image/png', body: greyPng(Number(width), Number(height))
            }).catch(() => {});
        };
        const gap = page => page.evaluate(() => {
            const list = document.getElementById('chatMessages');
            return list.scrollHeight - list.scrollTop - list.clientHeight;
        });
        // Where a line of the text stands on the screen.
        const line = page => page.evaluate(() => document.querySelector('.chat-message[data-message-id="1027"]').getBoundingClientRect().top);
        for (const [name, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            for (const sizes of [['640x480'], ['600x1600'], ['640x480', '600x1600']]) {
                for (const reading of [false, true]) {
                    const list = makeMessages(30);
                    sizes.forEach((size, i) => {
                        const at = list.length - sizes.length + i;
                        list[at] = { ...list[at], content: '', contentType: 'file', metadata: { file: { type: 'image', url: `/uploads/chat/${size}.png`, name: 'photo.png' } } };
                    });
                    // The photos wait until the page has settled: the notice about notifications also moves the list.
                    let release;
                    settled = new Promise(resolve => { release = resolve; });
                    const chat = await openChat(browser, baseUrl, device, { messages: { 1: list }, routes: [[/^GET \/api\/chat\/uploads\//, photo]] });
                    const { page } = chat;
                    const label = `${name} ${sizes} reading=${reading}`;
                    await page.waitForTimeout(1200);
                    if (reading) await page.evaluate(() => { document.getElementById('chatMessages').scrollTop -= 90; });
                    await page.waitForTimeout(100);
                    const top = await line(page);
                    release();
                    await page.waitForFunction(() => [...document.querySelectorAll('.chat-attached-image')].every(img => img.naturalHeight));
                    await page.waitForTimeout(250);
                    const now = await line(page);
                    if (reading) assert.ok(Math.abs(now - top) < 3, `${label}: the reader stays, ${top} -> ${now}, ${await gap(page)} px to the end`);
                    else assert.ok(await gap(page) < 3, `${label}: ${await gap(page)} px short of the end`);
                    if (!reading) await shot(page, `photo-${name}-${sizes.join('-')}`);
                    assert.deepEqual(chat.state.errors, []);
                    await chat.close();
                }
            }
        }
    },

    // «Немає зв'язку» is a line under the header and covers nothing.
    async offline(browser, baseUrl) {
        for (const [width, height] of [[1280, 800], [500, 800], [390, 844], [320, 640]]) {
            const chat = await openChat(browser, baseUrl, { ...(width < 768 ? PHONE : DESKTOP), viewport: { width, height } }, { dark: width === 390, query: '?channelId=1' });
            const { page } = chat;
            const parts = () => page.evaluate(() => Object.fromEntries(
                ['.header', '.crm-connection-lost', '.chat-layout', '.chat-main', '.chat-input-area'].map(name => {
                    const el = document.querySelector(name);
                    const box = el && el.getBoundingClientRect();
                    return [name, box && { top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width) }];
                })
            ));
            const before = await parts();
            await page.evaluate(() => window.dispatchEvent(new Event('offline')));
            await page.waitForSelector('.crm-connection-lost');
            await page.waitForTimeout(300);
            const during = await parts();
            await shot(page, `offline-${width}`);
            const label = `${width}: ${JSON.stringify(during)}`;
            const bar = during['.crm-connection-lost'];
            assert.ok(bar.top >= during['.header'].bottom - 1, `under the header ${label}`);
            assert.ok(during['.chat-layout'].top >= bar.bottom - 1, `above the chat ${label}`);
            assert.ok(during['.chat-input-area'].bottom <= height + 1, `the input is on the screen ${label}`);
            assert.ok(bar.bottom - bar.top <= 64, `a thin line ${label}`);
            await page.evaluate(() => document.getElementById('crmConnectionLost').remove()); // what ParkWS does when it is back
            await page.waitForTimeout(300);
            const after = await parts();
            assert.deepEqual(after['.chat-layout'], before['.chat-layout']);
            assert.deepEqual(after['.chat-input-area'], before['.chat-input-area']);
            await chat.close();
        }
    },

    // «(ред.)» on every message of a group; short names; the caret in the thread field on a computer only.
    async details(browser, baseUrl) {
        for (const [name, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            const list = makeMessages(4).map(row => ({
                ...row, userId: 2, username: 'anna', displayName: 'Анна Тестова', editedAt: new Date().toISOString(), isEdited: true
            }));
            const chat = await openChat(browser, baseUrl, device, { messages: { 1: list } });
            const { page } = chat;
            await shot(page, `details-${name}`);
            const marks = await page.locator('.chat-message .chat-bubble-edited').evaluateAll(els => els.map(el => el.getClientRects().length > 0));
            assert.deepEqual(marks, [true, true, true, true]);
            assert.equal(await page.locator('.chat-bubble-username').first().innerText(), 'Анна Т.');
            if (name === 'phone') {
                await page.locator('.chat-message').last().dispatchEvent('contextmenu');
            } else {
                await page.locator('.chat-message').last().click({ button: 'right' });
            }
            await page.getByText('Почати тред').first().click();
            await page.waitForTimeout(700);
            await shot(page, `thread-${name}`);
            const focus = await page.evaluate(() => document.activeElement.id);
            if (name === 'desktop') assert.equal(focus, 'chatThreadInput');
            else assert.notEqual(focus, 'chatThreadInput');
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        }
    },

    // «/» opens the templates: arrows move, Enter takes the highlighted one and sends nothing, Escape closes.
    async slash(browser, baseUrl) {
        const templates = ['адреса', 'аванс', 'акція'].map((shortcut, i) => ({ id: i + 1, shortcut, content: `Текст ${shortcut}` }));
        const chat = await openChat(browser, baseUrl, DESKTOP, { routes: [[/GET \/api\/chat\/templates$/, route => json(route, templates)]] });
        const { page } = chat;
        const active = () => page.locator('.chat-slash-item.active .chat-slash-cmd').innerText();
        const input = page.locator('#chatInput');
        await input.focus();
        await page.keyboard.type('/а');
        await page.waitForSelector('.chat-slash-popup');
        assert.equal(await active(), '/адреса');
        await page.keyboard.press('ArrowDown');
        assert.equal(await active(), '/аванс');
        await shot(page, 'slash');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert.equal(await active(), '/акція');
        await page.keyboard.press('Enter');
        assert.equal(await input.inputValue(), 'Текст акція');
        assert.equal(await page.locator('.chat-slash-popup').isVisible(), false);
        await input.fill('');
        await page.keyboard.type('/ав');
        await page.keyboard.press('Tab');
        assert.equal(await input.inputValue(), 'Текст аванс');
        await input.fill('');
        await page.keyboard.type('/');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.chat-slash-popup').isVisible(), false);
        assert.equal(await input.inputValue(), '/');
        assert.deepEqual(chat.state.writes.filter(write => /messages$/.test(write.call)), [], 'nothing was sent');
        assert.deepEqual(chat.state.errors, []);
        await chat.close();
    },

    // A template is deleted after a question, by its button or by Delete; the built-in line has no button.
    async template(browser, baseUrl) {
        for (const viewport of [DESKTOP, PHONE]) {
            const templates = ['адреса', 'аванс', 'акція'].map((shortcut, i) => ({ id: i + 1, shortcut, content: `Дуже довгий текст шаблону ${shortcut} для перевірки рядка` }));
            let refuse = false;
            const deleted = [];
            const chat = await openChat(browser, baseUrl, viewport, { routes: [
                [/GET \/api\/chat\/templates$/, route => json(route, templates)],
                [/DELETE \/api\/chat\/templates\/\d+$/, route => {
                    if (refuse) return json(route, { error: 'x' }, 500);
                    deleted.push(Number(route.request().url().split('/').pop()));
                    return json(route, { success: true });
                }]
            ] });
            const { page } = chat;
            const names = () => page.locator('.chat-slash-cmd').allInnerTexts();
            const input = page.locator('#chatInput');
            await input.focus();
            await page.keyboard.type('/');
            await page.waitForSelector('.chat-slash-popup');
            assert.equal(await page.locator('.chat-slash-delete').count(), 3);
            assert.equal(await page.locator('.chat-slash-item', { hasText: '/шаблон' }).locator('.chat-slash-delete').count(), 0);
            const box = await page.locator('.chat-slash-delete').first().boundingBox();
            assert.ok(box.width >= 44 && box.height >= 44 && box.x + box.width <= viewport.viewport.width, JSON.stringify(box));
            await shot(page, `template-${viewport === PHONE ? 'phone' : 'desktop'}`);

            // «Скасувати» leaves everything as it was.
            await page.locator('.chat-slash-delete').nth(1).click();
            await page.getByRole('button', { name: 'Скасувати' }).click();
            await page.waitForSelector('.chat-slash-popup', { state: 'visible' });
            assert.deepEqual(deleted, []);
            assert.equal(await input.inputValue(), '/');

            await page.locator('.chat-slash-delete').nth(1).click();
            await page.locator('.confirm-overlay').getByRole('button', { name: 'Видалити' }).click();
            await page.waitForFunction(() => document.querySelectorAll('.chat-slash-delete').length === 2);
            assert.deepEqual(deleted, [2]);
            assert.deepEqual(await names(), ['/адреса', '/акція', '/шаблон']);

            await page.keyboard.press('Delete');
            await page.locator('.confirm-overlay').getByRole('button', { name: 'Видалити' }).click();
            await page.waitForFunction(() => document.querySelectorAll('.chat-slash-delete').length === 1);
            assert.deepEqual(deleted, [2, 1]);
            assert.deepEqual(chat.state.errors, []);

            // A refusal keeps the template.
            refuse = true;
            await page.locator('.chat-slash-delete').first().click();
            await page.locator('.confirm-overlay').getByRole('button', { name: 'Видалити' }).click();
            await page.getByText('Шаблон не видалено').first().waitFor();
            assert.deepEqual(await names(), ['/акція', '/шаблон']);
            assert.equal(await input.inputValue(), '/');
            await chat.close();
        }
    },

    // The first own message of the day gets «Сьогодні» above it, the second one does not.
    async today(browser, baseUrl) {
        const old = makeMessages(3).map(row => ({ ...row, createdAt: new Date(Date.now() - 86400000).toISOString() }));
        let id = 1100;
        const send = (route, request) => {
            id += 1;
            const body = JSON.parse(request.postData());
            return json(route, { ...old[1], ...body, id, seq: id - 1090, createdAt: new Date().toISOString() }, 201);
        };
        const chat = await openChat(browser, baseUrl, PHONE, { messages: { 1: old }, routes: [[/POST .*\/channels\/1\/messages$/, send]] });
        const { page } = chat;
        const days = () => page.locator('.chat-date-divider').allInnerTexts();
        assert.deepEqual((await days()).map(text => text.toLowerCase()), ['вчора']);
        for (const text of ['Доброго ранку', 'І ще одне']) {
            await page.fill('#chatInput', text);
            await page.click('#chatSendBtn');
            await page.locator('.chat-message', { hasText: text }).waitFor();
            await page.waitForTimeout(700);
            assert.deepEqual((await days()).map(day => day.toLowerCase()), ['вчора', 'сьогодні']);
        }
        const above = await page.locator('.chat-message', { hasText: 'Доброго ранку' })
            .evaluate(el => (el.previousElementSibling || el.parentElement.previousElementSibling).className);
        assert.match(above, /chat-date-divider/);
        await shot(page, 'today');
        assert.deepEqual(chat.state.errors, []);
        await chat.close();
    },

    // Two people with one short name differ by their job; the others stay without it.
    async namesakes(browser, baseUrl) {
        const people = [
            { ...CHAT_USERS[0], position: 'Керівник' },
            { id: 2, username: 'ira.one', displayName: 'Іра Коваль', position: 'Аніматор' },
            { id: 3, username: 'ira.two', displayName: 'Іра Кравець', position: 'Адміністратор' },
            { id: 4, username: 'andriy', displayName: 'Андрій Тестовий', position: 'Кухар' }
        ];
        const list = makeMessages(3).map((row, i) => ({
            ...row, userId: people[i + 1].id, username: people[i + 1].username, displayName: people[i + 1].displayName
        }));
        for (const [name, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            const chat = await openChat(browser, baseUrl, device, {
                messages: { 1: list }, routes: [[/GET \/api\/chat\/users$/, route => json(route, people)]]
            });
            const { page } = chat;
            await page.waitForTimeout(500);
            const names = await page.locator('.chat-bubble-username').evaluateAll(els => els.map(el => {
                const job = el.parentElement.querySelector('.chat-name-job');
                return el.textContent + (job && job.getClientRects().length ? ` ${job.textContent}` : '');
            }));
            await shot(page, `namesakes-${name}`);
            assert.deepEqual(names.map(text => text.replace(/\s+/g, ' ').trim()), ['Іра К. Аніматор', 'Іра К. Адміністратор', 'Андрій Т.']);
            assert.deepEqual(chat.state.errors, []);
            await chat.close();
        }
    },

    // Turning the phone, with and without the keyboard, keeps the input and the last message on the screen.
    async rotate(browser, baseUrl) {
        const chat = await openChat(browser, baseUrl, PHONE, { messages: { 1: makeMessages(40) } });
        const { page } = chat;
        const check = async (label) => {
            await page.waitForTimeout(500);
            const now = await page.evaluate(() => {
                const bottom = selector => Math.round(document.querySelector(selector).getBoundingClientRect().bottom);
                return {
                    input: bottom('.chat-input-area'), feed: bottom('#chatMessages'), last: bottom('#chatMessages .chat-message:last-of-type'),
                    visible: Math.round(window.__phone.visibleBottom()), wide: document.documentElement.scrollWidth - window.innerWidth
                };
            });
            await shot(page, `rotate-${label}`);
            const text = `${label} ${JSON.stringify(now)}`;
            assert.ok(now.input <= now.visible + 1, `the input is visible: ${text}`);
            assert.ok(now.last <= now.feed + 1, `the last message is visible: ${text}`);
            assert.ok(now.wide <= 0, `no sideways scroll: ${text}`);
        };
        await check('portrait');
        await page.setViewportSize({ width: 844, height: 390 });
        await check('landscape');
        await page.locator('#chatInput').focus();
        await page.evaluate(() => window.__phone.show(200));
        await check('landscape-keyboard');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.__phone.show(330));
        await check('portrait-keyboard');
        await page.evaluate(() => { document.activeElement.blur(); window.__phone.show(0, 0); });
        await check('portrait-again');
        assert.deepEqual(chat.state.errors, []);
        await chat.close();
    }
};

async function main() {
    const engine = requirePlaywright()[ENGINE];
    const browser = await engine.launch();
    const fixture = await createStaticServer();
    // Independent pages: four checks at a time.
    const queue = Object.keys(CHECKS).filter(name => !ONLY || ONLY.split(',').includes(name));
    const worker = async () => {
        for (let name = queue.shift(); name; name = queue.shift()) {
            try {
                await CHECKS[name](browser, fixture.baseUrl);
                console.log(`ok ${name} (${ENGINE})`);
            } catch (error) {
                process.exitCode = 1;
                console.error(`not ok ${name} (${ENGINE})\n${error.stack}`);
            }
        }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    await browser.close();
    fixture.server.close();
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
