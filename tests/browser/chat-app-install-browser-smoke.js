#!/usr/bin/env node
'use strict';

// Browser smoke for the installable "Genix Чат" app at 390px: the public /install page on
// iPhone, Android and desktop, the short menu inside the chat app, the full menu in the
// installed CRM app, the iPhone hint, and where a logged-out launch leads.
// All API calls are answered from fixtures: nothing here talks to a real chat or person.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { TABS, tabsForRole } = require('../../js/chat-app-mode');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const SHOT_DIR = process.env.CHAT_APP_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const UA = {
    iphoneSafari: `${IOS} Version/17.5 Mobile/15E148 Safari/604.1`,
    iphoneChrome: `${IOS} CriOS/131.0.0.0 Mobile/15E148 Safari/604.1`,
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
};
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const PAGES = ['/chat', '/profile', '/tasks', '/customers', '/dashboard', '/'];
const USER = {
    id: 906,
    username: 'chat.app.qa',
    name: 'Chat App QA',
    role: 'admin',
    businessContexts: ['event_genix'],
    defaultBusinessContext: 'event_genix',
    activeBusinessContext: 'event_genix',
    pageAllowlist: PAGES
};
const snapshot = buildCapabilitySnapshot(USER);
const PERMISSIONS = {
    role: USER.role,
    roles: [USER.role],
    pageAllowlist: PAGES,
    actionAllowlist: [],
    actionDenylist: [],
    pages: snapshot.pages,
    actions: snapshot.actions,
    capabilities: snapshot.decisions,
    capabilityCatalog: snapshot.catalog
};
const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix',
    activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { chat: true } } }]
};
const CHANNELS = [{ id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false }];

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
        if (relative === 'sales-funnel') relative = 'leads';
        if (relative === 'art') relative = 'art-director';
        if (!path.extname(relative)) relative += '.html';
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

const json = (route, payload, status = 200) => route.fulfill({
    status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload)
});

async function openContext(browser, baseUrl, { user = USER, permissions = PERMISSIONS, businessProfile = BUSINESS_PROFILE, loggedIn = true, standalone = false, iosStandalone = false, ...options }) {
    const context = await browser.newContext({ serviceWorkers: 'block', locale: 'uk-UA', ...options });
    const state = { api: [], errors: [], loggedIn };
    await context.addInitScript(({ user, permissions, loggedIn: withUser, standalone: alone, iosStandalone: iosAlone }) => {
        if (withUser) {
            localStorage.setItem('pzp_token', 'chat-app-fixture');
            localStorage.setItem('pzp_access_token', 'chat-app-fixture');
            localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
        }
        if (alone) {
            const original = window.matchMedia.bind(window);
            window.matchMedia = (query) => (query === '(display-mode: standalone)' ? { ...original('all'), matches: true } : original(query));
        }
        if (iosAlone) Object.defineProperty(navigator, 'standalone', { value: true });
    }, { user, permissions, loggedIn, standalone, iosStandalone });
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        state.api.push(url.pathname);
        if (url.pathname === '/api/auth/login') {
            state.loggedIn = true;
            return json(route, { user, token: 'chat-app-fixture', accessToken: 'chat-app-fixture', refreshToken: 'chat-app-refresh' });
        }
        if (!state.loggedIn) return json(route, { error: 'Access token required' }, 401);
        if (url.pathname === '/api/auth/verify') return json(route, { user });
        if (url.pathname === '/api/auth/permissions') return json(route, permissions);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => state.errors.push(error.message));
    return { context, page, state };
}

async function shot(page, name, options = {}) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), ...options });
}

const visible = (page, selector) => page.locator(selector).first().isVisible();

