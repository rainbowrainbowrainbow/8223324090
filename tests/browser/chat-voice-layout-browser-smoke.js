#!/usr/bin/env node
'use strict';

// Browser smoke for the bottom composer around a voice recording, on a 390x844 phone.
// Real clicks, a fake microphone, and a simulated visualViewport: the on-screen keyboard, the document pan
// it leaves behind, and the system microphone bar. It is not proof of a physical phone, whose keyboard and
// microphone indicator cannot be reproduced here.
// Every API call is answered from fixtures: nothing here talks to a real chat or a real person.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const SHOT_DIR = process.env.CHAT_VOICE_SHOT_DIR || '';
const PHONE = { width: 390, height: 844 };
const KEYBOARD_HEIGHT = 336;
const MIC_BAR_HEIGHT = 44;
const PAN = 120;
const PAGES = ['/chat', '/profile', '/omni'];
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};

const USER = {
    id: 905,
    username: 'chat.voice.qa',
    name: 'Chat Voice QA',
    role: 'admin',
    businessContexts: ['event_genix'],
    business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix',
    activeBusinessContext: 'event_genix',
    default_business_context: 'event_genix',
    pageAllowlist: PAGES,
    page_allowlist: PAGES
};
const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role,
        roles: [USER.role],
        pageAllowlist: PAGES,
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
const CHANNELS = [{ id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 2, isDm: false }];
const CHAT_USERS = [
    { id: 905, username: 'chat.voice.qa', name: 'Chat Voice QA', fullName: 'Chat Voice QA' },
    { id: 2, username: 'anna', name: 'Анна', fullName: 'Анна Тестова' }
];
const MESSAGES = Array.from({ length: 30 }, (_, index) => ({
    id: 1001 + index,
    seq: index + 1,
    channelId: 1,
    userId: index % 2 ? 905 : 2,
    username: index % 2 ? 'chat.voice.qa' : 'anna',
    senderName: index % 2 ? 'Chat Voice QA' : 'Анна',
    content: `Fixture message ${index + 1}`,
    createdAt: new Date(Date.now() - (31 - index) * 60000).toISOString()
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
        const url = new URL(req.url || '/', 'http://fixture');
        let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (PAGES.includes(`/${relative}`)) relative += '.html';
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

function json(route, payload) {
    return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });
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
        if (/^\/api\/chat\/channels\/\d+\/messages$/.test(url.pathname)) return json(route, MESSAGES);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

// Runs in the page. `__phone.show` does what a phone does: changes the visible area and fires the event.
// The pan stays until the page scrolls the document, as in iOS Safari.
function installPhone({ user, permissions }) {
    localStorage.setItem('pzp_token', 'chat-voice-fixture');
    localStorage.setItem('pzp_access_token', 'chat-voice-fixture');
    localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
    localStorage.setItem('pzp_crm_business_context', 'event_genix');
    localStorage.setItem('pzp_dark_mode', 'false');
    localStorage.setItem('pzp_sidebar_collapsed', 'true');
    localStorage.setItem('eg_crm_assistant_rail_enabled', 'on');
    const state = { covered: 0, pan: 0 };
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => window.innerHeight - state.covered });
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, get: () => state.pan });
    const nativeScrollTo = window.scrollTo.bind(window);
    window.scrollTo = (...args) => { state.pan = 0; nativeScrollTo(...args); };
    window.__phone = {
        show(covered, pan = state.pan) {
            Object.assign(state, { covered, pan });
            window.visualViewport.dispatchEvent(new Event('resize'));
        },
        visibleBottom: () => state.pan + window.innerHeight - state.covered
    };
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

/** Waits until the composer ends inside the visible area, at most `gap` px above its bottom, and stays there. */
async function assertComposerInPlace(page, selector, label, gap = 1) {
    const read = () => page.evaluate(target => {
        const box = document.querySelector(target).getBoundingClientRect();
        const visual = window.visualViewport;
        return {
            height: box.height,
            top: box.top,
            bottom: box.bottom,
            visibleTop: visual.offsetTop,
            visibleBottom: window.__phone.visibleBottom(),
            scrollY: window.scrollY
        };
    }, selector);
    const inPlace = m => m.height > 0 && m.top >= m.visibleTop - 1
        && m.bottom <= m.visibleBottom + 1 && m.bottom >= m.visibleBottom - gap;
    const deadline = Date.now() + 2500;
    let state = await read();
    while (!inPlace(state) && Date.now() < deadline) {
        await page.waitForTimeout(50);
        state = await read();
    }
    assert.ok(inPlace(state), `${label}: ${selector} is in place: ${JSON.stringify(state)}`);
    return state;
}

