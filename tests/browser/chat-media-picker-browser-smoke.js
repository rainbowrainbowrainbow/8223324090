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
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
// 1x1 transparent GIF: the "own GIF" the fixture server hands back for private chat uploads.
const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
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
            const uploaded = /^\/api\/chat\/channels\/(\d+)\/upload$/.exec(url.pathname);
            if (method === 'POST' && uploaded) {
                state.uploadsSent = (state.uploadsSent || 0) + 1;
                const n = state.uploadsSent;
                const clientMessageId = (/name="clientMessageId"\r\n\r\n([^\r\n]+)/.exec(request.postData() || '') || [])[1] || null;
                const key = `channel-${uploaded[1]}/own-${n}.gif`;
                state.uploadKeys = (state.uploadKeys || []).concat(key);
                return json(route, {
                    id: 8000 + n, seq: 8000 + n, channelId: Number(uploaded[1]),
                    userId: USER.id, username: USER.username, senderName: USER.name,
                    content: '📷 Фото', contentType: 'image',
                    metadata: { file: { url: `/uploads/chat/${key}`, name: `own-${n}.gif`, size: TINY_GIF.length, mimeType: 'image/gif', type: 'image' } },
                    clientMessageId, createdAt: new Date().toISOString()
                }, 201);
            }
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
        const privateUpload = /^\/api\/chat\/uploads\/(.+)$/.exec(url.pathname);
        if (privateUpload) {
            state.uploadGets = (state.uploadGets || 0) + 1;
            const status = (state.uploadStatus && state.uploadStatus[privateUpload[1]]) || (state.uploadDefaultStatus || 200);
            if (status === 'abort') return route.abort('failed');
            if (status !== 200) return json(route, { error: status === 404 ? 'chat_upload_not_found' : 'chat_upload_unavailable' }, status);
            return route.fulfill({ status: 200, contentType: 'image/gif', headers: { 'cache-control': 'private, no-store' }, body: TINY_GIF });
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
    const browser = await chromium.launch({ headless: HEADLESS, executablePath: process.env.CHAT_MEDIA_CHROMIUM || undefined });
    const state = { writes: [], posts: [] };
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block',
        locale: 'uk-UA',
        viewport: device.viewport,
        deviceScaleFactor: device.hasTouch ? 3 : 1,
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

        // Use the real banner and its buttons, including in browsers without an install event.
        await page.evaluate(() => {
            window.CrmInstallHint.show();
            if (!document.querySelector('#pwaHintSlot .pwa-hint')) {
                window.CrmPush.showHint({ id: 'install', text: 'Додайте Genix Чат на екран телефона.', actionLabel: 'Показати кроки' });
            }
        });
        const hint = page.locator('#pwaHintSlot .pwa-hint');
        const hintHidden = () => hint.isHidden();
        assert.equal(await hintHidden(), false);
        // A narrow phone keeps the emoji in the «+» menu.
        if (await page.isVisible('#chatEmojiToggle')) await page.click('#chatEmojiToggle');
        else {
            await page.click('#chatPlusBtn');
            await page.click('#chatEmojiMenuBtn');
        }
        assert.equal(await hintHidden(), true, 'The install hint must not cover emoji');
        await page.waitForFunction(() => [0, 1, 2, 3, 4, 5].every(i => document.documentElement.style.getPropertyValue('--chat-sheet-' + i)));
        assert.equal(await page.locator('.chat-emoji-panel-tab .chat-emoji-art').count(), 7);
        assert.equal(await page.locator('.chat-emoji-panel-row.featured button').count(), 32);
        assert.deepEqual(await page.locator('.chat-emoji-panel-row.featured button').evaluateAll(nodes => nodes.slice(0, 4).map(el => el.textContent)), ['😏', '😂', '😒', '🥵']);
        await shot(page, label + '-gloss');
        await page.click('.chat-emoji-panel-btn[aria-label="Беру в роботу"]');
        assert.equal(await page.inputValue('#chatInput'), '🫡');
        await page.fill('#chatInput', '');
        await page.click('.chat-emoji-panel-tab[aria-label="Смайли"]');
        await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--chat-sheet-6'));
        const grid = page.locator('.chat-emoji-panel-grid');
        assert.ok(await grid.locator('.chat-emoji-art').count() >= 100);
        const width = await grid.evaluate(el => ({ content: el.scrollWidth, visible: el.clientWidth }));
        assert.ok(width.content <= width.visible, label + ' emoji grid ' + JSON.stringify(width));
        assert.ok(await grid.locator('button').evaluateAll(nodes => nodes.every(el => el.offsetWidth >= 44 && el.offsetHeight >= 44)));
        await shot(page, label + '-emoji');
        const lastFace = grid.locator('.chat-emoji-art').last();
        // The whole category can fit within the prefetch area on wide screens.
        if (device.viewport.width === 360) {
            assert.equal(await lastFace.evaluate(el => getComputedStyle(el).backgroundImage), 'none', 'Defer offscreen faces');
        }
        await lastFace.scrollIntoViewIfNeeded();
        await page.waitForFunction(el => getComputedStyle(el).backgroundImage !== 'none', await lastFace.elementHandle());
        await page.fill('.chat-emoji-panel-search input', 'видих');
        await page.click('.chat-emoji-panel-btn[aria-label="Видихнули"]');
        assert.equal(await page.inputValue('#chatInput'), '😮‍💨');
        await page.fill('#chatInput', '');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#chatEmojiPanel', { state: 'hidden' });
        assert.equal(await hintHidden(), false);

        // 1. The picker opens from the «+» menu and fits the window.
        await openPicker(page, 'chatStickerBtn');
        assert.equal(await hintHidden(), true, 'The install hint must not intercept sticker tabs');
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
        assert.ok(tileCount >= 32, `${label}: all 32 stickers are listed (${tileCount})`);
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
        // Optimistic rendering can precede the POST, particularly on mobile WebKit.
        const messageResponse = res => res.request().method() === 'POST' && /\/api\/chat\/channels\/\d+\/messages$/.test(res.url());
        const stickerSent = page.waitForResponse(messageResponse);
        await page.click('.chat-media-panel .chat-media-tile[aria-label*="Стікер"]');
        assert.equal((await stickerSent).status(), 201);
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
        await shot(page, label + '-animations');
        await page.fill('.chat-media-search', 'де всі');
        await settleSearch(page);
        assert.ok((await page.$$eval('.chat-media-panel .chat-media-tile', els => els.length)) > 0, `${label}: «де всі» finds a GIF`);
        await shot(page, `${label}-4-gif-search`);
        assert.equal(await hintHidden(), true);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => { const p = document.querySelector('.chat-media-panel'); return !p || p.hidden || !p.getClientRects().length; });
        assert.equal(await hintHidden(), false, 'Restore the hint after closing the picker');
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'chatPlusBtn', `${label}: Escape returns focus to «+»`);

        // 6. Reduced motion: a GIF is sent as a still image and plays on tap.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openPicker(page, 'chatGifBtn');
        const gifSent = page.waitForResponse(messageResponse);
        await page.click('.chat-media-panel .chat-media-tile');
        assert.equal((await gifSent).status(), 201);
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
        const playButton = page.locator('.chat-message button[data-chat-media-gif]');
        if (device.hasTouch) await playButton.tap();
        else await playButton.click();
        assert.match(await page.$eval('.chat-message button[data-chat-media-gif] img', el => el.getAttribute('src')), /\/assets\/chat-media\/gifs\/.+\.webp\?v=motion1$/, `${label}: a tap plays the GIF`);
        await shot(page, `${label}-6-reduced-motion-playing`);
        const banner = await hint.boundingBox();
        const feed = await page.locator('#chatMessages').boundingBox();
        assert.ok(banner && feed && banner.y + banner.height <= feed.y + 1,
            `${label}: install hint must stay above the scrollable conversation`);
        if (device.hasTouch) {
            const actions = page.locator('.chat-message').filter({ has: page.locator('[data-chat-media-gif]') }).locator('.chat-msg-actions');
            assert.equal(await actions.isVisible(), false, 'Touch hover must not cover the playing GIF');
            await playButton.tap();
            assert.equal(await playButton.getAttribute('aria-pressed'), 'false');
            // A touch browser may clear :hover on the second tap. Exercise the normal hover trigger.
            await playButton.hover();
            await actions.waitFor({ state: 'visible', timeout: 3000 });
        }
        await hint.getByRole('button', { name: 'Не зараз' }).click();
        await hint.waitFor({ state: 'hidden' });
        assert.ok((await page.locator('#chatMessages').boundingBox()).height > feed.height,
            `${label}: dismissing the hint returns space to the conversation`);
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

