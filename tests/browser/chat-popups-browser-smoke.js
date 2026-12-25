#!/usr/bin/env node
'use strict';

// Browser smoke: every chat pop-up stays fully visible at all four edges, on a computer and on a phone.
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.
// CHAT_POPUPS_ENGINE=webkit runs the same checks in Safari's engine.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_POPUPS_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_POPUPS_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const ENGINE = process.env.CHAT_POPUPS_ENGINE || 'chromium';
const VIEWPORTS = [
    { name: 'phone-320', viewport: { width: 320, height: 568 }, hasTouch: true },
    { name: 'phone-390', viewport: { width: 390, height: 844 }, hasTouch: true },
    { name: 'phone-landscape', viewport: { width: 844, height: 390 }, hasTouch: true },
    { name: 'laptop-low', viewport: { width: 1100, height: 600 }, hasTouch: false },
    { name: 'desktop', viewport: { width: 1440, height: 900 }, hasTouch: false }
];

const USER = {
    id: 905,
    username: 'chat.popups.qa',
    name: 'Chat Popups QA',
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


const PEOPLE = ['Олександра-Вікторія Тестова-Довгопрізвищенко', 'Іван Тестовий', 'Марія Тестова', 'Петро Тестовий', 'Анна Тестова'];
const CHAT_USERS = [
    { id: 905, username: 'chat.popups.qa', name: 'Chat Popups QA', displayName: 'Chat Popups QA' },
    ...Array.from({ length: 14 }, (_, i) => ({ id: i + 2, username: 'person' + i, name: PEOPLE[i % 5], displayName: PEOPLE[i % 5] }))
];
const CHANNELS = [{ id: 1, name: 'Спливні вікна', type: 'group', unreadCount: 0, memberCount: 15, isDm: false }];

// One-word bubbles on both sides, enough of them to scroll.
function messages() {
    return Array.from({ length: 30 }, (_, i) => {
        const own = i % 2 === 1;
        return {
            id: 1001 + i, seq: i + 1, channelId: 1, userId: own ? 905 : 2,
            username: own ? 'chat.popups.qa' : 'person0', displayName: own ? 'Chat Popups QA' : PEOPLE[0],
            content: own ? 'Ок' : '👏', createdAt: new Date(Date.now() - (40 - i) * 400000).toISOString(),
            reactions: i % 4 < 2 ? PEOPLE.map((username, n) => ({ emoji: '👍', userId: n + 2, username })) : []
        };
    });
}

async function installRoutes(context, baseUrl) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (request.method() !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname === '/api/chat/users') return json(route, CHAT_USERS);
        if (url.pathname === '/api/chat/channels/1/messages') return json(route, messages());
        if (url.pathname === '/api/chat/channels/1/members') return json(route, CHAT_USERS.map(u => ({ ...u, userId: u.id })));
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

// A pop-up is fully visible when it is inside the screen and its own edges are on top there:
// hit-testing also catches a parent that clips it and anything that covers it.
async function assertVisible(page, selector, label) {
    await page.waitForSelector(selector, { state: 'visible' });
    // The opening animation overshoots to 105 %. It may start a frame late, so let two frames pass, then let it end.
    await page.evaluate(async sel => {
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        await frame();
        await frame();
        const animations = Array.from(document.querySelectorAll(sel)).flatMap(el => el.getAnimations());
        await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
    }, selector);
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

async function scrollMessage(page, id, block) {
    await page.evaluate(({ id, block }) => {
        document.getElementById('chatMessages').style.scrollBehavior = 'auto';
        document.querySelector(`.chat-message[data-message-id="${id}"]`).scrollIntoView({ block, behavior: 'instant' });
    }, { id, block });
    await page.waitForTimeout(80);
}

const closeAll = async page => {
    await page.evaluate(() => {
        document.querySelectorAll('.chat-emoji-picker, .chat-reaction-detail').forEach(el => el.remove());
        document.body.click();
    });
};

// left bubble = even id offset, right (own) bubble = odd; first, middle and last message of the list.
const SPOTS = [[1001, 'start'], [1002, 'start'], [1011, 'center'], [1012, 'center'], [1015, 'start'], [1016, 'start'], [1029, 'end'], [1030, 'end']];

async function checkMessages(page, device) {
    for (const [id, block] of SPOTS) {
        const label = `${device.name} message ${id} at ${block}`;
        await scrollMessage(page, id, block);
        const message = `.chat-message[data-message-id="${id}"]`;
        if (device.hasTouch) {
            await page.evaluate(sel => {
                const bubble = document.querySelector(sel + ' .chat-bubble');
                const r = bubble.getBoundingClientRect();
                bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
            }, message);
            await assertVisible(page, '#chatContextMenu', `${label} menu`);
            await page.click('#chatContextMenu [data-action="react"]');
        } else {
            await page.hover(`${message} .chat-bubble-content`);
            await assertVisible(page, `${message} .chat-msg-actions`, `${label} hover buttons`);
            await page.click(`${message} .chat-msg-actions [data-action="react"]`);
        }
        await assertVisible(page, `${message} .chat-emoji-picker`, `${label} reactions`);
        assert.equal(await page.locator(`${message} .chat-emoji-picker button`).count(), 18);
        if (id === 1001 || id === 1015) await shot(page, `${device.name}-reactions-${id}`);
        const reaction = { 1001: ['👍', 'Подобається'], 1002: ['❤️', 'Люблю'], 1011: ['👎', 'Не подобається'] }[id];
        if (reaction) {
            const [emoji, name] = reaction;
            const button = page.locator(message + ' .chat-emoji-picker').getByRole('button', { name, exact: true });
            const request = page.waitForRequest(req => req.method() === 'POST' &&
                new URL(req.url()).pathname === '/api/chat/messages/' + id + '/reactions');
            const [sent] = await Promise.all([request, device.hasTouch ? button.tap() : button.click()]);
            assert.equal(sent.postDataJSON().emoji, emoji);
        }
        await closeAll(page);
        if (!device.hasTouch && await page.locator(`${message} .chat-reaction-chip`).count()) {
            await page.hover(`${message} .chat-reaction-chip`);
            await assertVisible(page, `${message} .chat-reaction-detail`, `${label} who reacted`);
            await page.mouse.move(2, 2);
        }
    }
}

// A half-scrolled own message puts its hover buttons right where the round "scroll down" button floats.
async function checkScrollButton(page, device) {
    if (device.hasTouch) return;
    const message = '.chat-message[data-message-id="1016"]';
    const spot = await page.evaluate(sel => {
        const list = document.getElementById('chatMessages');
        const el = document.querySelector(sel);
        const button = document.getElementById('chatScrollBottom');
        // Show it without its opening animation, then line the hover buttons up with it.
        button.classList.add('visible');
        button.style.animation = 'none';
        const bubble = el.querySelector('.chat-bubble').getBoundingClientRect();
        const round = button.getBoundingClientRect();
        list.scrollTop += bubble.top - (round.top + round.height / 2);
        const r = el.querySelector('.chat-bubble-content').getBoundingClientRect();
        return { x: r.left + 12, y: r.top + 4 };
    }, message);
    await page.mouse.move(2, 2);
    await page.waitForSelector('#chatScrollBottom.visible', { state: 'visible' });
    await page.mouse.move(spot.x, spot.y);
    await assertVisible(page, `${message} .chat-msg-actions`, `${device.name} hover buttons next to the scroll button`);
    const covered = await page.evaluate(sel => Array.from(document.querySelectorAll(sel)).filter(btn => btn.getClientRects().length).filter(btn => {
        const r = btn.getBoundingClientRect();
        return !btn.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
    }).map(btn => btn.dataset.action), `${message} .chat-msg-action-btn`);
    if (covered.length) failures.push(`${device.name} hover buttons under the scroll button: ${covered.join(', ')}`);
    checks += 1;
    await shot(page, `${device.name}-scroll-button`);
    await page.mouse.move(2, 2);
}

async function checkComposer(page, device) {
    const open = async (button, popup, name) => {
        await page.click(button);
        await assertVisible(page, popup, `${device.name} ${name}`);
        await shot(page, `${device.name}-${name}`);
    };
    await page.fill('#chatInput', 'Нагадування на завтра');
    await open('#chatPlusBtn', '#chatPlusMenu', 'plus-menu');
    await page.click('#chatPlusMenu #chatScheduleBtn');
    await assertVisible(page, '.chat-schedule-popup', `${device.name} schedule`);
    await shot(page, `${device.name}-schedule`);
    await page.waitForTimeout(150); // the outside-click listener is attached a moment after opening
    await page.mouse.click(3, 3);
    await page.waitForSelector('.chat-schedule-popup', { state: 'detached' });
    // A narrow phone keeps the emoji in the «+» menu.
    const inRow = await page.isVisible('#chatEmojiToggle');
    if (!inRow) await page.click('#chatPlusBtn');
    await open(inRow ? '#chatEmojiToggle' : '#chatEmojiMenuBtn', '#chatEmojiPanel', 'emoji');
    if (inRow) await page.click('#chatEmojiToggle');
    else await page.keyboard.press('Escape');
    await page.click('#chatPlusBtn');
    await page.click('#chatPlusMenu #chatStickerBtn');
    await assertVisible(page, '.chat-sticker-panel', `${device.name} stickers`);
    await page.keyboard.press('Escape');
    await page.fill('#chatInput', '');
    await page.type('#chatInput', '@');
    await assertVisible(page, '#chatMentionPopup', `${device.name} mentions`);
    await page.fill('#chatInput', '');
    await page.type('#chatInput', '/');
    await page.waitForTimeout(150);
    if (await page.locator('.chat-slash-popup').isVisible().catch(() => false)) {
        await assertVisible(page, '.chat-slash-popup', `${device.name} commands`);
    }
    await page.fill('#chatInput', '');
}

async function checkHeader(page, device) {
    await page.click('#chatMoreBtn');
    await assertVisible(page, '#chatMoreMenu', `${device.name} more-menu`);
    await page.click('#chatMoreMenu [data-chat-more-action="wallpaper"]');
    await assertVisible(page, '.chat-wallpaper-popup', `${device.name} wallpaper`);
    await shot(page, `${device.name}-wallpaper`);
    // Every theme paints the feed, in the light and in the dark appearance.
    const ids = await page.$$eval('.chat-wallpaper-option', options => options.map(option => option.dataset.wp));
    assert.equal(ids.length, 15);
    for (const id of ids) {
        await page.click(`.chat-wallpaper-option[data-wp="${id}"]`);
        for (const dark of [false, true]) {
            const image = await page.evaluate(isDark => {
                document.body.classList.toggle('dark-mode', isDark);
                return getComputedStyle(document.getElementById('chatMessages')).backgroundImage;
            }, dark);
            assert.equal(image.includes('data:image/svg+xml'), id !== 'default', `${device.name} ${id} dark=${dark}: ${image.slice(0, 60)}`);
            checks += 1;
            if (device.name === 'phone-390' || device.name === 'desktop') await shot(page, `${device.name}-feed-${id}-${dark ? 'dark' : 'light'}`);
        }
        await page.evaluate(() => document.body.classList.remove('dark-mode'));
        if (id !== ids[ids.length - 1] && !(await page.isVisible('.chat-wallpaper-popup'))) {
            await page.click('#chatMoreBtn');
            await page.click('#chatMoreMenu [data-chat-more-action="wallpaper"]');
        }
    }
    await page.mouse.click(3, 3);
}

async function runViewport(browserType, fixture, device) {
    const browser = await browserType.launch({ headless: HEADLESS });
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'Europe/Kyiv',
        viewport: device.viewport, hasTouch: device.hasTouch, isMobile: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-popups-fixture');
        localStorage.setItem('pzp_access_token', 'chat-popups-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
        await page.evaluate(() => { const item = document.querySelector('#chatChannelsList .chat-channel-item'); if (item) item.click(); });
        await page.waitForSelector('.chat-message[data-message-id="1030"]');
        // The install hint is a separate card with its own button; here it would only cover the composer.
        // The static server has no WebSocket, so a «no connection» toast shows up at a random moment.
        await page.addStyleTag({ content: '#pwaHintSlot, #toastContainer { display: none !important; }' });
        await page.waitForTimeout(500);
        await checkMessages(page, device);
        await checkScrollButton(page, device);
        await checkComposer(page, device);
        await checkHeader(page, device);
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
    assert.deepEqual(failures, [], `${failures.length} of ${checks} pop-up checks failed`);
    console.log(`chat pop-ups smoke (${ENGINE}): ${checks} checks passed on ${VIEWPORTS.length} screens`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
