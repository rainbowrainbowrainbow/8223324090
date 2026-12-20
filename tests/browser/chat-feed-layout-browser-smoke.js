#!/usr/bin/env node
'use strict';

/*
 * Read-only layout smoke for the chat feed (chat package 4, stream F): the quote with a short name,
 * the two read ticks, the forward dialog, saved messages and a phone on its side.
 * Every API answer comes from fixtures; nothing leaves the static server.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { USER, AUTH_PERMISSIONS: PERMISSIONS, BUSINESS_PROFILE, declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const ROOT = path.resolve(__dirname, '..', '..');
const SHOT_DIR = process.env.CHAT_FEED_SHOT_DIR || '';
const MIME = { '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const SIZES = [
    ['wide-1920', 1920, 1080, false], ['narrow-1024', 1024, 768, false], ['phone-390', 390, 844, true],
    ['phone-320', 320, 568, true], ['landscape-844', 844, 390, true], ['landscape-932', 932, 430, true]
];
const PEOPLE = [
    { id: 2, username: 'sergey', displayName: 'Коваль Сергій', shortName: 'Сергій К.', position: 'Керівник парку' },
    { id: 3, username: 'anna', displayName: 'Анна Мельник', shortName: 'Анна М.', position: 'Адміністратор рецепції розважального центру' },
    { ...USER, displayName: USER.name, shortName: 'Feed Q.', position: null }
];

function message(seq, content, extra = {}) {
    const person = PEOPLE.find(p => p.id === (extra.userId || 2));
    return { id: 1000 + seq, seq, channelId: 1, userId: person.id, username: person.username, displayName: person.displayName, senderName: person.displayName,
        content, createdAt: new Date(Date.now() - (60 - seq) * 60000).toISOString(), ...extra };
}
const quote = (userId, replyTo, replyContent) => {
    const person = PEOPLE.find(p => p.id === userId);
    return { replyTo, replyContent, replyUserId: userId, replyUsername: person.username, replyShortName: person.shortName, replyPosition: person.position };
};
const MESSAGES = [
    ...Array.from({ length: 24 }, (_, i) => message(i + 1, 'Повідомлення ' + (i + 1), { userId: i % 3 ? 2 : 3 })),
    message(25, 'Хто завтра відкриває зал?', { userId: 2 }),
    message(26, 'Я відкрию, буду о дев’ятій.', { userId: 3, ...quote(2, 1025, 'Хто завтра відкриває зал?') }),
    message(27, '@sergey ключі на рецепції', { userId: 905, ...quote(3, 1026, 'Я відкрию, буду о дев’ятій.') }),
    message(28, 'Дякую', { userId: 905 })
];
const BOOKMARKS = [{ id: 1, messageId: 1025, channelId: 1, channelName: 'Загальний', seq: 25, content: MESSAGES[24].content,
    displayName: 'Коваль Сергій', username: 'sergey', createdAt: MESSAGES[24].createdAt, messageCreatedAt: MESSAGES[24].createdAt }];
const CHANNELS = [{ id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false },
    { id: 2, name: 'Коваль Сергій', type: 'dm', unreadCount: 0, memberCount: 2, isDm: true, dmOtherUserId: 2 }];

function createStaticServer() {
    const server = http.createServer((req, res) => {
        let relative = decodeURIComponent(new URL(req.url || '/', 'http://fixture').pathname).replace(/^\/+/, '');
        if (relative === 'chat') relative = 'chat.html';
        const file = path.resolve(ROOT, relative);
        if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

async function installRoutes(context, baseUrl) {
    const json = (route, payload) => route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (request.method() !== 'GET') return json(route, { success: true });
        const at = url.pathname;
        if (at === '/api/auth/verify') return json(route, { user: USER });
        if (at === '/api/auth/permissions') return json(route, PERMISSIONS);
        if (at === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (at === '/api/business/live-counters') return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        if (at === '/api/chat/channels') return json(route, CHANNELS);
        if (at === '/api/chat/users' || at === '/api/chat/channels/1/members') return json(route, PEOPLE);
        if (at === '/api/chat/channels/1/messages') return json(route, url.search.includes('before') ? [] : MESSAGES);
        if (at === '/api/chat/channels/1/read-receipts') return json(route, [{ userId: 2, lastReadSeq: 27 }]);
        if (at === '/api/chat/bookmarks') return json(route, BOOKMARKS);
        if (at.startsWith('/api/chat/') || at === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

async function checkQuoteAndTicks(page, name) {
    await page.locator('#chatMessages .chat-message[data-message-id="1027"]').scrollIntoViewIfNeeded();
    const found = await page.evaluate(() => {
        const row = id => document.querySelector('#chatMessages .chat-message[data-message-id="' + id + '"]');
        const block = row(1026).querySelector('.chat-reply-block');
        const avatar = block.querySelector('.chat-reply-block-avatar').getBoundingClientRect();
        const job = block.querySelector('.chat-reply-job');
        const person = block.querySelector('.chat-reply-block-user');
        const inkWidth = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().width; };
        const ticks = row(1027).querySelector('.chat-read-check.read');
        const single = row(1028).querySelector('.chat-read-check');
        const bubble = row(1026).querySelector('.chat-bubble').getBoundingClientRect();
        const box = block.getBoundingClientRect();
        return { text: block.textContent, avatar: [avatar.width, avatar.height], jobSize: parseFloat(getComputedStyle(job).fontSize), nameSize: parseFloat(getComputedStyle(person).fontSize),
            inside: box.right <= bubble.right + 1 && box.left >= bubble.left - 1, mention: row(1027).querySelector('.chat-bubble-content').textContent,
            ticks: ticks && { text: ticks.textContent, box: ticks.getBoundingClientRect().width, ink: inkWidth(ticks), one: single.getBoundingClientRect().width },
            overflow: document.documentElement.scrollWidth - innerWidth };
    });
    assert.match(found.text, /Сергій К\./, name);
    assert.match(found.text, /Керівник парку/, name);
    assert.doesNotMatch(found.text, /sergey/i, name + ' the login is not shown');
    assert.ok(found.avatar[0] >= 16 && Math.abs(found.avatar[0] - found.avatar[1]) < 1, name + ' round avatar');
    assert.ok(found.jobSize < found.nameSize || found.jobSize <= 11, name + ' the job title is small');
    assert.ok(found.inside, name + ' the quote stays inside its bubble');
    assert.match(found.mention, /@Сергій К\. ключі/, name);
    assert.ok(found.ticks, name + ' a read message has two ticks');
    assert.ok(found.ticks.box <= found.ticks.one * 1.75, name + ' two ticks take about the room of one: ' + JSON.stringify(found.ticks));
    assert.ok(found.overflow <= 0, name + ' no sideways scroll');
}

async function checkLandscape(page, name, height, shot) {
    const box = await page.evaluate(() => {
        const rect = sel => document.querySelector(sel).getBoundingClientRect().toJSON();
        return { feed: rect('#chatMessages'), sidebar: rect('#chatSidebar'), send: rect('.chat-voice-btn'), input: rect('#chatInput'),
            toggle: getComputedStyle(document.getElementById('chatToggleSidebar')).display };
    });
    assert.ok(box.sidebar.right <= 1, name + ' the chat list is put away: ' + box.sidebar.right);
    assert.notEqual(box.toggle, 'none', name + ' a button opens the chat list');
    assert.ok(box.feed.width >= (await page.evaluate(() => innerWidth)) - 2, name + ' messages have the whole width: ' + box.feed.width);
    assert.ok(box.feed.height >= height * 0.5, name + ' messages have at least half of the height: ' + box.feed.height);
    assert.ok(box.input.width >= 300 && box.send.bottom <= height, name + ' the field is wide and on screen');
    await page.locator('#chatToggleSidebar').tap();
    await page.waitForFunction(() => document.getElementById('chatSidebar').getBoundingClientRect().left >= 0);
    await shot('list');
    await page.locator('.chat-channel-item[data-channel-id="1"]').tap();
    await page.waitForFunction(() => document.getElementById('chatSidebar').getBoundingClientRect().right <= 1);
}

async function checkSaved(page, name, shot) {
    await page.locator('#chatMoreBtn, [aria-controls="chatMoreMenu"]').first().click();
    await page.locator('[data-chat-more-action="saved"]').click();
    await page.getByText('Хто завтра відкриває зал?').last().waitFor();
    await shot('saved');
    await page.keyboard.press('Escape');
}

async function checkForward(page, name, shot) {
    await page.locator('#chatMessages .chat-message[data-message-id="1026"] .chat-bubble').click({ button: 'right' });
    await page.locator('#chatContextMenu').waitFor({ state: 'visible' });
    await shot('menu');
    await page.locator('#chatContextMenu [data-action="forward"]').click();
    const dialog = page.locator('#chatForwardOverlay .chat-modal');
    await dialog.waitFor({ state: 'visible' });
    await shot('forward');
    const box = await dialog.boundingBox();
    const view = page.viewportSize();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 1 && box.y + box.height <= view.height + 1, name + ' the dialog fits the screen');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
}

async function checkTitleBesidePanel(page, name, shot) {
    if (!await page.locator('#chatInfoPanel').evaluate(panel => panel.classList.contains('open'))) await page.locator('#chatInfoBtn').click();
    await page.locator('#chatInfoPanel.open').waitFor();
    await page.waitForTimeout(400);
    await shot('panel');
    const title = await page.locator('#chatHeaderName').evaluate(el => ({ shown: el.clientWidth, needed: el.scrollWidth }));
    assert.ok(title.needed <= title.shown + 1, name + ' the chat title is not cut beside an open panel: ' + JSON.stringify(title));
}

async function main() {
    const browser = await requirePlaywright().chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'chrome' } : {}) });
    const fixture = await createStaticServer();
    const only = process.env.CHAT_FEED_SIZE;
    try {
        for (const dark of [false, true]) {
            for (const [size, width, height, mobile] of SIZES) {
                if (dark && !['phone-390', 'wide-1920'].includes(size)) continue;
                if (only && only !== size) continue;
                const name = size + (dark ? '-dark' : '');
                const context = await browser.newContext({ serviceWorkers: 'block', locale: 'uk-UA', viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
                await context.addInitScript(({ user, permissions, isDark }) => {
                    localStorage.setItem('pzp_token', 'chat-feed-fixture');
                    localStorage.setItem('pzp_access_token', 'chat-feed-fixture');
                    localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
                    localStorage.setItem('pzp_crm_business_context', 'event_genix');
                    localStorage.setItem('pzp_dark_mode', String(isDark));
                }, { user: USER, permissions: PERMISSIONS, isDark: dark });
                await installRoutes(context, fixture.baseUrl);
                const page = await context.newPage();
                page.setDefaultTimeout(15000);
                const errors = [];
                page.on('pageerror', error => errors.push(error.message));
                const shot = async (step) => {
                    if (!SHOT_DIR) return;
                    fs.mkdirSync(SHOT_DIR, { recursive: true });
                    await page.waitForTimeout(350);
                    await page.screenshot({ path: path.join(SHOT_DIR, `${name}-${step}.png`) });
                };
                try {
                    await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
                    await page.waitForSelector('#chatInput:not([disabled])');
                    await declineNotifications(page);
                    await page.reload({ waitUntil: 'domcontentloaded' });
                    await page.waitForSelector('#chatMessages .chat-message[data-message-id="1028"]');
                    const runs = await page.evaluate(() => {
                        const rows = [1017, 1018, 1019].map(id =>
                            document.querySelector('#chatMessages [data-message-id="' + id + '"]'));
                        const [first, next, last] = rows.map(row => row.getBoundingClientRect());
                        return {
                            same: rows[0].dataset.authorColor === rows[1].dataset.authorColor,
                            changed: rows[1].dataset.authorColor !== rows[2].dataset.authorColor,
                            grouped: rows[1].classList.contains('grouped') && !rows[2].classList.contains('grouped'),
                            separation: (last.top - next.bottom) - (next.top - first.bottom),
                            date: getComputedStyle(document.querySelector('.chat-date-divider')).position
                        };
                    });
                    assert.ok(runs.same && runs.changed && runs.grouped && runs.separation >= 12, name + ': author runs ' + JSON.stringify(runs));
                    assert.equal(runs.date, 'static', name + ': date scrolls with history');
                    await shot('chat');
                    await checkQuoteAndTicks(page, name);
                    if (size.startsWith('landscape')) await checkLandscape(page, name, height, shot);
                    await checkForward(page, name, shot);
                    await checkSaved(page, name, shot);
                    if (!mobile) await checkTitleBesidePanel(page, name, shot);
                    assert.deepEqual(errors, [], name);
                } catch (error) {
                    await shot('failure');
                    throw error;
                }
                await context.close();
                console.log(name + ' - ok');
            }
        }
    } finally {
        await browser.close();
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch((error) => { console.error(error); process.exit(1); });
