#!/usr/bin/env node
'use strict';

// Browser smoke: schedule a message, see it under «Заплановані», move it and cancel it.
// The device clock runs in New York on purpose: every shown and sent time must still be Kyiv time.
// All API calls are answered from fixtures: nothing here talks to a real chat or a real person.
// CHAT_SCHEDULED_ENGINE=webkit runs the same checks in Safari's engine.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const requirePlaywright = require('../helpers/playwright');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_SCHEDULED_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_SCHEDULED_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const ENGINE = process.env.CHAT_SCHEDULED_ENGINE || 'chromium';
const VIEWPORTS = [
    { name: 'phone-320', viewport: { width: 320, height: 568 }, hasTouch: true },
    { name: 'phone-390', viewport: { width: 390, height: 844 }, hasTouch: true },
    { name: 'phone-landscape', viewport: { width: 844, height: 390 }, hasTouch: true },
    { name: 'desktop', viewport: { width: 1440, height: 900 }, hasTouch: false }
];

const USER = {
    id: 905,
    username: 'chat.scheduled.qa',
    name: 'Chat Scheduled QA',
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

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}


const PEOPLE = ['Олександра-Вікторія Тестова-Довгопрізвищенко', 'Іван Тестовий', 'Марія Тестова', 'Петро Тестовий', 'Анна Тестова'];
const CHAT_USERS = [
    { id: 905, username: 'chat.scheduled.qa', name: 'Chat Scheduled QA', displayName: 'Chat Scheduled QA' },
    ...Array.from({ length: 14 }, (_, i) => ({ id: i + 2, username: 'person' + i, name: PEOPLE[i % 5], displayName: PEOPLE[i % 5] }))
];
const CHANNELS = [
    { id: 1, name: 'Перший чат', type: 'group', unreadCount: 0, memberCount: 15, isDm: false },
    { id: 2, name: 'Другий чат', type: 'group', unreadCount: 0, memberCount: 3, isDm: false }
];

// One-word bubbles on both sides, enough of them to scroll.
function messages() {
    return Array.from({ length: 30 }, (_, i) => {
        const own = i % 2 === 1;
        return {
            id: 1001 + i, seq: i + 1, channelId: 1, userId: own ? 905 : 2,
            username: own ? 'chat.scheduled.qa' : 'person0', displayName: own ? 'Chat Scheduled QA' : PEOPLE[0],
            content: own ? 'Ок' : '👏', createdAt: new Date(Date.now() - (40 - i) * 400000).toISOString(),
            reactions: i % 4 < 2 ? PEOPLE.map((username, n) => ({ emoji: '👍', userId: n + 2, username })) : []
        };
    });
}

// The server side of scheduling, reduced to what the page relies on. `next` makes one answer fail.
function scheduledApi() {
    const server = { rows: [], next: null, listFails: false, hold: null };
    server.handle = async (route, request, url) => {
        const method = request.method();
        if (method === 'GET') {
            if (server.listFails) return json(route, { error: 'boom' }, 500);
            const channelId = Number(url.searchParams.get('channelId'));
            return json(route, server.rows.filter(row => row.channelId === channelId && row.state === 'scheduled')
                .sort((x, y) => x.scheduledAt.localeCompare(y.scheduledAt)));
        }
        const body = method === 'DELETE' ? null : request.postDataJSON();
        const next = server.next;
        server.next = null;
        if (method === 'POST') {
            if (server.hold) await server.hold;
            if (next === 'quote-gone') return json(route, { error: 'Invalid channel reply', code: 'reply_unavailable' }, 400);
            if (next === 'reject') return json(route, { error: 'Вам тимчасово обмежено чат', code: 'chat_muted' }, 403);
            let row = server.rows.find(item => item.key === body.clientMessageId);
            const duplicate = Boolean(row);
            if (!row) {
                row = {
                    id: 500 + server.rows.length, channelId: Number(url.pathname.split('/')[4]), content: body.content, replyTo: body.replyTo,
                    scheduledAt: body.scheduledAt, key: body.clientMessageId, state: 'scheduled'
                };
                server.rows.push(row);
            }
            if (next === 'lose') return route.abort('failed'); // stored, but the answer never arrives
            return json(route, { ...row, duplicate }, duplicate ? 200 : 201);
        }
        const row = server.rows.find(item => item.id === Number(url.pathname.split('/').pop()));
        if (next === 'sent') {
            row.state = 'sent';
            return json(route, { error: 'Повідомлення вже надіслано', code: 'already_sent' }, 409);
        }
        if (method === 'PATCH') row.scheduledAt = body.scheduledAt;
        else row.state = 'cancelled';
        return json(route, method === 'PATCH' ? row : { success: true, id: row.id, channelId: row.channelId });
    };
    return server;
}

