#!/usr/bin/env node
'use strict';

// Browser smoke for chat media playback (Package 3, stream B): voice notes, video, GIF recovery and the
// photo gallery. Every scenario is collected, so one run lists all the defects it finds.
// All API calls are answered from fixtures. Playwright WebKit on Windows has no audio/video codecs:
// playback scenarios run in Chromium only and are reported as skipped in WebKit.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const requirePlaywright = require('../helpers/playwright');
const { CHAT_PILOT_FEATURES } = require('../../config/chatPilot');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_PLAYBACK_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_PLAYBACK_SHOT_DIR || '';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};

const USER = {
    id: 905,
    username: 'chat.media.qa',
    name: 'Chat Media QA',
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

// ── Fixture media ────────────────────────────────────────────────────────
function crc32(buffer) {
    let crc = ~0;
    for (const byte of buffer) {
        crc ^= byte;
        for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return ~crc >>> 0;
}

function png(width, height, [r, g, b]) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
        return Buffer.concat([size, body, crc]);
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4);
    head[8] = 8; head[9] = 2;
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))
    ]);
}

function wav(seconds) {
    const rate = 8000;
    const samples = rate * seconds;
    const out = Buffer.alloc(44 + samples * 2);
    out.write('RIFF', 0); out.writeUInt32LE(36 + samples * 2, 4); out.write('WAVEfmt ', 8);
    out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
    out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
    out.write('data', 36); out.writeUInt32LE(samples * 2, 40);
    return out;
}

const CLIP = fs.readFileSync(path.join(__dirname, 'fixtures', 'chat-clip.mp4'));
const GIF = fs.readFileSync(path.join(ROOT, 'assets', 'chat-media', 'gifs', 'cake.gif'));
const FILES = {
    'voice-a.webm': ['audio/wav', wav(9)],
    'voice-b.webm': ['audio/wav', wav(9)],
    'voice-unknown.webm': ['audio/wav', wav(9)],
    'red.png': ['image/png', png(300, 200, [200, 40, 40])],
    'blue.png': ['image/png', png(200, 300, [40, 60, 200])],
    'clip.mp4': ['video/mp4', CLIP],
    'own.gif': ['image/gif', GIF]
};
const ID = { red1: 101, blue: 102, red2: 103, voiceA: 104, voiceB: 105, voiceUnknown: 106, video: 107, catalogGif: 108, urlGif: 109, ownGif: 110 };
// The same public picture sent twice: both cards carry one and the same address.
const TWICE = '/assets/chat-media/previews/g-cake.webp';

function fixtureMessages() {
    const file = (name, type, extra) => ({ file: { url: `/uploads/chat/channel-1/${name}`, name, size: FILES[name][1].length, type }, ...extra });
    const twice = { file: { url: TWICE, name: 'red.png', size: 1000, type: 'image' } };
    const list = [
        { id: ID.red1, contentType: 'image', metadata: twice },
        { id: ID.blue, contentType: 'image', metadata: file('blue.png', 'image') },
        { id: ID.red2, contentType: 'image', metadata: twice },
        { id: ID.voiceA, contentType: 'file', metadata: file('voice-a.webm', 'audio', { duration: 9 }) },
        { id: ID.voiceB, contentType: 'file', metadata: file('voice-b.webm', 'audio', { duration: 9 }) },
        { id: ID.voiceUnknown, contentType: 'file', metadata: file('voice-unknown.webm', 'audio') },
        { id: ID.video, contentType: 'file', metadata: file('clip.mp4', 'video') },
        { id: ID.catalogGif, contentType: 'gif', content: 'Торт', metadata: { catalogMedia: { id: 'eg-g-cake', kind: 'gif' } } },
        { id: ID.urlGif, contentType: 'gif', content: 'https://media.giphy.com/media/fixture/giphy.gif' },
        { id: ID.ownGif, contentType: 'image', metadata: file('own.gif', 'image') }
    ];
    return list.map((message, index) => ({
        seq: index + 1, channelId: 1, userId: 2, username: 'anna', senderName: 'Анна', content: '',
        createdAt: new Date(Date.now() - (list.length - index) * 60000).toISOString(), ...message
    }));
}