async function assertRestored(page, selector, label, before) {
    await page.waitForFunction(() => window.visualViewport.offsetTop === 0 && window.scrollY === 0, null, { timeout: 2500 })
        .catch(() => assert.fail(`${label}: the keyboard pan is still there`));
    // Sending shows an upload line above the composer for a moment, so its height is waited for.
    await page.waitForFunction(([target, height]) => Math.abs(document.querySelector(target).getBoundingClientRect().height - height) <= 1,
        [selector, before.height], { timeout: 5000 }).catch(() => {});
    const after = await assertComposerInPlace(page, selector, label);
    assert.ok(Math.abs(after.bottom - before.bottom) <= 1 && Math.abs(after.height - before.height) <= 1,
        `${label}: composer returned to its place: ${JSON.stringify({ before, after })}`);
}

async function open(browser, baseUrl, route, errors, missingFile = '') {
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', viewport: PHONE, isMobile: true, hasTouch: true, permissions: ['microphone']
    });
    await context.addInitScript(installPhone, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, baseUrl);
    if (missingFile) await context.route(url => url.pathname === missingFile, request => request.abort('failed'));
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
    return { context, page };
}

async function checkChat(browser, baseUrl) {
    const errors = [];
    const { context, page } = await open(browser, baseUrl, '/chat', errors);
    const composer = '.chat-input-area';
    try {
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.waitForSelector('.chat-message');
        const before = await assertComposerInPlace(page, composer, 'chat at rest');
        await shot(page, 'chat-1-rest');

        for (const finish of ['#chatVoiceCancel', '#chatVoiceSend']) {
            const label = `chat, ${finish}`;
            await page.click('#chatInput');
            await page.evaluate(([covered, pan]) => window.__phone.show(covered, pan), [KEYBOARD_HEIGHT, PAN]);
            await assertComposerInPlace(page, composer, `${label}: keyboard open`);
            await shot(page, `chat-2-keyboard${finish.slice(1)}`);

            // The keyboard closes and the system microphone bar makes the window shorter.
            await page.click('#chatVoiceBtn');
            await page.waitForSelector('#chatVoiceRecording', { state: 'visible' });
            assert.notEqual(await page.evaluate(() => document.activeElement.id), 'chatInput', `${label}: the keyboard is released`);
            await page.setViewportSize({ width: PHONE.width, height: PHONE.height - MIC_BAR_HEIGHT });
            await page.evaluate(pan => window.__phone.show(0, pan), PAN);
            await assertComposerInPlace(page, composer, `${label}: recording`);
            const sendRight = await page.$eval('#chatVoiceSend', el => el.getBoundingClientRect().right);
            assert.ok(sendRight <= PHONE.width, `${label}: the recording buttons fit the screen (${sendRight})`);
            await shot(page, `chat-3-recording${finish.slice(1)}`);

            await page.click(finish);
            await page.waitForSelector('#chatVoiceRecording', { state: 'hidden' });
            await page.setViewportSize(PHONE);
            await page.evaluate(pan => window.__phone.show(0, pan), PAN);
            await assertRestored(page, composer, `${label}: after recording`, before);
            await shot(page, `chat-4-after${finish.slice(1)}`);
        }

        // The bar appears while the app is in the background and no resize event reaches the page.
        await page.evaluate(covered => window.__phone.show(covered, 0), KEYBOARD_HEIGHT);
        await assertComposerInPlace(page, composer, 'chat: before background');
        await page.evaluate(() => {
            const dispatch = window.visualViewport.dispatchEvent;
            window.visualViewport.dispatchEvent = () => true;
            window.__phone.show(0, 0);
            window.visualViewport.dispatchEvent = dispatch;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await assertRestored(page, composer, 'chat: back from background', before);

        const tail = await page.$eval('#chatMessages', el => el.scrollHeight - el.scrollTop - el.clientHeight);
        assert.ok(tail < 5, `chat: the latest message is still in view (${tail}px below)`);
        assert.deepEqual(errors, [], `chat: no uncaught errors: ${errors.join('; ')}`);
        console.log('chat: composer follows keyboard, recording, cancel, send and background - ok');
    } finally {
        await context.close();
    }
}

// An iPhone records mp4, not webm. The voice message must survive a failed upload and a reload as ".m4a".
async function checkVoiceFormat(browser, baseUrl) {
    const errors = [];
    const uploads = [];
    const { context, page } = await open(browser, baseUrl, '/chat', errors);
    try {
        await context.addInitScript(() => {
            const Native = window.MediaRecorder;
            window.MediaRecorder = class extends Native {
                static isTypeSupported(type) { return type === 'audio/mp4'; }
                constructor(stream, options) {
                    if (options?.mimeType !== 'audio/mp4') throw new DOMException('mimeType is not supported', 'NotSupportedError');
                    super(stream);
                }
                get mimeType() { return 'audio/mp4; codecs=mp4a.40.2'; }
            };
        });
        let accept = false;
        await context.route(url => /\/api\/chat\/channels\/\d+\/upload$/.test(url.pathname), async route => {
            const body = (route.request().postDataBuffer() || Buffer.alloc(0)).toString('latin1');
            const part = /name="file"; filename="([^"]+)"\r\nContent-Type: ([^\r]+)/.exec(body);
            uploads.push({ name: part?.[1], type: part?.[2], key: /name="clientMessageId"\r\n\r\n([^\r]+)/.exec(body)?.[1] });
            if (!accept) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
            return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({
                id: 9001, channelId: CHANNELS[0].id, userId: USER.id, username: USER.username, content: 'Голосове повідомлення (2 с)',
                contentType: 'voice', clientMessageId: uploads.at(-1).key, createdAt: new Date().toISOString(),
                metadata: { duration: 2, file: { url: '/uploads/chat/channels/1/voice.m4a', name: part?.[1], type: 'voice', mimeType: 'audio/mp4', duration: 2 } }
            }) });
        });
        // The listener's browser gets a file that it cannot decode.
        await context.route(url => url.pathname.startsWith('/api/chat/uploads/'), route => route.fulfill({
            status: 200, contentType: 'audio/mp4', body: Buffer.from('not a sound')
        }));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.waitForSelector('.chat-message');
        await page.click('#chatVoiceBtn');
        await page.waitForSelector('#chatVoiceRecording', { state: 'visible' });
        await page.waitForTimeout(300);
        await page.click('#chatVoiceSend');
        await page.waitForSelector('text=Не надіслано');
        assert.match(uploads[0].name, /^voice-\d+\.m4a$/, 'voice: the recording is named .m4a');
        assert.equal(uploads[0].type, 'audio/mp4');

        accept = true;
        await page.reload({ waitUntil: 'domcontentloaded' });
        const player = page.locator('.chat-message[data-message-id="9001"] .chat-voice-player');
        const retry = page.locator('.chat-message button', { hasText: /Повторити/ }).first();
        await player.or(retry).first().waitFor();
        if (!await player.count()) await retry.click();
        await player.waitFor();
        const last = uploads.at(-1);
        assert.deepEqual(last, uploads[0], 'voice: the same file and key are sent after a reload');
        assert.equal(await player.locator('.chat-voice-duration').textContent(), '0:02');

        await player.click();
        await page.waitForSelector('text=Цей пристрій не може відтворити запис');
        await shot(page, 'voice-1-cannot-play');
        assert.equal(await player.locator('.chat-voice-play-btn.playing').count(), 0, 'voice: the play button returns to its place');
        assert.deepEqual(errors, [], `voice: no uncaught errors: ${errors.join('; ')}`);
        console.log('voice: mp4 recording survives a reload, unplayable recording is explained - ok');
    } finally {
        await context.close();
    }
}