async function installRoutes(context, baseUrl, scheduled) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (/^\/api\/chat\/(scheduled|channels\/\d+\/schedule)/.test(url.pathname)) return scheduled.handle(route, request, url);
        if (request.method() !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname === '/api/chat/users') return json(route, CHAT_USERS);
        if (/^\/api\/chat\/channels\/\d+\/messages$/.test(url.pathname)) return json(route, messages());
        if (url.pathname === '/api/chat/channels/1/members') return json(route, CHAT_USERS.map(u => ({ ...u, userId: u.id })));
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

const toast = (page, text) => page.waitForFunction(expected =>
    Array.from(document.querySelectorAll('#toastContainer .toast')).some(el => el.textContent.includes(expected)), text);
const clearToasts = page => page.evaluate(() => document.querySelectorAll('#toastContainer .toast').forEach(el => el.remove()));
const composerIs = (page, text) => page.waitForFunction(expected => document.getElementById('chatInput').value === expected, text);
const kyivClock = date => new Date(date).toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
const openChat = (page, index) => page.evaluate(n => document.querySelectorAll('#chatChannelsList .chat-channel-item')[n].click(), index);

async function openScheduleDialog(page) {
    await clearToasts(page);
    await page.click('#chatPlusBtn');
    await page.click('#chatScheduleBtn');
    await page.waitForSelector('.chat-schedule-popup');
}

async function openList(page) {
    await clearToasts(page);
    await page.click('#chatMoreBtn');
    await page.click('#chatMoreMenu [data-chat-more-action="scheduled"]');
    await page.waitForSelector('.chat-scheduled-popup');
}

