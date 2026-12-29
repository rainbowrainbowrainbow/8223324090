'use strict';

// Real app, disposable database: a dropped request or a server fault keeps the person on the page.
// Run: npm run test:browser:page-outage:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.PAGE_OUTAGE_SHOT_DIR || path.resolve(__dirname, '../../output/page-outage');
const SIZES = [
    { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    { name: '1280', viewport: { width: 1280, height: 800 } }
];
const VERIFY = '**/api/auth/verify*';
const PROFILE = '**/api/auth/business-profile*';
const RIGHTS = '**/api/auth/permissions*';
const drop = route => route.abort('connectionreset');
const fault = route => route.fulfill({ status: 500, json: { success: false, error: 'Internal server error' } });
const gateway = route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html><h1>Bad gateway</h1></html>' });
const refuse = route => route.fulfill({ status: 401, json: { error: 'QA ended session', code: 'auth_session_revoked' } });

// Every page here asked for one of these before it opened and answered a failure with the login form, an endless
// skeleton, a dead end or an open page without its actions.
const PAGES = {
    '/profile': [PROFILE, RIGHTS], '/shop': [PROFILE], '/tasks': [PROFILE, RIGHTS], '/art': [PROFILE, RIGHTS],
    '/certificates': [PROFILE], '/graduation': [PROFILE], '/designer': [PROFILE, RIGHTS], '/programs': [RIGHTS],
    '/finance': [RIGHTS], '/afisha': [RIGHTS], '/demo': [RIGHTS], '/designs': [VERIFY], '/reports': [VERIFY],
    '/accounting-deposits': [VERIFY], '/report-agent': [VERIFY], '/kitchen-queue': [PROFILE]
};
const RETRY = '[data-auth-session-retry], [data-permission-retry]';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(['animator']);
    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const secret = `Синтетичний клієнт ${f.suffix}`;
    await f.db.query(`INSERT INTO customers (name, phone, business_context) VALUES ($1, '+380000000000', 'event_genix')`, [secret]);

    async function open(actor, size) {
        const context = await browser.newContext({ locale: 'uk-UA', serviceWorkers: 'block', deviceScaleFactor: 1, ...size, name: undefined });
        context.setDefaultTimeout(20000);
        await context.route(url => url.origin !== f.origin && url.protocol.startsWith('http'), route => route.abort());
        if (actor) await context.addInitScript(({ token, user }) => {
            // Only the first document: a page that ends the session must stay signed out.
            if (sessionStorage.getItem('qa-session')) return;
            sessionStorage.setItem('qa-session', '1');
            for (const [key, value] of Object.entries({ pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user),
                pzp_crm_business_context: 'event_genix', pzp_crm_business_context_user: String(user.id) })) localStorage.setItem(key, value);
        }, { token: actor.token, user: actor.user });
        return context;
    }

    async function staysWithRetry(page, address, label) {
        await page.locator(RETRY).first().waitFor({ state: 'visible' }).catch(error => {
            throw new Error(`${label}: no visible «Повторити» at ${page.url()} (${error.message.split('\n')[0]})`);
        });
        const state = await page.evaluate(() => ({ path: location.pathname, token: Boolean(localStorage.getItem('pzp_token')),
            login: [...document.querySelectorAll('#loginScreen, #loginOverlay')].some(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })),
            text: document.body.innerText }));
        assert.equal(state.path, address === '/shop' ? '/profile' : address, label);
        assert.equal(state.token, true, label + ': the session is kept');
        assert.equal(state.login, false, label + ': no login form');
        // Pages open with a 0.4 s turn (ptRotateIn), and Chromium keeps its widest frame as a stale 1-7 px of
        // scroll width. Measure the settled page: without that animation, once the menu is in place.
        await page.addStyleTag({ content: '#main-content, .page-container { animation: none !important; }' });
        await page.waitForFunction(selector => {
            const root = document.documentElement;
            const card = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length > 0);
            return root.scrollWidth <= innerWidth + 1 && card && card.getBoundingClientRect().right <= innerWidth
                && card.getBoundingClientRect().left >= 0;
        }, RETRY, { timeout: 5000 }).catch(async () => {
            const layout = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth, [...document.querySelectorAll('body *')]
                .map(node => [node.tagName, node.id, node.className, Math.round(node.getBoundingClientRect().right)])
                .filter(item => item[3] > innerWidth).slice(0, 5)]);
            throw new Error(`${label}: sideways scrolling ${JSON.stringify(layout)}`);
        });
        assert.ok(!state.text.includes(secret), label + ': the card shows no business data');
        assert.doesNotMatch(state.text, /Internal server error|Failed to fetch|Unexpected token/, label);
    }

    const jobs = [];
    const add = (label, work) => jobs.push(async () => {
        try { await work(); } catch (error) { error.message = `${label}: ${error.message}`; throw error; }
    });
    for (const size of SIZES) {
        for (const [address, patterns] of Object.entries(PAGES)) {
            for (const pattern of patterns) add(`${address} ${pattern} ${size.name}`, async () => {
                const context = await open(f.root, size);
                const page = await context.newPage();
                const label = `${address} ${pattern} ${size.name}`;
                for (const [kind, failure] of Object.entries({ drop, fault, gateway })) {
                    await page.route(pattern, failure);
                    await page.goto(f.origin + address, { waitUntil: 'domcontentloaded' });
                    await staysWithRetry(page, address, `${label} ${kind}`);
                    if (kind === 'fault') await page.screenshot({ path: path.join(OUTPUT, `${address.slice(1)}-${pattern.split('/').pop().replace('*', '')}-${size.name}.png`) });
                    await page.unroute(pattern);
                }
                // The server is back: the same button opens the page.
                await page.locator(RETRY).first().click();
                await page.locator(RETRY).first().waitFor({ state: 'detached' });
                await page.waitForFunction(() => typeof isAuthenticatedRuntimeReady === 'function' && isAuthenticatedRuntimeReady());
                await context.close();
            });
        }
        add(`one drop ${size.name}`, async () => {
            const context = await open(f.root, size);
            const page = await context.newPage();
            for (const address of ['/profile', '/tasks', '/certificates']) {
                let drops = 1;
                await page.route(PROFILE, route => (drops-- > 0 ? drop(route) : route.continue()));
                await page.goto(f.origin + address, { waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => typeof isAuthenticatedRuntimeReady === 'function' && isAuthenticatedRuntimeReady());
                assert.equal(await page.locator(RETRY).count(), 0, address + ': one drop is not visible');
                assert.equal(new URL(page.url()).pathname, address);
                await page.unroute(PROFILE);
            }
            await context.close();
        });
        // A page that is already open: the access key has expired and its renewal fails.
        for (const [address, field] of Object.entries({ '/customers': '#searchInput', '/designs': '#searchInput', '/omni': '#searchInput' })) {
            add(`draft ${address} ${size.name}`, async () => {
                const context = await open(f.root, size);
                const page = await context.newPage();
                await page.goto(f.origin + address, { waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => typeof isAuthenticatedRuntimeReady === 'function' && isAuthenticatedRuntimeReady());
                const input = page.locator(`#main-content ${field}, #mainContent ${field}, main input[type="text"]:visible, main input[type="search"]:visible, main input:not([type]):visible`).first();
                await input.waitFor();
                await page.waitForLoadState('networkidle').catch(() => {});
                await page.evaluate(() => localStorage.setItem('pzp_refresh_token', 'qa-refresh'));
                let refused = 0;
                await page.route('**/api/**', route => {
                    if (new URL(route.request().url()).pathname === '/api/auth/refresh') return drop(route);
                    refused += 1;
                    return route.fulfill({ status: 401, json: { error: 'expired', code: 'auth_token_invalid' } });
                });
                await input.fill('Чернетка запиту');
                await page.waitForTimeout(1500);
                await page.evaluate(route => (route === '/omni' ? null : (typeof reloadCustomers === 'function' ? reloadCustomers() : loadDesigns())), address);
                await page.waitForFunction(() => /Повторити|Спробувати/.test(document.body.innerText));
                assert.ok(refused > 0);
                assert.equal(new URL(page.url()).pathname, address);
                assert.equal(await input.inputValue(), 'Чернетка запиту');
                assert.equal(await page.evaluate(() => Boolean(localStorage.getItem('pzp_token'))), true);
                await page.screenshot({ path: path.join(OUTPUT, `draft${address.replace('/', '-')}-${size.name}.png`) });
                await context.close();
            });
        }
    }
    // The server accepts the request and says nothing: a retry appears, and the late answer still opens the page.
    for (const [index, address] of [...Object.keys(PAGES), '/customers', '/omni', '/dashboard'].entries()) {
        const size = SIZES[index % 2];
        for (const pattern of [VERIFY, PROFILE, RIGHTS]) add(`silence ${address} ${pattern} ${size.name}`, async () => {
            const context = await open(f.root, size);
            const page = await context.newPage();
            let answer;
            let asked = 0;
            const held = new Promise(resolve => { answer = resolve; });
            await page.route(pattern, async route => { asked += 1; await held; await route.continue(); });
            await page.goto(f.origin + address, { waitUntil: 'domcontentloaded' });
            const opened = () => typeof isAuthenticatedRuntimeReady === 'function' && isAuthenticatedRuntimeReady();
            if (pattern !== VERIFY && !PAGES[address]?.includes(pattern)) {
                // Some pages do not wait for this answer: then the page is simply open and nothing covers it.
                await page.waitForFunction(selector => (typeof isAuthenticatedRuntimeReady === 'function' && isAuthenticatedRuntimeReady())
                    || document.querySelector(selector), RETRY);
                if (await page.evaluate(opened)) {
                    await page.waitForTimeout(16000);
                    assert.equal(await page.locator('#authSessionRecovery').count(), 0, 'an open page is not covered');
                    await context.close();
                    return;
                }
            }
            await staysWithRetry(page, address, `silence ${address} ${pattern}`);
            assert.match(await page.locator('#authSessionRecovery').innerText(), /довго не відповідає/);
            assert.equal(asked, 1, 'the waiting request is not repeated');
            if (pattern === PROFILE) await page.screenshot({ path: path.join(OUTPUT, `silence${address.replace('/', '-')}-${size.name}.png`) });
            answer();
            await page.locator(RETRY).first().waitFor({ state: 'detached' });
            await page.waitForFunction(opened);
            assert.equal(new URL(page.url()).pathname, address === '/shop' ? '/profile' : address);
            await context.close();
        });
    }
    add('slow answer', async () => {
        const context = await open(f.root, SIZES[1]);
        const page = await context.newPage();
        await page.route(PROFILE, async route => { await new Promise(resolve => setTimeout(resolve, 6000)); await route.continue(); });
        await page.addInitScript(() => new MutationObserver(() => {
            if (document.querySelector('[data-auth-session-retry]')) window.qaCard = true;
        }).observe(document, { childList: true, subtree: true }));
        await page.goto(f.origin + '/tasks', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof isAuthenticatedRuntimeReady === 'function' && isAuthenticatedRuntimeReady());
        assert.equal(await page.evaluate(() => Boolean(window.qaCard)), false, 'a slow answer shows no card');
        await context.close();
    });
    // A refused session and a signed-out browser still get the login form and nothing else.
    const refused = Object.keys(PAGES).concat('/customers', '/omni');
    add('refused session', async () => {
        for (const address of refused) {
            const context = await open(f.root, SIZES[1]);
            const page = await context.newPage();
            await page.route(address === '/profile' || address === '/tasks' ? PROFILE : VERIFY, refuse);
            await page.goto(f.origin + address, { waitUntil: 'commit' });
            await page.locator('#loginForm, #loginOverlay:not(.hidden)').first().waitFor().catch(() => { throw new Error(address + ': no login form at ' + page.url()); });
            await context.close();
        }
    });
    add('signed out', async () => {
        for (const address of refused) {
            const context = await open(null, SIZES[1]);
            const page = await context.newPage();
            await page.goto(f.origin + address, { waitUntil: 'commit' });
            await page.locator('#loginForm, #loginOverlay:not(.hidden)').first().waitFor({ state: 'visible' })
                .catch(() => { throw new Error(address + ': no login at ' + page.url()); });
            assert.ok(!(await page.locator('body').innerText()).includes(secret), address);
            await context.close();
        }
    });
    add('disabled account', async () => {
        const [actor] = f.actors;
        await f.db.query('UPDATE users SET is_active = false WHERE id = $1', [actor.id]);
        for (const address of ['/profile', '/tasks']) {
            const context = await open(actor, SIZES[0]);
            const page = await context.newPage();
            await page.goto(f.origin + address, { waitUntil: 'commit' });
            await page.locator('#loginForm').waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('pzp_token')), null);
            await context.close();
        }
    });

    const failures = [];
    const total = jobs.length;
    try {
        await Promise.all(Array.from({ length: 6 }, async () => {
            while (jobs.length) await jobs.shift()().catch(error => failures.push(error.message));
        }));
    } finally {
        await browser.close();
        await f.db.end();
    }
    assert.deepEqual(failures, []);
    console.log(`Page outage: ${total} scenarios passed, screenshots in ${OUTPUT}`);
}

run().catch(error => { console.error(error); process.exitCode = 1; });