async function checkMyDayAssistant(browser, baseUrl) {
    const errors = [];
    const { context, page } = await open(browser, baseUrl, '/profile', errors);
    const composer = '#crmAssistantForm';
    try {
        await page.waitForFunction(() => document.getElementById('crmAssistantMicBtn'));
        await page.evaluate(() => window.CrmAssistantRail.expand());
        await page.waitForSelector('#crmAssistantPromptInput');
        const panelBox = () => page.$eval('.crm-assistant-panel', el => {
            const box = el.getBoundingClientRect();
            return { top: box.top, bottom: box.bottom };
        });
        // The opening animation moves the panel.
        await page.$eval('.crm-assistant-panel', el => Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {}))));
        const before = await panelBox();
        await shot(page, 'my-day-1-rest');
        await page.click('#crmAssistantPromptInput');
        await page.evaluate(([covered, pan]) => window.__phone.show(covered, pan), [KEYBOARD_HEIGHT, PAN]);
        await assertComposerInPlace(page, composer, 'My Day assistant: keyboard open', 60);
        const covered = await panelBox();
        assert.ok(covered.top >= PAN && covered.bottom <= PAN + PHONE.height - KEYBOARD_HEIGHT,
            `My Day assistant: the panel is above the keyboard: ${JSON.stringify(covered)}`);
        await shot(page, 'my-day-2-keyboard');

        await page.evaluate(() => window.CrmAssistantRail.toggleListening());
        assert.notEqual(await page.evaluate(() => document.activeElement.id), 'crmAssistantPromptInput', 'My Day assistant: the keyboard is released');
        await page.evaluate(pan => window.__phone.show(0, pan), PAN);
        await page.evaluate(() => window.CrmAssistantRail.toggleListening());
        await page.waitForFunction(() => window.visualViewport.offsetTop === 0, null, { timeout: 2500 })
            .catch(() => assert.fail('My Day assistant: the keyboard pan is still there'));
        const after = await panelBox();
        assert.ok(Math.abs(after.top - before.top) <= 1 && Math.abs(after.bottom - before.bottom) <= 1,
            `My Day assistant: the panel returned to its place: ${JSON.stringify({ before, after })}`);
        await shot(page, 'my-day-3-after');
        console.log('My Day assistant: panel follows keyboard and recording - ok');
    } finally {
        await context.close();
    }
}

