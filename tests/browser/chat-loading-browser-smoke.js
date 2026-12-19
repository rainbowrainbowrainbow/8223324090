#!/usr/bin/env node
'use strict';

/*
 * Long history in a real browser (chat package 4, stream F, Q2): a chat with 5000 messages opens fast and
 * scrolls up without holes, quick switching keeps each chat's own pins and counters, and 30 seconds without
 * a network lose nothing. Every API answer comes from fixtures; nothing leaves the static server.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { USER, AUTH_PERMISSIONS: PERMISSIONS, BUSINESS_PROFILE, declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const ROOT = path.resolve(__dirname, '..', '..');
const MIME = { '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const TOTAL = 5000;
const OPEN_LIMIT_MS = 1000;
const START = Date.now() - (TOTAL + 100) * 60000;
const message = (channelId, seq) => ({ id: channelId * 100000 + seq, seq, channelId, userId: seq % 4 ? 2 : 3, username: seq % 4 ? 'sergey' : 'anna',
    displayName: seq % 4 ? 'Коваль Сергій' : 'Анна Мельник', content: `Чат ${channelId}, повідомлення ${seq}` + (seq % 7 ? '' : '\nдругий рядок\nтретій рядок'),
    createdAt: new Date(START + seq * 60000).toISOString() });
const state = { last: { 1: TOTAL, 2: 40 }, offline: false, delay: 0 };
const history = (channelId, from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => message(channelId, from + i));
const channels = () => [1, 2].map(id => ({ id, name: 'Чат ' + id, type: 'group', unreadCount: id === 2 ? 3 : 0, memberCount: 3, isDm: false,
    lastMessageAt: message(id, state.last[id]).createdAt, lastMessageContent: message(id, state.last[id]).content }));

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
        if (state.offline) return route.abort('internetdisconnected');
        if (request.method() !== 'GET') return json(route, { success: true });
        const at = url.pathname;
        if (at === '/api/auth/verify') return json(route, { user: USER });
        if (at === '/api/auth/permissions') return json(route, PERMISSIONS);
        if (at === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (at === '/api/business/live-counters') return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        if (at === '/api/chat/channels') return json(route, channels());
        const part = /^\/api\/chat\/channels\/(\d)\/([a-z-]+)$/.exec(at);
        if (part) {
            const id = Number(part[1]);
            // The first chat answers last, so its late answers meet the second chat on screen.
            if (state.delay && id === 1) await new Promise(resolve => setTimeout(resolve, state.delay));
            if (part[2] === 'messages') {
                const before = Number(url.searchParams.get('before')) || state.last[id] + 1;
                const limit = Number(url.searchParams.get('limit')) || 50;
                return json(route, history(id, Math.max(1, before - limit), before - 1));
            }
            if (part[2] === 'changes') {
                const after = Number(url.searchParams.get('afterSeq'));
                const to = Math.min(state.last[id], after + 100);
                return json(route, { messages: history(id, after + 1, to), changed: [], cursor: '2026-12-17 10:05:00.000', hasMore: to < state.last[id] });
            }
            if (part[2] === 'pinned') return json(route, [{ ...message(id, 5), content: 'Закріплене чату ' + id, pinnedAt: new Date().toISOString() }]);
        }
        if (at.startsWith('/api/chat/') || at === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

const seqs = page => page.$$eval('#chatMessages .chat-message', rows => rows.map(row => Number(row.dataset.seq)));
function assertNoHoles(list, label) {
    list.forEach((seq, i) => { if (i) assert.equal(seq, list[i - 1] + 1, `${label}: after ${list[i - 1]} comes ${seq}`); });
}
const live = (page, msg) => page.evaluate(m => document.dispatchEvent(new CustomEvent('parkws', { detail: { eventType: 'chat:message', payload: { message: m } } })), msg);
const connection = (page, connected) => page.evaluate(on => window.dispatchEvent(new CustomEvent('wsStatusChange', { detail: { connected: on } })), connected);

async function checkOpening(page) {
    const ms = await page.evaluate(() => new Promise((resolve) => {
        const frame = () => new Promise(next => requestAnimationFrame(next));
        (async () => {
            // The pace of a software-rendered test browser, to tell it from the page's own work.
            const idle = performance.now();
            for (let i = 0; i < 5; i++) await frame();
            const pace = (performance.now() - idle) / 5;
            const started = performance.now();
            let rows = 0;
            new MutationObserver((_, watcher) => {
                if (!document.querySelector('#chatMessages .chat-message[data-seq="5000"]')) return;
                watcher.disconnect();
                rows = performance.now() - started;
            }).observe(document.getElementById('chatMessages'), { childList: true });
            document.querySelector('.chat-channel-item[data-channel-id="1"]').click();
            while (!rows) await frame();
            await frame();
            resolve({ rows, painted: performance.now() - started, pace });
        })();
    }));
    console.log(`open a chat with ${TOTAL} messages - rows ${Math.round(ms.rows)} ms, on screen ${Math.round(ms.painted)} ms (idle frame ${Math.round(ms.pace)} ms)`);
    assert.ok(ms.painted <= OPEN_LIMIT_MS, `the chat opens within ${OPEN_LIMIT_MS} ms: ${JSON.stringify(ms)}`);
}

async function scrollUp(page, times) {
    for (let i = 0; i < times; i++) {
        const first = (await seqs(page))[0];
        const before = await page.evaluate(() => {
            const feed = document.getElementById('chatMessages');
            feed.scrollTop = 0;
            const row = feed.querySelector('.chat-message');
            return { seq: row.dataset.seq, top: row.getBoundingClientRect().top };
        });
        await page.waitForFunction(seq => Number(document.querySelector('#chatMessages .chat-message').dataset.seq) < seq, first);
        const after = await page.evaluate(seq => document.querySelector('#chatMessages .chat-message[data-seq="' + seq + '"]').getBoundingClientRect().top, before.seq);
        assert.ok(Math.abs(after - before.top) < 60, `the row being read stays in place: ${before.top} -> ${after}`);
    }
}

async function main() {
    const browser = await requirePlaywright().chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'chrome' } : {}) });
    const fixture = await createStaticServer();
    try {
        const context = await browser.newContext({ serviceWorkers: 'block', locale: 'uk-UA', viewport: { width: 1280, height: 800 } });
        await context.addInitScript(({ user, permissions }) => {
            localStorage.setItem('pzp_token', 'chat-loading-fixture');
            localStorage.setItem('pzp_access_token', 'chat-loading-fixture');
            localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
        }, { user: USER, permissions: PERMISSIONS });
        await installRoutes(context, fixture.baseUrl);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${fixture.baseUrl}/chat?channelId=2`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatMessages .chat-message[data-seq="40"]');
        await declineNotifications(page);

        await checkOpening(page);
        await scrollUp(page, 8);
        assertNoHoles(await seqs(page), 'scrolling up');
        console.log('scroll up - ok');

        // Enough live messages to put old rows away, then back up to them.
        await page.evaluate(() => { const feed = document.getElementById('chatMessages'); feed.scrollTop = feed.scrollHeight; });
        for (let i = 0; i < 260; i++) await live(page, message(1, ++state.last[1]));
        const kept = await seqs(page);
        assert.ok(kept.length <= 500, 'old rows are put away: ' + kept.length);
        await scrollUp(page, 3);
        const again = await seqs(page);
        assert.ok(again[0] < kept[0], 'what was put away comes back');
        assertNoHoles(again, 'after old rows were put away');
        console.log('old rows put away and loaded again - ok');

        // Quick switching: the slow answers of chat 1 arrive while chat 2 is open.
        state.delay = 400;
        for (const id of [2, 1, 2, 1, 2]) await page.locator(`.chat-channel-item[data-channel-id="${id}"]`).click();
        await page.waitForSelector('#chatMessages .chat-message[data-seq="40"]');
        await page.waitForTimeout(1500);
        state.delay = 0;
        const shown = await page.evaluate(() => ({
            foreign: [...document.querySelectorAll('#chatMessages .chat-message')].filter(row => !row.textContent.includes('Чат 2,')).length,
            pinned: document.body.innerText.match(/Закріплене чату \d/g) || [],
            badges: [...document.querySelectorAll('.chat-channel-item')].map(row => [row.dataset.channelId, (row.querySelector('.chat-channel-badge') || {}).textContent || ''])
        }));
        assert.equal(shown.foreign, 0, 'only messages of the open chat');
        assert.ok(shown.pinned.every(text => text.endsWith('2')), 'only its own pin: ' + shown.pinned);
        assert.deepEqual(shown.badges.map(([, badge]) => badge).filter(Boolean), [], 'both chats are read: ' + JSON.stringify(shown.badges));
        assertNoHoles(await seqs(page), 'after quick switching');
        console.log('quick switching - ok');

        // Half a minute without a network; a live message overtakes the catch-up.
        state.offline = true;
        await connection(page, false);
        state.last[2] += 130;
        await page.waitForTimeout(Number(process.env.CHAT_LOADING_CUT_MS) || 30000);
        state.offline = false;
        await live(page, message(2, ++state.last[2]));
        await connection(page, true);
        await page.waitForFunction(count => document.querySelectorAll('#chatMessages .chat-message').length >= count, state.last[2]);
        assert.deepEqual(await seqs(page), Array.from({ length: state.last[2] }, (_, i) => i + 1), 'all messages are here and in order');
        console.log('network cut - ok');
        assert.deepEqual(errors, []);
        await context.close();
    } finally {
        await browser.close();
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch((error) => { console.error(error); process.exit(1); });
