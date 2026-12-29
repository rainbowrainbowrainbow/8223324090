#!/usr/bin/env node
'use strict';

// Android's «Поділитися» into "Genix Чат" at 390px: a real form posts files to the share address of
// chat-manifest.json, the real service worker takes it, and real taps pick the chat. The system share
// menu itself exists only on a phone, so this is not proof of a physical Android.
// Run: npm run test:browser:chat-share (CHAT_APP_SHOT_DIR saves screenshots).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { UA, createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke.js');

const ROOT = path.resolve(__dirname, '..', '..');
const { share_target: TARGET } = JSON.parse(fs.readFileSync(path.join(ROOT, 'chat-manifest.json'), 'utf8'));
const PICTURE = fs.readFileSync(path.join(ROOT, 'images', 'favicon-192.png'));
const PHONE = {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    userAgent: UA.android, standalone: true, serviceWorkers: 'allow'
};
const CHANNELS = [
    { id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false, lastMessageAt: '2026-12-01T10:00:00Z' },
    { id: 2, name: 'Аніматори', type: 'group', unreadCount: 0, memberCount: 3, isDm: false, lastMessageAt: '2026-12-02T10:00:00Z' },
    { id: 3, name: 'Лише читання', type: 'group', unreadCount: 0, memberCount: 3, isDm: false, sendCapable: false },
    ...Array.from({ length: 30 }, (_, index) => ({ id: 10 + index, name: `Свято ${index + 1}`, type: 'group', unreadCount: 0, memberCount: 2, isDm: false }))
];
const photo = (name) => ({ name, mimeType: 'image/png', buffer: PICTURE });
const json = (route, payload, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });

/** The server's part: one stored message per chat and key, as in routes/chat.js. */
async function serveChat(context, state) {
    state.stored = [];
    state.requests = 0;
    const store = (channelId, key, fields) => {
        state.requests++;
        let message = state.stored.find((one) => one.channelId === channelId && one.clientMessageId === key);
        if (!message) {
            message = {
                id: 500 + state.stored.length, seq: 1 + state.stored.length, channelId, clientMessageId: key, userId: 906,
                username: 'chat.app.qa', createdAt: new Date().toISOString(), ...fields
            };
            state.stored.push(message);
        }
        return message;
    };
    await context.route('**/api/chat/channels**', async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        if (!state.loggedIn) return json(route, { error: 'Access token required' }, 401);
        if (pathname === '/api/chat/channels') return json(route, CHANNELS);
        const [, id, action] = /\/channels\/(\d+)\/(\w+)/.exec(pathname) || [];
        if (request.method() === 'POST' && ['upload', 'messages'].includes(action) && state.offline) return route.abort('failed');
        if (action === 'upload') {
            const body = (request.postDataBuffer() || Buffer.alloc(0)).toString('utf8');
            const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body)?.[1];
            const name = /filename="([^"]+)"/.exec(body)?.[1];
            return json(route, store(Number(id), field('clientMessageId'), {
                content: field('caption') || '', contentType: 'image', name,
                metadata: { file: { url: `/uploads/chat/channels/${id}/${name}`, name, type: 'image', mimeType: 'image/png', size: PICTURE.length } }
            }), 201);
        }
        if (action === 'messages' && request.method() === 'POST') {
            const sent = request.postDataJSON();
            return json(route, store(Number(id), sent.clientMessageId, { content: sent.content, contentType: 'text' }), 201);
        }
        if (action === 'messages') return json(route, state.stored.filter((one) => one.channelId === Number(id)));
        return json(route, action === 'changes' ? { messages: [], changed: [], cursor: 'x', hasMore: false } : []);
    });
    await context.route('**/api/chat/uploads/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE }));
}

/** What Android does after a tap on "Genix Чат" in the share menu. */
async function shareFromPhone(page, { files = [], ...fields }) {
    await page.evaluate(({ target, values }) => {
        const form = document.createElement('form');
        form.id = 'androidShare';
        Object.assign(form, { action: target.action, method: target.method, enctype: target.enctype });
        for (const name of ['title', 'text', 'url']) {
            const input = document.createElement('input');
            Object.assign(input, { name: target.params[name], value: values[name] || '' });
            form.append(input);
        }
        const input = document.createElement('input');
        Object.assign(input, { type: 'file', multiple: true, name: target.params.files[0].name });
        form.append(input);
        document.body.append(form);
    }, { target: TARGET, values: fields });
    await page.setInputFiles('#androidShare input[type=file]', files);
    await Promise.all([
        page.waitForEvent('framenavigated'),
        page.evaluate(() => document.getElementById('androidShare').submit())
    ]);
}

