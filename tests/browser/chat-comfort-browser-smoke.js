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
    glossPhone: { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true },
    phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    small: { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true },
    side: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true },
    sideSmall: { viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true },
    tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true },
    computer: { viewport: { width: 1280, height: 800 } }
};

/** `page.log` collects every request that changes something. */
async function open(browser, url, { channels = ROOMS(), messages = {}, device = 'phone', dark = false, blockEmoji = false, api = {} } = {}) {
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
        if (blockEmoji && at.startsWith('/assets/chat-media/emoji/')) return route.abort('failed');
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
    async 'gloss reactions keep exact Unicode keys, keyboard actions and native fallback'(run) {
        const hearts = [
            { emoji: '❤', userId: ME, username: 'me' },
            { emoji: '❤', userId: 2, username: 'lesia' },
            { emoji: '❤️', userId: 3, username: 'ostap' }
        ];
        const stickers = ['thanks', 'done', 'rush'].map((key, index) => message(16 + index, ['Дякую!', 'Готово!', 'Вже біжу!'][index], {
            contentType: 'sticker', metadata: { catalogMedia: { kind: 'sticker', id: 'eg-s-gloss-' + key } }
        }));
        const messages = { 1: [
            message(14, 'Усе готово до свята! 🙂', { reactions: hearts }),
            message(15, '👍 👎 ❤️ 😂 🙂 🙏 😮 😢 🤝'),
            ...stickers
        ] };
        for (const device of ['glossPhone', 'computer']) for (const dark of [false, true]) {
            const page = await run({ messages, device, dark });
            const name = device + (dark ? '-dark' : '-light');
            const root = page.locator(bubble(1014));
            const chips = root.locator('.chat-reaction-chip');
            const values = () => chips.evaluateAll(nodes => nodes.map(el => [el.dataset.emoji, el.querySelector('span.chat-reaction-count').textContent, el.getAttribute('aria-pressed')]));
            await place(page, 1014);
            assert.equal(await page.evaluate(() => document.body.classList.contains('dark-mode')), dark);
            assert.deepEqual(await values(), [['❤', '2', 'true'], ['❤️', '1', 'false']]);
            assert.equal(await page.locator('.chat-media-sticker img').count(), 3);
            await page.waitForFunction(() => [...document.querySelectorAll('.chat-media-sticker img')].every(i => i.naturalWidth && i.width === 96));
            const coverage = await page.locator('.chat-media-sticker img').evaluateAll(images => images.map(img => {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 96;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, 96, 96);
                const pixels = ctx.getImageData(0, 0, 96, 96).data;
                return pixels.filter((alpha, index) => index % 4 === 3 && alpha > 128).length / (96 * 96);
            }));
            assert.ok(coverage.every(ratio => ratio > 0.25 && ratio < 0.8), 'visible stars with transparent margins: ' + coverage);
            await page.waitForFunction(() => [0, 1].every(i => document.documentElement.style.getPropertyValue('--chat-sheet-' + i)));
            await shot(page, name + '-chat');
            if (device === 'computer') await root.locator('.chat-bubble-content').click({ button: 'right' });
            else await longPress(page, await textPoint(page, 1014));
            const row = page.locator('#chatContextReactions button');
            await row.first().waitFor();
            assert.deepEqual((await row.allTextContents()).slice(0, 6), ['👍', '👎', '❤️', '😂', '🙂', '🙏']);
            assert.equal(await row.nth(2).getAttribute('aria-pressed'), 'false');
            assert.equal(await row.first().evaluate(el => getComputedStyle(el).fontSize), '24px');
            await shot(page, name + '-quick');
            await row.first().focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await page.evaluate(() => document.activeElement.textContent), '👎');
            if (device === 'computer') await row.last().click(); else await row.last().tap();
            const grid = root.locator('.chat-emoji-picker button');
            await grid.first().waitFor();
            assert.equal(await grid.count(), 22);
            assert.equal(new Set(await grid.allTextContents()).size, 22);
            assert.ok(await grid.evaluateAll(nodes => nodes.every(n => n.getAttribute('aria-label') && n.hasAttribute('aria-pressed'))));
            await page.keyboard.press('ArrowDown');
            assert.equal(await page.evaluate(() => document.activeElement.textContent), '😮');
            await shot(page, name + '-all');
            await page.keyboard.press('Escape');
            await grid.first().waitFor({ state: 'detached' });
            const request = async (i, method, emoji) => {
                const [sent] = await Promise.all([
                    page.waitForRequest(r => r.method() === method && r.url().includes('/1014/reactions')),
                    device === 'computer' ? chips.nth(i).click() : chips.nth(i).tap()
                ]);
                if (method === 'POST') assert.deepEqual(sent.postDataJSON(), { emoji });
                else assert.equal(new URL(sent.url()).pathname, '/api/chat/messages/1014/reactions/' + encodeURIComponent(emoji));
            };
            await request(0, 'DELETE', '❤');
            await request(1, 'POST', '❤️');
            await live(page, 'chat:reaction', { channelId: 1, messageId: 1014, reactions: [...hearts.slice(1), { ...hearts[0], emoji: '❤️' }] });
            assert.deepEqual(await values(), [['❤', '1', 'false'], ['❤️', '2', 'true']]);
            await request(1, 'DELETE', '❤️');
            await request(0, 'POST', '❤');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        }
        const page = await run({ messages, device: 'glossPhone', blockEmoji: true });
        await place(page, 1014);
        const art = page.locator(bubble(1015) + ' .chat-emoji-art');
        assert.deepEqual(await art.allTextContents(), ['👍', '👎', '❤️', '😂', '🙂', '🙏', '😮', '😢', '🤝']);
        assert.ok(await art.evaluateAll(nodes => nodes.every(n => getComputedStyle(n).backgroundImage === 'none' && getComputedStyle(n).color !== 'rgba(0, 0, 0, 0)')));
        await shot(page, 'native-fallback');
    },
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
        assert.equal(await page.locator('.chat-mention-item:not(.is-shift)').count(), 13);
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
            await page.locator('#chatContextReactions button').nth(2).tap();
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
        assert.equal(await page.locator('.chat-emoji-picker button').count(), 22);
    }
};

