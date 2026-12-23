#!/usr/bin/env node
'use strict';

// Browser smoke: a poll in the chat: the card, voting, closing and the window that creates one, on phones, a tablet and a computer.
// All API calls are answered from an in-memory fixture: nothing here talks to a real chat or a real person.
// CHAT_POLLS_ENGINE=webkit runs the same checks in Safari's engine (an emulation, not a physical phone).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.CHAT_POLLS_SMOKE_HEADLESS !== 'false';
const SHOT_DIR = process.env.CHAT_POLLS_SHOT_DIR || '';
const ENGINE = process.env.CHAT_POLLS_ENGINE || 'chromium';
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const ONLY = process.env.CHAT_POLLS_VIEWPORT || '';
const VIEWPORTS = [
    { name: 'phone-320', viewport: { width: 320, height: 568 }, hasTouch: true },
    { name: 'phone-390', viewport: { width: 390, height: 844 }, hasTouch: true },
    { name: 'phone-landscape', viewport: { width: 844, height: 390 }, hasTouch: true },
    { name: 'tablet-768', viewport: { width: 768, height: 1024 }, hasTouch: true },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, hasTouch: false }
];
const USER = {
    id: 905, username: 'chat.polls.qa', name: 'Chat Polls QA', role: 'admin',
    businessContexts: ['event_genix'], business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix', default_business_context: 'event_genix',
    activeBusinessContext: 'event_genix',
    pageAllowlist: ['/chat'], page_allowlist: ['/chat']
};
const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role, roles: [USER.role], pageAllowlist: ['/chat'], actionAllowlist: [], actionDenylist: [],
        pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
    };
})();
const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix',
    activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { chat: true } } }]
};
const MEMBERS = [
    { id: 905, userId: 905, username: 'chat.polls.qa', name: 'Chat Polls QA', displayName: 'Chat Polls QA' },
    { id: 2, userId: 2, username: 'person', name: 'Олександра-Вікторія Тестова-Довгопрізвищенко', displayName: 'Олександра-Вікторія Тестова-Довгопрізвищенко' }
];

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
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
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

function pollMessage(poll) {
    return {
        id: poll.messageId, seq: poll.messageId, channelId: 1, userId: poll.createdBy, type: 'poll', content: poll.question, poll,
        username: poll.createdBy === USER.id ? USER.username : 'person',
        displayName: poll.createdBy === USER.id ? USER.name : MEMBERS[1].name, createdAt: '2026-12-23T08:00:00.000Z'
    };
}

