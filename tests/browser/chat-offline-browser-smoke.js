'use strict';

// "Genix Чат" without a network, with the real service worker: the chat page itself opens instead
// of the "no connection" page, other pages explain themselves, and both come back with the network.
// Run: npm run test:browser:chat-offline (CHAT_APP_SHOT_DIR saves screenshots).

const assert = require('node:assert/strict');
const { UA, createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke.js');

const PHONE = {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    userAgent: UA.android, standalone: true, serviceWorkers: 'allow'
};

const cachedPaths = (page) => page.evaluate(async () => {
    const paths = [];
    for (const name of (await caches.keys()).filter((key) => key.startsWith('event-genix-v'))) {
        for (const request of await (await caches.open(name)).keys()) {
            const url = new URL(request.url);
            paths.push(url.pathname + (/channelId|source/.test(url.search) ? url.search : ''));
        }
    }
    return paths;
});

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch({ headless: process.env.CHAT_APP_SMOKE_HEADLESS !== 'false' });
    try {
        const { context, page } = await openContext(browser, baseUrl, PHONE);
        // First visit ever: the page was loaded before any worker, so the install stores it.
        await page.goto(`${baseUrl}/chat?source=chat-app&channelId=1`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready));
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        const paths = await cachedPaths(page);
        for (const path of ['/chat', '/js/chat-page.js', '/js/auth.js', '/css/chat.css']) assert.ok(paths.includes(path), `${path} is stored`);
        assert.deepEqual(paths.filter((path) => /channelId|source|^\/api\//.test(path)), [], 'no ids and no API data in the cache');

        await context.unroute('**/*');
        await context.setOffline(true);
        await page.goto(`${baseUrl}/chat?channelId=1`, { waitUntil: 'domcontentloaded' });
        assert.equal(await page.locator('[data-offline-navigation]').count(), 0, 'the chat page, not the stub');
        await page.waitForSelector('.auth-session-recovery-overlay, #authSessionBootstrapError', { state: 'visible' });
        await shot(page, 'offline-chat');

        await page.goto(`${baseUrl}/profile?tab=myday`, { waitUntil: 'domcontentloaded' });
        const stub = page.locator('body[data-offline-navigation="true"] main');
        assert.doesNotMatch(await stub.innerText(), /profile|маршрут/i, 'no technical address');
        assert.ok(await page.locator('#offlineChatLink').isVisible(), 'the app goes back to the chat');
        assert.equal(await page.locator('#offlineHomeLink').isVisible(), false, 'and not into the CRM');
        for (const height of await stub.locator('a:visible, button').evaluateAll((els) => els.map((el) => el.offsetHeight))) assert.ok(height >= 44);
        await shot(page, 'offline-page-app');
        await page.click('#offlineChatLink');
        await page.waitForURL(`${baseUrl}/chat`);
        assert.equal(await page.locator('[data-offline-navigation]').count(), 0);

        // A CRM window has no chat app marker.
        const crm = await context.newPage();
        await crm.goto(`${baseUrl}/customers`, { waitUntil: 'domcontentloaded' });
        assert.ok(await crm.locator('#offlineHomeLink').isVisible());
        assert.equal(await crm.locator('#offlineChatLink').isVisible(), false);
        await shot(crm, 'offline-page-crm');
        await context.close();
        console.log('Chat offline smoke passed.');
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
