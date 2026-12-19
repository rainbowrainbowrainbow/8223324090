#!/usr/bin/env node
'use strict';

// Browser smoke for the right-hand chat panels, the reactions window and the member confirm dialog (Package 4, stream A).
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_PANELS_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_PANELS_SHOT_DIR || '';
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
    { name: '1920', viewport: { width: 1920, height: 1080 }, isMobile: false, hasTouch: false },
    { name: '1024', viewport: { width: 1024, height: 768 }, isMobile: false, hasTouch: false },
    { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    { name: '320', viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }
];

const USER = {
    id: 905,
    username: 'chat.panels.qa',
    name: 'Chat Panels QA',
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
    { id: 1, name: 'Тестовий канал', type: 'group', unreadCount: 0, isDm: false, canManage: true },
    { id: 3, name: 'Анна Тестова', type: 'dm', unreadCount: 0, isDm: true, dmOtherUserId: 2 }
];
const MEMBERS = [{ id: 905, username: USER.username, name: USER.name }]
    .concat(Array.from({ length: 30 }, (_, i) => ({ id: i + 2, username: 'member' + (i + 2), name: 'Учасник ' + (i + 2) })));
// 00:30 in Kyiv on 10 December is still 9 December in New York, the time zone of this browser.
const AFTER_MIDNIGHT = '2026-12-09T22:30:00.000Z';

