'use strict';

// "Genix Чат" app shell: two sections and no CRM menu, My Day only, "‹ Чати" back to the list,
// and the window announcing itself to the real service worker. Every case also runs in the full
// CRM, which must keep its own menu.
// Run: npm run test:browser:chat-app-shell (CHAT_APP_SHOT_DIR saves screenshots).

const assert = require('node:assert/strict');
const { UA, createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke.js');

const SIZES = [
    { name: '320', width: 320, height: 568 },
    { name: '360', width: 360, height: 740 },
    { name: '390', width: 390, height: 844 },
    { name: 'landscape', width: 844, height: 390 },
    { name: 'tablet', width: 1024, height: 768 },
    { name: 'desktop', width: 1280, height: 800 }
];
// The list is a drawer on a phone, upright or on its side.
const isPhone = ({ width, height }) => width <= 768 || (width <= 1100 && height <= 500);
const APP_URL = '/chat?source=chat-app';
const SECTIONS = [['/chat', 'Чати'], ['/profile?tab=myday', 'Мої задачі']];
// What the CRM menu and the shared CRM panels load on every page.
const CRM_MENU_API = /\/api\/(dashboard\/(widgets|alerts)|business\/live-counters|tasks\/my-cabinet|bookings\/|hr\/)/;

const phone = (size) => ({
    viewport: { width: size.width, height: size.height },
    isMobile: size.width < 1000, hasTouch: size.width < 1000, deviceScaleFactor: 1,
    userAgent: UA.android, standalone: true
});

async function openChat(page, url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatInput:not([disabled])');
}

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

const sections = (page) => page.$$eval('#chatAppNav a', (els) => els.map((el) => [el.getAttribute('href'), el.textContent]));

/** Links a person can see that lead anywhere except the two sections. */
const otherLinks = (page) => page.$$eval('a[href^="/"]', (els) => els
    .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
    .map((el) => el.getAttribute('href'))
    .filter((href) => !/^\/(chat|profile\?tab=myday)/.test(href)));

async function assertAppBar(page, label) {
    assert.deepEqual(await sections(page), SECTIONS, `${label}: two sections`);
    assert.equal(await page.locator('#sidebarNav, #sidebarOverlay, #sidebarToggle').count(), 0, `${label}: the CRM menu is not in the page`);
    assert.deepEqual(await otherLinks(page), [], `${label}: no way into CRM modules`);
    // A phone keeps «Вийти» in the profile only.
    const chatOnPhone = new URL(page.url()).pathname === '/chat' && isPhone(page.viewportSize());
    assert.equal(await page.locator('#logoutBtn').isVisible(), !chatOnPhone, `${label}: sign out`);
    assert.ok(await noSideScroll(page), `${label}: no sideways scroll`);
    const boxes = await page.$$eval('#chatAppNav a, .header button', (els) => els.filter((el) => el.getClientRects().length).map((el) => {
        const box = el.getBoundingClientRect();
        return { left: box.left, right: box.right, height: box.height, width: window.innerWidth };
    }));
    for (const box of boxes) {
        assert.ok(box.left >= 0 && box.right <= box.width && box.height >= 40, `${label}: controls fit (${JSON.stringify(box)})`);
    }
    for (let i = 1; i < boxes.length; i += 1) assert.ok(boxes[i].left >= boxes[i - 1].right - 1, `${label}: controls do not overlap`);
    const left = await page.$eval('.header', (el) => el.getBoundingClientRect().left);
    assert.equal(left, 0, `${label}: no empty place where the CRM menu was`);
}

function assertNoCrmMenuCalls(calls, label) {
    assert.deepEqual([...new Set(calls.filter((path) => CRM_MENU_API.test(path)))], [], `${label}: the CRM menu loads nothing`);
}

async function checkBackToList(page, label, narrow) {
    const back = page.locator('#chatToggleSidebar');
    assert.equal(await back.isVisible(), narrow, `${label}: the back button is shown only where the list is hidden`);
    if (!narrow) return;
    assert.equal((await back.innerText()).replace(/\s+/g, ' ').trim(), '‹ Чати', label);
    const box = await back.boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, `${label}: touch target ${box.width}x${box.height}`);
    if (await page.locator('#chatSidebar.open').count()) await page.locator('#chatSidebar [data-channel-id="1"]').first().click();
    await page.waitForFunction(() => !document.querySelector('#chatSidebar.open'), null, { polling: 50 });
    await back.click();
    await page.waitForSelector('#chatSidebar.open [data-channel-id="1"]', { state: 'visible' });
}