async function checkMyDayDialog(browser, baseUrl) {
    const { context, page } = await open(browser, baseUrl, '/profile', []);
    try {
        // My Day closes open dialogs when it settles on its own address.
        await page.waitForURL(/[?&]tab=myday/);
        await page.waitForFunction(() => document.body.classList.contains('shell-ready'));
        // Only the box is under test, so the dialog has the page's own class and a tall body.
        await page.evaluate(() => {
            const dialog = document.createElement('dialog');
            dialog.className = 'park-task-dialog';
            dialog.innerHTML = '<div class="park-task-dialog-content" style="height:1600px"></div>';
            document.body.appendChild(dialog);
            dialog.showModal();
        });
        const box = () => page.$eval('.park-task-dialog', el => {
            const rect = el.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
        });
        const before = await box();
        await page.evaluate(([covered, pan]) => window.__phone.show(covered, pan), [KEYBOARD_HEIGHT, PAN]);
        const covered = await box();
        assert.ok(covered.top >= PAN && covered.bottom <= PAN + PHONE.height - KEYBOARD_HEIGHT,
            `My Day dialog: above the keyboard: ${JSON.stringify(covered)}`);
        assert.ok(Math.abs((covered.top + covered.bottom) / 2 - (PAN + (PHONE.height - KEYBOARD_HEIGHT) / 2)) <= 1,
            `My Day dialog: centred in the visible area: ${JSON.stringify(covered)}`);
        await page.evaluate(() => window.__phone.show(0, 0));
        assert.deepEqual(await box(), before, 'My Day dialog: returned to its place');
        console.log('My Day task dialog: stays above the keyboard - ok');
    } finally {
        await context.close();
    }
}

async function checkRailWithoutHelper(browser, baseUrl) {
    const { context, page } = await open(browser, baseUrl, '/profile', [], '/js/viewport-frame.js');
    try {
        await page.waitForFunction(() => document.getElementById('crmAssistantMicBtn'));
        assert.equal(await page.evaluate(() => typeof window.ViewportFrame), 'undefined', 'the helper did not load');
        await page.evaluate(() => window.CrmAssistantRail.expand());
        await page.waitForSelector('#crmAssistantPromptInput');
        console.log('assistant panel without viewport-frame.js: still loads and opens - ok');
    } finally {
        await context.close();
    }
}

async function checkOmni(browser, baseUrl) {
    const { context, page } = await open(browser, baseUrl, '/omni', []);
    const shell = '.omni-workspace-shell';
    try {
        await page.waitForFunction(() => document.querySelector('.omni-workspace-shell').style.getPropertyValue('--omni-shell-height'));
        await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
        const height = () => page.$eval(shell, el => Math.round(el.getBoundingClientRect().height));
        const gap = await page.$eval('#mainContent', el => Math.ceil(parseFloat(getComputedStyle(el).paddingBottom) || 0) + 1);
        const before = await assertComposerInPlace(page, shell, 'omni at rest', gap);
        await page.evaluate(([covered, pan]) => window.__phone.show(covered, pan), [KEYBOARD_HEIGHT, PAN]);
        await assertComposerInPlace(page, shell, 'omni: keyboard open', gap);
        await page.evaluate(pan => window.__phone.show(0, pan), PAN);
        await page.waitForFunction(() => window.visualViewport.offsetTop === 0, null, { timeout: 2500 })
            .catch(() => assert.fail('omni: the keyboard pan is still there'));
        assert.ok(Math.abs(await height() - before.height) <= 1, 'omni: the workspace returned to its height');
        await shot(page, 'omni-after');
        console.log('omni: workspace follows the keyboard - ok');
    } finally {
        await context.close();
    }
}

async function main() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    const browser = await chromium.launch({
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    const only = process.env.CHAT_VOICE_ONLY;
    const failures = [];
    try {
        for (const check of [checkChat, checkVoiceFormat, checkMyDayAssistant, checkMyDayDialog, checkRailWithoutHelper, checkOmni]) {
            if (only && check.name !== only) continue;
            try {
                await check(browser, fixture.baseUrl);
            } catch (error) {
                failures.push(error);
                console.error(`${check.name} failed:`, error);
            }
        }
    } finally {
        await browser.close();
        await new Promise(resolve => fixture.server.close(resolve));
    }
    if (failures.length) process.exit(1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
