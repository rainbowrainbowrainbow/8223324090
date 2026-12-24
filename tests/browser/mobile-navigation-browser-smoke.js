'use strict';

const assert = require('node:assert/strict');
const { PHONE, UA, USER, createStaticServer, openContext, requirePlaywright, roleLinks, shot } = require('./chat-app-install-browser-smoke');
const { openProfileMenu } = require('../helpers/sidebar-shell');

async function exercise(browser, baseUrl, width, standalone) {
    const { context, page, state } = await openContext(browser, baseUrl, {
        viewport: { width, height: width === 320 ? 568 : 844 }, hasTouch: true, userAgent: UA.android, standalone
    });
    let enabled = true;
    const answer = route => route.fulfill({ json: { userId: USER.id, enabled, manage: false } });
    await context.route('**/api/mobile-navigation', answer);
    try {
        await page.goto(baseUrl + '/chat?source=chat-app', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        const trigger = page.locator('.mobile-launch');
        if (!standalone) {
            await openProfileMenu(page);
            await page.locator('#sidebarProfileMenu [data-sidebar-menu="app"]').click();
            assert.equal(await page.locator('.mobile-workspace a[href="/install"]').count(), 1);
            assert.equal(await page.locator('.mobile-workspace').getByText('CRM', { exact: false }).filter({ hasText: 'Встановити' }).count(), 0,
                'the second icon is not offered');
            assert.equal(await page.locator('.mobile-workspace details').count(), 0);
            await shot(page, 'mobile-install-' + width);
            await page.goto(baseUrl + '/profile?install=crm', { waitUntil: 'commit' });
            await page.waitForURL(baseUrl + '/install');
            return;
        }
        await trigger.waitFor();
        assert.equal(await trigger.getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('#sidebarToggle').count(), 0);
        for (let i = 0; i < 2; i++) {
            await trigger.click();
            assert.equal(await trigger.getAttribute('aria-pressed'), 'true');
            assert.equal(await page.locator('#mobileBar #sidebarToggle').count(), 1);
            await page.click('#sidebarToggle');
            await page.waitForSelector('#sidebarNav.open a[href]:visible');
            await page.click('#sidebarMobileClose');
            await trigger.click();
            assert.equal(await page.locator('#sidebarNav').count(), 0);
        }
        await trigger.click();
        await page.click('#mobileBar button:last-child');
        assert.equal(await page.locator('.mobile-workspace details').count(), 0);
        await page.selectOption('#mobile-start', 'myday');
        await page.click('.mobile-workspace button[type=submit]');
        await page.keyboard.press('Escape');
        await page.goto(baseUrl + '/chat?source=chat-app&channelId=1');
        await trigger.waitFor();
        assert.equal(new URL(page.url()).pathname, '/chat');
        await page.goto(baseUrl + '/chat?source=chat-app', { waitUntil: 'commit' });
        await page.waitForURL(/\/profile\?tab=myday/);
        await trigger.waitFor();
        await trigger.click();
        enabled = false;
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await trigger.waitFor({ state: 'detached' });
        assert.equal(await page.locator('#sidebarNav, #mobileBar').count(), 0);
        assert.equal(await page.locator('#chatAppTabs a').count(), roleLinks().length);
        await page.goto(baseUrl + '/chat?channelId=1', { waitUntil: 'commit' });
        await page.waitForSelector('#chatAppNav');
        assert.equal(new URL(page.url()).searchParams.get('channelId'), '1');
        assert.equal(await trigger.count(), 0);
        assert.deepEqual(state.errors, []);
    } finally { await context.close(); }
}

/** What the browser itself would install from this page. */
async function installable(context, page) {
    const cdp = await context.newCDPSession(page);
    const { url, data } = await cdp.send('Page.getAppManifest');
    return { url: new URL(url).pathname, name: data && JSON.parse(data).name };
}

async function checkOfferedApp(browser, baseUrl) {
    const cases = [
        { name: 'phone browser', options: { ...PHONE, userAgent: UA.android }, manifest: '/chat-manifest.json', app: 'Genix Чат' },
        { name: 'installed old icon', options: { ...PHONE, userAgent: UA.android, standalone: true }, manifest: '/manifest.json', app: 'Event Genix — AI First CRM' },
        { name: 'computer', options: { viewport: { width: 1280, height: 800 } }, manifest: '/manifest.json', app: 'Event Genix — AI First CRM' }
    ];
    for (const { name, options, manifest, app } of cases) {
        const { context, page } = await openContext(browser, baseUrl, options);
        await page.goto(baseUrl + '/profile', { waitUntil: 'load' });
        assert.deepEqual(await installable(context, page), { url: manifest, name: app }, name);
        assert.equal(await page.locator('link[rel=manifest]').count(), 1, name);
        const icon = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
        assert.equal(icon.includes('genix-chat-180'), manifest === '/chat-manifest.json', name + ': iPhone icon');
        await context.close();
    }
}

const isChat = url => url.pathname === '/chat' && url.searchParams.get('source') === 'chat-app';

/** The "Event Genix" icon: today's address, and the bare "/" that older iPhone icons keep. */
async function checkOldIcon(browser, baseUrl) {
    const phones = [
        { name: 'android', userAgent: UA.android, standalone: true },
        { name: 'iphone', userAgent: UA.iphoneSafari, iosStandalone: true }
    ];
    for (const { name, ...phone } of phones) {
        for (const address of ['/?source=crm-app', '/']) {
            const { context, page } = await openContext(browser, baseUrl, { ...PHONE, ...phone });
            await page.goto(baseUrl + address, { waitUntil: 'commit' });
            await page.waitForURL(isChat);
            await page.waitForSelector('#chatInput:not([disabled])');
            assert.equal(await page.locator('#chatAppTabs a').count(), roleLinks().length, name + address + ': the tabs of the role');
            if (address === '/') await shot(page, 'old-icon-' + name);
            // The timeline opened later in the same window is a person's own choice.
            await page.goto(baseUrl + '/', { waitUntil: 'load' });
            await page.waitForTimeout(1200);
            assert.equal(new URL(page.url()).pathname, '/', name + address + ': the timeline stays open');
            await context.close();
        }
    }

    const signedOut = await openContext(browser, baseUrl, { ...PHONE, ...phones[1], name: undefined, loggedIn: false });
    await signedOut.page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
    await signedOut.page.waitForSelector('#loginForm', { state: 'visible' });
    await signedOut.page.fill('#username', USER.username);
    await signedOut.page.fill('#password', 'fixture-only');
    await signedOut.page.click('#loginForm button[type="submit"]');
    await signedOut.page.waitForURL(isChat);
    await signedOut.context.close();

    const chosen = await openContext(browser, baseUrl, { ...PHONE, ...phones[0], name: undefined });
    await chosen.context.route('**/api/mobile-navigation', route => route.fulfill({ json: { userId: USER.id, enabled: true, manage: false } }));
    await chosen.context.addInitScript(id => localStorage.setItem('crm:mobile:' + id + ':start', 'myday'), USER.id);
    await chosen.page.goto(baseUrl + '/?source=crm-app', { waitUntil: 'commit' });
    await chosen.page.waitForURL(/\/profile\?tab=myday/);
    await chosen.context.close();

    const computer = await openContext(browser, baseUrl, { viewport: { width: 1280, height: 800 }, standalone: true });
    await computer.page.goto(baseUrl + '/', { waitUntil: 'load' });
    await computer.page.waitForTimeout(1200);
    assert.equal(new URL(computer.page.url()).pathname, '/', 'the CRM installed on a computer stays the CRM');
    await computer.context.close();
}

async function main() {
    const { server, baseUrl } = await createStaticServer();
    const browser = await requirePlaywright().chromium.launch();
    try {
        for (const width of [320, 390]) {
            await exercise(browser, baseUrl, width, true);
            await exercise(browser, baseUrl, width, false);
        }
        await checkOfferedApp(browser, baseUrl);
        await checkOldIcon(browser, baseUrl);
        console.log('Mobile navigation smoke passed');
    } finally {
        await browser.close();
        server.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