Object.assign(CHECKS, {
    async 'the @ sign leads from mention to mention and goes when they were seen'(run) {
        for (const device of ['phone', 'computer']) {
            const channels = ROOMS();
            Object.assign(channels[0], {
                unreadCount: 2, lastReadSeq: 58,
                unreadMentions: [{ id: 1003, seq: 3, threadRootId: null }, { id: 1010, seq: 10, threadRootId: null }, { id: 1090, seq: 59, threadRootId: 1030 }].map((m) => ({ ...m, seq: m.seq }))
            });
            channels[0].lastReadSeq = 2;
            channels[1].unreadMentions = [{ id: 2001, seq: 5, threadRootId: null }];
            const feed = Array.from({ length: 60 }, (_, i) => message(i + 1, i === 2 || i === 9 ? '@smoke подивись, будь ласка' : 'Повідомлення ' + (i + 1), i === 29 ? { threadReplyCount: 1 } : {}));
            const page = await run({
                messages: { 1: feed }, channels, device,
                api: { 'GET /api/chat/messages/1030/thread': (route, json) => json(route, [message(59, '@smoke у треді', { id: 1090, threadRootId: 1030 })]) }
            });
            await page.evaluate(() => { const l = document.getElementById('chatMessages'); l.scrollTop = l.scrollHeight; });
            await page.waitForTimeout(300);
            const count = () => page.locator('.chat-mention-jump-count').textContent();
            const rows = () => page.evaluate(() => [...document.querySelectorAll('.chat-channel-mention')].map((el) => el.closest('.chat-channel-item').dataset.channelId));
            assert.equal(await count(), '3', device);
            assert.deepEqual(await rows(), ['1', '2']);
            await shot(page, `mention-${device}`);
            const visible = (id) => page.locator(bubble(id)).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
            await page.locator('#chatMentionJump').click();
            await page.waitForTimeout(900);
            assert.ok(await visible(1003), 'the oldest mention first');
            const [jump, down] = [await box(page, '#chatMentionJump'), await box(page, '#chatScrollBottom')];
            assert.ok(down.top > 0 && jump.bottom <= down.top, 'the two round buttons do not touch');
            // Both may fit on one screen: seen is seen.
            if (await count() === '2') { await page.locator('#chatMentionJump').click(); await page.waitForTimeout(900); }
            assert.ok(await visible(1010));
            assert.equal(await count(), '');
            await page.locator('#chatMentionJump').click();
            await page.waitForSelector('.chat-thread-msg[data-thread-message-id="1090"]');
            await page.waitForTimeout(200);
            assert.equal(await page.locator('#chatMentionJump').isVisible(), false);
            assert.deepEqual(await rows(), ['2']);
            // The author edits the mention out: the sign goes without opening that chat.
            const edited = (people) => live(page, 'chat:edit', { channelId: 2, message: { id: 2001, channelId: 2, content: 'без згадки' }, unmentionedUserIds: people });
            await edited([3]);
            await page.waitForTimeout(200);
            assert.deepEqual(await rows(), ['2'], 'somebody else was taken out');
            await edited([ME]);
            await page.waitForFunction(() => !document.querySelector('.chat-channel-mention'));
        }
    },

    async 'a draft stands in the list and is read as one'(run) {
        for (const [device, dark] of [['phone', false], ['computer', false], ['computer', true]]) {
            const channels = ROOMS();
            channels.forEach((ch) => Object.assign(ch, { lastMessageContent: 'Дякую всім', lastMessageAt: new Date().toISOString(), lastMessageUserId: 2 }));
            Object.assign(channels[1], { unreadCount: 4, unreadMentions: [{ id: 2001, seq: 5, threadRootId: null }] });
            const page = await run({ messages: { 1: LONG }, channels, device, dark });
            await page.fill('#chatInput', 'Леся, забери реквізит зі складу до четвертої');
            const row = page.locator('.chat-channel-item[data-channel-id="1"]');
            if (device === 'phone') {
                await page.waitForTimeout(500);
                await page.locator('.chat-header').getByText('Чати').click();
            } else await page.locator('.chat-channel-item[data-channel-id="3"]').click();
            await page.waitForTimeout(500);
            assert.match(await row.locator('.chat-channel-preview').textContent(), /^Чернетка: Леся, забери/);
            await shot(page, `draft-${device}${dark ? '-dark' : ''}`);
        }
    }
});