async function checkApp(browser, baseUrl, size) {
    const label = `app ${size.name}`;
    const { context, page, state } = await openContext(browser, baseUrl, phone(size));
    await openChat(page, baseUrl + APP_URL);
    await page.waitForTimeout(1200);
    await assertAppBar(page, label);
    await shot(page, `shell-app-${size.name}-chat`);
    assertNoCrmMenuCalls(state.api, label);
    const narrow = isPhone(size);
    await checkBackToList(page, label, narrow);
    if (narrow) {
        await page.waitForTimeout(400);
        await shot(page, `shell-app-${size.name}-list`);
        await page.locator('#chatSidebar [data-channel-id="1"]').first().click();
        await page.waitForFunction(() => !document.querySelector('#chatSidebar.open'), null, { polling: 50 });
        await page.waitForTimeout(400);
        await page.click('#chatAppNav a[href="/chat"]');
        await page.waitForSelector('#chatSidebar.open', { state: 'visible' });
        assert.equal(new URL(page.url()).pathname, '/chat', `${label}: "Чати" shows the list in place`);
        await page.locator('#chatSidebar [data-channel-id="1"]').first().click();
        await page.waitForTimeout(400);
    }

    await page.click('#chatAppNav a[href="/profile?tab=myday"]');
    await page.waitForURL(/\/profile\?tab=myday/);
    await page.waitForSelector('#tabContent > *');
    await page.waitForTimeout(800);
    await assertAppBar(page, `${label} tasks`);
    assert.equal(await page.locator('#chatAppNav [aria-current="page"]').innerText(), 'Мої задачі');
    assert.equal(await page.locator('[data-profile-tab], .profile-secondary-tabs, .profile-tabs').filter({ visible: true }).count(), 0, `${label}: My Day only`);
    await shot(page, `shell-app-${size.name}-tasks`);

    // My Day itself reads /api/tasks/my-cabinet.
    assertNoCrmMenuCalls(state.api.filter((path) => path !== '/api/tasks/my-cabinet'), `${label} tasks`);
    assert.deepEqual(state.errors, [], `${label}: no script errors`);
    await context.close();
}

async function checkCrm(browser, baseUrl, size) {
    const label = `CRM ${size.name}`;
    const { context, page } = await openContext(browser, baseUrl, phone(size));
    await openChat(page, `${baseUrl}/chat`);
    await page.waitForFunction(() => document.querySelectorAll('#sidebarLinks a[href]').length > 5, null, { polling: 100 });
    assert.equal(await page.locator('#chatAppNav').count(), 0, `${label}: no chat app bar`);
    const narrow = isPhone(size);
    await checkBackToList(page, label, narrow);
    assert.ok(await noSideScroll(page), `${label}: no sideways scroll`);
    if (narrow) {
        await page.locator('#chatSidebar [data-channel-id="1"]').first().click();
        await page.waitForTimeout(400);
        assert.ok(await page.locator('#sidebarToggle').isVisible(), `${label}: the CRM keeps its ☰`);
    }
    await shot(page, `shell-crm-${size.name}-chat`);
    await page.goto(`${baseUrl}/profile?tab=settings`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tabContent > *');
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'settings', `${label}: the CRM profile keeps its sections`);
    await context.close();
}

/** Links that name another section or another person still show only the own My Day. */
async function checkOnlyMyDay(browser, baseUrl) {
    const { context, page } = await openContext(browser, baseUrl, phone(SIZES[2]));
    await openChat(page, baseUrl + APP_URL);
    for (const query of ['tab=settings', 'tab=results', 'tab=controls', 'id=777&tab=settings']) {
        await page.goto(`${baseUrl}/profile?${query}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#tabContent > *');
        await assertAppBar(page, query);
        assert.equal(new URL(page.url()).searchParams.get('tab'), 'myday', query);
    }
    await context.close();
}

async function checkSignOut(browser, baseUrl) {
    const { context, page } = await openContext(browser, baseUrl, phone(SIZES[2]));
    await openChat(page, baseUrl + APP_URL);
    await page.goto(`${baseUrl}/profile?tab=myday`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tabContent > *');
    await page.evaluate(() => { window.readUnsentChatCount = () => 2; });
    await page.click('#logoutBtn');
    const stay = page.getByRole('button', { name: 'Залишитися' });
    await stay.waitFor();
    assert.ok(await page.getByText('Є 2 невідправлених повідомлень').first().isVisible());
    await shot(page, 'shell-app-signout');
    await stay.click();
    await page.waitForTimeout(300);
    assert.equal(new URL(page.url()).pathname, '/profile', 'staying keeps the session');
    await page.evaluate(() => {
        // The fixture signs in again on the next page, so note the cleared session here.
        window.addEventListener('crm:auth-cleared', () => sessionStorage.setItem('qa_signed_out', '1'));
    });
    await page.click('#logoutBtn');
    await page.getByRole('button', { name: 'Вийти', exact: true }).last().click();
    await page.waitForURL(`${baseUrl}/`);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('qa_signed_out')), '1', 'the session is cleared');
    await context.close();
}

/** With the real worker: only the chat app registers its window, on every load. */
async function checkAnnouncement(browser, baseUrl) {
    for (const { url, expected } of [{ url: APP_URL, expected: true }, { url: '/chat', expected: false }]) {
        const { context, page } = await openContext(browser, baseUrl, { ...phone(SIZES[2]), serviceWorkers: 'allow' });
        await openChat(page, baseUrl + url);
        await page.evaluate(async () => {
            await navigator.serviceWorker.register('/sw.js');
            await navigator.serviceWorker.ready;
        });
        const registered = () => page.evaluate(() => caches.has('genix-chat-app-windows'));
        for (let i = 0; i < 40 && !(await registered()) ; i += 1) await page.waitForTimeout(expected ? 250 : 50);
        assert.equal(await registered(), expected, url);
        await context.close();
    }
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch({ headless: process.env.CHAT_APP_SMOKE_HEADLESS !== 'false' });
    try {
        for (const size of SIZES) {
            await checkApp(browser, baseUrl, size);
            await checkCrm(browser, baseUrl, size);
        }
        await checkOnlyMyDay(browser, baseUrl);
        await checkSignOut(browser, baseUrl);
        await checkAnnouncement(browser, baseUrl);
        console.log('Chat app shell smoke passed.');
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