// state.fail: names that do not load ("abort" = no network, a number = HTTP status).
async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const name = url.pathname.split('/').pop();
        const broken = state.fail[name];
        if (url.hostname === 'media.giphy.com') {
            return broken ? route.abort('failed') : route.fulfill({ status: 200, contentType: 'image/gif', body: GIF });
        }
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return broken ? route.abort('failed') : route.continue();
        if (request.method() !== 'GET') {
            const posted = /^\/api\/chat\/channels\/(\d+)\/messages$/.exec(url.pathname);
            if (!posted) return json(route, { success: true });
            const body = request.postDataJSON();
            state.posts.push(body);
            return json(route, {
                id: 9000 + state.posts.length, seq: 9000 + state.posts.length, channelId: 1, userId: USER.id, username: USER.username,
                senderName: USER.name, content: body.content, contentType: body.contentType || 'text',
                metadata: body.catalogMediaId ? { catalogMedia: { id: body.catalogMediaId, kind: body.contentType } } : null,
                clientMessageId: body.clientMessageId, createdAt: new Date().toISOString()
            }, 201);
        }
        if (url.pathname === '/api/chat/features') {
            return json(route, { pilot: true, features: Object.fromEntries(CHAT_PILOT_FEATURES.map(key => [key, true])) });
        }
        if (url.pathname.startsWith('/api/chat/uploads/')) {
            if (state.delay[name]) await new Promise(resolve => setTimeout(resolve, state.delay[name]));
            if (broken === 'abort') return route.abort('failed');
            if (broken) return json(route, { error: 'chat_upload_unavailable' }, broken);
            return route.fulfill({ status: 200, contentType: FILES[name][0], headers: { 'cache-control': 'private, no-store' }, body: FILES[name][1] });
        }
        if (url.pathname === '/api/chat/gifs') return json(route, { provider: null, results: [] });
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') {
            return json(route, [{ id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 3, isDm: false }]);
        }
        if (url.pathname === '/api/chat/users') return json(route, [{ id: USER.id, username: USER.username, name: USER.name }, { id: 2, username: 'anna', name: 'Анна' }]);
        if (url.pathname === '/api/chat/channels/1/messages') return json(route, fixtureMessages());
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

// ── Scenario helpers ─────────────────────────────────────────────────────
const msg = id => `.chat-message[data-message-id="${id}"]`;
const voice = id => `${msg(id)} .chat-voice-player`;
const voiceButton = id => `${msg(id)} .chat-voice-play-btn`;

async function until(page, fn, arg, message, timeout = 5000) {
    await page.waitForFunction(fn, arg, { timeout, polling: 50 }).catch(() => { throw new assert.AssertionError({ message }); });
}