// One second of silence, a real file the browser can play.
function silence(seconds) {
    const samples = Math.round(8000 * seconds);
    const wav = Buffer.alloc(44 + samples, 128);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(samples, 40);
    return wav;
}
const voice = (seq, extra = {}) => message(seq, 'Голосове повідомлення (2 с)', {
    contentType: 'file', metadata: { duration: 2, file: { url: `/uploads/chat/voice-${seq}.wav`, name: `voice-${seq}.wav`, type: 'file', duration: 2 } }, ...extra
});

Object.assign(CHECKS, {
    async 'a voice note plays faster and the next one follows'(run) {
        const file = (route) => route.fulfill({ status: 200, contentType: 'audio/wav', body: silence(2) });
        const api = { 'GET /api/chat/uploads/voice-(21|24|26).wav': file, 'GET /api/chat/uploads/voice-28.wav': (route, json) => json(route, { error: 'x' }, 404) };
        const feed = LONG.map((m) => [21, 24, 26, 28].includes(m.seq) ? voice(m.seq, { userId: m.seq === 24 ? ME : 3 }) : m);
        for (const [device, dark] of [['small', false], ['phone', true], ['computer', false]]) {
            const page = await run({ messages: { 1: feed }, device, dark, api });
            await place(page, 1021);
            const state = (id) => page.locator(`${bubble(id)} .chat-voice-player`).getAttribute('data-voice-state');
            const fits = await page.locator(`${bubble(1021)} .chat-voice-meta`).evaluate((el) => {
                const tops = [...el.children].map((child) => { const r = child.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
                return { lines: Math.max(...tops) - Math.min(...tops), overflow: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
            });
            await shot(page, `voice-idle-${device}${dark ? '-dark' : ''}`);
            assert.ok(fits.lines < 12 && fits.overflow <= 0 && fits.page <= 0, `${device}: one line ${JSON.stringify(fits)}`);
            const speed = page.locator(`${bubble(1021)} .chat-voice-speed`);
            assert.equal(await speed.textContent(), '1×');
            await speed.click();
            assert.equal(await speed.textContent(), '1,5×');
            assert.equal(await state(1021), null, 'the speed does not start the sound');
            await speed.click();
            assert.equal(await page.locator(`${bubble(1024)} .chat-voice-speed`).textContent(), '2×', 'one speed for all');
            const top = await page.evaluate(() => document.getElementById('chatMessages').scrollTop);
            const started = Date.now();
            await page.locator(`${bubble(1021)} .chat-voice-play-btn`).click();
            await page.waitForSelector(`${bubble(1024)} [data-voice-state="playing"]`);
            assert.ok(Date.now() - started < 1900, 'two seconds at double speed');
            await shot(page, `voice-${device}${dark ? '-dark' : ''}`);
            assert.ok(await page.locator(`${bubble(1024)} .chat-voice-meta`).evaluate((el) => el.clientHeight) < 50, `${device}: one line while it plays`);
            assert.equal(await state(1021), 'idle');
            await page.waitForSelector(`${bubble(1026)} [data-voice-state="playing"]`);
            await page.waitForSelector(`${bubble(1028)} [data-voice-state="failed"]`);
            assert.equal(await page.evaluate(() => document.getElementById('chatMessages').scrollTop), top, 'the view stays');
            assert.equal(await page.locator('.notification:visible, .toast:visible').count(), 0, 'nobody pressed the broken one');
            // The first one still plays after it gave its sound away.
            await page.locator(`${bubble(1021)} .chat-voice-play-btn`).click();
            await page.waitForSelector(`${bubble(1021)} [data-voice-state="playing"]`);
            await page.locator(`${bubble(1021)} .chat-voice-play-btn`).click();
            await page.waitForTimeout(300);
            assert.equal(await state(1021), 'paused');
            assert.notEqual(await state(1024), 'playing', 'a pause does not go on to the next one');
            await page.reload();
            await page.waitForSelector(bubble(1021));
            assert.equal(await page.locator(`${bubble(1021)} .chat-voice-speed`).textContent(), '2×');
        }
    }
});

const STORY = 'Приїдемо о 14.30. Торт забере Леся, свічки вже в залі! Чи потрібен другий аніматор?\nАдреса: вул. Садова, 5';
Object.assign(CHECKS, {
    async 'a sentence can be quoted by itself'(run) {
        for (const [device, dark] of [['phone', false], ['phone', true], ['small', false]]) {
            const page = await run({ messages: { 1: [...LONG.slice(0, 20), message(21, STORY), message(22, STORY, { userId: ME }), message(23, 'Одне речення')] }, device, dark });
            for (const id of [1021, 1022]) {
                await place(page, id);
                await longPress(page, await textPoint(page, id));
                await page.locator('#chatContextMenu [data-action="quote-part"]').click();
                assert.equal(await page.locator('.chat-quote-part').count(), 4);
                await page.waitForTimeout(500);
                const fit = await page.locator('.chat-quote-picker').evaluate((el) => {
                    const list = document.getElementById('chatMessages').getBoundingClientRect();
                    const r = el.getBoundingClientRect();
                    return r.top >= list.top - 1 && r.bottom <= list.bottom + 1 && el.scrollWidth <= el.clientWidth &&
                        [...el.querySelectorAll('button')].every((b) => b.getBoundingClientRect().height >= 44);
                });
                assert.ok(fit, `${device}: the list of sentences is on screen`);
                await shot(page, `quote-pick-${id}-${device}${dark ? '-dark' : ''}`);
                await page.locator('.chat-quote-part').nth(1).tap();
                assert.equal(await page.locator('.is-picking-quote').count(), 0);
                assert.equal(await page.textContent('#chatReplyContent'), 'Торт забере Леся, свічки вже в залі!');
            }
            await page.fill('#chatInput', 'Добре');
            await shot(page, `quote-reply-${device}${dark ? '-dark' : ''}`);
            await page.locator('#chatSendBtn').click();
            await page.waitForTimeout(400);
            const sent = JSON.parse(page.log.find((r) => /channels\/1\/messages$/.test(r.path)).body);
            assert.deepEqual([sent.replyTo, sent.replyQuote], ['1022', 'Торт забере Леся, свічки вже в залі!']);
            await live(page, 'chat:message', { channelId: 1, message: message(24, 'Чекаємо', { ...quoteOf(message(21, STORY)), userId: 3, metadata: { quote: { text: 'Чи потрібен другий аніматор?' } } }) });
            await place(page, 1024);
            assert.equal(await page.textContent(bubble(1024) + ' .chat-reply-block-text'), 'Чи потрібен другий аніматор?');
            await shot(page, `quote-shown-${device}${dark ? '-dark' : ''}`);
            await place(page, 1023);
            await longPress(page, await textPoint(page, 1023));
            await page.waitForSelector('#chatContextMenu [data-action="reply"]:visible');
            assert.equal(await page.locator('#chatContextMenu [data-action="quote-part"]').isVisible(), false, 'one sentence is quoted whole');
        }
        const page = await run({ messages: { 1: [message(1, STORY)] }, device: 'computer' });
        const at = await page.locator(bubble(1001) + ' .chat-bubble-content').evaluate((el) => {
            const range = document.createRange();
            const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
            range.setStart(node, node.data.indexOf('свічки'));
            range.setEnd(node, node.data.indexOf(' в залі'));
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            const r = range.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.mouse.click(at.x, at.y, { button: 'right' });
        const item = page.locator('#chatContextMenu [data-action="quote-part"]');
        assert.equal((await item.innerText()).trim(), 'Цитувати виділене');
        await shot(page, 'quote-selection-computer');
        await item.click();
        assert.equal(await page.textContent('#chatReplyContent'), 'свічки вже');
        // Escape leaves the list of sentences and keeps the message.
        await page.keyboard.press('Escape');
        await page.evaluate(() => getSelection().removeAllRanges());
        await page.mouse.click(at.x, at.y, { button: 'right' });
        await item.click();
        await page.waitForSelector('.chat-quote-picker');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.chat-quote-picker').count(), 0);
        assert.equal(await page.locator(bubble(1001) + ' .chat-bubble-content').isVisible(), true);
    },

    async 'the arrows edit the last message and walk through the chats'(run) {
        const page = await run({ messages: { 1: LONG, 2: [message(50, 'На кухні', { channelId: 2 })] }, device: 'computer' });
        const current = () => page.locator('.chat-channel-item.active').getAttribute('data-channel-id');
        const order = await page.locator('.chat-channel-item:visible').evaluateAll((rows) => rows.map((row) => row.dataset.channelId));
        const start = order.indexOf(await current());
        await page.focus('#chatInput');
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.inputValue('#chatInput'), 'Повідомлення 25');
        await page.keyboard.press('End');
        await page.keyboard.type(' і ще');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(200);
        assert.deepEqual(page.log.filter((r) => r.method === 'PUT').map((r) => r.path), ['/api/chat/messages/1025']);
        await page.fill('#chatInput', 'перший\nдругий');
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.locator('#chatEditPreview').isVisible(), false, 'inside a text the arrow moves the cursor');
        for (let i = start + 1; i < order.length; i++) {
            await page.keyboard.press('Alt+ArrowDown');
            await page.waitForTimeout(250);
            assert.equal(await current(), order[i]);
            assert.equal(await page.evaluate(() => document.activeElement.id), 'chatInput');
        }
        await page.keyboard.press('Alt+ArrowDown');
        await page.waitForTimeout(200);
        assert.equal(await current(), order[order.length - 1], 'the list ends');
        for (let i = order.length - 2; i >= start; i--) { await page.keyboard.press('Alt+ArrowUp'); await page.waitForTimeout(250); }
        assert.equal(await current(), order[start]);
        assert.equal(await page.inputValue('#chatInput'), 'перший\nдругий', 'the draft waited');
        await page.fill('#chatInput', '');
        await page.locator('#chatInput').pressSequentially('@');
        await page.keyboard.press('Alt+ArrowDown');
        await page.waitForTimeout(200);
        assert.equal(await current(), order[start], 'an open list keeps its arrows');
    }
});

const soon = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
const onScreen = (page, selector) => page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && el.scrollWidth <= el.clientWidth,
        low: [...el.querySelectorAll('button')].map((b) => b.getBoundingClientRect().height).filter((h) => h < 44) };
});
Object.assign(CHECKS, {
    async 'a chat is silent for a chosen time'(run) {
        for (const [device, dark] of [['phone', false], ['phone', true], ['small', false], ['computer', false], ['computer', true]]) {
            const name = `${device}${dark ? '-dark' : ''}`;
            const page = await run({
                messages: { 1: LONG }, device, dark,
                api: {
                    'GET /api/chat/mute-times': (route, json) => json(route, { hour: soon(1), tomorrow: soon(9), shift: device === 'small' ? null : soon(40) }),
                    'PUT /api/chat/channels/1/mute': (route, json, request) => {
                        const body = JSON.parse(request.postData());
                        return json(route, { muted: body.muted, mutedUntil: body.period ? soon(1) : null });
                    }
                }
            });
            await page.locator('#chatMoreBtn').click();
            await page.locator('#chatMoreMenu button:has-text("сповіщення"), #chatMoreMenu button:has-text("Сповіщення")').first().click();
            await page.waitForFunction(() => /до /.test(document.querySelector('.chat-mute-popup [data-period="hour"] .chat-schedule-time')?.textContent || ''));
            assert.deepEqual(await onScreen(page, '.chat-mute-popup'), { fits: true, low: [] }, name);
            await shot(page, 'mute-' + name);
            if (device === 'small') {
                await page.locator('.chat-mute-popup [data-period="shift"]').click({ force: true });
                assert.equal(page.log.length, 0);
                assert.equal(await page.locator('.chat-mute-popup').count(), 1);
            }
            await page.locator('.chat-mute-popup [data-period="hour"]').click();
            await page.waitForSelector('.chat-mute-popup', { state: 'detached' });
            assert.deepEqual(page.log.map((r) => JSON.parse(r.body)), [{ muted: true, period: 'hour' }]);
            await page.locator('#chatMoreBtn').click();
            await page.locator('#chatMoreMenu [data-action="info"], #chatInfoBtn:visible, #chatMoreMenu button:has-text("Інформація")').first().click();
            await page.waitForSelector('#_infoPanelMuteNote:not(:empty)');
            await page.locator('#_infoPanelMuteNote').scrollIntoViewIfNeeded();
            assert.match(await page.textContent('#_infoPanelMuteNote'), /Без звуку до/);
            await shot(page, 'mute-info-' + name);
        }
    },

    async 'holding the send button sends without a sound'(run) {
        for (const [device, dark] of [['phone', false], ['phone', true], ['small', false], ['computer', false]]) {
            const page = await run({ messages: { 1: LONG }, device, dark });
            const name = `${device}${dark ? '-dark' : ''}`;
            const hold = async () => {
                if (device === 'computer') return page.locator('#chatSendBtn').click({ button: 'right' });
                const b = await box(page, '#chatSendBtn');
                await longPress(page, { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 });
            };
            await page.fill('#chatInput', 'Торт уже тут');
            await hold();
            await page.waitForSelector('.chat-send-menu');
            await page.waitForTimeout(400);
            assert.equal(page.log.filter((r) => /messages$/.test(r.path)).length, 0, name + ': holding sends nothing');
            assert.deepEqual(await onScreen(page, '.chat-send-menu'), { fits: true, low: [] }, name);
            await shot(page, 'silent-' + name);
            await page.locator('.chat-send-menu button').first().click();
            await page.waitForTimeout(300);
            await page.fill('#chatInput', 'Звичайне');
            await page.locator('#chatSendBtn').click();
            await page.waitForTimeout(300);
            const sent = page.log.filter((r) => /channels\/1\/messages$/.test(r.path)).map((r) => JSON.parse(r.body));
            assert.deepEqual(sent.map((b) => [b.content, Boolean(b.metadata && b.metadata.silent)]), [['Торт уже тут', true], ['Звичайне', false]], name);
            await page.fill('#chatInput', 'Потім');
            await hold();
            await page.locator('.chat-send-menu button').nth(1).click();
            await page.waitForSelector('.chat-schedule-popup:not(.chat-send-menu)');
        }
    },

    async '«@зміна» says how many people it reaches'(run) {
        for (const [device, dark, onShift, text] of [
            ['phone', false, { 2: true, 3: true, 20: true, 999: true }, /3 людини зараз на зміні/], ['phone', true, { 2: true }, /1 людина/],
            ['small', false, {}, /Зараз на зміні нікого/], ['computer', false, { 2: true, 3: true }, /2 людини/]
        ]) {
            const page = await run({ messages: { 1: LONG }, device, dark, api: { 'GET /api/chat/on-shift': (route, json) => json(route, { onShift }) } });
            const name = `${device}${dark ? '-dark' : ''}`;
            await page.locator('#chatInput').pressSequentially('Агов @зм');
            const item = page.locator('.chat-mention-item.is-shift');
            await item.waitFor();
            await shot(page, 'shift-list-' + name);
            await item.click();
            assert.equal(await page.inputValue('#chatInput'), 'Агов @зміна ');
            await page.waitForTimeout(200);
            assert.match(await page.textContent('#chatShiftHint'), text);
            const hint = await box(page, '#chatShiftHint');
            const input = await box(page, '#chatInput');
            assert.ok(hint.bottom <= input.top + 1 && hint.left >= 0, name + ': the hint is above the text');
            await shot(page, 'shift-hint-' + name);
        }
    }
});