function createState() {
    const base = { channelId: 1, isClosed: false, isAnonymous: false, expiresAt: null, createdBy: 2, myVotes: [], pollType: 'single' };
    const voter = { id: 2, name: MEMBERS[1].name };
    return {
        fail: false,
        polls: [
            { ...base, id: 1, messageId: 11, question: 'Коли збираємось на репетицію новорічної програми?', totalVoters: 1,
                options: [{ text: 'О 9:00', votes: 1, voters: [voter] }, { text: 'О 10:30, після ранкової зміни та прибирання великої зали', votes: 0, voters: [] }] },
            { ...base, id: 2, messageId: 12, question: 'дуже-довге-слово-'.repeat(12), isAnonymous: true, isClosed: true, totalVoters: 3, myVotes: [0],
                options: [{ text: 'Так', votes: 2 }, { text: 'Ні', votes: 1 }] }
        ]
    };
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const pollCall = url.pathname.match(/^\/api\/chat\/polls\/(\d+)\/(vote|close|results)$/);
        if (pollCall) {
            const poll = state.polls.find(item => item.id === Number(pollCall[1]));
            if (state.fail && method === 'POST') return json(route, { error: 'Помилка сервера' }, 500);
            if (pollCall[2] === 'vote') {
                const chosen = request.postDataJSON().optionIndex;
                const me = { id: USER.id, name: USER.name };
                poll.options.forEach((option, index) => {
                    option.voters = option.voters.filter(item => item.id !== me.id).concat(index === chosen ? [me] : []);
                    option.votes = option.voters.length;
                });
                poll.myVotes = [chosen];
                poll.totalVoters = 2;
            }
            if (pollCall[2] === 'close') poll.isClosed = true;
            return json(route, { success: true, options: poll.options, poll, view: poll });
        }
        if (method === 'POST' && url.pathname === '/api/chat/channels/1/poll') {
            const body = request.postDataJSON();
            state.lastBody = body;
            const poll = {
                id: 3, messageId: 13, channelId: 1, question: body.question, isClosed: false, isAnonymous: body.isAnonymous, createdBy: USER.id,
                expiresAt: new Date(Date.now() + body.expiresInMinutes * 60000).toISOString(), totalVoters: 0, myVotes: [], pollType: 'single',
                options: body.options.map(text => ({ text, votes: 0, voters: [] }))
            };
            state.polls.push(poll);
            return json(route, { success: true, poll, message: pollMessage(poll) });
        }
        if (method !== 'GET') return json(route, { success: true });
        if (url.pathname === '/api/chat/channels/1/messages') return json(route, url.searchParams.has('before') ? [] : state.polls.map(pollMessage));
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/chat/channels') {
            return json(route, [{ id: 1, name: 'Загальний', type: 'group', unreadCount: 0, memberCount: 2, isDm: false, canManage: true }]);
        }
        if (url.pathname === '/api/chat/users' || /\/members$/.test(url.pathname)) return json(route, MEMBERS);
        if (url.pathname.startsWith('/api/chat/') || url.pathname === '/api/guardian/mutes/active') return json(route, []);
        return json(route, { success: true });
    });
}

async function shot(page, name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, `${ENGINE}-${name}.png`) });
}

// Nothing sticks out of its box sideways, and everything can be hit with a finger.
async function assertLayout(page, selector, label) {
    // A dialog that is still zooming in measures smaller than it is.
    await page.waitForFunction(() => document.getAnimations().every(item => item.playState !== 'running' || item.effect.getTiming().iterations === Infinity));
    const report = await page.evaluate(root => {
        const result = { boxes: 0, outside: [], small: [], pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        document.querySelectorAll(root).forEach(box => {
            if (!box.getClientRects().length) return;
            result.boxes += 1;
            const edge = box.getBoundingClientRect();
            if (edge.left < -1 || edge.right > innerWidth + 1) result.outside.push(root);
            Array.from(box.querySelectorAll('*')).filter(el => el.getClientRects().length).forEach(el => {
                const r = el.getBoundingClientRect();
                if (r.left < edge.left - 1 || r.right > edge.right + 1) result.outside.push(el.className || el.tagName);
                if (el.matches('button, select, input:not([type="checkbox"]), label:has(input)') && r.height < 43.5) result.small.push(el.className || el.name || el.textContent.trim());
            });
        });
        return result;
    }, selector);
    assert.ok(report.boxes > 0, `${label}: something is shown`);
    assert.deepEqual(report.outside, [], `${label}: content sticks out`);
    assert.deepEqual(report.small, [], `${label}: controls lower than 44px`);
    assert.ok(report.pageOverflow <= 0, `${label}: the page scrolls sideways by ${report.pageOverflow}px`);
}

const liveEvent = (page, eventType, payload) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('ws:chat', { detail }));
}, { eventType, payload });