// «Мої GIF» regression (owner report, 0.86.12): own uploads and catalog GIFs must never leave a
// broken-image icon in the picker. Covers: right after sending, after reopening, after a reload,
// a GIF that is gone on the server (404: dropped) and a server that is only busy (503: kept).
async function ownGifTiles(page) {
    return page.$$eval('.chat-media-legacy .chat-media-tile', tiles => tiles.map(tile => {
        const img = tile.querySelector('img');
        const box = tile.getBoundingClientRect();
        return {
            hasImg: !!img,
            src: img ? (img.getAttribute('src') || '').slice(0, 12) : '',
            loaded: !!img && img.complete && img.naturalWidth > 0,
            // A broken image is an <img> that finished without pixels; a placeholder is not.
            broken: !!img && img.complete && img.naturalWidth === 0 && !!img.getAttribute('src'),
            placeholder: !!tile.querySelector('.chat-media-placeholder.is-failed'),
            visible: box.width > 0 && box.height > 0
        };
    }));
}

async function waitOwnGifsLoaded(page, count, label) {
    try {
        await page.waitForFunction(expected => {
            const tiles = [...document.querySelectorAll('.chat-media-legacy .chat-media-tile')];
            return tiles.length === expected && tiles.every(tile => {
                const img = tile.querySelector('img');
                return img && img.complete && img.naturalWidth > 0;
            });
        }, count, { timeout: 6000 });
    } catch (error) {
        throw new Error(`${label}: expected ${count} loaded own GIF tile(s), got ${JSON.stringify(await ownGifTiles(page))}`);
    }
}

