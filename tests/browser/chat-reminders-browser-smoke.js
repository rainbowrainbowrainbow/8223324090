#!/usr/bin/env node
'use strict';

// Browser smoke: «Робочий час компанії» in the CRM settings keeps its values after a reload, and the
// reminders bar works in a chat, on four widths. The API is answered from fixtures.

const assert = require('node:assert/strict');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke');

const PAGES = ['/', '/chat'];
const USER = {
    id: 908, username: 'hours.qa', name: 'Hours QA', role: 'director', businessContexts: ['event_genix'],
    defaultBusinessContext: 'event_genix', activeBusinessContext: 'event_genix', pageAllowlist: PAGES
};
const snapshot = buildCapabilitySnapshot(USER);
const PERMISSIONS = {
    role: USER.role, roles: [USER.role], pageAllowlist: PAGES, actionAllowlist: [], actionDenylist: [],
    pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
};
const FIELDS = '#settingsWeekdayStart, #settingsWeekdayEnd, #settingsWeekendStart, #settingsWeekendEnd';
const json = (route, payload) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });

async function checkFits(page, selector, label) {
    const result = await page.evaluate((target) => {
        const limit = document.documentElement.clientWidth;
        const outside = [...document.querySelectorAll(`${target}, ${target} *`)]
            .filter((el) => el.getClientRects().length)
            .filter((el) => { const box = el.getBoundingClientRect(); return box.left < -1 || box.right > limit + 1; })
            .map((el) => el.id || el.className || el.tagName);
        const small = [...document.querySelectorAll(`${target} button, ${target} input`)]
            .filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.id || el.className);
        return { scroll: document.documentElement.scrollWidth - window.innerWidth, outside, small };
    }, selector);
    assert.ok(result.scroll <= 0, `${label}: no horizontal scroll`);
    assert.deepEqual(result.outside, [], `${label}: nothing leaves the screen`);
    assert.deepEqual(result.small, [], `${label}: controls are at least 44px high`);
}

async function check(browser, baseUrl, width) {
    const { context, page, state } = await openContext(browser, baseUrl, { viewport: { width, height: 900 } });
    await context.addInitScript((user) => localStorage.setItem('pzp_current_user', JSON.stringify(user)), { ...USER, permissions: PERMISSIONS });
    await context.route('**/api/auth/verify', (route) => json(route, { user: USER }));
    await context.route('**/api/auth/permissions', (route) => json(route, PERMISSIONS));
    let saved = { weekday: { start: '12:00', end: '20:00' }, weekend: { start: '10:00', end: '20:00' } };
    await context.route('**/api/settings/company-working-hours', (route) => {
        if (route.request().method() === 'PUT') saved = JSON.parse(route.request().postData());
        return json(route, saved);
    });
    let reminders = [
        { taskId: 1, messageId: 11, seq: 1, remindAt: new Date(Date.now() - 600000).toISOString(), available: true, text: 'Уточнити в клієнтки кількість дітей і чи потрібен окремий стіл для батьків' },
        { taskId: 2, messageId: 12, seq: 2, remindAt: new Date(Date.now() + 7 * 86400000).toISOString(), available: false, text: '' }
    ];
    await context.route(/\/api\/chat\/channels\/\d+\/reminders$/, (route) => json(route, reminders));
    await context.route('**/api/tasks/1/complete', (route) => { reminders = reminders.slice(1); return json(route, { success: true }); });

    const values = () => page.$$eval(FIELDS, (els) => els.map((el) => el.value));
    const openSettings = async () => {
        await page.goto(`${baseUrl}/?settings=open`, { waitUntil: 'load' });
        await page.waitForFunction(() => document.getElementById('settingsWeekdayStart')?.value
            && !document.getElementById('settingsModal').classList.contains('hidden'));
    };
    await openSettings();
    assert.deepEqual(await values(), ['12:00', '20:00', '10:00', '20:00']);
    await page.fill('#settingsWeekdayStart', '09:30');
    await page.fill('#settingsWeekendEnd', '18:00');
    await page.click('#settingsWorkingHoursSave');
    await page.getByText('Робочий час збережено').first().waitFor();
    await openSettings();
    assert.deepEqual(await values(), ['09:30', '20:00', '10:00', '18:00'], `${width}: saved hours survive a reload`);
    await page.locator('#settingsWorkingHoursSection').scrollIntoViewIfNeeded();
    await checkFits(page, '#settingsWorkingHoursSection', `settings ${width}`);
    await shot(page, `working-hours-${width}`);

    await page.goto(`${baseUrl}/chat`, { waitUntil: 'load' });
    await page.waitForSelector('#chatInput:not([disabled])');
    const chosen = await page.locator('#chatRemindersBar').count();
    if (!chosen) {
        const toggle = page.locator('#chatToggleSidebar');
        if (await toggle.isVisible()) await toggle.click();
        await page.locator('#chatChannelsList .chat-channel-item').first().click();
    }
    await page.waitForSelector('#chatRemindersBar[open] .chat-reminder-done');
    await page.waitForTimeout(400);
    await checkFits(page, '#chatRemindersBar', `reminders ${width}`);
    await shot(page, `reminders-${width}`);
    await page.click('#chatRemindersBar .chat-reminder-done');
    await page.waitForFunction(() => /Нагадування: 1 · найближче/.test(document.getElementById('chatRemindersBar').textContent));
    assert.deepEqual(state.errors, [], `${width}: no page errors`);
    await context.close();
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch();
    try {
        for (const width of [1920, 1024, 390, 320]) {
            await check(browser, baseUrl, width);
            console.log(`ok ${width}`);
        }
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