async function checkInstallPage(browser, baseUrl) {
    const cases = [
        { name: 'iphone-safari', userAgent: UA.iphoneSafari, ...PHONE, panel: 'ios', arrow: true, warning: false },
        { name: 'iphone-chrome', userAgent: UA.iphoneChrome, ...PHONE, panel: 'ios', arrow: false, warning: true },
        { name: 'android', userAgent: UA.android, ...PHONE, panel: 'android', arrow: false, warning: false },
        { name: 'desktop', viewport: { width: 1280, height: 900 }, panel: 'desktop', arrow: false, warning: false }
    ];
    for (const { name, panel, arrow, warning, ...options } of cases) {
        const { context, page, state } = await openContext(browser, baseUrl, { loggedIn: false, ...options });
        await page.goto(`${baseUrl}/install`, { waitUntil: 'load' });
        for (const key of ['ios', 'android', 'desktop']) {
            assert.equal(await visible(page, `[data-install-panel="${key}"]`), key === panel, `${name}: ${key} panel`);
        }
        assert.equal(await visible(page, '#installArrow'), arrow, `${name}: arrow`);
        assert.equal(await visible(page, '#installIosBrowser'), warning, `${name}: Safari warning`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `${name}: no horizontal scroll`);
        const small = await page.$$eval('button', (els) => els.filter((el) => el.offsetParent && el.offsetHeight < 44).map((el) => el.textContent));
        assert.deepEqual(small, [], `${name}: buttons are at least 44px high`);
        await shot(page, `install-${name}`);
        await shot(page, `install-${name}-full`, { fullPage: true });
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
        assert.equal(await page.$eval('.install-card', (el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)', `${name}: light theme`);
        await shot(page, `install-${name}-light`, { fullPage: true });
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
        if (panel === 'android') {
            assert.equal(await visible(page, '#installAndroidButton'), false, 'no install button before the browser offers it');
            await page.evaluate(() => {
                const event = new Event('beforeinstallprompt', { cancelable: true });
                event.prompt = () => Promise.resolve();
                event.userChoice = Promise.resolve({ outcome: 'accepted' });
                window.dispatchEvent(event);
            });
            await shot(page, 'install-android-button');
            await page.click('#installAndroidButton');
            await page.waitForFunction(() => document.getElementById('installAndroidStatus').textContent.startsWith('Готово'));
        }
        if (panel === 'desktop') {
            assert.ok(await page.$eval('.install-qr', (img) => img.complete && img.naturalWidth > 0), 'QR code is loaded');
            await page.click('[data-install-device="ios"]');
            assert.ok(await visible(page, '[data-install-panel="ios"]'), 'another device can be chosen');
        }
        await page.click('#installCopyButton');
        await page.waitForFunction(() => document.getElementById('installCopyStatus').textContent !== '');
        assert.deepEqual(state.api, [], `${name}: no API calls`);
        assert.deepEqual(state.errors, [], `${name}: no page errors`);
        await context.close();
    }
}

/** The chat app has the person's tabs in its bar and no CRM menu at all. */
/** Addresses behind the tabs of a fixture person. */
const roleLinks = (role = USER.role) => tabsForRole(role).map((key) => TABS[key][1]);

async function chatAppLinks(page) {
    await page.waitForSelector('#chatAppTabs a');
    assert.equal(await page.locator('#sidebarNav, #sidebarToggle, #sidebarOverlay').count(), 0, 'no CRM menu in the chat app');
    return page.$$eval('#chatAppTabs a', (els) => els.filter((el) => el.getClientRects().length).map((el) => el.getAttribute('href')));
}

/** Links a person can see in the opened side menu of the full CRM. */
async function openMenuLinks(page) {
    await page.waitForFunction(() => document.querySelector('#sidebarLinks a[href]'), null, { polling: 100 });
    await page.click('#sidebarToggle');
    await page.waitForTimeout(600);
    return page.$$eval('#sidebarNav a[href], .sidebar-rail-float a[href], .crm-dashboard-shortcut', (els) => els
        .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
        .map((el) => el.getAttribute('href')));
}

async function checkMenus(browser, baseUrl) {
    const cases = [
        { name: 'chat-app-android', userAgent: UA.android, standalone: true, url: '/chat?source=chat-app', short: true },
        { name: 'chat-app-iphone', userAgent: UA.iphoneSafari, iosStandalone: true, url: '/chat?source=chat-app', short: true },
        { name: 'crm-app', userAgent: UA.android, standalone: true, url: '/chat', short: false },
        { name: 'browser-tab', userAgent: UA.android, url: '/chat?source=chat-app', short: false }
    ];
    for (const { name, url, short, ...options } of cases) {
        const { context, page } = await openContext(browser, baseUrl, { ...PHONE, ...options });
        await page.goto(baseUrl + url, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        const links = await (short ? chatAppLinks : openMenuLinks)(page);
        await shot(page, `menu-${name}`);
        if (short) assert.deepEqual(links, roleLinks(), `${name}: the tabs of the role`);
        else assert.ok(links.length > 5 && links.some((href) => !/^\/(chat|profile)/.test(href)), `${name}: full menu (${links})`);
        if (short) {
            await page.goto(`${baseUrl}/profile?tab=myday`, { waitUntil: 'domcontentloaded' });
            assert.deepEqual(await chatAppLinks(page), roleLinks(), `${name}: the marker survives the move to tasks`);
            await shot(page, `menu-${name}-tasks`);
        }
        await context.close();
    }
}

async function checkHint(browser, baseUrl) {
    const { context, page } = await openContext(browser, baseUrl, { ...PHONE, userAgent: UA.iphoneSafari });
    await page.goto(`${baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
    const action = page.getByRole('button', { name: 'Показати кроки' });
    await action.waitFor();
    assert.equal(await page.locator('.pwa-hint').count(), 1, 'one banner only');
    await shot(page, 'chat-iphone-hint');
    await action.click();
    await page.waitForURL(`${baseUrl}/install`);
    await context.close();
}

async function checkLoggedOutLaunch(browser, baseUrl) {
    const { context, page } = await openContext(browser, baseUrl, { ...PHONE, userAgent: UA.iphoneSafari, iosStandalone: true, loggedIn: false });
    await page.goto(`${baseUrl}/chat?source=chat-app`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(`${baseUrl}/`);
    await page.waitForSelector('#loginForm', { state: 'visible' });
    await page.waitForTimeout(400);
    await shot(page, 'chat-app-login');
    await page.fill('#username', 'chat.app.qa');
    await page.fill('#password', 'fixture-only');
    await page.click('#loginForm button[type="submit"]');
    await page.waitForURL(url => url.pathname === '/chat' && url.searchParams.get('source') === 'chat-app');
    await page.waitForSelector('#chatInput:not([disabled])');
    await shot(page, 'chat-app-after-login');
    assert.deepEqual(await chatAppLinks(page), roleLinks(), 'the short menu survives the login');
    await context.close();
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch({ headless: process.env.CHAT_APP_SMOKE_HEADLESS !== 'false' });
    try {
        await checkInstallPage(browser, baseUrl);
        await checkMenus(browser, baseUrl);
        await checkHint(browser, baseUrl);
        await checkLoggedOutLaunch(browser, baseUrl);
        console.log('Chat app install smoke passed.');
    } finally {
        await browser.close();
        server.close();
    }
}

module.exports = { BUSINESS_PROFILE, PHONE, UA, USER, createStaticServer, openContext, requirePlaywright, roleLinks, shot };

if (require.main === module) main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