Object.assign(CHECKS, {
    async 'a phone on its side keeps the search field whole beside the tabs'(run) {
        for (const device of ['side', 'sideSmall']) {
            const page = await run({ device });
            await page.locator('#chatBackBtn, .chat-back-btn, button:has-text("Чати")').first().click();
            await page.waitForTimeout(400);
            const width = await page.locator('#chatSearchInput').evaluate((el) => el.getBoundingClientRect().width);
            assert.ok(width > 300, `${device}: ${width}`);
            assert.equal(await page.locator('.chat-filter-strip').evaluate((el) => el.getBoundingClientRect().right <= innerWidth), true);
            await shot(page, 'tabs-' + device);
        }
    },

    async 'chats opened in «Непрочитані» stay under the finger until the tab is changed'(run) {
        const UNREAD = [{ id: 4, name: 'Кухня' }, { id: 5, name: 'Аніматори' }, { id: 6, name: 'Рецепція' }];
        for (const [device, dark] of [['phone', false], ['tablet', false], ['computer', false], ['computer', true]]) {
            const channels = [...ROOMS().map((room) => ({ ...room, unreadCount: 0 })), ...UNREAD.map((room) => ({ ...room, type: 'group', unreadCount: 2, lastReadSeq: 0, isDm: false }))];
            const messages = Object.fromEntries(UNREAD.map(({ id }) => [id, [message(1, 'Нове', { channelId: id }), message(2, 'Ще одне', { channelId: id })]]));
            const page = await run({ messages, channels, device, dark });
            const name = `${device}${dark ? '-dark' : ''}`;
            const back = async () => { if (device === 'phone') { await page.locator('#chatBackBtn, .chat-back-btn, button:has-text("Чати")').first().click(); await page.waitForTimeout(400); } };
            const listed = () => page.locator('.chat-channel-item:visible').evaluateAll((rows) => rows.map((row) => [row.dataset.channelId, Math.round(row.getBoundingClientRect().top)]));
            await back();
            await page.locator('.chat-filter-chip', { hasText: 'Непрочитані' }).click();
            const before = await listed();
            assert.equal(before.length, 3, name);
            for (const [id] of before) {
                await page.locator(`.chat-channel-item[data-channel-id="${id}"]`).click();
                await page.waitForFunction((want) => new URL(location.href).searchParams.get('channel') === want || document.querySelector('.chat-channel-item.active')?.dataset.channelId === want, id);
                await page.waitForTimeout(300);
                await back();
                assert.deepEqual(await listed(), before, `${name}: nothing moved after chat ${id}`);
            }
            assert.equal(await page.locator('.chat-channel-item.has-unread').count(), 0, name + ': all are read');
            await shot(page, 'unread-kept-' + name);
            await page.locator('.chat-filter-chip', { hasText: 'Усі' }).click();
            await page.locator('.chat-filter-chip', { hasText: 'Непрочитані' }).click();
            assert.deepEqual(await listed(), [], name + ': a new visit starts clean');
        }
    },

    async 'ready tabs sort the list'(run) {
        const channels = [...ROOMS(), { id: 4, name: 'Свято 14:30 · Тест', type: 'group', linkedEntityType: 'booking', unreadCount: 2, isDm: false }];
        for (const [device, dark] of [['phone', false], ['phone', true], ['small', false], ['computer', false]]) {
            const page = await run({ channels, device, dark });
            const name = `${device}${dark ? '-dark' : ''}`;
            if (device !== 'computer') await page.locator('#chatBackBtn, .chat-back-btn, button:has-text("Чати")').first().click();
            await page.waitForTimeout(400);
            await shot(page, 'tabs-all-' + name);
            for (const [tab, count] of [['Особисті', 1], ['Канали', 2], ['Свята', 1], ['Непрочитані', 1], ['Усі', 4]]) {
                const chip = page.locator('.chat-filter-chip', { hasText: tab });
                await chip.click();
                assert.equal(await page.locator('.chat-channel-item:visible').count(), count, name + ': ' + tab);
                await page.waitForTimeout(100);
                const fits = await chip.evaluate((el) => { const r = el.getBoundingClientRect(); const s = el.parentNode.getBoundingClientRect(); return r.left >= s.left - 1 && r.right <= s.right + 1; });
                assert.ok(fits, name + ': the whole tab is seen');
                if (tab === 'Свята') await shot(page, 'tabs-events-' + name);
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name + ': no sideways scroll');
        }
    }
});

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