function messagesFor(channelId) {
    return Array.from({ length: 40 }, (_, i) => ({
        id: channelId * 1000 + i + 1, seq: i + 1, channelId,
        userId: i % 2 ? 905 : 2, username: i % 2 ? USER.username : 'member2', displayName: i % 2 ? USER.name : 'Анна',
        content: 'Повідомлення ' + (i + 1), threadReplyCount: i === 38 ? 1 : 0,
        createdAt: new Date(Date.parse(AFTER_MIDNIGHT) + i * 1000).toISOString()
    }));
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const removed = request.method() === 'DELETE' && url.pathname.match(/\/channels\/1\/members\/(\d+)$/);
        if (removed) {
            state.members = state.members.filter(u => u.id !== Number(removed[1]));
            return json(route, { success: true });
        }
        if (request.method() !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname === '/api/chat/users') return json(route, MEMBERS);
        const channel = url.pathname.match(/^\/api\/chat\/channels\/(\d+)\/(messages|pinned|members)$/);
        if (channel && channel[2] === 'messages') return json(route, messagesFor(Number(channel[1])));
        if (channel && channel[2] === 'pinned') return json(route, [messagesFor(Number(channel[1]))[0]]);
        if (channel) return json(route, state.members.map(u => ({ userId: u.id, id: u.id, username: u.username, displayName: u.name })));
        if (/\/messages\/\d+\/thread$/.test(url.pathname)) return json(route, [{ ...messagesFor(1)[1], id: 5001, seq: 50, replyTo: 1039, content: 'Відповідь у треді' }]);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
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

async function openChat(page, name) {
    await openList(page);
    await page.locator('#chatChannelsList .chat-channel-item', { hasText: name }).first().click();
    await page.waitForFunction(n => document.getElementById('chatHeaderName').textContent.indexOf(n) === 0, name);
    await page.waitForSelector('.chat-message');
    await page.waitForTimeout(300);
}

const shown = (page, selector) => page.evaluate(s => {
    const el = document.querySelector(s);
    if (!el || !el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    return r.width > 100 && r.left < innerWidth && r.right > 0;
}, selector);

// Every scrolled box around the chat: none of them may move while a dialog opens and closes.
const scrolled = page => page.evaluate(() => {
    const boxes = [document.scrollingElement, document.body];
    for (let el = document.getElementById('chatInfoPanel'); el && el !== document.body; el = el.parentElement) boxes.push(el);
    return boxes.map(el => (el.id || el.className || el.tagName) + ':' + el.scrollTop + '/' + el.scrollLeft).join(' ');
});

async function runViewport(chromium, fixture, device) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = { members: MEMBERS.slice() };
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'America/New_York',
        viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-panels-fixture');
        localStorage.setItem('pzp_access_token', 'chat-panels-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => pageErrors.push(error.message));
    const label = device.name;
    const panel = '#chatInfoPanel';
    const thread = '#chatThreadPanel';
    const openThread = () => page.evaluate(() => document.querySelector('.chat-thread-badge').click());
    // Two frames for anything just scheduled, then the end of every finite animation.
    const settle = () => page.evaluate(async () => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        await Promise.allSettled(document.getAnimations().filter(a => a.effect.getComputedTiming().endTime < 5000).map(a => a.finished));
    });
    try {
        await page.goto(fixture.baseUrl + '/chat', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await openChat(page, 'Тестовий канал');

        // 1. One panel at a time, in both directions.
        await openThread();
        await page.waitForSelector('.chat-thread-msg');
        await settle();
        assert.equal(await shown(page, thread), true, label + ': the thread opens');
        await shot(page, label + '-thread');
        await page.evaluate(() => document.getElementById('chatInfoBtn').click());
        await page.waitForSelector('.chat-info-member');
        await settle();
        assert.deepEqual([await shown(page, thread), await shown(page, panel)], [false, true], label + ': members replace the thread');

        // 28. Both tabs whole, each with an icon and its label.
        const tabs = await page.evaluate(() => {
            const box = document.querySelector('.chat-info-tabs').getBoundingClientRect();
            return [...document.querySelectorAll('.chat-info-tab')].map(tab => {
                const r = tab.getBoundingClientRect();
                return { text: tab.textContent.trim(), icon: !!tab.querySelector('svg').getClientRects().length, whole: r.left >= box.left && r.right <= box.right + 0.5 && tab.scrollWidth <= tab.clientWidth };
            });
        });
        assert.deepEqual(tabs, ['Учасники', 'Нотатки'].map(text => ({ text, icon: true, whole: true })), label + ': tabs');
        await shot(page, label + '-members');

        // 31. Removing a member moves nothing and updates the number in the header at once.
        const remove = page.locator('.chat-info-member-remove').last();
        await remove.scrollIntoViewIfNeeded();
        await remove.evaluate(el => el.focus());
        const before = await scrolled(page);
        const listTop = () => page.evaluate(() => document.getElementById('infoTab-members').scrollTop);
        const listBefore = await listTop();
        assert.ok(listBefore > 500, label + ': the list is scrolled down');
        // As on a real network, the new list takes a moment; the old one must not collapse meanwhile.
        await page.route('**/channels/1/members', async route => {
            await new Promise(resolve => setTimeout(resolve, 300));
            await route.fallback();
        });
        await remove.click();
        await page.waitForSelector('.confirm-overlay');
        await settle();
        await shot(page, label + '-confirm');
        const during = await scrolled(page);
        await page.locator('.confirm-overlay button').filter({ hasText: /Видалити|Так|Підтвердити/ }).last().click();
        await page.waitForFunction(() => document.querySelectorAll('.chat-info-member').length === 30);
        await settle();
        const after = await scrolled(page);
        assert.equal(during, before, label + ': the dialog does not move the page');
        assert.equal(after, before, label + ': the page stays in place after the dialog');
        const listAfter = await listTop();
        assert.ok(listBefore - listAfter < 80, label + ': the member list stays in place: ' + listBefore + ' -> ' + listAfter);
        await shot(page, label + '-after-remove');
        assert.match(await page.textContent('.chat-header'), /30 учасників/, label + ': the header shows the new number');

        // 23 and 41. Pins open from the header button and show the date the feed shows.
        await page.evaluate(() => document.getElementById('chatPinBtn').click());
        await page.waitForSelector('.chat-pinned-item');
        await settle();
        assert.match(await page.textContent('.chat-date-divider'), /10 грудня/, label + ': feed date');
        assert.match(await page.textContent('.chat-pinned-item'), /10 груд/, label + ': pinned date');
        await shot(page, label + '-pins');
        await openThread();
        await page.waitForSelector('.chat-thread-msg');
        await settle();
        assert.deepEqual([await shown(page, thread), await shown(page, panel)], [true, false], label + ': the thread replaces the pins');
        await page.evaluate(() => document.getElementById('chatThreadClose').click());

        // 16. The reactions window waits for the person.
        const react = () => page.evaluate(() => [...document.querySelectorAll('#chatMessages [data-action="react"]')].pop().click());
        await react();
        await page.waitForSelector('.chat-emoji-picker');
        await page.waitForTimeout(10000);
        assert.equal(await page.locator('.chat-emoji-picker').count(), 1, label + ': the reactions window is still there after 10 seconds');
        await shot(page, label + '-reactions');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.chat-emoji-picker').count(), 0, label + ': Escape closes it');
        await react();
        await page.waitForSelector('.chat-emoji-picker');
        await page.waitForTimeout(100);
        await page.click('#chatHeaderName', { force: true });
        assert.equal(await page.locator('.chat-emoji-picker').count(), 0, label + ': a click outside closes it');

        // 23. A direct chat has the same button.
        await openChat(page, 'Анна Тестова');
        await page.click('#chatPinBtn');
        await page.waitForSelector('.chat-pinned-item');
        await settle();
        assert.equal(await shown(page, panel), true, label + ': pins open in a direct chat');
        await shot(page, label + '-dm-pins');
        assert.deepEqual(pageErrors, [], label + ': no page errors');
    } finally {
        await browser.close();
    }
}

async function main() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    try {
        // Each size has its own browser and its own fixture state, so they do not wait for each other.
        const results = await Promise.allSettled(VIEWPORTS.map(device => runViewport(chromium, fixture, device)));
        const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
        failures.forEach(failure => console.error(failure));
        assert.equal(failures.length, 0, failures.length + ' of ' + VIEWPORTS.length + ' viewports failed');
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
