#!/usr/bin/env node
'use strict';

// Browser smoke for sending from the chat: a voice recording that stays in its chat, the attachment
// preview, the quote of a file, drafts in two tabs. Real clicks at 320, 360 and 390 px and on a phone
// turned sideways, with a fake microphone and a simulated on-screen keyboard. It is not proof of a
// physical phone. Every API call is answered from fixtures: nothing here talks to a real chat.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const SHOT_DIR = process.env.CHAT_SENDING_SHOT_DIR || '';
const VIEWPORTS = [
    { label: 'phone-320', width: 320, height: 568, keyboard: 250 },
    { label: 'phone-360', width: 360, height: 740, keyboard: 300 },
    { label: 'phone-390', width: 390, height: 844, keyboard: 336 },
    { label: 'landscape-568', width: 568, height: 320, keyboard: 160 },
    { label: 'landscape-844', width: 844, height: 390, keyboard: 200 }
];
const PICTURE = path.join(ROOT, 'images', 'favicon-512.png');
const LONG_NAME = 'Кошторис на день народження у великій залі з аніматорами та піньятою остаточний.pdf';
const MIME = {
    '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'
};
const USER = {
    id: 905, username: 'chat.sending.qa', name: 'Chat Sending QA', role: 'admin',
    businessContexts: ['event_genix'], business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix', activeBusinessContext: 'event_genix', default_business_context: 'event_genix',
    pageAllowlist: ['/chat'], page_allowlist: ['/chat']
};
const snapshot = buildCapabilitySnapshot(USER);
const PERMISSIONS = {
    role: USER.role, roles: [USER.role], pageAllowlist: ['/chat'], actionAllowlist: [], actionDenylist: [],
    pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
};
const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix', activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { chat: true } } }]
};
const CHANNELS = [
    { id: 1, name: 'Загальний чат аніматорів і кухні на вихідні', type: 'group', unreadCount: 0, memberCount: 2, isDm: false },
    { id: 2, name: 'Другий чат', type: 'group', unreadCount: 0, memberCount: 2, isDm: false }
];
const MESSAGES = Array.from({ length: 12 }, (_, index) => ({
    id: 1001 + index, seq: index + 1, channelId: 1, userId: 2, username: 'anna', senderName: 'Анна', displayName: 'Анна',
    content: index === 11 ? 'Ок' : `Fixture message ${index + 1}`, ...(index === 11 && { userId: USER.id, username: USER.username, senderName: USER.name, displayName: USER.name }), createdAt: new Date(Date.now() - (13 - index) * 60000).toISOString()
}));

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
        let relative = decodeURIComponent(new URL(req.url || '/', 'http://fixture').pathname).replace(/^\/+/, '');
        if (relative === 'chat') relative = 'chat.html';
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

const json = (route, payload, status = 200) =>
    route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const upload = /^\/api\/chat\/channels\/(\d+)\/upload$/.exec(url.pathname);
        if (upload) {
            const body = (request.postDataBuffer() || Buffer.alloc(0)).toString('utf8');
            const field = name => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body)?.[1];
            const sent = {
                channelId: Number(upload[1]), name: /name="file"; filename="([^"]+)"/.exec(body)?.[1],
                mimeType: /name="file"; [^\r]+\r\nContent-Type: ([^\r]+)/.exec(body)?.[1],
                replyTo: field('replyTo'), key: field('clientMessageId')
            };
            state.uploads.push(sent);
            if (sent.replyTo && state.quoteGone) return json(route, { error: 'gone', code: 'reply_unavailable' }, 400);
            const image = /^image\//.test(sent.mimeType);
            return json(route, {
                id: 9000 + state.uploads.length, seq: 100 + state.uploads.length, channelId: sent.channelId, userId: USER.id,
                username: USER.username, content: '', contentType: 'file', clientMessageId: sent.key, createdAt: new Date().toISOString(),
                replyTo: sent.replyTo ? Number(sent.replyTo) : null,
                metadata: { file: { url: `/uploads/chat/channels/${sent.channelId}/a`, name: sent.name, type: image ? 'image' : 'file', mimeType: sent.mimeType, size: 500 } }
            }, 201);
        }
        if (url.pathname.startsWith('/api/chat/uploads/')) return route.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(PICTURE) });
        if (request.method() !== 'GET') {
            if (/\/messages$/.test(url.pathname)) state.posts.push(url.pathname);
            return json(route, { success: true });
        }
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') return json(route, CHANNELS);
        if (url.pathname === '/api/chat/users') return json(route, [{ id: 905, username: USER.username, name: USER.name }, { id: 2, username: 'anna', name: 'Анна' }]);
        if (url.pathname === '/api/chat/channels/1/messages') return json(route, MESSAGES);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