const kept = (page) => page.evaluate(async () => {
    const names = (await (await caches.open('genix-chat-share')).keys()).map((request) => request.url);
    const outbox = await new Promise((resolve) => {
        const open = indexedDB.open('eg-chat-outbox', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('items', { keyPath: 'key' });
        open.onsuccess = () => {
            const all = open.result.transaction('items').objectStore('items').getAll();
            all.onsuccess = () => { open.result.close(); resolve(all.result.length); };
        };
    });
    return names.length + outbox;
});

async function until(check, label) {
    for (let i = 0; i < 100; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail(`timed out: ${label}`);
}

async function openApp(browser, baseUrl, options = {}) {
    const app = await openContext(browser, baseUrl, { ...PHONE, ...options });
    await serveChat(app.context, app.state);
    const wanted = app.state.loggedIn;
    // The worker is installed while the person is signed in.
    await app.page.goto(`${baseUrl}/install`, { waitUntil: 'domcontentloaded' });
    await app.page.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready));
    await app.page.waitForFunction(() => navigator.serviceWorker.controller);
    app.state.loggedIn = wanted;
    return app;
}

const pick = (page, id) => page.tap(`[data-share-to="${id}"]`);
const DIALOG = '#chatShareOverlay';

async function photosReachTheChatOnce(browser, baseUrl) {
    const { context, page, state } = await openApp(browser, baseUrl);
    await shareFromPhone(page, { files: [photo('один.png'), photo('два.png'), photo('три.png')] });
    await page.waitForSelector('[data-share-to="2"]');
    assert.deepEqual(state.stored, [], 'nothing is sent before the choice');
    assert.equal(await page.locator('.chat-share-photo').count(), 3);
    assert.equal(await page.locator('[data-share-to="3"]').count(), 0, 'a chat without writing is not offered');
    assert.ok(await page.locator('#chatShareOverlay .chat-modal-btn-primary').isDisabled());
    const fits = await page.evaluate(() => {
        const box = document.querySelector('#chatShareOverlay .chat-modal').getBoundingClientRect();
        const small = [...document.querySelectorAll('#chatShareOverlay button, #chatShareOverlay input, #chatShareOverlay textarea')]
            .filter((node) => node.offsetHeight < 44 || (node.tagName !== 'BUTTON' && parseFloat(getComputedStyle(node).fontSize) < 16));
        return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && !small.length;
    });
    assert.ok(fits, 'the window fits 390px and its controls are large enough');
    await page.fill('#chatShareCaption', 'Зала готова');
    await pick(page, 2);
    await shot(page, 'share-photos');
    await page.tap('#chatShareOverlay .chat-modal-btn-primary');
    await until(() => state.stored.length === 3, 'three photos');
    await until(async () => await kept(page) === 0, 'nothing is left on the phone');
    assert.deepEqual(state.stored.map((one) => [one.channelId, one.name, one.content]),
        [[2, 'один.png', 'Зала готова'], [2, 'два.png', ''], [2, 'три.png', '']]);
    assert.equal(await page.locator('.chat-message[data-message-id]').count(), 3, 'the chosen chat shows them');
    await shot(page, 'share-sent');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatInput:not([disabled])');
    await page.waitForTimeout(700);
    assert.equal(await page.locator(DIALOG).count(), 0, 'an ordinary opening asks nothing');
    assert.equal(state.requests, 3, 'and sends nothing again');
    assert.deepEqual(state.errors, []);
    await context.close();
}

async function textAndCancel(browser, baseUrl) {
    const { context, page, state } = await openApp(browser, baseUrl);
    await page.evaluate(() => localStorage.setItem('pzp_dark_mode', 'false'));
    await shareFromPhone(page, { title: 'Стаття', text: 'https://example.com/a' });
    await page.waitForSelector('[data-share-to="1"]');
    assert.equal(await page.inputValue('#chatShareCaption'), 'https://example.com/a');
    const send = await page.locator('#chatShareOverlay .chat-modal-btn-primary').boundingBox();
    assert.ok(send.y + send.height <= 844, '«Надіслати» stays on screen beside a long list');
    await shot(page, 'share-text-light');
    await page.fill('#chatShareSearch', 'заг');
    assert.equal(await page.locator('[data-share-to]').count(), 1);
    await pick(page, 1);
    await page.tap('#chatShareOverlay .chat-modal-btn-primary');
    await until(() => state.stored.length === 1, 'the text');
    assert.deepEqual([state.stored[0].channelId, state.stored[0].content], [1, 'https://example.com/a']);

    await shareFromPhone(page, { files: [photo('зайве.png')] });
    await page.waitForSelector('[data-share-to="1"]');
    await page.touchscreen.tap(195, 3);
    assert.equal(await page.locator(DIALOG).count(), 1, 'a tap beside the window does not lose the photo');
    await page.tap('#chatShareOverlay .chat-modal-btn-cancel');
    await until(async () => await kept(page) === 0, 'a cancelled photo is deleted');
    assert.equal(state.stored.length, 1);
    await context.close();
}

