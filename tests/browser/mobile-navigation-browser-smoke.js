'use strict';

const assert = require('node:assert/strict');
const { USER, createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke');
const { openProfileMenu } = require('../helpers/sidebar-shell');

async function exercise(browser, baseUrl, width, standalone) {
    const { context, page, state } = await openContext(browser, baseUrl, {
        viewport: { width, height: width === 320 ? 568 : 844 }, hasTouch: true, standalone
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
            await page.click('.mobile-workspace a[href="/profile?install=crm"]');
            await page.waitForSelector('.mobile-workspace[open]');
            assert.equal(await page.locator('link[rel=manifest]').getAttribute('href'), '/manifest.json');
            assert.equal(await page.locator('.mobile-workspace details').count(), 0);
            await shot(page, 'mobile-install-' + width);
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
        assert.equal(await page.locator('#chatAppNav a').count(), 2);
        await page.goto(baseUrl + '/chat?channelId=1', { waitUntil: 'commit' });
        await page.waitForSelector('#chatAppNav');
        assert.equal(new URL(page.url()).searchParams.get('channelId'), '1');
        assert.equal(await trigger.count(), 0);
        assert.deepEqual(state.errors, []);
    } finally { await context.close(); }
}

async function main() {
    const { server, baseUrl } = await createStaticServer();
    const browser = await requirePlaywright().chromium.launch();
    try {
        for (const width of [320, 390]) {
            await exercise(browser, baseUrl, width, true);
            await exercise(browser, baseUrl, width, false);
        }
        console.log('Mobile navigation smoke passed');
    } finally {
        await browser.close();
        server.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