async function checkCard(page, state, name) {
    const card = page.locator('[data-message-id="11"] .chat-poll');
    const options = card.locator('.chat-poll-option');
    await card.waitFor();
    assert.equal(await page.locator('[data-message-id="11"] .chat-bubble-content').count(), 0, 'the question is not shown twice');
    assert.ok(await page.locator('[data-message-id="12"] .chat-poll-option').first().isDisabled(), 'a closed poll takes no votes');
    await assertLayout(page, '.chat-poll', `${name} card`);
    await shot(page, `${name}-1-cards`);

    state.fail = true;
    await options.nth(1).click();
    await page.getByText('Помилка сервера').first().waitFor();
    assert.equal(await options.nth(1).getAttribute('aria-pressed'), 'false');
    state.fail = false;
    await options.nth(1).click();
    await page.waitForSelector('[data-message-id="11"] .chat-poll-option[aria-pressed="true"]');
    assert.equal(await options.nth(1).locator('.chat-poll-percent').textContent(), '50%');

    await liveEvent(page, 'chat:poll-closed', { channelId: 1, pollId: 1 });
    await page.waitForFunction(() => document.querySelector('[data-message-id="11"] .chat-poll-option').disabled);
}

async function checkForm(page, state, name) {
    await page.click('#chatPlusBtn');
    await page.click('#chatPollBtn');
    await page.waitForSelector('#chatPollOverlay form');
    await page.waitForFunction(() => document.activeElement.id === 'chatPollQuestion');
    await assertLayout(page, '#chatPollOverlay form', `${name} form`);
    await page.click('#chatPollOverlay [type="submit"]');
    assert.notEqual(await page.textContent('[data-poll-form-error]'), '');
    await shot(page, `${name}-2-form`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#chatPollOverlay', { state: 'hidden' });

    await page.click('#chatPlusBtn');
    await page.click('#chatPollBtn');
    await page.fill('#chatPollQuestion', 'Яка піца?');
    await page.locator('[data-poll-form-options] input').nth(0).fill('Маргарита');
    await page.locator('[data-poll-form-options] input').nth(1).fill('Чотири сири');
    await page.selectOption('#chatPollDeadline', '1440');
    await page.click('#chatPollOverlay [type="submit"]');
    await page.waitForSelector('#chatPollOverlay', { state: 'hidden' });
    assert.deepEqual(state.lastBody, { question: 'Яка піца?', options: ['Маргарита', 'Чотири сири'], isAnonymous: false, expiresInMinutes: 1440 });
    const mine = page.locator('[data-message-id="13"]');
    await mine.locator('.chat-poll').waitFor();
    assert.equal(await page.locator('[data-message-id="13"]').count(), 1);
    await assertLayout(page, '[data-message-id="13"] .chat-poll', `${name} own card`);
    await shot(page, `${name}-3-own`);
    await mine.locator('[data-poll-close]').click();
    await page.locator('button:visible', { hasText: /^Закрити$/ }).last().click();
    await page.waitForFunction(() => !document.querySelector('[data-message-id="13"] [data-poll-close]'));

    await liveEvent(page, 'chat:delete', { messageId: 13, channelId: 1 });
    await page.waitForFunction(() => !document.querySelector('[data-message-id="13"] .chat-poll'));
}

async function run() {
    const playwright = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await playwright[ENGINE].launch({ headless: HEADLESS });
    try {
        for (const { name, viewport, hasTouch } of VIEWPORTS.filter(item => !ONLY || item.name === ONLY)) {
            const state = createState();
            const context = await browser.newContext({ viewport, hasTouch, locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block' });
            await installRoutes(context, baseUrl, state);
            await context.addInitScript(user => {
                localStorage.setItem('pzp_token', 'fixture');
                localStorage.setItem('pzp_current_user', JSON.stringify(user));
            }, USER);
            const page = await context.newPage();
            page.setDefaultTimeout(20000);
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(`${baseUrl}/chat`, { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#chatInput:not([disabled])');
            await page.addStyleTag({ content: '#pwaHintSlot { display: none !important; }' });
            try {
                await checkCard(page, state, name);
                await checkForm(page, state, name);
            } catch (error) {
                await shot(page, `FAIL-${name}`);
                throw error;
            }
            assert.deepEqual(errors, [], `${name}: page errors`);
            await context.close();
            console.log(`[chat-polls] ${ENGINE} ${name}: ok`);
        }
    } finally {
        await browser.close();
        server.close();
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
