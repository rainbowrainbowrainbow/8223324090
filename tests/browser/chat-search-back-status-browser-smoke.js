#!/usr/bin/env node
'use strict';

// Browser smoke: search in one conversation, Escape and the real browser Back over open panels,
// mentions, and the person's own status, on a computer, on a phone and in the chat app.
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.
// CHAT_SEARCH_ENGINE=webkit runs the same checks in Safari's engine.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_SEARCH_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_SEARCH_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const ENGINE = process.env.CHAT_SEARCH_ENGINE || 'chromium';
const VIEWPORTS = [
    { name: 'phone-320', viewport: { width: 320, height: 568 }, hasTouch: true },
    { name: 'phone-390', viewport: { width: 390, height: 844 }, hasTouch: true },
    { name: 'chat-app-390', viewport: { width: 390, height: 844 }, hasTouch: true, app: true },
    { name: 'phone-landscape', viewport: { width: 844, height: 390 }, hasTouch: true },
    { name: 'desktop', viewport: { width: 1440, height: 900 }, hasTouch: false }
];

const USER = {
    id: 905,
    username: 'chat.search.qa',
    name: 'Chat Search QA',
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

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}


const LONG_NAME = 'Олександра-Вікторія Тестова-Довгопрізвищенко';
const CHAT_USERS = [
    { id: 905, username: 'chat.search.qa', name: 'Chat Search QA', displayName: 'Chat Search QA', chatStatus: null },
    { id: 2, username: 'oleksandra', name: LONG_NAME, displayName: LONG_NAME, chatStatus: 'Готую декорації' },
    { id: 3, username: 'ivan', name: 'Іван Тестовий', displayName: 'Іван Тестовий', chatStatus: null }
];
const CHANNELS = [
    { id: 1, name: 'Аніматори', type: 'group', unreadCount: 0, memberCount: 3, isDm: false },
    { id: 2, name: LONG_NAME, type: 'dm', unreadCount: 0, memberCount: 2, isDm: true, dmOtherUserId: 2 },
    { id: 3, name: 'Іван Тестовий', type: 'dm', unreadCount: 0, memberCount: 2, isDm: true, dmOtherUserId: 3 }
];
const DRAFT = 'Недописане повідомлення';

// 300 messages in the group: only the newest come with the chat, the cake is in the old part.
const GROUP_MESSAGES = Array.from({ length: 300 }, (_, i) => ({
    id: 1001 + i, seq: i + 1, channelId: 1, userId: i % 2 ? 905 : 2,
    username: i % 2 ? 'chat.search.qa' : 'oleksandra', displayName: i % 2 ? 'Chat Search QA' : LONG_NAME,
    content: i === 4 ? 'Старе: торт із вишнею на суботу' : i === 294 ? 'Торт уже приїхав' : 'Повідомлення ' + (i + 1),
    createdAt: new Date(Date.UTC(2026, 11, 10, 8, i)).toISOString(), reactions: []
}));
const DM_MESSAGES = [{
    id: 2001, seq: 1, channelId: 2, userId: 2, username: 'oleksandra', displayName: LONG_NAME,
    content: 'Торт для свята замовлено', createdAt: new Date(Date.UTC(2026, 11, 10, 7)).toISOString(), reactions: []
}];
const MESSAGES = { 1: GROUP_MESSAGES, 2: DM_MESSAGES, 3: [] };

function searchAnswer(params) {
    const query = params.get('q').toLowerCase();
    const channel = params.get('channel_id');
    return [...GROUP_MESSAGES, ...DM_MESSAGES]
        .filter(m => (!channel || String(m.channelId) === channel) && m.content.toLowerCase().includes(query)).reverse();
}

async function installRoutes(context, baseUrl, requests) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        requests.push({ method: request.method(), url, body: request.postData() });
        if (request.method() !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname === '/api/chat/users') return json(route, CHAT_USERS);
        if (url.pathname === '/api/chat/search') return json(route, searchAnswer(url.searchParams));
        const history = url.pathname.match(/^\/api\/chat\/channels\/(\d+)\/messages$/);
        if (history) {
            const before = Number(url.searchParams.get('before_seq') || url.searchParams.get('before') || Infinity);
            return json(route, MESSAGES[history[1]].filter(m => m.seq < before).slice(-Number(url.searchParams.get('limit') || 50)));
        }
        if (/\/members$/.test(url.pathname)) return json(route, CHAT_USERS.map(u => ({ ...u, userId: u.id })));
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

