#!/usr/bin/env node
'use strict';

// Browser smoke for the built-in sticker/GIF picker (Package 2, stream G): opens from the «+» menu,
// finds results for the Ukrainian test words, sends catalog IDs (never URLs), keeps keyboard focus,
// 44px targets and reduced-motion still GIFs. All API calls are answered from fixtures.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { CHAT_PILOT_FEATURES } = require('../../config/chatPilot');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_MEDIA_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_MEDIA_SHOT_DIR || '';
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
    username: 'chat.media.qa',
    name: 'Chat Media QA',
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
    { id: 905, username: 'chat.media.qa', name: 'Chat Media QA', fullName: 'Chat Media QA' },
    { id: 2, username: 'anna', name: 'Анна', fullName: 'Анна Тестова' },
    { id: 3, username: 'andriy', name: 'Андрій', fullName: 'Андрій Тестовий' }
];

function messagesFor(channelId) {
    return [1, 2].map(seq => ({
        id: channelId * 1000 + seq,
        seq,
        channelId,
        userId: seq === 1 ? 2 : 905,
        username: seq === 1 ? 'anna' : 'chat.media.qa',
        senderName: seq === 1 ? 'Анна' : 'Chat Media QA',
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
            const posted = /^\/api\/chat\/channels\/(\d+)\/messages$/.exec(url.pathname);
            if (method === 'POST' && posted) {
                const body = request.postDataJSON();
                state.posts.push(body);
                const catalog = body.catalogMediaId ? { id: body.catalogMediaId, kind: body.contentType } : null;
                return json(route, {
                    id: 9000 + state.posts.length, seq: 9000 + state.posts.length, channelId: Number(posted[1]),
                    userId: USER.id, username: USER.username, senderName: USER.name,
                    content: body.content, contentType: body.contentType || 'text',
                    metadata: catalog ? { catalogMedia: catalog } : null,
                    clientMessageId: body.clientMessageId, createdAt: new Date().toISOString()
                }, 201);
            }
            return json(route, { success: true });
        }
        if (url.pathname === '/api/chat/features') {
            return json(route, { pilot: true, features: Object.fromEntries(CHAT_PILOT_FEATURES.map(name => [name, true])) });
        }
        if (url.pathname === '/api/chat/gifs') return json(route, { provider: null, results: [] });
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

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

// Words from the task: each must find something in stickers, GIFs or emoji.
const SEARCH_WORDS = ['торт', 'дякую', 'кулька', 'музика', 'готово', 'де всі', 'спасибі'];

// The panel searches after a short pause: wait until it shows a result list or the empty note.
async function settleSearch(page) {
    await page.waitForTimeout(250);
    await page.waitForFunction(() => {
        const body = document.querySelector('.chat-media-body');
        return !!body && !/Завантаження/.test(body.textContent) &&
            (!!body.querySelector('.chat-media-state') || /Знайдено/.test((body.querySelector('.chat-media-section-title') || {}).textContent || ''));
    });
}

async function openPicker(page, itemId) {
    await page.click('#chatPlusBtn');
    await page.waitForSelector('#chatPlusMenu:not([hidden])');
    await page.click(`#chatPlusMenu #${itemId}`);
    await page.waitForSelector('.chat-media-panel');
    await page.waitForSelector('.chat-media-panel .chat-media-tile');
}

async function runViewport(chromium, fixture, device) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = { writes: [], posts: [] };
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block',
        locale: 'uk-UA',
        viewport: device.viewport,
        isMobile: device.isMobile,
        hasTouch: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-media-fixture');
        localStorage.setItem('pzp_access_token', 'chat-media-fixture');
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

        // 1. The picker opens from the «+» menu and fits the window.
        await openPicker(page, 'chatStickerBtn');
        const panel = await page.$eval('.chat-media-panel', el => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, role: el.getAttribute('role'), label: el.getAttribute('aria-label') };
        });
        assert.equal(panel.role, 'dialog', `${label}: panel is a dialog`);
        assert.ok(panel.left >= -0.5 && panel.right <= device.viewport.width + 0.5 && panel.top >= 0, `${label}: panel fits the window ${JSON.stringify(panel)}`);
        assert.equal(await page.evaluate(() => document.getElementById('chatPlusMenu').hidden), true, `${label}: the menu closed`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${label}: no horizontal scroll`);
        const stickerTabSelected = await page.$eval('.chat-media-panel [role="tab"][aria-selected="true"]', el => el.textContent.trim());
        assert.match(stickerTabSelected, /Стікери/, `${label}: the sticker tab opens first`);
        const tileCount = await page.$$eval('.chat-media-panel .chat-media-tile', els => els.length);
        assert.ok(tileCount >= 24, `${label}: all 24 stickers are listed (${tileCount})`);
        await shot(page, `${label}-1-stickers`);

        // 2. Every target is at least 44x44.
        const small = await page.$$eval('.chat-media-panel button', els => els
            .filter(el => el.getClientRects().length)
            .map(el => { const r = el.getBoundingClientRect(); return { cls: el.className, w: Math.round(r.width), h: Math.round(r.height) }; })
            .filter(b => b.w < 44 || b.h < 44));
        assert.deepEqual(small, [], `${label}: targets below 44x44: ${JSON.stringify(small)}`);

        // 3. Ukrainian search words.
        for (const word of SEARCH_WORDS) {
            await page.fill('.chat-media-search', word);
            await settleSearch(page);
            let found = await page.$$eval('.chat-media-panel .chat-media-tile', els => els.length);
            if (!found) {
                // The word exists only in the other tab («де всі» is a GIF): the panel offers a one-tap switch.
                await page.click('.chat-media-switch');
                await page.waitForSelector('.chat-media-panel .chat-media-tile');
                found = await page.$$eval('.chat-media-panel .chat-media-tile', els => els.length);
                await shot(page, `${label}-2b-switch-${SEARCH_WORDS.indexOf(word)}`);
                await page.click('.chat-media-panel [role="tab"][data-tab="sticker"]');
            }
            assert.ok(found > 0, `${label}: «${word}» finds something in the picker`);
        }
        await page.fill('.chat-media-search', 'торт');
        await settleSearch(page);
        await shot(page, `${label}-2-search`);
        await page.fill('.chat-media-search', 'зззззз');
        await settleSearch(page);
        assert.ok(await page.locator('.chat-media-panel').getByText(/Нічого не знайдено/).count() > 0, `${label}: an unknown word shows the empty state`);
        await page.fill('.chat-media-search', 'дякую');
        await settleSearch(page);

        // 4. Pick a sticker: one POST that carries an ID, never a URL.
        await page.click('.chat-media-panel .chat-media-tile[aria-label*="Стікер"]');
        await page.waitForFunction(() => { const p = document.querySelector('.chat-media-panel'); return !p || p.hidden || !p.getClientRects().length; });
        await page.waitForSelector('.chat-message img.chat-sticker-image[src*="/assets/chat-media/stickers/"]');
        await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'chatInput');
        assert.equal(state.posts.length, 1, `${label}: one message was sent`);
        const sticker = state.posts[0];
        assert.equal(sticker.contentType, 'sticker');
        assert.match(sticker.catalogMediaId, /^eg-s-[a-z0-9-]+$/);
        assert.doesNotMatch(JSON.stringify(sticker), /https?:\/\//, `${label}: the sticker request carries no URL`);
        await shot(page, `${label}-3-sent-sticker`);

        // 5. GIF tab from the «+» menu; the same keyboard rules.
        await openPicker(page, 'chatGifBtn');
        assert.match(await page.$eval('.chat-media-panel [role="tab"][aria-selected="true"]', el => el.textContent.trim()), /GIF/, `${label}: the GIF tab opens`);
        await page.fill('.chat-media-search', 'де всі');
        await settleSearch(page);
        assert.ok((await page.$$eval('.chat-media-panel .chat-media-tile', els => els.length)) > 0, `${label}: «де всі» finds a GIF`);
        await shot(page, `${label}-4-gif-search`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => { const p = document.querySelector('.chat-media-panel'); return !p || p.hidden || !p.getClientRects().length; });
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'chatPlusBtn', `${label}: Escape returns focus to «+»`);

        // 6. Reduced motion: a GIF is sent as a still image and plays on tap.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openPicker(page, 'chatGifBtn');
        await page.click('.chat-media-panel .chat-media-tile');
        await page.waitForFunction(() => { const p = document.querySelector('.chat-media-panel'); return !p || p.hidden || !p.getClientRects().length; });
        await page.waitForSelector('.chat-message button[data-chat-media-gif]');
        const gif = state.posts[1];
        assert.equal(gif.contentType, 'gif');
        assert.match(gif.catalogMediaId, /^eg-g-[a-z0-9-]+$/);
        assert.doesNotMatch(JSON.stringify(gif), /https?:\/\//, `${label}: the GIF request carries no URL`);
        const still = await page.$eval('.chat-message button[data-chat-media-gif] img', el => el.getAttribute('src'));
        assert.match(still, /\/assets\/chat-media\/previews\/g-/, `${label}: reduced motion shows the still preview`);
        const playBox = await page.$eval('.chat-message button[data-chat-media-gif]', el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; });
        assert.ok(playBox.w >= 44 && playBox.h >= 44, `${label}: the play target is at least 44x44`);
        await shot(page, `${label}-5-reduced-motion-still`);
        await page.click('.chat-message button[data-chat-media-gif]');
        assert.match(await page.$eval('.chat-message button[data-chat-media-gif] img', el => el.getAttribute('src')), /\/assets\/chat-media\/gifs\/.+\.gif$/, `${label}: a tap plays the GIF`);
        await shot(page, `${label}-6-reduced-motion-playing`);
        await page.emulateMedia({ reducedMotion: 'no-preference' });

        // 7. Dark mode panel.
        await page.evaluate(() => document.body.classList.add('dark-mode'));
        await openPicker(page, 'chatStickerBtn');
        await shot(page, `${label}-7-dark`);
        await page.keyboard.press('Escape');
        await page.evaluate(() => document.body.classList.remove('dark-mode'));

        assert.deepEqual(state.posts.length, 2, `${label}: only the two chosen messages were sent`);
        assert.deepEqual(pageErrors, [], `${label}: no uncaught errors: ${pageErrors.join('; ')}`);
        console.log(`${label}: picker from «+», 7 Ukrainian search words, ID-only sends, Escape focus, 44px targets, reduced motion - ok`);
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