async function problemsAreExplained(browser, baseUrl) {
    const { context, page, state } = await openApp(browser, baseUrl);
    const big = { name: 'свято.png', mimeType: 'image/png', buffer: Buffer.alloc(11 * 1024 * 1024) };
    await shareFromPhone(page, { files: [big, photo('мала.png')] });
    await page.waitForSelector('[data-share-to="1"]');
    assert.match(await page.locator('.chat-share-problems').innerText(), /«свято\.png»\. Файл завеликий: 11.*Можна до 10 МБ/);
    await shot(page, 'share-too-big');
    await pick(page, 1);
    await page.tap('#chatShareOverlay .chat-modal-btn-primary');
    await until(() => state.stored.length === 1, 'the small photo');
    assert.equal(state.stored[0].name, 'мала.png');

    await shareFromPhone(page, { files: [{ name: 'IMG.heic', mimeType: 'image/heic', buffer: PICTURE }] });
    await page.waitForSelector(DIALOG);
    assert.match(await page.locator(DIALOG).innerText(), /Такий тип файлу чат не приймає/);
    assert.equal(await page.locator('#chatShareOverlay .chat-modal-btn-primary').count(), 0);
    await shot(page, 'share-wrong-type');
    await page.tap('#chatShareOverlay .chat-modal-btn-cancel');
    await until(async () => await kept(page) === 0, 'nothing left');
    await context.close();
}

async function signInKeepsThePhoto(browser, baseUrl) {
    const { context, page, state } = await openApp(browser, baseUrl, { loggedIn: false });
    await shareFromPhone(page, { files: [photo('до входу.png')] });
    await page.waitForSelector('#loginForm, #username', { state: 'visible' });
    assert.equal(await page.locator(DIALOG).count(), 0, 'nothing is shown before the sign-in');
    await page.fill('#username', 'chat.app.qa');
    await page.fill('#password', 'fixture');
    await page.press('#password', 'Enter');
    await page.waitForSelector('[data-share-to="2"]');
    assert.equal(await page.locator('.chat-share-photo').count(), 1);
    await pick(page, 2);
    await page.tap('#chatShareOverlay .chat-modal-btn-primary');
    await until(() => state.stored.length === 1, 'the photo after the sign-in');
    assert.equal(state.stored[0].name, 'до входу.png');
    await context.close();
}

async function interruptionsAndOtherPeople(browser, baseUrl) {
    const { context, page, state } = await openApp(browser, baseUrl);
    // The connection breaks at «Надіслати»: the outbox keeps the photo and sends it once.
    await shareFromPhone(page, { files: [photo('без звʼязку.png')] });
    await page.waitForSelector('[data-share-to="2"]');
    state.offline = true;
    await pick(page, 2);
    await page.tap('#chatShareOverlay .chat-modal-btn-primary');
    await page.waitForSelector('.chat-message.is-outbox');
    state.offline = false;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await until(() => state.stored.length === 1, 'sent after the reload');

    // The page died after the choice and after the first of two photos was stored.
    await shareFromPhone(page, { files: [photo('a.png'), photo('b.png')] });
    await page.waitForSelector('[data-share-to="2"]');
    const id = await page.evaluate(async () => {
        const cache = await caches.open('genix-chat-share');
        const request = (await cache.keys()).find((one) => one.url.endsWith('/meta'));
        const meta = await (await cache.match(request)).json();
        await cache.put(request, new Response(JSON.stringify({ ...meta, target: { channelId: 2, caption: '' } })));
        return new URL(request.url).pathname.split('/')[2];
    });
    state.stored.push({ id: 900, seq: 900, channelId: 2, clientMessageId: `share-${id}-0`, name: 'a.png', userId: 906, username: 'chat.app.qa', content: '', contentType: 'text', createdAt: new Date().toISOString() });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await until(() => state.stored.some((one) => one.name === 'b.png'), 'the rest goes by itself');
    await until(async () => await kept(page) === 0, 'nothing left');
    assert.deepEqual(state.stored.map((one) => one.name).sort(), ['a.png', 'b.png', 'без звʼязку.png']);

    // Another account opens the chat on the same phone; an hour-old share is gone too.
    await page.evaluate(async () => {
        const cache = await caches.open('genix-chat-share');
        const put = (at, owner) => cache.put(`/__chat-share/${at.toString(36)}-abc/meta`, new Response(JSON.stringify({ text: 'чуже', files: [], owner })));
        await put(Date.now(), '12345');
        await put(Date.now() - 61 * 60 * 1000);
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await until(async () => await kept(page) === 0, 'foreign and old shares are deleted');
    assert.equal(await page.locator(DIALOG).count(), 0);
    assert.equal(state.stored.length, 3);
    await context.close();
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch({ headless: process.env.CHAT_APP_SMOKE_HEADLESS !== 'false' });
    try {
        for (const check of [photosReachTheChatOnce, textAndCancel, problemsAreExplained, signInKeepsThePhoto, interruptionsAndOtherPeople]) {
            await check(browser, baseUrl);
            console.log(`ok ${check.name}`);
        }
        console.log('Chat share smoke passed.');
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
