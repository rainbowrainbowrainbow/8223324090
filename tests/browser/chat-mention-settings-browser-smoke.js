#!/usr/bin/env node
'use strict';

// Browser smoke for «Згадки через @» in the chat settings: the saved intervals come back after a
// reload and the section fits four widths. The API is answered from fixtures.

const assert = require('node:assert/strict');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke');

const PAGES = ['/chat', '/chat-settings', '/'];
const USER = {
    id: 907, username: 'mention.qa', name: 'Mention QA', role: 'director', businessContexts: ['event_genix'],
    defaultBusinessContext: 'event_genix', activeBusinessContext: 'event_genix', pageAllowlist: PAGES
};
const snapshot = buildCapabilitySnapshot(USER);
const PERMISSIONS = {
    role: USER.role, roles: [USER.role], pageAllowlist: PAGES, actionAllowlist: [], actionDenylist: [],
    pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
};
const json = (route, payload) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });

async function check(browser, baseUrl, width) {
    const { context, page, state } = await openContext(browser, baseUrl, { viewport: { width, height: 900 } });
    await context.addInitScript(() => { window.TELEGRAM_WORK_ENABLED = true; });
    await context.addInitScript((user) => localStorage.setItem('pzp_current_user', JSON.stringify(user)), { ...USER, permissions: PERMISSIONS });
    await context.route('**/api/auth/verify', (route) => json(route, { user: USER }));
    await context.route('**/api/auth/permissions', (route) => json(route, PERMISSIONS));
    let saved = { repeatMinutes: 5, telegramMinutes: 45 };
    await context.route('**/api/settings/chat-mention-ladder', (route) => {
        if (route.request().method() === 'PUT') saved = JSON.parse(route.request().postData());
        return json(route, saved);
    });
    const values = () => page.$$eval('#chatMentionRepeat, #chatMentionTelegram', (els) => els.map((el) => el.value));
    const open = async () => {
        await page.goto(`${baseUrl}/chat-settings`, { waitUntil: 'load' });
        await page.waitForFunction(() => !document.getElementById('chatMentionSaveBtn').disabled
            && document.getElementById('chatMentionTelegram').value !== '0');
    };
    await open();
    assert.deepEqual(await values(), ['5', '45'], `${width}: a value outside the list is shown as saved`);
    await page.selectOption('#chatMentionRepeat', '3');
    await page.selectOption('#chatMentionTelegram', '15');
    await page.click('#chatMentionSaveBtn');
    await page.getByText('Налаштування згадок збережено').first().waitFor();
    assert.deepEqual(saved, { repeatMinutes: 3, telegramMinutes: 15 });
    await open();
    assert.deepEqual(await values(), ['3', '15'], `${width}: saved values survive a reload`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${width}: no horizontal scroll`);
    await page.locator('#chatMentionSaveBtn').scrollIntoViewIfNeeded();
    await shot(page, `mention-settings-${width}`);
    assert.deepEqual(state.errors, [], `${width}: no page errors`);
    await context.close();
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch();
    try {
        await Promise.all([1920, 1024, 390, 320].map(async (width) => {
            await check(browser, baseUrl, width);
            console.log(`ok ${width}`);
        }));
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
