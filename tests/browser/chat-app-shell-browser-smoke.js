'use strict';

// "Genix Чат" app shell: two sections and no CRM menu, My Day only, "‹ Чати" back to the list,
// and the window announcing itself to the real service worker. Every case also runs in the full
// CRM, which must keep its own menu.
// Run: npm run test:browser:chat-app-shell (CHAT_APP_SHOT_DIR saves screenshots).

const assert = require('node:assert/strict');
const { UA, USER, createStaticServer, openContext, requirePlaywright, roleLinks, shot } = require('./chat-app-install-browser-smoke.js');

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
// What the CRM menu and the shared CRM panels load on every page.
const CRM_MENU_API = /\/api\/(dashboard\/(widgets|alerts)|business\/live-counters|tasks\/my-(cabinet|counters)|bookings\/|hr\/)/;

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

const sections = (page) => page.$$eval('#chatAppTabs a', (els) => els.map((el) => el.getAttribute('href')));

/** Links a person can see outside the tabs that leave the chat and My Day. */
const otherLinks = (page) => page.$$eval('a[href^="/"]', (els) => els
    .filter((el) => !el.closest('#chatAppTabs') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
    .map((el) => el.getAttribute('href'))
    .filter((href) => !/^\/(chat|profile\?tab=(myday|settings))/.test(href)));

async function assertAppBar(page, label) {
    assert.deepEqual(await sections(page), roleLinks(), `${label}: the tabs of the role`);
    assert.equal(await page.locator('#sidebarNav, #sidebarOverlay, #sidebarToggle').count(), 0, `${label}: the CRM menu is not in the page`);
    assert.deepEqual(await otherLinks(page), [], `${label}: no way into CRM modules`);
    // A phone keeps «Вийти» in the profile only.
    const chatOnPhone = new URL(page.url()).pathname === '/chat' && isPhone(page.viewportSize());
    assert.equal(await page.locator('#logoutBtn').isVisible(), !chatOnPhone, `${label}: sign out`);
    assert.ok(await noSideScroll(page), `${label}: no sideways scroll`);
    const boxes = await page.$$eval('#chatAppNav a, #chatAppNav button, .header button', (els) => els.filter((el) => el.getClientRects().length).map((el) => {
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
        await page.click('#chatAppTabs a[href="/chat"]');
        await page.waitForSelector('#chatSidebar.open', { state: 'visible' });
        assert.equal(new URL(page.url()).pathname, '/chat', `${label}: "Чати" shows the list in place`);
        await page.locator('#chatSidebar [data-channel-id="1"]').first().click();
        await page.waitForTimeout(400);
    }

    await page.click('#chatAppTabs a[href="/profile?tab=myday"]');
    await page.waitForURL(/\/profile\?tab=myday/);
    await page.waitForSelector('#tabContent > *');
    await page.waitForTimeout(800);
    await assertAppBar(page, `${label} tasks`);
    assert.equal(await page.locator('#chatAppTabs [aria-current="page"]').innerText(), 'Мій день');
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

/** Of the profile the app has only the own My Day, salary and settings, whatever the link names. */
async function checkOwnProfileOnly(browser, baseUrl) {
    const { context, page, state } = await openContext(browser, baseUrl, phone(SIZES[2]));
    await openChat(page, baseUrl + APP_URL);
    for (const [query, tab] of [['tab=settings', 'settings'], ['tab=results', 'myday'], ['tab=controls', 'myday'], ['id=777&tab=settings', 'settings']]) {
        await page.goto(`${baseUrl}/profile?${query}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#tabContent > *');
        await assertAppBar(page, query);
        assert.equal(new URL(page.url()).searchParams.get('tab'), tab, query);
    }
    assert.deepEqual(state.api.filter((path) => path.includes('777')), [], "nobody else's profile is asked for");
    await context.close();
}

const PROFILE_TABS = ['myday', 'control', 'salary', 'workbase', 'settings'];

/** The «CRM» button: the whole profile without a reload, kept on the next pages, and back again. */
async function checkCrmMode(browser, baseUrl, size) {
    const label = `CRM mode ${size.name}`;
    const { context, page, state } = await openContext(browser, baseUrl, phone(size));
    const reply = (payload) => (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
    let alertLoads = 0;
    await context.route(/\/api\/dashboard\/alerts(\?|$)/, (route) => {
        alertLoads += 1;
        return reply({ alerts: [{ id: 'qa_1', level: 'warning', title: 'Перевірка', message: 'Текст', link: '/tasks' }] })(route);
    });
    await context.route('**/api/mobile-navigation', reply({ userId: USER.id, enabled: true, manage: false }));
    await context.route(/\/api\/auth\/profile(\?|$)/, reply({ user: USER, staffProfile: { id: 41, name: USER.name } }));
    const tabs = () => page.$$eval('.profile-secondary-tabs [data-profile-tab]', (els) => els.map((el) => el.dataset.profileTab));
    const crm = page.locator('#chatAppNav .mobile-launch');
    const assertTabs = async (active, note) => {
        await page.waitForFunction((tab) => document.querySelector('.profile-secondary-tabs [aria-current="page"]')?.dataset.profileTab === tab, active, { polling: 50 });
        assert.deepEqual(await tabs(), PROFILE_TABS, `${label}: ${note}: all sections`);
        assert.equal(new URL(page.url()).searchParams.get('tab'), active, `${label}: ${note}: address`);
        assert.equal(await crm.getAttribute('aria-pressed'), 'true', `${label}: ${note}: mode is on`);
        assert.ok(await noSideScroll(page), `${label}: ${note}: no sideways page scroll`);
        const bar = await page.$$eval('#chatAppNav > *, .header button, .header a', (els) => els.filter((el) => !el.closest('#mobileBar, #chatAppTabs') && el.getClientRects().length).map((el) => {
            const box = el.getBoundingClientRect();
            return { name: el.textContent.trim() || el.id, left: Math.round(box.left), right: Math.round(box.right) };
        }).sort((a, b) => a.left - b.left));
        for (let i = 1; i < bar.length; i += 1) assert.ok(bar[i].left >= bar[i - 1].right - 1, `${label}: ${note}: the bar does not overlap ${JSON.stringify(bar)}`);
        // The page scales in when it opens; sizes are only true once that has finished.
        await page.waitForFunction(() => {
            for (let el = document.querySelector('.profile-secondary-tabs'); el; el = el.parentElement) {
                if (el.getAnimations().some((item) => item.playState === 'running')) return false;
            }
            return true;
        }, null, { polling: 50 });
        const strip = await page.$eval('.profile-secondary-tabs', (el) => {
            const box = el.getBoundingClientRect();
            const current = el.querySelector('[aria-current="page"]').getBoundingClientRect();
            const all = [...el.children].map((item) => item.getBoundingClientRect());
            return {
                fits: box.left >= 0 && box.right <= window.innerWidth + 1,
                activeSeen: current.left >= box.left - 1 && current.right <= box.right + 1,
                oneRow: all.every((item) => Math.abs(item.top - all[0].top) < 1),
                tall: all.every((item) => item.height >= 43.5)
            };
        });
        if (isPhone(size) && size.width <= 768) {
            assert.deepEqual(strip, { fits: true, activeSeen: true, oneRow: true, tall: true }, `${label}: ${note}: strip`);
        }
    };

    await page.goto(`${baseUrl}/profile?tab=myday&source=chat-app`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tabContent > *');
    await crm.waitFor();
    assert.deepEqual(await tabs(), [], `${label}: simplified mode has no sections`);
    assert.equal(alertLoads, 0, `${label}: simplified mode loads no notifications`);
    await page.evaluate(() => { window.qaSameDocument = true; });
    await crm.click();
    await assertTabs('myday', 'after the button');
    assert.equal(await page.evaluate(() => window.qaSameDocument), true, `${label}: no reload`);
    // The bell is in the CRM menu. On a phone the menu is a drawer, so only the counter is checked there.
    await page.waitForFunction(() => document.querySelector('#focusChipAlertsValue')?.textContent.trim() === '1', null, { polling: 50 });
    const bells = ['#mobileBar .mobile-bar-icon:has(#alertBadge)'];
    if (size.width > 768) bells.push('#sidebarAlertsButton');
    for (const bell of bells) {
        await page.locator(bell).click();
        await page.locator('#alertsPanel.open .ap-item-title', { hasText: 'Перевірка' }).waitFor();
        await page.locator('#alertsPanel .ap-close').click();
        await page.locator('#alertsPanel.open').waitFor({ state: 'detached' });
    }
    assert.equal(await page.locator('#alertBadge').textContent(), '1', `${label}: the bell shows the count`);
    assert.equal(await page.locator('#mobileBar strong').textContent(), USER.name, `${label}: whose account it is`);
    const barBoxes = await page.$$eval('#mobileBar > *', (els) => els.map((el) => {
        const box = el.getBoundingClientRect();
        return { tag: el.tagName, left: box.left, right: box.right, width: box.width, height: box.height };
    }));
    assert.equal(barBoxes.filter((box) => box.tag === 'BUTTON').length, 4, `${label}: menu, search, bell, settings`);
    barBoxes.forEach((box, i) => {
        assert.ok(box.left >= 0 && box.right <= size.width + 0.5, `${label}: the second row fits ${JSON.stringify(barBoxes)}`);
        assert.ok(i === 0 || box.left >= barBoxes[i - 1].right - 0.5, `${label}: the second row does not overlap`);
        assert.ok(box.tag !== 'BUTTON' || (box.width >= 44 && box.height >= 44), `${label}: finger-sized buttons`);
    });
    await page.locator('#mobileBar').getByRole('button', { name: 'Пошук' }).click();
    await page.locator('#searchInput').waitFor();
    await shot(page, `shell-crm-mode-${size.name}-search`);
    await page.keyboard.press('Escape');
    await page.locator('#searchInput').waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
    await shot(page, `shell-crm-mode-${size.name}-myday`);

    for (const tab of ['control', 'salary', 'workbase', 'settings']) {
        await page.locator(`.profile-secondary-tabs [data-profile-tab="${tab}"]`).click();
        await assertTabs(tab, tab);
        await page.waitForTimeout(400);
        await shot(page, `shell-crm-mode-${size.name}-${tab}`);
    }
    assert.equal(await page.locator('.snd-settings a[href="/chat-settings"]').count(),
        await page.evaluate(() => Number(canAccessPage('/chat-settings'))), `${label}: chat settings link follows page access`);
    await page.goto(`${baseUrl}/profile?tab=salary`, { waitUntil: 'domcontentloaded' });
    await assertTabs('salary', 'opened by address');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await assertTabs('salary', 'after a reload');
    // The «control» counter arrives after the strip was scrolled to the open tab and widens a tab.
    await context.route(/\/api\/tasks\/my-cabinet\?bucket=control&/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return reply({ success: true, tasks: [], meta: { bucketPage: { total: 128 } } })(route);
    });
    await page.goto(`${baseUrl}/profile#sound-settings`, { waitUntil: 'domcontentloaded' });
    await assertTabs('settings', 'sound settings link');
    await page.waitForFunction(() => document.querySelector('[data-profile-control-count]')?.textContent === '128', null, { polling: 50 });
    await assertTabs('settings', 'after the control counter');

    await openChat(page, `${baseUrl}/chat`);
    await page.waitForSelector('#mobileBar');
    await page.click('#chatAppTabs a[href="/profile?tab=myday"]');
    await assertTabs('myday', 'after the chat');

    await page.locator('.profile-secondary-tabs [data-profile-tab="control"]').click();
    await assertTabs('control', 'before leaving');
    await crm.click();
    await page.waitForFunction(() => !document.querySelector('.profile-secondary-tabs'), null, { polling: 50 });
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'myday', `${label}: simplified mode returns to My Day`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await crm.waitFor();
    await page.waitForTimeout(300);
    assert.deepEqual(await tabs(), [], `${label}: leaving is remembered too`);
    assert.equal(await page.locator('#mobileBar, #alertBadge').count(), 0, `${label}: simplified mode has no second row`);
    await shot(page, `shell-crm-mode-${size.name}-off`);
    assert.deepEqual(state.errors, [], `${label}: no script errors`);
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
        await checkOwnProfileOnly(browser, baseUrl);
        for (const size of SIZES) await checkCrmMode(browser, baseUrl, size);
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