// A pop-up is fully visible when it is inside the screen and its own edges are on top there:
// hit-testing also catches a parent that clips it and anything that covers it.
async function assertVisible(page, selector, label) {
    await page.waitForSelector(selector, { state: 'visible' });
    await page.waitForFunction(sel => Array.from(document.querySelectorAll(sel)).every(el => el.getAnimations().every(a => a.playState !== 'running')), selector);
    const report = await page.evaluate(sel => {
        const el = Array.from(document.querySelectorAll(sel)).find(node => node.getClientRects().length);
        const r = el.getBoundingClientRect();
        const inset = 6;
        const points = {};
        [['left-top', r.left + inset, r.top + inset], ['right-top', r.right - inset, r.top + inset],
            ['left-bottom', r.left + inset, r.bottom - inset], ['right-bottom', r.right - inset, r.bottom - inset],
            ['left-middle', r.left + inset, (r.top + r.bottom) / 2], ['right-middle', r.right - inset, (r.top + r.bottom) / 2]]
            .forEach(([name, x, y]) => {
                const hit = document.elementFromPoint(x, y);
                if (!hit || !el.contains(hit)) points[name] = hit ? (hit.id || hit.className || hit.tagName) : 'outside the screen';
            });
        return { box: [r.left, r.top, r.right, r.bottom].map(Math.round), screen: [document.documentElement.clientWidth, window.innerHeight], hidden: points };
    }, selector);
    const [left, top, right, bottom] = report.box;
    const fits = left >= 0 && top >= 0 && right <= report.screen[0] && bottom <= report.screen[1];
    if (!fits || Object.keys(report.hidden).length) {
        failures.push(`${label}: ${JSON.stringify(report)}`);
        await shot(page, `FAIL-${label.replace(/[^\w-]+/g, '_')}`);
    }
    checks += 1;
}

let checks = 0;
const failures = [];

async function check(label, work) {
    checks += 1;
    try {
        await work();
    } catch (error) {
        failures.push(`${label}: ${error.message}`);
    }
}

const visible = (page, selector) => page.locator(selector).isVisible();
const focusedId = page => page.evaluate(() => document.activeElement.id || document.activeElement.dataset.messageId || document.activeElement.className);

async function waitFocus(page, id, timeout = 4000) {
    await page.waitForFunction(want => (document.activeElement.id || document.activeElement.dataset.messageId) === want, id, { timeout })
        .catch(async () => { throw new Error(`focus is on "${await focusedId(page)}", expected "${id}"`); });
}

async function openList(page) {
    if (await visible(page, '#chatToggleSidebar') && !await page.locator('#chatSidebar.open').count()) await page.click('#chatToggleSidebar');
    await page.waitForTimeout(350); // the drawer slides in
}

async function openChat(page, id) {
    await openList(page);
    await page.click(`#chatChannelsList .chat-channel-item[data-channel-id="${id}"], .chat-channel-item[data-channel-id="${id}"]`);
    await page.waitForFunction(() => !document.querySelector('#chatSidebar.open'));
    await page.waitForTimeout(350);
}