function installPhone({ user, permissions }) {
    localStorage.setItem('pzp_token', 'chat-sending-fixture');
    localStorage.setItem('pzp_access_token', 'chat-sending-fixture');
    localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
    localStorage.setItem('pzp_crm_business_context', 'event_genix');
    localStorage.setItem('pzp_dark_mode', new URLSearchParams(location.search).has('dark') ? 'true' : 'false');
    localStorage.setItem('pzp_sidebar_collapsed', 'true');
    let covered = 0;
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => window.innerHeight - covered });
    window.__keyboard = height => {
        covered = height;
        window.visualViewport.dispatchEvent(new Event('resize'));
    };
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

/** The element is whole inside the visible area and nothing lies over it. */
async function assertReachable(page, selector, label) {
    const read = () => page.evaluate(target => {
        const el = document.querySelector(target);
        const box = el.getBoundingClientRect();
        const visible = window.visualViewport.height;
        const inside = (x, y) => {
            const hit = document.elementFromPoint(x, y);
            return !!hit && (hit === el || el.contains(hit));
        };
        const middle = (box.top + box.bottom) / 2;
        return {
            ok: box.width > 0 && box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= visible + 1 &&
                inside(box.left + 4, middle) && inside(box.right - 4, middle) && el.scrollWidth <= el.clientWidth + 1,
            box: [box.left, box.top, box.right, box.bottom].map(Math.round), visible, width: window.innerWidth
        };
    }, selector);
    const deadline = Date.now() + 2500;
    let state = await read();
    while (!state.ok && Date.now() < deadline) {
        await page.waitForTimeout(50);
        state = await read();
    }
    assert.ok(state.ok, `${label}: ${selector} is fully visible: ${JSON.stringify(state)}`);
}

async function assertNoSideScroll(page, label) {
    const extra = await page.evaluate(() => {
        const area = document.querySelector('.chat-input-area');
        return Math.max(area.scrollWidth - area.clientWidth, document.documentElement.scrollWidth - window.innerWidth);
    });
    assert.ok(extra <= 1, `${label}: nothing runs off the side (${extra}px)`);
}

