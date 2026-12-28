'use strict';

// Everyday comfort of the chat in a real browser, on a phone and on a computer, with invented data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const T = require('./chat-threads-layout-browser-smoke');

const ROOT = path.join(__dirname, '..', '..');
const SHOTS = process.env.CHAT_COMFORT_SHOTS || '';
const ONLY = process.env.CHAT_COMFORT_ONLY || '';
const MIME = {
    '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.wav': 'audio/wav'
};
const ME = T.USER.id;
const PEOPLE = [
    { id: 2, username: 'lesia', displayName: 'Леся Коваль', shortName: 'Леся К.', position: 'Аніматор' },
    { id: 3, username: 'ostap', displayName: 'Остап Бондар', shortName: 'Остап Б.', position: 'Офіціант' },
    { ...T.USER, displayName: 'Марта Тестова', shortName: 'Марта Т.' },
    ...Array.from({ length: 12 }, (_, i) => ({ id: 20 + i, username: 'tester' + i, displayName: 'Тест Вигадане' + i, position: 'Аніматор' }))
];

function message(seq, content, extra = {}) {
    const author = PEOPLE.find((p) => p.id === (extra.userId || 2));
    return {
        id: 1000 + seq, seq, channelId: 1, userId: author.id, username: author.username, displayName: author.displayName, content,
        createdAt: new Date(Date.now() - (60 - seq) * 60000).toISOString(), reactions: [], ...extra
    };
}

function quoteOf(source, extra = {}) {
    const author = PEOPLE.find((p) => p.id === source.userId);
    return {
        replyTo: source.id, replyContent: source.content, replyUserId: source.userId, replyUsername: author.username,
        replyShortName: author.shortName, replyPosition: author.position, ...extra
    };
}

const ROOMS = () => [
    { id: 1, name: 'Зала', type: 'group', unreadCount: 0, isDm: false },
    { id: 2, name: 'Кухня', type: 'group', unreadCount: 0, isDm: false },
    { id: 3, name: 'Леся Коваль', type: 'dm', unreadCount: 0, isDm: true, dmOtherUserId: 2 }
];

async function serve() {
    const server = http.createServer((req, res) => {
        let name = decodeURIComponent(new URL(req.url, 'http://local').pathname).slice(1);
        if (name === 'chat') name = 'chat.html';
        const file = path.join(ROOT, name);
        if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, url: 'http://127.0.0.1:' + server.address().port };
}

const DEVICES = {
    phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    small: { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true },
    computer: { viewport: { width: 1280, height: 800 } }
};

/** `page.log` collects every request that changes something. */
async function open(browser, url, { channels = ROOMS(), messages = {}, device = 'phone', dark = false, api = {} } = {}) {
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'Europe/Kyiv', deviceScaleFactor: SHOTS ? 2 : 1, ...DEVICES[device]
    });
    await context.addInitScript(({ user, permissions, dark: isDark }) => {
        localStorage.setItem('pzp_token', 'x');
        localStorage.setItem('pzp_access_token', 'x');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', String(isDark));
    }, { user: T.USER, permissions: T.AUTH_PERMISSIONS, dark });
    const log = [];
    const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const target = new URL(request.url());
        if (target.origin !== url) return route.abort('blockedbyclient');
        const at = target.pathname;
        if (!at.startsWith('/api/')) return route.continue();
        const own = Object.keys(api).find((key) => new RegExp('^' + key + '$').test(request.method() + ' ' + at));
        if (request.method() !== 'GET') log.push({ method: request.method(), path: at, body: request.postData() });
        if (own) return api[own](route, json, request);
        if (request.method() !== 'GET') return json(route, { success: true });
        if (at === '/api/auth/verify') return json(route, { user: T.USER });
        if (at === '/api/auth/permissions') return json(route, T.AUTH_PERMISSIONS);
        if (at === '/api/business/profile') return json(route, { businessProfile: T.BUSINESS_PROFILE });
        if (at === '/api/business/live-counters') return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        if (at === '/api/chat/channels') return json(route, channels);
        if (at === '/api/chat/users' || /members$/.test(at)) return json(route, PEOPLE);
        const history = at.match(/channels\/(\d+)\/messages$/);
        if (history) return json(route, target.search.includes('before') ? [] : (messages[history[1]] || []));
        return json(route, at.startsWith('/api/chat/') || at === '/api/guardian/mutes/active' ? [] : { success: true });
    });
    const page = await context.newPage();
    page.failures = [];
    page.on('pageerror', (error) => page.failures.push(error.message));
    page.setDefaultTimeout(8000);
    const ready = () => page.waitForSelector('#chatInput:not([disabled])');
    await page.goto(url + '/chat', { waitUntil: 'domcontentloaded' });
    await ready();
    await T.declineNotifications(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready();
    await page.waitForTimeout(600);
    log.length = 0;
    page.log = log;
    page.device = device;
    return page;
}

