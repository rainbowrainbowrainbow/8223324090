#!/usr/bin/env node
'use strict';

// Thread layout smoke: on narrow screens a thread takes the whole width, on wide ones it stands beside the chat
// and leaves the message box alone; «Назад до чату» returns to the same message and the draft stays.
// All API calls are answered from fixtures. chat-recipient-actual-app.js runs the same check on the real app.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const SHOT_DIR = process.env.CHAT_THREADS_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const SIZES = [
    ['phone-320', 320, 568, true], ['phone-360', 360, 740, true], ['phone-390', 390, 844, true],
    ['landscape-844', 844, 390, true], ['half-680', 680, 900, false], ['half-960', 960, 900, false], ['desktop-1280', 1280, 800, false], ['desktop-1440', 1440, 900, false]
];
const ROOT_ID = 1010;

const USER = {
    id: 905,
    username: 'chat.threads.qa',
    name: 'Chat Threads QA',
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

function message(id, seq, content, extra = {}) {
    return { id, seq, channelId: 1, userId: 2, username: 'anna', senderName: 'Анна', content, createdAt: new Date(Date.now() - (60 - seq) * 60000).toISOString(), ...extra };
}
const LONG_ROOT_ID = 1015;
const REPLY_COUNTS = { [ROOT_ID]: 2, [LONG_ROOT_ID]: 30 };
const MESSAGES = Array.from({ length: 30 }, (_, i) => message(1000 + i, i + 1,
    1000 + i === ROOT_ID ? 'Хто зможе вийти в суботу?' : 'Повідомлення ' + (i + 1), { threadReplyCount: REPLY_COUNTS[1000 + i] || 0 }));
const REPLIES = [message(5001, 41, 'Я зможу'), message(5002, 42, 'Чудово, дякую!')];
const LONG_REPLIES = Array.from({ length: 30 }, (_, i) => message(6000 + i, 50 + i, i === 3 ? 'Торт о 15:00' : 'Відповідь ' + (i + 1), { threadRootId: LONG_ROOT_ID }));
const DM_MESSAGES = [message(2001, 1, 'Без треду', { channelId: 2 }), message(2002, 2, 'Зі старим тредом', { channelId: 2, threadReplyCount: 1 })];

async function installRoutes(context, baseUrl) {
    await context.route('**/*', async (route) => {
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
        if (url.pathname === '/api/chat/channels') return json(route, [{ id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false },
            { id: 2, name: 'Анна', type: 'dm', unreadCount: 0, memberCount: 2, isDm: true, dmOtherUserId: 2 }]);
        if (url.pathname === '/api/chat/users') return json(route, [{ id: 2, username: 'anna', name: 'Анна', fullName: 'Анна Тестова' }]);
        if (url.pathname === '/api/chat/channels/1/messages') return json(route, url.search.includes('before') ? [] : MESSAGES);
        if (url.pathname === '/api/chat/channels/2/messages') return json(route, url.search.includes('before') ? [] : DM_MESSAGES);
        if (url.pathname === '/api/chat/search') return json(route, [LONG_REPLIES[3]]);
        if (url.pathname === `/api/chat/messages/${ROOT_ID}/thread`) return json(route, REPLIES);
        if (url.pathname === `/api/chat/messages/${LONG_ROOT_ID}/thread`) return json(route, LONG_REPLIES);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

// The offer to turn notifications on stands over the composer until it is answered.
async function declineNotifications(page) {
    const later = page.getByRole('button', { name: 'Не зараз' });
    await later.waitFor({ timeout: 5000 }).then(() => later.click(), () => {});
}

// The page shows a message with two replies; the last reply contains «Чудово».
async function checkThread(page, { name, width, mobile, rootId, shot }) {
    const badge = page.locator(`#chatMessages .chat-message[data-message-id="${rootId}"]`).getByRole('button', { name: '2 відповіді' });
    await badge.scrollIntoViewIfNeeded();
    await shot('chat');
    if (mobile) await badge.tap(); else await badge.click();
    await page.locator('.chat-thread-msg', { hasText: 'Чудово' }).waitFor();
    await page.fill('#chatThreadInput', 'Чернетка');
    const box = await page.evaluate(() => {
        const rect = (id) => document.getElementById(id).getBoundingClientRect().toJSON();
        const main = document.querySelector(innerWidth > 768 && innerHeight <= 500 ? '.chat-layout' : '.chat-main');
        return { panel: rect('chatThreadPanel'), back: rect('chatThreadBack'), send: rect('chatThreadSendBtn'), composer: rect('chatInput'),
            main: main.getBoundingClientRect().toJSON(), hidden: getComputedStyle(document.querySelector('.chat-main')).visibility === 'hidden',
            overflow: document.documentElement.scrollWidth - innerWidth, height: innerHeight };
    });
    await shot('thread');
    assert.ok(box.overflow <= 0, name + ' no sideways scroll');
    assert.ok(box.back.height >= 44 && box.back.width >= 44, name + ' back is a touch target');
    assert.ok(box.send.bottom <= box.height + 1 && box.send.right <= box.panel.right + 1, name + ' reply field is on screen');
    if (width < 1440) {
        assert.ok(box.hidden, name + ' the conversation is out of the way');
        assert.ok(Math.abs(box.panel.width - box.main.width) <= 1 && Math.abs(box.panel.left - box.main.left) <= 1, name + ' thread has the full width');
    } else {
        assert.ok(box.composer.right <= box.panel.left && box.composer.width >= 280, name + ' composer is not covered');
    }
    await page.getByRole('button', { name: 'Назад до чату' }).click();
    await page.locator('#chatThreadPanel').waitFor({ state: 'hidden' });
    const back = await page.evaluate(() => {
        const target = document.activeElement.closest('.chat-message');
        const list = document.getElementById('chatMessages').getBoundingClientRect();
        const rect = target && target.getBoundingClientRect();
        return { id: target && target.dataset.messageId, visible: !!rect && rect.bottom > list.top && rect.top < list.bottom };
    });
    assert.deepEqual(back, { id: String(rootId), visible: true }, name + ' back at the same message');
    await badge.click();
    assert.equal(await page.inputValue('#chatThreadInput'), 'Чернетка', name + ' draft kept');
    await page.fill('#chatThreadInput', '');
    await page.keyboard.press('Escape');
    await page.locator('#chatThreadPanel').waitFor({ state: 'hidden' });
}

// A found reply is shown in its place in a long thread, not at the end of it.
async function checkFoundReply(page, { name, shot }) {
    await page.click('#chatSearchMsgBtn');
    await page.fill('#chatSearchMsgInput', 'торт');
    await page.locator('.chat-search-result-item').click();
    await page.waitForSelector('.chat-thread-msg[data-thread-message-id="6003"].search-highlight');
    const found = await page.evaluate(() => {
        const list = document.getElementById('chatThreadMessages').getBoundingClientRect();
        const reply = document.querySelector('[data-thread-message-id="6003"]').getBoundingClientRect();
        return { visible: reply.top >= list.top && reply.bottom <= list.bottom, focused: document.activeElement.dataset.threadMessageId };
    });
    assert.deepEqual(found, { visible: true, focused: '6003' }, name + ' the found reply is on screen');
    await shot('found-reply');
    await page.getByRole('button', { name: 'Назад до чату' }).click();
    await page.locator('#chatThreadPanel').waitFor({ state: 'hidden' });
}

async function checkReplyCounter(page, { name }) {
    const badge = page.locator(`#chatMessages .chat-message[data-message-id="${ROOT_ID}"] .chat-thread-badge`);
    const left = count => page.evaluate(([rootId, threadReplyCount]) => window.dispatchEvent(new CustomEvent('ws:chat', { detail: {
        eventType: 'chat:delete', payload: { channelId: 1, messageId: 5001 + threadReplyCount, seq: 41, userId: 2, threadRootId: rootId, threadReplyCount }
    } })), [ROOT_ID, count]);
    await left(1);
    assert.match(await badge.textContent(), /^1 відповідь$/, name + ' one reply is left');
    await left(0);
    assert.equal(await badge.count(), 0, name + ' no replies, no counter');
}

// Two people do not start threads in their own chat, but an old thread still opens.
async function checkPersonalChat(page, { name, shot }) {
    const threadAction = async (id) => {
        await page.locator(`#chatMessages .chat-message[data-message-id="${id}"] .chat-bubble`).dispatchEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 300 });
        await page.locator('#chatContextMenu').waitFor({ state: 'visible' });
        const shown = await page.locator('#chatContextMenu [data-action="thread"]').isVisible();
        await shot('menu-' + id);
        await page.keyboard.press('Escape');
        await page.locator('#chatContextMenu').waitFor({ state: 'hidden' });
        return shown;
    };
    assert.equal(await threadAction(1020), true, name + ' a group starts threads');
    await page.evaluate(() => document.querySelector('.chat-channel-item[data-channel-id="2"]').click());
    await page.waitForSelector('#chatMessages .chat-message[data-message-id="2002"]');
    assert.equal(await threadAction(2001), false, name + ' a personal chat does not');
    assert.equal(await threadAction(2002), true, name + ' an existing thread stays reachable');
}

async function main() {
    const browser = await requirePlaywright().chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'chrome' } : {}) });
    const fixture = await createStaticServer();
    try {
        for (const dark of [false, true]) {
            for (const [name, width, height, mobile] of SIZES) {
                if (dark && !['phone-390', 'desktop-1280'].includes(name)) continue;
                const context = await browser.newContext({ serviceWorkers: 'block', locale: 'uk-UA', viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
                await context.addInitScript(({ user, permissions, isDark }) => {
                    localStorage.setItem('pzp_token', 'chat-threads-fixture');
                    localStorage.setItem('pzp_access_token', 'chat-threads-fixture');
                    localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
                    localStorage.setItem('pzp_crm_business_context', 'event_genix');
                    localStorage.setItem('pzp_dark_mode', String(isDark));
                }, { user: USER, permissions: AUTH_PERMISSIONS, isDark: dark });
                await installRoutes(context, fixture.baseUrl);
                const page = await context.newPage();
                page.setDefaultTimeout(20000);
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                const label = name + (dark ? '-dark' : '');
                const shot = async (step) => {
                    if (!SHOT_DIR) return;
                    fs.mkdirSync(SHOT_DIR, { recursive: true });
                    await page.screenshot({ path: path.join(SHOT_DIR, `${label}-${step}.png`) });
                };
                await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
                await page.waitForSelector('#chatInput:not([disabled])');
                await declineNotifications(page);
                await checkThread(page, { name: label, width, mobile, rootId: ROOT_ID, shot })
                    .then(() => checkFoundReply(page, { name: label, shot }))
                    .then(() => checkReplyCounter(page, { name: label }))
                    .then(() => checkPersonalChat(page, { name: label, shot }))
                    .catch(async (error) => { await shot('failure'); throw error; });
                assert.deepEqual(errors, [], label);
                await context.close();
                console.log(label + ' - ok');
            }
        }
    } finally {
        await browser.close();
        await new Promise((resolve) => fixture.server.close(resolve));
    }
}

module.exports = { SIZES, USER, AUTH_PERMISSIONS, BUSINESS_PROFILE, checkThread, declineNotifications, requirePlaywright };

if (require.main === module) main().catch((error) => { console.error(error); process.exit(1); });