async function ready(page, baseUrl, query = '') {
    await page.goto(`${baseUrl}/chat${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatInput:not([disabled])');
    await page.waitForSelector('.chat-message');
}

async function showList(page) {
    const closed = await page.evaluate(() => {
        const toggle = document.getElementById('chatToggleSidebar');
        return !!toggle.getClientRects().length && !document.getElementById('chatSidebar').classList.contains('open');
    });
    if (closed) {
        await page.click('#chatToggleSidebar');
        await page.waitForTimeout(400);
    }
}

async function selectChat(page, index) {
    await showList(page);
    await page.locator('#chatChannelsList .chat-channel-item').nth(index).click();
    await page.waitForFunction(name => document.getElementById('chatHeaderName')?.textContent.includes(name) ||
        document.querySelector('.chat-header').textContent.includes(name), CHANNELS[index].name);
    await page.waitForTimeout(400);
}

const visible = (page, selector) => page.$eval(selector, el => el.getClientRects().length > 0);
const pdf = (name = LONG_NAME, size = 500) => ({ name, mimeType: 'application/pdf', buffer: Buffer.alloc(size, 'x') });

const recordedSeconds = page => page.$eval('#chatVoiceTimer', el => {
    const [minutes, seconds] = el.textContent.split(':').map(Number);
    return minutes * 60 + seconds;
});

// The timer may show no more than the time since the press, however slow the computer is.
async function startRecording(page, message) {
    const pressed = Date.now();
    await page.click('#chatVoiceBtn');
    await page.waitForSelector('#chatVoiceRecording', { state: 'visible' });
    const shown = await recordedSeconds(page);
    const passed = (Date.now() - pressed) / 1000;
    assert.ok(shown <= passed, `${message}: ${shown} s shown, ${passed} s passed`);
}

async function checkRecording(page, size, label, state) {
    await startRecording(page, `${label}: the timer starts at zero`);
    await assertReachable(page, '#chatVoiceSend', `${label}: recording`);
    await assertReachable(page, '#chatVoiceCancel', `${label}: recording`);
    await assertNoSideScroll(page, `${label}: recording`);
    await shot(page, `${label}-1-recording`);

    await page.evaluate(height => window.__keyboard(height), size.keyboard);
    await assertReachable(page, '#chatVoiceSend', `${label}: recording, keyboard open`);
    await shot(page, `${label}-2-recording-keyboard`);
    await page.evaluate(() => window.__keyboard(0));

    await page.setViewportSize({ width: size.height, height: size.width });
    await assertReachable(page, '#chatVoiceSend', `${label}: recording, rotated`);
    await shot(page, `${label}-3-recording-rotated`);
    await page.setViewportSize({ width: size.width, height: size.height });
    await assertReachable(page, '#chatVoiceSend', `${label}: recording, rotated back`);

    await page.waitForFunction(() => document.getElementById('chatVoiceTimer').textContent !== '0:00');
    await selectChat(page, 1);
    assert.equal(await visible(page, '#chatVoiceRecording'), false, `${label}: no foreign timer or send button`);
    await page.fill('#chatInput', 'Текст другого чату');
    await assertReachable(page, '#chatSendBtn', `${label}: the second chat can send`);
    await assertNoSideScroll(page, `${label}: recording elsewhere`);
    await shot(page, `${label}-4-recording-elsewhere`);

    const mark = page.locator('.chat-channel-preview.is-unsent-voice');
    assert.equal(await mark.textContent(), 'Голосове не надіслано', `${label}: the list says where the recording stayed`);
    await showList(page);
    await shot(page, `${label}-4-recording-elsewhere-list`);
    await mark.click();
    await page.waitForSelector('#chatVoiceRecording', { state: 'visible' });
    await mark.waitFor({ state: 'detached' });
    // Long enough for a second recording that goes on from this time to be noticed.
    await page.waitForFunction(() => /^0:0[5-9]|^0:[1-5]|^[1-9]/.test(document.getElementById('chatVoiceTimer').textContent));
    await page.click('#chatVoiceSend');
    await page.waitForSelector('#chatVoiceRecording', { state: 'hidden' });
    await assert.doesNotReject(async () => {
        const deadline = Date.now() + 5000;
        while (!state.uploads.length && Date.now() < deadline) await page.waitForTimeout(50);
        assert.equal(state.uploads[0].channelId, 1);
        assert.match(state.uploads[0].name, /^voice-/);
    }, `${label}: the voice message goes to the chat where it was recorded`);

    await startRecording(page, `${label}: the second recording starts at zero`);
    await page.click('#chatVoiceCancel');
    await page.waitForSelector('#chatVoiceRecording', { state: 'hidden' });
    assert.equal(state.uploads.length, 1, `${label}: a cancelled recording is not sent`);
    await selectChat(page, 1);
    assert.equal(await page.inputValue('#chatInput'), 'Текст другого чату', `${label}: the other draft is untouched`);
    await page.fill('#chatInput', '');
    await selectChat(page, 0);
}

async function checkAttachment(page, baseUrl, label, state, query) {
    await page.setInputFiles('#chatFileInput', pdf());
    await page.waitForSelector('#chatFilePreview', { state: 'visible' });
    const preview = () => page.evaluate(() => {
        const name = document.querySelector('.chat-file-preview-name');
        const cross = document.getElementById('chatFilePreviewClose').getBoundingClientRect();
        const box = name.getBoundingClientRect();
        return {
            text: document.getElementById('chatFilePreview').textContent, name: name.textContent,
            cut: name.scrollWidth > name.clientWidth, height: box.height, free: cross.left - box.right, cross: cross.width
        };
    });
    const short = await preview();
    assert.equal(short.name, LONG_NAME, `${label}: the file is not renamed`);
    assert.match(short.text, /PDF · < 1 КБ/);
    assert.ok(short.free >= 0 && short.cross >= 40, `${label}: the cross has its own place: ${JSON.stringify(short)}`);
    await assertReachable(page, '#chatFilePreviewClose', `${label}: attachment`);
    const inputWidth = await page.$eval('#chatInput', el => el.clientWidth);
    assert.ok(inputWidth >= 90, `${label}: there is room to write a caption (${inputWidth}px)`);
    await assertReachable(page, '#chatSendBtn', `${label}: attachment`);
    await shot(page, `${label}-5-attachment`);
    if (short.cut) {
        await page.click('.chat-file-preview-name');
        const full = await preview();
        assert.ok(!full.cut && full.height >= short.height && full.free >= 0, `${label}: a tap shows the whole name: ${JSON.stringify(full)}`);
        await assertReachable(page, '#chatSendBtn', `${label}: full name`);
        await shot(page, `${label}-6-attachment-full-name`);
    }

    await page.fill('#chatInput', 'Підпис до файла');
    await ready(page, baseUrl, query);
    await page.waitForSelector('.chat-file-preview-again', { state: 'visible' });
    assert.equal(await page.inputValue('#chatInput'), 'Підпис до файла');
    await assertReachable(page, '.chat-file-preview-again', `${label}: after a reload`);
    await assertNoSideScroll(page, `${label}: after a reload`);
    await shot(page, `${label}-7-add-again`);
    await page.click('#chatFilePreviewClose');
    await page.waitForSelector('#chatFilePreview', { state: 'hidden' });

    // A file as an answer to a message that was deleted meanwhile.
    state.uploads.length = 0;
    state.quoteGone = true;
    await page.$eval('.chat-message[data-message-id="1012"] [data-action="reply"]', button => button.click());
    await page.waitForSelector('#chatReplyPreview.visible');
    await page.setInputFiles('#chatFileInput', pdf());
    await page.click('#chatSendBtn');
    await page.waitForSelector('.chat-failed-noquote');
    assert.equal(state.uploads[0].replyTo, '1012', `${label}: the file carries the quote`);
    await page.locator('.chat-failed-noquote').scrollIntoViewIfNeeded();
    for (const button of ['.chat-failed-noquote', '.chat-failed-draft']) await assertReachable(page, button, `${label}: quote is gone`);
    await shot(page, `${label}-8-quote-gone`);
    await page.click('.chat-failed-noquote');
    await page.waitForSelector('.chat-failed-noquote', { state: 'detached' });
    await page.waitForSelector('#chatMessages [data-message-id="9002"]');
    assert.equal(state.uploads.length, 2);
    assert.ok(!state.uploads[1].replyTo, `${label}: sent without the quote`);
    const card = page.locator('.chat-file-attachment', { hasText: LONG_NAME }).last();
    assert.match(await card.textContent(), /< 1 КБ/);
    await card.scrollIntoViewIfNeeded();
    const fits = await card.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth);
    assert.ok(fits, `${label}: the sent file card fits the screen`);
    await shot(page, `${label}-9-sent-file`);
    state.quoteGone = false;
}

async function checkTwoTabs(context, page, baseUrl, label, query) {
    await page.fill('#chatInput', 'Початок');
    await page.waitForTimeout(600);
    const other = await context.newPage();
    await ready(other, baseUrl, query);
    assert.equal(await other.inputValue('#chatInput'), 'Початок');
    await other.fill('#chatInput', 'Новіше з другої вкладки');
    await page.waitForFunction(() => document.getElementById('chatInput').value === 'Новіше з другої вкладки');

    // Both edit before either has saved, and both write at about the same moment.
    await page.evaluate(() => { const input = document.getElementById('chatInput'); input.value = 'Мій варіант'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await other.evaluate(() => { const input = document.getElementById('chatInput'); input.value = 'Інший варіант'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    const conflicted = await Promise.race([page, other].map(tab => tab.waitForSelector('.chat-draft-conflict').then(() => tab)));
    await conflicted.bringToFront();
    await assertReachable(conflicted, '.chat-draft-keep-mine', `${label}: conflict`);
    await assertReachable(conflicted, '.chat-draft-take-other', `${label}: conflict`);
    await assertNoSideScroll(conflicted, `${label}: conflict`);
    await shot(conflicted, `${label}-10-conflict`);
    const mine = await conflicted.inputValue('#chatInput');
    await conflicted.click('.chat-draft-keep-mine');
    await conflicted.waitForSelector('.chat-draft-conflict', { state: 'detached' });
    const second = conflicted === page ? other : page;
    await second.waitForFunction(text => document.getElementById('chatInput').value === text, mine);
    await other.close();
}

async function checkViewport(browser, baseUrl, size) {
    const { label } = size;
    const state = { uploads: [], posts: [], quoteGone: false };
    const errors = [];
    const query = label === 'phone-360' ? '?dark' : '';
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', viewport: { width: size.width, height: size.height },
        isMobile: true, hasTouch: true, permissions: ['microphone']
    });
    await context.addInitScript(installPhone, { user: USER, permissions: PERMISSIONS });
    await installRoutes(context, baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    try {
        await ready(page, baseUrl, query);
        await checkRecording(page, size, label, state);
        await checkAttachment(page, baseUrl, label, state, query);
        await checkTwoTabs(context, page, baseUrl, label, query);
        assert.deepEqual(state.posts, [], `${label}: nothing was sent by itself`);
        assert.deepEqual(errors, [], `${label}: no uncaught errors: ${errors.join('; ')}`);
        console.log(`${label}: recording, attachment, quote and two tabs - ok`);
    } catch (error) {
        await shot(page, `${label}-failed`);
        throw error;
    } finally {
        await context.close();
    }
}

// A computer: a real Ctrl+V of a picture, then the mouse over the sent photo.
async function checkPaste(chromium, baseUrl) {
    const label = 'desktop paste';
    // Playwright hides scrollbars by default, and a scrollbar is exactly what is checked here.
    const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    const state = { uploads: [], posts: [], quoteGone: false };
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', viewport: { width: 1280, height: 720 }, permissions: ['clipboard-read', 'clipboard-write']
    });
    await context.addInitScript(installPhone, { user: USER, permissions: PERMISSIONS });
    await installRoutes(context, baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    try {
        await ready(page, baseUrl);
        await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
        await page.evaluate(async base64 => {
            const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
        }, fs.readFileSync(PICTURE).toString('base64'));
        await page.click('#chatInput');
        await page.keyboard.press('Control+V');
        await page.waitForSelector('#chatFilePreview img');
        assert.match(await page.textContent('#chatFilePreview'), /Знімок екрана .+\.png/);
        await shot(page, 'desktop-1-pasted');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#chatMessages [data-message-id="9001"] img');
        assert.deepEqual([state.uploads.length, state.uploads[0].channelId, state.uploads[0].mimeType], [1, 1, 'image/png']);
        assert.match(state.uploads[0].name, /^Знімок екрана .+\.png$/);

        await page.mouse.move(2, 2);
        await page.waitForTimeout(600);
        const size = () => page.$eval('#chatMessages', el => ({ width: el.clientWidth, height: el.clientHeight, bar: el.offsetHeight - el.clientHeight, left: el.scrollLeft }));
        const before = await size();
        // A bubble narrower than its row of buttons is where they ran off the side.
        for (const [name, id] of [['photo', 9001], ['one-word', 1012]]) {
            const message = `#chatMessages [data-message-id="${id}"]`;
            await page.locator(message).scrollIntoViewIfNeeded();
            await page.hover(`${message} .chat-bubble`);
            await page.waitForSelector(`${message} .chat-msg-actions`, { state: 'visible' });
            await page.mouse.wheel(200, 0);
            await page.waitForTimeout(200);
            assert.deepEqual(await size(), before, `${label}: the mouse over a ${name} message adds no scrollbar and moves nothing`);
            await shot(page, `desktop-2-hover-${name}`);
        }
        console.log(`${label}: ok`);
    } catch (error) {
        await shot(page, 'desktop-failed');
        throw error;
    } finally {
        await browser.close();
    }
}

async function main() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    let failed = false;
    try {
        if (!process.env.CHAT_SENDING_ONLY || process.env.CHAT_SENDING_ONLY === 'desktop') {
            await checkPaste(chromium, fixture.baseUrl).catch(error => {
                failed = true;
                console.error('desktop paste failed:', error);
            });
        }
        for (const size of VIEWPORTS) {
            if (process.env.CHAT_SENDING_ONLY && process.env.CHAT_SENDING_ONLY !== size.label) continue;
            await checkViewport(browser, fixture.baseUrl, size).catch(error => {
                failed = true;
                console.error(`${size.label} failed:`, error);
            });
        }
    } finally {
        await browser.close();
        await new Promise(resolve => fixture.server.close(resolve));
    }
    if (failed) process.exit(1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