const bubble = (id) => `.chat-message[data-message-id="${id}"]`;
const live = (page, eventType, payload) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent('ws:chat', { detail })), { eventType, payload });
const box = (page, selector) => page.locator(selector).evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
const react = (page, id, ...people) => live(page, 'chat:reaction', { channelId: 1, messageId: id, reactions: people.map((userId) => ({ emoji: '👍', userId, username: 'user' + userId })) });
const place = (page, id, block = 'center') => page.locator(bubble(id)).evaluate((el, to) => el.scrollIntoView({ block: to }), block).then(() => page.waitForTimeout(150));
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

async function textPoint(page, id) {
    return page.locator(`${bubble(id)} .chat-bubble-content`).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 }; });
}
async function doubleTap(page, point) {
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForTimeout(60);
    await page.touchscreen.tap(point.x, point.y);
}
async function longPress(page, point) {
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.waitForTimeout(600);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const LONG = Array.from({ length: 28 }, (_, i) => message(i + 1, i === 9 ? 'Дивись https://example.test/plan тут' : 'Повідомлення ' + (i + 1), { userId: [2, 2, 3, ME, ME][i % 5] }));

const CHECKS = {
    async 'a reaction moves the chat as little as it can'(run) {
        for (const device of ['phone', 'computer']) {
            const page = await run({ messages: { 1: LONG }, device });
            await place(page, 1018);
            const spots = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.chat-message')].map((el) => [el.dataset.messageId, el.getBoundingClientRect().top])));
            for (const id of [1017, 1018, 1019]) {
                const before = await spots();
                await react(page, id, 3);
                const after = await spots();
                assert.ok(Math.abs(after[id] - before[id]) < 1, `${device}: the message itself stays`);
                const moved = after[id + 1] - before[id + 1];
                assert.ok(moved > 0 && moved <= 31, `${device}: message ${id} pushed the next one by ${moved}`);
            }
            const chip = await page.locator(bubble(1018) + ' .chat-reaction-chip').evaluate((el) => {
                const r = el.getBoundingClientRect();
                const hit = (y) => document.elementFromPoint(r.left + r.width / 2, y) === el;
                return { up: hit(r.top - 4), down: hit(r.bottom + 11) };
            });
            assert.deepEqual(chip, { up: true, down: true }, 'the place to tap is bigger than the chip');
            // Without the browser's own anchoring, as in Safari, a change above still moves nothing.
            for (const anchor of ['none', 'auto']) {
                await page.addStyleTag({ content: `#chatMessages{overflow-anchor:${anchor}}` });
                const before = await spots();
                await react(page, 1002, 3);
                await live(page, 'chat:edit', { channelId: 1, messageId: 1003, content: 'довгий текст '.repeat(40) });
                await page.waitForTimeout(150);
                assert.ok(Math.abs((await spots())[1018] - before[1018]) <= 1, `${device}: change above, anchor ${anchor}`);
                await react(page, 1002);
                await live(page, 'chat:edit', { channelId: 1, messageId: 1003, content: 'коротко' });
                await page.waitForTimeout(150);
            }
        }
    },

    async 'the mention list shows everyone and follows the arrow'(run) {
        const page = await run({ messages: { 1: LONG }, device: 'computer' });
        await page.locator('#chatInput').pressSequentially('@тест');
        assert.equal(await page.locator('.chat-mention-item').count(), 13);
        for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
        const inside = await page.evaluate(() => {
            const list = document.getElementById('chatMentionPopup').getBoundingClientRect();
            const item = document.querySelector('.chat-mention-item.active').getBoundingClientRect();
            return item.top >= list.top - 1 && item.bottom <= list.bottom + 1;
        });
        assert.ok(inside, 'the highlighted person is on screen');
        await page.keyboard.press('Enter');
        assert.equal(await page.inputValue('#chatInput'), '@tester11 ');
    },

    async 'a double tap likes, a single tap and a swipe do not'(run) {
        const page = await run({ messages: { 1: LONG } });
        const likes = () => page.log.filter((r) => /reactions/.test(r.path)).map((r) => `${r.method} ${r.path.split('/')[4]}`);
        await place(page, 1018);
        const top = (await box(page, bubble(1018))).top;
        let at = await textPoint(page, 1018);
        await doubleTap(page, at);
        await page.waitForTimeout(400);
        assert.deepEqual(likes(), ['POST 1018']);
        assert.equal(await page.locator('.chat-message.show-actions').count(), 0, 'the buttons stay away');
        await react(page, 1018, ME);
        assert.ok(Math.abs((await box(page, bubble(1018))).top - top) < 1);
        await doubleTap(page, at);
        await page.waitForTimeout(400);
        assert.deepEqual(likes(), ['POST 1018', 'DELETE 1018']);
        await react(page, 1018);

        await page.touchscreen.tap(at.x, at.y);
        await page.waitForSelector(bubble(1018) + '.show-actions');
        assert.equal(likes().length, 2);
        // The first tap of the pair may already have opened the buttons over a short message.
        await page.touchscreen.tap(5, 300);
        await page.waitForTimeout(400);

        const client = await page.context().newCDPSession(page);
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        for (const dx of [30, 60, 90]) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + dx, y: at.y }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForSelector('#chatReplyPreview.visible');
        assert.equal(likes().length, 2, 'a swipe answers and does not like');

        await place(page, 1010);
        await page.evaluate(() => document.addEventListener('click', (e) => { if (e.target.closest('a[href*="example.test"]')) { e.preventDefault(); window.linkClicks = (window.linkClicks || 0) + 1; } }, true));
        const link = await page.locator(bubble(1010) + ' .chat-bubble-content a').evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
        await doubleTap(page, link);
        await page.waitForTimeout(350);
        assert.ok(await page.evaluate(() => window.linkClicks) >= 1, 'a link opens on a tap as before');
        assert.equal(likes().length, 2);

        const computer = await run({ messages: { 1: LONG }, device: 'computer' });
        await place(computer, 1018);
        at = await textPoint(computer, 1018);
        await computer.mouse.dblclick(at.x, at.y);
        assert.equal((await computer.evaluate(() => String(getSelection()))).trim(), 'Повідомлення', 'a mouse still selects a word');
        assert.equal(computer.log.filter((r) => /reactions/.test(r.path)).length, 0);
    },

    async 'a long press shows reactions, the message and the menu with the answer first'(run) {
        for (const [device, dark] of [['phone', false], ['phone', true], ['small', false]]) {
            const page = await run({ messages: { 1: LONG }, device, dark });
            for (const [id, block] of [[1017, 'center'], [1019, 'center'], [1028, 'end'], [1002, 'start']]) {
                await place(page, id, block);
                await longPress(page, await textPoint(page, id));
                await page.waitForSelector('#chatContextMenu', { state: 'visible' });
                await page.waitForTimeout(250);
                await shot(page, `menu-${device}${dark ? '-dark' : ''}-${id}`);
                const row = await box(page, '#chatContextReactions');
                const menu = await box(page, '#chatContextMenu');
                const size = page.viewportSize();
                for (const part of [row, menu]) assert.ok(part.top >= 0 && part.left >= 0 && part.right <= size.width && part.bottom <= size.height, `${device} ${id}: on screen ${JSON.stringify(part)}`);
                assert.ok(row.bottom <= menu.top + 1, `${device} ${id}: reactions above the menu`);
                if (device === 'phone') {
                    const text = await box(page, bubble(id) + ' .chat-bubble');
                    const covered = [row, menu].some((part) => part.top < text.bottom - 1 && part.bottom > text.top + 1 && part.left < text.right && part.right > text.left);
                    assert.ok(!covered, `${device} ${id}: the message stays visible ${JSON.stringify({ row, menu, text })}`);
                }
                const first = await page.evaluate(() => [...document.querySelectorAll('#chatContextMenu button')].filter((b) => b.getClientRects().length)[0].textContent.trim());
                assert.equal(first, 'Відповісти');
                await page.keyboard.press('Escape');
                await page.waitForSelector('#chatContextMenu', { state: 'hidden' });
                assert.equal(await page.locator('#chatContextReactions').isVisible(), false);
            }
            await place(page, 1017);
            await longPress(page, await textPoint(page, 1017));
            await page.locator('#chatContextReactions button').nth(1).tap();
            await page.waitForTimeout(100);
            assert.deepEqual(page.log.filter((r) => /reactions/.test(r.path)).map((r) => r.body), ['{"emoji":"❤️"}']);
            assert.equal(await page.locator('#chatContextMenu').isVisible(), false);
        }
        const page = await run({ messages: { 1: LONG }, device: 'computer' });
        await place(page, 1018);
        await page.locator(bubble(1018) + ' .chat-bubble-content').click({ button: 'right' });
        await page.waitForSelector('#chatContextReactions', { state: 'visible' });
        await shot(page, 'menu-computer');
        await page.locator('#chatContextReactions [data-action="react"]').click();
        assert.equal(await page.locator('.chat-emoji-picker button').count(), 18);
    }
};

async function main() {
    const browser = await T.requirePlaywright().chromium.launch();
    const { server, url } = await serve();
    const failed = [];
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    for (const [name, check] of Object.entries(CHECKS)) {
        if (ONLY && !name.includes(ONLY)) continue;
        const pages = [];
        try {
            await check(async (options) => { const page = await open(browser, url, options); pages.push(page); return page; });
            for (const page of pages) assert.deepEqual(page.failures, [], 'page errors');
            console.log('ok    ' + name);
        } catch (error) {
            failed.push(name);
            console.log('FAIL  ' + name + '\n' + error.stack);
        }
        for (const page of pages) await page.context().close();
    }
    await browser.close();
    server.close();
    if (failed.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