async function checkSearch(page, device, requests) {
    const asked = () => requests.filter(r => r.url.pathname === '/api/chat/search').map(r => r.url.searchParams);
    await page.fill('#chatInput', DRAFT);
    await page.click('#chatSearchMsgBtn');
    await page.fill('#chatSearchMsgInput', 'торт');
    await page.waitForSelector('.chat-search-result-item');
    await assertVisible(page, '#chatSearchResults', `${device.name} search results`);
    await shot(page, `${device.name}-search`);
    await check(`${device.name} search stays in this conversation`, async () => {
        assert.deepEqual(asked().map(p => p.get('channel_id')), ['1']);
        assert.equal(await page.locator('.chat-search-result-item').count(), 2);
    });
    await page.click('.chat-search-action');
    await page.waitForFunction(() => document.querySelectorAll('.chat-search-result-item').length === 3);
    await shot(page, `${device.name}-search-everywhere`);
    await check(`${device.name} all chats only by the explicit button`, async () => assert.equal(asked().at(-1).has('channel_id'), false));
    await page.click('.chat-search-action');
    await page.waitForFunction(() => document.querySelectorAll('.chat-search-result-item').length === 2);

    await check(`${device.name} a hit in unloaded history opens`, async () => {
        assert.equal(await page.locator('.chat-message[data-message-id="1005"]').count(), 0, 'not loaded before');
        await page.locator('.chat-search-result-item').nth(1).click();
        // About ten pages of history load first; that is slow when several browsers share the computer.
        await waitFocus(page, '1005', 20000);
        // The list scrolls smoothly: wait until the message is on the screen and no longer moves.
        await page.waitForFunction(() => {
            const r = document.querySelector('.chat-message[data-message-id="1005"]').getBoundingClientRect();
            const still = window.hitTop === r.top;
            window.hitTop = r.top;
            return still && r.top >= 0 && r.bottom <= innerHeight;
        }, null, { timeout: 5000, polling: 150 }).catch(async () => {
            throw new Error('not on the screen: ' + JSON.stringify(await page.evaluate(() => {
                const list = document.getElementById('chatMessages');
                return { top: document.querySelector('.chat-message[data-message-id="1005"]').getBoundingClientRect().top, scrollTop: list.scrollTop, height: list.scrollHeight };
            })));
        });
        await shot(page, `${device.name}-hit`);
    });
    await page.fill('#chatSearchMsgInput', 'нічогонемає');
    await page.waitForFunction(() => /нічого не знайдено/.test(document.querySelector('.chat-search-status')?.textContent || ''));
    await shot(page, `${device.name}-search-empty`);
}

// The search is open here. Back is the browser's own, as the phone button does it.
async function checkBack(page, device) {
    await check(`${device.name} Back closes only the top layer`, async () => {
        await openComposerMenu(page);
        await page.goBack();
        await page.waitForSelector('#chatPlusMenu', { state: 'hidden' });
        assert.equal(await visible(page, '#chatSearchBar'), true, 'search is still open');
        await page.goBack();
        await page.waitForSelector('#chatSearchBar', { state: 'hidden' });
        assert.equal(await page.inputValue('#chatInput'), DRAFT);
        await waitFocus(page, 'chatSearchMsgBtn');
        assert.match(page.url(), /\/chat/);
    });
    await check(`${device.name} Escape closes the members panel and returns the focus`, async () => {
        // Where the members button is hidden, pins from «Ще» open the same panel, and «Ще» keeps the focus after it.
        const direct = await visible(page, '#chatInfoBtn');
        if (direct) await page.click('#chatInfoBtn');
        else {
            await page.click('#chatMoreBtn');
            await page.click('#chatMoreMenu [data-chat-more-action="pins"]');
        }
        await page.waitForSelector('#chatInfoPanel.open');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#chatInfoPanel.open'));
        await waitFocus(page, direct ? 'chatInfoBtn' : 'chatMoreBtn');
        assert.equal(await page.inputValue('#chatInput'), DRAFT);
    });
    if (await visible(page, '#chatToggleSidebar')) {
        await check(`${device.name} Back closes the chat list`, async () => {
            await openList(page);
            await page.goBack();
            await page.waitForFunction(() => !document.querySelector('#chatSidebar.open'));
            assert.match(page.url(), /\/chat/);
        });
    }
}

async function openComposerMenu(page) {
    await page.click('#chatPlusBtn');
    await page.waitForSelector('#chatPlusMenu', { state: 'visible' });
    await page.waitForTimeout(50);
}

async function checkMention(page, device, requests) {
    await check(`${device.name} Enter and a tap insert the mention`, async () => {
        const sent = () => requests.filter(r => r.method === 'POST' && /\/messages$/.test(r.url.pathname)).length;
        await page.fill('#chatInput', '');
        await page.type('#chatInput', '@iv');
        await page.waitForSelector('#chatMentionPopup', { state: 'visible' });
        await page.keyboard.press('Enter');
        assert.match(await page.inputValue('#chatInput'), /^@ivan\s$/);
        await page.fill('#chatInput', '');
        await page.type('#chatInput', '@iv');
        const item = page.locator('#chatMentionPopup .chat-mention-item').first();
        await item.waitFor({ state: 'visible' });
        await (device.hasTouch ? item.tap() : item.click());
        assert.match(await page.inputValue('#chatInput'), /^@ivan\s$/);
        assert.equal(sent(), 0, 'nothing was sent');
        await page.fill('#chatInput', '');
    });
}