async function checkScheduling(page, device, server) {
    const long = 'Доброго ранку! Нагадую про нараду: ' + 'дуже важливий пункт, '.repeat(12) + 'кінець.';
    const popup = '.chat-scheduled-popup';
    await openList(page);
    await page.waitForSelector(`${popup} :text("немає запланованих")`);
    await assertVisible(page, popup, `${device.name} empty list`);
    await page.keyboard.press('Escape');
    await page.waitForSelector(popup, { state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'chatMoreBtn', 'Escape returns focus to the button');

    // Own time: the field is Kyiv time although the device lives in New York.
    await page.fill('#chatInput', long);
    await openScheduleDialog(page);
    await assertVisible(page, '.chat-schedule-popup', `${device.name} dialog`);
    await shot(page, `${device.name}-dialog`);
    assert.match(await page.textContent('.chat-schedule-popup'), /за Києвом/);
    await page.fill('#_schedCustomTime', '2099-07-01T09:30');
    await page.click('#_schedCustomSend');
    await toast(page, '09:30');
    await toast(page, '2099 р. за Києвом');
    await shot(page, `${device.name}-confirmed`);
    assert.equal(server.rows[0].scheduledAt, '2099-07-01T06:30:00.000Z');
    await composerIs(page, '');

    // A lost answer keeps the text; the second try stores no copy and the last chosen time wins.
    server.next = 'lose';
    await page.fill('#chatInput', 'Друге повідомлення');
    await openScheduleDialog(page);
    await page.click('.chat-schedule-option:has-text("Через 1 год")');
    await toast(page, 'Текст лишився в полі');
    assert.equal(await page.inputValue('#chatInput'), 'Друге повідомлення');
    await openScheduleDialog(page);
    await page.click('.chat-schedule-option:has-text("Завтра о 9:00")');
    await composerIs(page, '');
    assert.equal(server.rows.length, 2, 'a retry stores no second copy');
    assert.equal(kyivClock(server.rows[1].scheduledAt), '09:00');

    // A refusal says why and keeps the text.
    server.next = 'reject';
    await page.fill('#chatInput', 'Відхилене');
    await openScheduleDialog(page);
    await page.click('.chat-schedule-option:has-text("Через 1 год")');
    await toast(page, 'тимчасово обмежено');
    assert.equal(await page.inputValue('#chatInput'), 'Відхилене');
    await page.fill('#chatInput', '');

    await openList(page);
    await page.waitForFunction(() => document.querySelectorAll('.chat-scheduled-item').length === 2);
    await assertVisible(page, popup, `${device.name} list`);
    await shot(page, `${device.name}-list`);
    const second = '.chat-scheduled-item[data-scheduled-id="501"]';
    assert.match(await page.textContent(`${second} .chat-scheduled-when`), /09:00.* за Києвом/);
    const heights = await page.locator('.chat-scheduled-btn').evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
    assert.ok(heights.length && heights.every(height => height >= 44), `finger-sized buttons: ${heights}`);

    await page.click(`${second} button:has-text("Змінити час")`);
    await assertVisible(page, popup, `${device.name} change time`);
    await shot(page, `${device.name}-change-time`);
    assert.match(await page.inputValue('#_schedCustomTime'), /T09:00$/, 'starts from the current time');
    // A refresh from another tab must not throw away a time that is being chosen.
    await page.fill('#_schedCustomTime', '2098-01-15T18:45');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ws:chat', { detail: { eventType: 'chat:scheduled-changed', payload: { channelId: 1 } } })));
    await page.waitForTimeout(200);
    assert.equal(await page.inputValue('#_schedCustomTime'), '2098-01-15T18:45');
    await page.click('#_schedCustomSend');
    await toast(page, '18:45');
    await page.waitForSelector(`${second} .chat-scheduled-when:has-text("18:45")`);
    assert.equal(server.rows[1].scheduledAt, '2098-01-15T16:45:00.000Z');

    await page.click(`${second} button:has-text("Скасувати")`);
    await assertVisible(page, popup, `${device.name} cancel question`);
    await shot(page, `${device.name}-cancel`);
    await page.click(`${second} button:has-text("Залишити")`);
    assert.equal(server.rows[1].state, 'scheduled', 'the first tap only asks');
    await page.click(`${second} button:has-text("Скасувати")`);
    await page.click(`${second} button:has-text("Не надсилати")`);
    await toast(page, 'Скасовано');
    await page.waitForSelector(second, { state: 'detached' });
    assert.equal(server.rows[1].state, 'cancelled');

    // Another tab of the same person adds a message: the open list follows.
    server.rows.push({ id: 900, channelId: 1, content: 'З іншої вкладки', scheduledAt: '2097-01-01T10:00:00.000Z', key: 'other', state: 'scheduled' });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ws:chat', { detail: { eventType: 'chat:scheduled-changed', payload: { channelId: 1 } } })));
    const other = '.chat-scheduled-item[data-scheduled-id="900"]';
    await page.waitForSelector(other);

    // Sent a moment before «Не надсилати»: a clear answer, and the row leaves the list.
    server.next = 'sent';
    await page.click(`${other} button:has-text("Скасувати")`);
    await page.click(`${other} button:has-text("Не надсилати")`);
    await toast(page, 'Повідомлення вже надіслано');
    await page.waitForSelector(other, { state: 'detached' });
    await page.keyboard.press('Escape');
    await page.waitForSelector(popup, { state: 'detached' });

    server.listFails = true;
    await openList(page);
    await page.waitForSelector(`${popup} button:has-text("Спробувати ще раз")`);
    await assertVisible(page, popup, `${device.name} list error`);
    server.listFails = false;
    await page.click(`${popup} button:has-text("Спробувати ще раз")`);
    await page.waitForSelector('.chat-scheduled-item[data-scheduled-id="500"]');

    // Blocked in this chat while the list is open: every state says plainly what will happen.
    const until = '2099-07-02T06:30:00.000Z';
    const inChat = { channelId: 1, state: 'scheduled' };
    server.rows.push(
        { ...inChat, id: 910, content: 'Після обмеження', scheduledAt: '2099-07-01T10:00:00.000Z', hold: { reason: 'blocked', until, willSend: true } },
        { ...inChat, id: 911, content: 'Не встигне', scheduledAt: '2099-06-01T10:00:00.000Z', hold: { reason: 'blocked', until, willSend: false } },
        { ...inChat, id: 912, content: 'Прострочене', scheduledAt: '2024-01-01T10:00:00.000Z', hold: { reason: 'late' } });
    await page.evaluate(({ userId, mutedUntil }) => window.dispatchEvent(new CustomEvent('ws:chat', { detail: {
        eventType: 'chat:user-muted', payload: { channelId: 1, userId, mutedUntil, reason: 'Synthetic' } } })), { userId: USER.id, mutedUntil: until });
    const holdOf = id => page.textContent(`.chat-scheduled-item[data-scheduled-id="${id}"] .chat-scheduled-hold`);
    assert.match(await holdOf(910), /обмежено в цьому чаті до .*09:30.*Повідомлення піде після цього/);
    assert.match(await holdOf(911), /Повідомлення не піде\. Оберіть час після обмеження/);
    assert.match(await holdOf(912), /Не надіслано вчасно/);
    assert.equal(await page.locator('.chat-scheduled-item[data-scheduled-id="500"] .chat-scheduled-hold').count(), 0);
    await assertVisible(page, popup, `${device.name} held messages`);
    assert.ok(await page.locator(popup).evaluate(el => el.scrollWidth <= el.clientWidth), 'no sideways scrolling');
    await shot(page, `${device.name}-held`);
    await page.click('.chat-scheduled-item[data-scheduled-id="911"] button:has-text("Скасувати")');
    await page.click('.chat-scheduled-item[data-scheduled-id="911"] button:has-text("Не надсилати")');
    await page.waitForSelector('.chat-scheduled-item[data-scheduled-id="911"]', { state: 'detached' });
    // The notice of the block must not close the way to the list.
    await page.keyboard.press('Escape');
    await openList(page);
    await page.waitForSelector('.chat-scheduled-item[data-scheduled-id="910"] .chat-scheduled-hold');
    await page.evaluate(() => document.body.classList.add('dark-mode'));
    await shot(page, `${device.name}-held-dark`);
    await page.evaluate(() => document.body.classList.remove('dark-mode'));
    server.rows = server.rows.filter(row => ![910, 911, 912].includes(row.id));
    await page.evaluate(id => window.dispatchEvent(new CustomEvent('ws:chat', { detail: {
        eventType: 'chat:user-muted', payload: { channelId: 1, userId: id, mutedUntil: new Date(Date.now() + 300).toISOString() } } })), USER.id);
    await page.waitForSelector('#chatMuteOverlay', { state: 'detached' });
    await page.waitForSelector('.chat-scheduled-item[data-scheduled-id="910"]', { state: 'detached' });

    // Dark theme, for the reviewed screenshot.
    await page.evaluate(() => document.body.classList.add('dark-mode'));
    await shot(page, `${device.name}-list-dark`);
    await page.evaluate(() => document.body.classList.remove('dark-mode'));
    await page.keyboard.press('Escape');

    // The quote is scheduled with the text; one whose original is gone says so and stays until removed.
    const quote = '#chatReplyPreview';
    await page.fill('#chatInput', 'З цитатою');
    await page.evaluate(() => document.querySelector('.chat-message[data-message-id="1029"] [data-action="reply"]').click());
    await page.waitForSelector(quote, { state: 'visible' });
    server.next = 'quote-gone';
    await openScheduleDialog(page);
    await page.click('.chat-schedule-option:has-text("Через 1 год")');
    await toast(page, 'яке ви цитуєте, вже видалено');
    assert.equal(await page.inputValue('#chatInput'), 'З цитатою');
    assert.equal(await page.isVisible(quote), true);
    // Another time than the next step uses: the page shows an identical toast only once in a few seconds.
    await openScheduleDialog(page);
    await page.click('.chat-schedule-option:has-text("Через 3 год")');
    await composerIs(page, '');
    await page.waitForSelector(quote, { state: 'hidden' });
    assert.equal(server.rows.at(-1).replyTo, 1029);

    // The answer arrives after the person moved to another chat: the text written there stays.
    let release;
    server.hold = new Promise(resolve => { release = resolve; });
    await page.fill('#chatInput', 'Однаковий текст');
    await openScheduleDialog(page);
    await page.click('.chat-schedule-option:has-text("Через 1 год")');
    await openChat(page, 1);
    await composerIs(page, '');
    await page.fill('#chatInput', 'Однаковий текст');
    release();
    server.hold = null;
    await toast(page, 'Буде надіслано');
    await page.waitForTimeout(200);
    assert.equal(await page.inputValue('#chatInput'), 'Однаковий текст', 'the other chat keeps its text');
    assert.equal(server.rows.at(-1).channelId, 1);
    await page.fill('#chatInput', '');
    await openChat(page, 0);
    await page.waitForTimeout(300);
    assert.equal(await page.inputValue('#chatInput'), '', 'the scheduled text left the draft of its own chat');
}

async function runViewport(browserType, fixture, device) {
    const browser = await browserType.launch({ headless: HEADLESS });
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'America/New_York',
        viewport: device.viewport, hasTouch: device.hasTouch, isMobile: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-scheduled-fixture');
        localStorage.setItem('pzp_access_token', 'chat-scheduled-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    const server = scheduledApi();
    await installRoutes(context, fixture.baseUrl, server);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
        await page.evaluate(() => { const item = document.querySelector('#chatChannelsList .chat-channel-item'); if (item) item.click(); });
        await page.waitForSelector('.chat-message[data-message-id="1030"]');
        // The install hint is a separate card with its own button; here it would only cover the composer.
        await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
        await page.waitForTimeout(500);
        await checkScheduling(page, device, server);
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
    assert.deepEqual(failures, [], `${failures.length} of ${checks} visibility checks failed`);
    console.log(`chat scheduled smoke (${ENGINE}): ${checks} checks passed on ${VIEWPORTS.length} screens`);
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