async function openChat(browser, fixture, device, options = {}) {
    const state = { posts: [], fail: { ...options.fail }, delay: { ...options.delay } };
    const context = await browser.newContext({
        serviceWorkers: 'block', locale: 'uk-UA', viewport: device.viewport, hasTouch: device.hasTouch, isMobile: device.isMobile
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'chat-media-fixture');
        localStorage.setItem('pzp_access_token', 'chat-media-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
        // Every Audio the page makes, so a scenario can check what really sounds.
        const Native = window.Audio;
        window.__audios = [];
        window.Audio = function (src) {
            const audio = src === undefined ? new Native() : new Native(src);
            window.__audios.push(audio);
            return audio;
        };
        window.__sounding = () => window.__audios.filter(a => !a.paused && !a.ended).length;
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${fixture.baseUrl}/chat`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('#chatInput:not([disabled])', { timeout: 20000 });
    await page.waitForSelector(msg(ID.ownGif));
    // The «turn on notifications» hint has its own smoke; on desktop it lies over the composer.
    await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
    return { context, page, state, errors };
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

async function tap(page, device, selector) {
    await page.locator(selector).scrollIntoViewIfNeeded();
    if (device.hasTouch) await page.tap(selector); else await page.click(selector);
}

async function openGifPanel(page) {
    await page.click('#chatPlusBtn');
    await page.waitForSelector('#chatPlusMenu:not([hidden])');
    await page.click('#chatPlusMenu #chatGifBtn');
    await page.waitForSelector('.chat-media-panel');
}

const phone = (name, width, height) => ({ name, viewport: { width, height }, isMobile: true, hasTouch: true });
const PHONE = phone('phone-360', 360, 740);
const DESKTOP = { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
const SIZES = [phone('phone-320', 320, 568), PHONE, phone('phone-390', 390, 844), phone('landscape-740', 740, 360), phone('landscape-568', 568, 320)];

// ── Scenarios: [item, title, devices, needs playback, run, options] ─────
const SCENARIOS = [
    ['12', 'voice card: honest label and names before the first tap', SIZES, false, async ({ page, label }) => {
        const card = await page.$eval(voice(ID.voiceUnknown), el => ({
            text: el.querySelector('.chat-voice-duration').textContent,
            tag: el.querySelector('.chat-voice-play-btn').tagName,
            type: el.querySelector('.chat-voice-play-btn').type,
            name: el.querySelector('.chat-voice-play-btn').getAttribute('aria-label'),
            overflow: el.scrollWidth - el.clientWidth
        }));
        await page.locator(voice(ID.voiceUnknown)).scrollIntoViewIfNeeded();
        await shot(page, `${label}-voice-idle`);
        assert.deepEqual(card, { text: 'Голосове', tag: 'BUTTON', type: 'button', name: 'Відтворити голосове', overflow: 0 });
        assert.equal(await page.textContent(`${voice(ID.voiceA)} .chat-voice-duration`), '0:09');
    }],
    ['12', 'voice A then B then A: one tap each, A resumes where it stopped', [PHONE, DESKTOP], true, async ({ page, device, label }) => {
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, () => window.__audios.some(a => a.currentTime > 1.6), null, 'A never plays');
        await shot(page, `${label}-voice-playing`);
        await tap(page, device, voiceButton(ID.voiceB));
        await until(page, s => document.querySelector(s).classList.contains('playing') && window.__sounding() === 1, voiceButton(ID.voiceB), 'B never plays alone');
        const pausedA = await page.textContent(`${voice(ID.voiceA)} .chat-voice-duration`);
        await page.waitForTimeout(400);
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, s => document.querySelector(s).classList.contains('playing') && window.__sounding() === 1, voiceButton(ID.voiceA), 'one tap does not resume A');
        assert.equal(await page.getAttribute(voiceButton(ID.voiceA), 'aria-label'), 'Поставити на паузу');
        assert.equal(await page.getAttribute(voiceButton(ID.voiceB), 'aria-label'), 'Відтворити голосове');
        const position = await page.evaluate(() => window.__audios.find(a => !a.paused).currentTime);
        assert.match(pausedA, /^0:0[123] з 0:09$/, `paused A keeps its second, got ${pausedA}`);
        assert.ok(position > 1.5 && position < 5, `A resumed at ${position}`);
        // The digits are whole seconds that have passed, repainted ten times a second. Right after a second passes they are still
        // the old ones for a moment, so one look at a random moment proves nothing: they must turn with the sound, twice.
        const digits = `${voice(ID.voiceA)} .chat-voice-duration`;
        const ahead = page.evaluate(selector => new Promise(done => {
            const until = performance.now() + 1500;
            const look = () => {
                const [minutes, seconds] = document.querySelector(selector).textContent.split(' ')[0].split(':').map(Number);
                const { currentTime } = window.__audios.find(a => !a.paused);
                if (minutes * 60 + seconds > currentTime) done(`${minutes * 60 + seconds} at ${currentTime}`);
                else if (performance.now() > until) done('');
                else requestAnimationFrame(look);
            };
            look();
        }), digits);
        for (const turn of [1, 2]) {
            const from = await page.evaluate(() => Math.floor(window.__audios.find(a => !a.paused).currentTime));
            await until(page, ({ selector, after }) => {
                const second = Math.floor(window.__audios.find(a => !a.paused).currentTime);
                return second > after && document.querySelector(selector).textContent.startsWith(`0:0${second} `);
            }, { selector: digits, after: from }, `turn ${turn}: the digits do not follow the sound`);
        }
        assert.equal(await ahead, '', 'the digits never run ahead');
    }],
    ['12', 'voice that fails to load says so and one tap retries it', [PHONE], true, async ({ page, state, device, label }) => {
        state.fail['voice-a.webm'] = 'abort';
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, s => /Повторити/.test(document.querySelector(s).getAttribute('aria-label') || ''), voiceButton(ID.voiceA), 'no failed state with a retry name');
        await shot(page, `${label}-voice-failed`);
        delete state.fail['voice-a.webm'];
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, () => window.__sounding() === 1, null, 'the retry does not play');
    }],
    ['12', 'voice shows loading, and a later tap on B wins over the late A', [PHONE], true, async ({ page, device, label }) => {
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, s => /Завантаж/i.test(document.querySelector(s).getAttribute('aria-label') || ''), voiceButton(ID.voiceA), 'loading is not announced', 1000);
        await shot(page, `${label}-voice-loading`);
        await tap(page, device, voiceButton(ID.voiceB));
        await until(page, s => document.querySelector(s).classList.contains('playing'), voiceButton(ID.voiceB), 'B does not play');
        await page.waitForTimeout(1800);
        assert.equal(await page.evaluate(s => document.querySelector(s).classList.contains('playing'), voiceButton(ID.voiceB)), true, 'B was interrupted by the late A');
        assert.equal(await page.evaluate(() => window.__sounding()), 1, 'exactly one voice sounds');
    }, { delay: { 'voice-a.webm': 1500 } }],
    ['13', 'one sound at a time: video stops voice, voice stops video', [PHONE, DESKTOP], true, async ({ page, device, label }) => {
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, () => window.__sounding() === 1, null, 'voice does not play');
        await tap(page, device, `${msg(ID.video)} .chat-video-play`);
        await until(page, s => { const v = document.querySelector(`${s} video`); return v && !v.paused && v.currentTime > 0; }, msg(ID.video), 'video does not play');
        await shot(page, `${label}-video-playing`);
        assert.equal(await page.evaluate(() => window.__sounding()), 0, 'voice keeps sounding under the video');
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, () => window.__sounding() === 1, null, 'voice does not resume');
        assert.equal(await page.$eval(`${msg(ID.video)} video`, v => v.paused), true, 'video keeps playing under the voice');
    }],
    ['13', 'a photo stops the sound, closing it does not start the sound', [PHONE, DESKTOP], true, async ({ page, device }) => {
        await tap(page, device, voiceButton(ID.voiceA));
        await until(page, () => window.__sounding() === 1, null, 'voice does not play');
        await tap(page, device, `${msg(ID.blue)} img`);
        await page.waitForSelector('.chat-lightbox-overlay');
        assert.equal(await page.evaluate(() => window.__sounding()), 0, 'voice keeps sounding behind the photo');
        await page.click('.chat-lightbox-close');
        await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => window.__sounding()), 0, 'closing the photo must not start the sound');
    }],
    ['13', 'video shows loading, then an error with a retry', [PHONE, DESKTOP], true, async ({ page, state, device, label }) => {
        const card = `${msg(ID.video)} .chat-video-attachment`;
        state.fail['clip.mp4'] = 503;
        await tap(page, device, `${msg(ID.video)} .chat-video-play`);
        await until(page, s => /Завантаження/.test(document.querySelector(s).textContent), card, 'no loading text', 800);
        await shot(page, `${label}-video-loading`);
        await until(page, s => /не завантажилося/.test(document.querySelector(s).textContent), card, 'no error text on the card');
        assert.match(await page.getAttribute(`${card} .chat-video-play`, 'aria-label'), /ще раз/i);
        await shot(page, `${label}-video-failed`);
        delete state.fail['clip.mp4'];
        await tap(page, device, `${msg(ID.video)} .chat-video-play`);
        await until(page, s => { const v = document.querySelector(`${s} video`); return v && !v.paused; }, card, 'the retry does not play');
    }, { delay: { 'clip.mp4': 900 } }],
    ['13', 'a damaged video says so instead of a dead player', [PHONE], true, async ({ page, device }) => {
        const card = `${msg(ID.video)} .chat-video-attachment`;
        const good = FILES['clip.mp4'];
        FILES['clip.mp4'] = ['video/mp4', Buffer.from('not a video at all')];
        try {
            await tap(page, device, `${msg(ID.video)} .chat-video-play`);
            await until(page, s => /не може відтворити/.test(document.querySelector(s).textContent), card, 'no message about an unplayable video');
        } finally { FILES['clip.mp4'] = good; }
    }],
    ['14', 'sent GIF: «GIF не завантажився», then loads itself when the network is back', [PHONE, DESKTOP], false, async ({ page, context, state, label }) => {
        for (const id of [ID.catalogGif, ID.urlGif, ID.ownGif]) {
            await page.locator(msg(id)).scrollIntoViewIfNeeded();
            await until(page, s => /GIF не завантажився/.test(document.querySelector(s).textContent), msg(id), `message ${id} has no GIF note`);
            assert.equal(await page.locator(`${msg(id)} img.is-failed`).isVisible(), false, `message ${id} shows a broken image next to the note`);
        }
        await shot(page, `${label}-gif-failed`);
        await context.setOffline(true);
        state.fail = {};
        await context.setOffline(false);
        for (const id of [ID.catalogGif, ID.urlGif, ID.ownGif]) {
            await until(page, s => {
                const img = document.querySelector(`${s} img.chat-attached-gif, ${s} img.chat-attached-image`);
                return !!img && img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0 && !/не завантажився/.test(document.querySelector(s).textContent);
            }, msg(id), `message ${id} does not recover`);
        }
    }, { fail: { 'cake.webp': 'abort', 'giphy.gif': 'abort', 'own.gif': 'abort' } }],
    ['14', 'sent GIF recovers by timers when no «online» event comes', [PHONE], false, async ({ page, state }) => {
        await page.locator(msg(ID.urlGif)).scrollIntoViewIfNeeded();
        await page.waitForTimeout(700);
        state.fail = {};
        await until(page, s => { const img = document.querySelector(`${s} img`); return !!img && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0; }, msg(ID.urlGif), 'no automatic retry', 12000);
    }, { fail: { 'giphy.gif': 'abort' } }],
    ['14', 'picker: a catalog failure recovers without a tap', [PHONE], false, async ({ page, state, label }) => {
        await openGifPanel(page);
        await until(page, () => /Не вдалося завантажити/.test(document.querySelector('.chat-media-body').textContent), null, 'no status about the failure');
        await shot(page, `${label}-picker-failed`);
        state.fail = {};
        await until(page, () => document.querySelectorAll('.chat-media-tile').length > 3, null, 'the catalog does not reload itself', 12000);
    }, { fail: { 'catalog.json': 'abort' } }],
    ['14', 'picker: a tile without a preview cannot be sent', [PHONE, DESKTOP], false, async ({ page, state, label }) => {
        await openGifPanel(page);
        const tile = '.chat-media-tile[data-media-id="eg-g-bravo"]';
        await page.waitForSelector(tile);
        await page.locator(tile).first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
        await page.locator(tile).first().click({ force: true, timeout: 3000 });
        await page.waitForTimeout(300);
        await shot(page, `${label}-picker-broken-tile`);
        assert.equal(state.posts.length, 0, 'a tile with a broken preview was sent');
        state.fail = {};
        await until(page, s => document.querySelector(s).getAttribute('aria-disabled') !== 'true', tile, 'the tile never recovers', 12000);
        await page.locator(tile).first().click();
        for (let i = 0; i < 50 && !state.posts.length; i++) await page.waitForTimeout(100);
        assert.equal(state.posts.length, 1, 'a recovered tile must be sent once');
    }, { fail: { 'g-bravo.webp': 'abort' } }],
    ['14', 'picker fits: search, «Свій GIF» and a scrolling grid are reachable', SIZES, false, async ({ page, label }) => {
        await openGifPanel(page);
        await page.waitForSelector('.chat-media-tile');
        await page.waitForTimeout(250);
        await shot(page, `${label}-picker`);
        const box = await page.evaluate(() => {
            const rect = s => { const r = document.querySelector(s).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
            const hit = s => { const r = rect(s); const el = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return !!el && !!el.closest(s); };
            const body = document.querySelector('.chat-media-body');
            const view = body.getBoundingClientRect();
            return {
                panel: rect('.chat-media-panel'), search: hit('.chat-media-search'), upload: hit('.chat-media-upload'), close: hit('.chat-media-close'),
                scrolls: body.scrollHeight > body.clientHeight, width: innerWidth, height: innerHeight,
                row: Math.max(0, ...[...document.querySelectorAll('.chat-media-tile')].map(t => { const r = t.getBoundingClientRect(); return Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top); }))
            };
        });
        assert.ok(box.panel.top >= 0 && box.panel.bottom <= box.height && box.panel.left >= 0 && box.panel.right <= box.width, `panel leaves the screen: ${JSON.stringify(box.panel)}`);
        assert.deepEqual({ search: box.search, upload: box.upload, close: box.close, scrolls: box.scrolls }, { search: true, upload: true, close: true, scrolls: true });
        assert.ok(box.row >= 44, `only ${Math.round(box.row)}px of the first tile row is visible`);
    }],
    ['12', 'progress line: arrow keys and a tap on it move the sound without starting it', [PHONE, DESKTOP], false, async ({ page, device, label }) => {
        const line = `${voice(ID.voiceA)} .chat-voice-seek`;
        const text = () => page.textContent(`${voice(ID.voiceA)} .chat-voice-duration`);
        await page.focus(line);
        for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
        assert.equal(await text(), '0:02 з 0:09');
        assert.equal(await page.getAttribute(line, 'aria-valuetext'), '0:02 з 0:09', 'a screen reader says the same time');
        const box = await page.locator(line).boundingBox();
        assert.ok(box.height >= 24, 'the line is tall enough for a finger');
        const at = { position: { x: box.width * 0.67, y: box.height / 2 } };
        if (device.hasTouch) await page.tap(line, at); else await page.click(line, at);
        assert.match(await text(), /^0:0[567] з 0:09$/);
        assert.equal(await page.getAttribute(voice(ID.voiceA), 'data-voice-state'), 'paused');
        assert.equal(await page.evaluate(() => window.__sounding()), 0, 'nothing sounds after a move');
        assert.equal(await page.isDisabled(`${voice(ID.voiceUnknown)} .chat-voice-seek`), true, 'an unknown length cannot be moved');
        await shot(page, `${label}-voice-moved`);
    }],
    ['15', 'gallery opens the tapped photo even when one address is there twice', [PHONE, DESKTOP], false, async ({ page, device, label }) => {
        for (const [id, at] of [[ID.red2, 3], [ID.blue, 2], [ID.red1, 1]]) {
            await tap(page, device, `${msg(id)} img`);
            await page.waitForSelector('.chat-lightbox-overlay');
            await shot(page, `${label}-gallery-${at}`);
            assert.match((await page.textContent('.chat-lightbox-counter')).trim(), new RegExp(`^${at} / \\d+$`), `message ${id}`);
            await page.click('.chat-lightbox-close');
            await page.waitForSelector('.chat-lightbox-overlay', { state: 'detached' });
        }
    }],
    ['15', 'gallery keys: one press is one photo', [DESKTOP], false, async ({ page, device }) => {
        await tap(page, device, `${msg(ID.red1)} img`);
        await page.waitForSelector('.chat-lightbox-overlay');
        const at = async () => Number((await page.textContent('.chat-lightbox-counter')).trim().split(' ')[0]);
        await page.click('.chat-lightbox-nav.next');
        await page.click('.chat-lightbox-nav.next');
        assert.equal(await at(), 3);
        await page.keyboard.press('ArrowLeft');
        assert.equal(await at(), 2, 'one key press must move one photo');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await at(), 1, 'the second key press must move one photo');
    }],
    ['15', 'gallery is a dialog: focus stays inside and returns to the photo', [DESKTOP], false, async ({ page, device }) => {
        await tap(page, device, `${msg(ID.red1)} img`);
        await page.waitForSelector('.chat-lightbox-overlay');
        const dialog = await page.$eval('.chat-lightbox-overlay', el => ({ role: el.getAttribute('role'), modal: el.getAttribute('aria-modal'), name: !!el.getAttribute('aria-label') }));
        assert.deepEqual(dialog, { role: 'dialog', modal: 'true', name: true });
        for (let i = 0; i < 5; i += 1) {
            await page.keyboard.press(i === 4 ? 'Shift+Tab' : 'Tab');
            assert.equal(await page.evaluate(() => !!document.activeElement.closest('.chat-lightbox-overlay')), true, `Tab ${i + 1} left the dialog`);
        }
        await page.keyboard.press('Escape');
        await page.waitForSelector('.chat-lightbox-overlay', { state: 'detached' });
        assert.equal(await page.evaluate(() => document.activeElement.closest('.chat-message')?.dataset.messageId), String(ID.red1), 'focus must return to the photo');
    }],
    ['15', 'gallery swipe changes the photo, a vertical drag does not', [PHONE], false, async ({ page, device }) => {
        await tap(page, device, `${msg(ID.red1)} img`);
        await page.waitForSelector('.chat-lightbox-overlay');
        const swipe = (dx, dy) => page.evaluate(([x, y]) => {
            const target = document.querySelector('.chat-lightbox-img');
            const fire = (type, cx, cy) => {
                const event = new Event(type, { bubbles: true, cancelable: true });
                const touch = { identifier: 1, target, clientX: cx, clientY: cy };
                Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] });
                Object.defineProperty(event, 'changedTouches', { value: [touch] });
                target.dispatchEvent(event);
            };
            fire('touchstart', 200, 300); fire('touchmove', 200 + x, 300 + y); fire('touchend', 200 + x, 300 + y);
        }, [dx, dy]);
        const at = async () => Number((await page.textContent('.chat-lightbox-counter')).trim().split(' ')[0]);
        await swipe(-120, 10);
        assert.equal(await at(), 2, 'swipe left shows the next photo');
        await swipe(120, 10);
        assert.equal(await at(), 1, 'swipe right goes back');
        await swipe(-60, 200);
        assert.equal(await at(), 1, 'a vertical drag keeps the photo');
        assert.equal(await page.$$eval('.chat-lightbox-nav', list => list.length), 2, 'arrows stay');
    }]
];

async function main() {
    const playwright = requirePlaywright();
    const engines = (process.env.CHAT_PLAYBACK_ENGINES || 'chromium').split(',');
    const only = process.env.CHAT_PLAYBACK_ONLY || '';
    const fixture = await createStaticServer();
    const failures = [];
    let passed = 0;
    try {
        for (const engine of engines) {
            const browser = await playwright[engine].launch({ headless: HEADLESS });
            for (const [item, title, devices, playback, run, options] of SCENARIOS) {
                if (only && !`[${item}] ${title}`.includes(only)) continue;
                if (playback && engine !== 'chromium') { console.log(`skip ${engine} [${item}] ${title} (no codecs in this engine)`); continue; }
                for (const device of devices) {
                    const label = `${engine}-${device.name}`;
                    let chat = null;
                    try {
                        chat = await openChat(browser, fixture, device, options);
                        await run({ ...chat, device, label });
                        assert.deepEqual(chat.errors, [], 'no uncaught errors');
                        passed += 1;
                        console.log(`ok   ${label} [${item}] ${title}`);
                    } catch (error) {
                        failures.push(`${label} [${item}] ${title}`);
                        console.log(`FAIL ${label} [${item}] ${title}: ${String(error.message).split('\n').slice(0, 14).join(' ')}`);
                    } finally { if (chat) await chat.context.close().catch(() => {}); }
                }
            }
            await browser.close();
        }
    } finally {
        fixture.server.closeAllConnections?.();
        await new Promise(resolve => fixture.server.close(resolve));
    }
    console.log(`${passed} passed, ${failures.length} failed`);
    if (failures.length) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exit(1); });