async function checkStatus(page, device, requests) {
    await openList(page);
    await page.click('#chatStatusBtn');
    await assertVisible(page, '#chatStatusPicker', `${device.name} status menu`);
    await shot(page, `${device.name}-status-menu`);
    await check(`${device.name} status is set from the avatar`, async () => {
        await page.click('#chatStatusPicker .chat-status-option:nth-child(2)');
        await page.waitForFunction(() => document.getElementById('chatMyStatus').textContent === 'Перерва');
        assert.equal(JSON.parse(requests.filter(r => r.method === 'PATCH').at(-1).body).status, 'Перерва');
        await waitFocus(page, 'chatStatusBtn');
    });
    await shot(page, `${device.name}-status-set`);
}

async function checkDm(page, device) {
    await openChat(page, 2);
    await check(`${device.name} status beside the name`, async () => {
        assert.equal(await page.textContent('#chatHeaderStatus'), 'Готую декорації');
        const boxes = await page.evaluate(() => ['chatHeaderStatus', 'chatHeaderName'].map(id => {
            const r = document.getElementById(id).getBoundingClientRect();
            return { left: r.left, right: r.right, width: r.width };
        }));
        assert.ok(boxes[0].width > 20 && boxes[1].width > 20 && boxes[0].right <= device.viewport.width, JSON.stringify(boxes));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
    });
    await shot(page, `${device.name}-dm`);
    await openChat(page, 3);
    await check(`${device.name} empty direct message`, async () => {
        const text = await page.textContent('#chatMessagesArea');
        assert.match(text, /Напишіть перше повідомлення/);
        assert.doesNotMatch(text, /канал/i);
    });
    await shot(page, `${device.name}-dm-empty`);
}

async function runViewport(browserType, fixture, device) {
    const browser = await browserType.launch({ headless: HEADLESS });
    const pageErrors = [];
    const requests = [];
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'Europe/Kyiv',
        viewport: device.viewport, hasTouch: device.hasTouch, isMobile: device.hasTouch
    });
    await context.addInitScript(({ user, permissions, app }) => {
        if (location.protocol === 'about:') return;
        localStorage.setItem('pzp_token', 'chat-search-fixture');
        localStorage.setItem('pzp_access_token', 'chat-search-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        if (!app) return;
        // An installed window cannot be opened here; the page only asks this one question about it.
        const real = window.matchMedia.bind(window);
        window.matchMedia = query => (/display-mode:\s*standalone/.test(query)
            ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
            : real(query));
    }, { user: USER, permissions: AUTH_PERMISSIONS, app: Boolean(device.app) });
    await installRoutes(context, fixture.baseUrl, requests);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        await page.goto(`${fixture.baseUrl}/privacy-policy.html`);
        await page.goto(`${fixture.baseUrl}/chat${device.app ? '?source=chat-app' : ''}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
        // The install hint is a separate card with its own button; here it would only cover the composer.
        await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
        if (device.app) assert.equal(await page.locator('html.chat-app #chatAppNav').count(), 1, 'runs as the chat app');
        await openChat(page, 1);
        await page.waitForSelector('.chat-message[data-message-id="1300"]');
        await checkSearch(page, device, requests);
        await checkBack(page, device);
        await checkMention(page, device, requests);
        await checkStatus(page, device, requests);
        await checkDm(page, device);
        await check(`${device.name} Back leaves the page when nothing is open`, async () => {
            await page.waitForFunction(() => !(history.state && history.state.chatLayer));
            await page.goBack();
            await page.waitForURL(/privacy-policy\.html/);
        });
        assert.deepEqual(pageErrors, [], `${device.name}: no page errors`);
    } catch (error) {
        await shot(page, `ERROR-${device.name}`);
        throw error;
    } finally {
        await context.close();
        await browser.close();
    }
}

(async () => {
    const browserType = requirePlaywright()[ENGINE];
    const fixture = await createStaticServer();
    try {
        const runs = await Promise.allSettled(VIEWPORTS.map(device => runViewport(browserType, fixture, device)));
        runs.forEach((run, i) => { if (run.status === 'rejected') failures.push(VIEWPORTS[i].name + ': ' + run.reason.stack); });
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
    assert.deepEqual(failures, [], `${failures.length} of ${checks} checks failed`);
    console.log(`chat search, Back and status smoke (${ENGINE}): ${checks} checks passed on ${VIEWPORTS.length} screens`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