async function closePicker(page) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => { const p = document.querySelector('.chat-media-panel'); return !p || p.hidden || !p.getClientRects().length; });
}

async function uploadOwnGif(page) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.chat-media-upload')]);
    await chooser.setFiles({ name: 'my.gif', mimeType: 'image/gif', buffer: TINY_GIF });
}

async function runOwnGifs(chromium, fixture, device) {
    const label = `${device.name} own-gifs`;
    const browser = await chromium.launch({ headless: HEADLESS, executablePath: process.env.CHAT_MEDIA_CHROMIUM || undefined });
    const state = { writes: [], posts: [] };
    const pageErrors = [];
    const brokenImageRequests = [];
    const context = await browser.newContext({ serviceWorkers: 'block', locale: 'uk-UA', viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
    await context.addInitScript(({ user, permissions }) => {
        if (!sessionStorage.getItem('own-gifs-seeded')) {
            sessionStorage.setItem('own-gifs-seeded', '1');
            localStorage.setItem('pzp_token', 'chat-media-fixture');
            localStorage.setItem('pzp_access_token', 'chat-media-fixture');
            localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_dark_mode', 'false');
            localStorage.setItem('pzp_sidebar_collapsed', 'true');
        }
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(error.message));
    // A relative or malformed GIF address would be requested from the page origin: never allowed.
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin === fixture.baseUrl && /GIF%20|%C2%AB|GIF «/i.test(url.pathname)) brokenImageRequests.push(url.pathname);
    });
    const reload = async () => {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.waitForSelector('.chat-message');
    };
    try {
        await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.waitForSelector('.chat-message');

        // 0. Garbage left by an older build (the text of a catalog GIF stored as an address) is ignored.
        await page.evaluate(() => localStorage.setItem('pzp_chat_recent_gifs_905', JSON.stringify([
            { url: 'GIF «Привіт»', preview: 'GIF «Привіт»' }, { src: 'GIF «Привіт»', name: 'x' }
        ])));
        await openPicker(page, 'chatGifBtn');
        assert.equal(await page.locator('.chat-media-legacy').count(), 0, `${label}: stored garbage draws no tile`);
        await closePicker(page);

        // 1. Send an own GIF; it appears in «Мої GIF» at once and the thumbnail is real.
        await openPicker(page, 'chatGifBtn');
        assert.equal(await page.locator('.chat-media-legacy').count(), 0, `${label}: no own GIFs yet`);
        await uploadOwnGif(page);
        await page.waitForSelector('.chat-message img.chat-attached-image');
        await page.waitForTimeout(600);
        await openPicker(page, 'chatGifBtn');
        await waitOwnGifsLoaded(page, 1, `${label}: after sending`);
        await shot(page, `${label}-1-after-send`);

        // 2. A catalog GIF is not an own GIF: «Мої GIF» must not gain a tile for it.
        await page.click('.chat-media-panel .chat-media-tile[data-media-id]');
        await page.waitForSelector('.chat-message button[data-chat-media-gif], .chat-message img[src*="/assets/chat-media/gifs/"]');
        await page.waitForTimeout(600);
        await openPicker(page, 'chatGifBtn');
        await waitOwnGifsLoaded(page, 1, `${label}: after a catalog GIF`);
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('pzp_chat_recent_gifs_905') || '[]'));
        assert.equal(stored.length, 1, `${label}: only the own upload is remembered: ${JSON.stringify(stored)}`);

        // 3. The picker rebuilds its body when the tab changes: private thumbnails come back.
        await page.click('.chat-media-panel [role="tab"][data-tab="sticker"]');
        await page.click('.chat-media-panel [role="tab"][data-tab="gif"]');
        await waitOwnGifsLoaded(page, 1, `${label}: after switching tabs`);
        await closePicker(page);

        // 4. A reload keeps the thumbnail.
        await reload();
        await openPicker(page, 'chatGifBtn');
        await waitOwnGifsLoaded(page, 1, `${label}: after a reload`);
        await shot(page, `${label}-2-after-reload`);
        await closePicker(page);

        // 5. A busy server (503) or a dropped connection keeps the entry and shows a neutral placeholder.
        const key = state.uploadKeys[0];
        state.uploadStatus = { [key]: 503 };
        await reload();
        await openPicker(page, 'chatGifBtn');
        await page.waitForSelector('.chat-media-legacy .chat-media-tile');
        await page.waitForTimeout(800);
        let tiles = await ownGifTiles(page);
        assert.equal(tiles.length, 1, `${label}: a 503 does not delete the entry ${JSON.stringify(tiles)}`);
        assert.equal(tiles[0].broken, false, `${label}: a 503 shows no broken-image icon ${JSON.stringify(tiles)}`);
        assert.equal(tiles[0].placeholder, true, `${label}: a 503 shows a placeholder ${JSON.stringify(tiles)}`);
        await shot(page, `${label}-3-busy-placeholder`);
        assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('pzp_chat_recent_gifs_905') || '[]'))).length, 1, `${label}: still remembered`);
        await closePicker(page);

        // 6. The server recovers: reopening the picker retries and the thumbnail is back.
        state.uploadStatus = {};
        await openPicker(page, 'chatGifBtn');
        await waitOwnGifsLoaded(page, 1, `${label}: after the server recovers`);
        await closePicker(page);

        // 7. A GIF whose message is gone (404) leaves «Мої GIF» for good.
        state.uploadStatus = { [key]: 404 };
        await reload();
        await openPicker(page, 'chatGifBtn');
        await page.waitForFunction(() => !document.querySelector('.chat-media-legacy'), null, { timeout: 6000 });
        assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('pzp_chat_recent_gifs_905') || '[]'))).length, 0, `${label}: a 404 drops the entry`);
        await shot(page, `${label}-4-after-404`);

        assert.deepEqual(brokenImageRequests, [], `${label}: the page requested a malformed GIF address: ${brokenImageRequests.join(', ')}`);
        assert.deepEqual(pageErrors, [], `${label}: no uncaught errors: ${pageErrors.join('; ')}`);
        console.log(`${label}: own GIF thumbnail after send, catalog GIF, tab switch, reload, 503 placeholder, recovery, 404 drop - ok`);
    } finally {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

async function main() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    try {
        if (process.env.CHAT_MEDIA_SMOKE_ONLY !== 'own-gifs') for (const device of VIEWPORTS) await runViewport(chromium, fixture, device);
        for (const device of [VIEWPORTS[0], VIEWPORTS[2]]) await runOwnGifs(chromium, fixture, device);
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
