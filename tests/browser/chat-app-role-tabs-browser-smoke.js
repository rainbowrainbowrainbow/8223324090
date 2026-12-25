#!/usr/bin/env node
'use strict';

// Browser smoke for the tabs of the "Genix Чат" app: every role with a set of its own at 390px
// in both themes, a page of the CRM opened from a tab, and the way back.
// All API calls are answered from fixtures: nothing here talks to a real chat or person.

const assert = require('node:assert/strict');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { projectKitchenQueue } = require('../../services/kitchenQueue');
const { TABS, ROLE_TABS, tabsForRole } = require('../../js/chat-app-mode');
const { BUSINESS_PROFILE, PHONE, UA, USER, createStaticServer, openContext, requirePlaywright, shot } = require('./chat-app-install-browser-smoke');

const MODULES = ['chat', 'timeline', 'leads', 'omni', 'finance', 'hr', 'staff', 'tasks', 'sound', 'art', 'warehouse', 'dashboard', 'customers',
    'certificates', 'programs', 'products', 'training', 'graduation', 'center', 'afisha', 'checkin', 'reports', 'analytics', 'designs', 'content'];
const businessProfile = {
    ...BUSINESS_PROFILE,
    businesses: [{ ...BUSINESS_PROFILE.businesses[0], gamificationAvailable: false, modules: { enabled: Object.fromEntries(MODULES.map((id) => [id, true])) } }]
};
// The park has the game switched off: the server sends these pages to My Day, so they get no tab.
const GAME_TABS = ['room', 'shop', 'game', 'quiz'];
const visibleTabs = (role) => tabsForRole(role).filter((key) => !GAME_TABS.includes(key));
// Roles with the same set look the same, so one of them is enough.
const ROLES = Object.keys(ROLE_TABS).filter((role, i, all) => all.findIndex((other) => ROLE_TABS[other] === ROLE_TABS[role]) === i);

function person(role) {
    const user = { ...USER, role, name: 'Оля Тестова', pageAllowlist: [] };
    const { pages, actions, decisions, catalog } = buildCapabilitySnapshot(user);
    const permissions = {
        role, roles: [role], pageAllowlist: [], actionAllowlist: [], actionDenylist: [],
        pages, actions, capabilities: decisions, capabilityCatalog: catalog
    };
    return { user, permissions, businessProfile };
}

/** The app opened by this role, with an employee record: without one there is no salary. */
async function openApp(browser, baseUrl, role) {
    const who = person(role);
    const opened = await openContext(browser, baseUrl, { ...PHONE, ...who, userAgent: UA.android, standalone: true });
    await opened.context.route(/\/api\/auth\/profile(\?|$)/, (route) => route.fulfill({ json: { user: who.user, staffProfile: { id: 41, name: who.user.name } } }));
    return opened;
}

// The queue as the server gives it to a person who only reads it: no booking ids, no versions.
const SERVINGS = projectKitchenQueue([{ id: 'BK-1', version: 'v1', room: 'Рок', extra_data: { bookingPackage: { menuPositions: [
    { id: 'm1', title: 'Піца', quantity: 2, servingTime: '13:15' }, { id: 'm2', title: 'Торт', quantity: 1, servingTime: '14:00' }
] } } }]).map(({ bookingId, version, ...serving }) => serving);

const readTabs = (page) => page.$$eval('#chatAppTabs a', (els) => els.map((el) => el.dataset.tab));

async function assertBar(page, label) {
    const bar = await page.evaluate(() => {
        const row = document.querySelector('.chat-app-tabs-row');
        const box = row.getBoundingClientRect();
        const active = row.querySelector('[aria-current]')?.getBoundingClientRect();
        return {
            pageScroll: document.documentElement.scrollWidth - window.innerWidth,
            tall: [...row.children].every((el) => el.getBoundingClientRect().height >= 44),
            whole: [...row.children].every((el) => el.firstElementChild && el.lastElementChild.scrollWidth <= el.clientWidth + 1),
            activeSeen: !active || (active.left >= box.left - 1 && active.right <= box.right + 1),
            below: document.querySelector('.header').getBoundingClientRect().bottom >= box.bottom - 1,
            scrolls: row.scrollWidth > row.clientWidth + 1,
            seen: [...row.children].filter((el) => el.getBoundingClientRect().right <= box.right + 1).length
        };
    });
    assert.ok(bar.pageScroll <= 1, `${label}: no sideways page scroll ${JSON.stringify(bar)}`);
    assert.ok(bar.tall && bar.whole && bar.activeSeen && bar.below, `${label}: ${JSON.stringify(bar)}`);
    return bar;
}

async function theme(page, name) {
    await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
        document.body.classList.toggle('dark-mode', value === 'dark');
    }, name);
}

async function checkRole(browser, baseUrl, role) {
    const { context, page, state } = await openApp(browser, baseUrl, role);
    try {
        await page.goto(`${baseUrl}/chat?source=chat-app`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        const wanted = visibleTabs(role);
        await page.waitForFunction((count) => document.querySelectorAll('#chatAppTabs a').length === count, wanted.length, { polling: 100 })
            .catch(async () => assert.deepEqual(await readTabs(page), wanted, `${role}: tabs`));
        assert.deepEqual(await readTabs(page), wanted, `${role}: tabs`);
        await page.waitForTimeout(500);
        for (const name of ['dark', 'light']) {
            await theme(page, name);
            const bar = await assertBar(page, `${role} ${name}`);
            const more = wanted.length > 10;
            assert.equal(bar.scrolls, wanted.length > 5 && !more, `${role}: scrolls only when the tabs do not fit ${JSON.stringify(bar)}`);
            if (bar.scrolls) assert.equal(bar.seen, 4, `${role}: four whole tabs and the edge of the fifth`);
            await shot(page, `role-${role}-${name}`);
            if (more) {
                await page.click('#chatAppTabs button');
                await page.waitForSelector('#chatAppMore:not([hidden])');
                await shot(page, `role-${role}-${name}-more`);
                await page.keyboard.press('Escape');
                await page.waitForSelector('#chatAppMore', { state: 'hidden' });
            }
        }
        if (wanted.length <= 10) {
            await page.click(`#chatAppTabs a[data-tab="salary"]`);
            await page.waitForURL(/tab=salary/);
            await page.waitForSelector('#tabContent > *');
            await page.waitForTimeout(400);
            await assertBar(page, `${role} salary`);
            assert.equal(await page.locator('#chatAppTabs [aria-current]').getAttribute('data-tab'), 'salary', role);
            await theme(page, 'dark');
            await shot(page, `role-${role}-salary`);
        }
        assert.deepEqual(state.errors, [], `${role}: no script errors`);
        console.log(`ok ${role}`);
    } finally { await context.close(); }
}

/** Every page behind a tab keeps the bar and marks its own tab. */
async function checkPages(browser, baseUrl) {
    const { context, page } = await openApp(browser, baseUrl, 'creator');
    const failed = [];
    await context.route(/\/api\/kitchen-queue(\?|$)/, (route) => route.fulfill({ json: { canEdit: false, servings: SERVINGS } }));
    try {
        await page.goto(`${baseUrl}/chat?source=chat-app`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatAppMore', { state: 'attached' });
        for (const key of visibleTabs('creator')) {
            // Check-in is a page of its own without the shared scripts.
            if (key === 'checkin') continue;
            try {
                await page.goto(baseUrl + TABS[key][1], { waitUntil: 'domcontentloaded' });
                await page.waitForSelector('#chatAppTabs a', { timeout: 8000 });
                await page.waitForTimeout(1500);
                await assertBar(page, key);
                assert.equal(await page.locator('#chatAppTabs [aria-current]').getAttribute('data-tab'), key, `${key} is marked`);
                assert.equal(await page.locator('.crm-tabbar').filter({ visible: true }).count(), 0, `${key}: no second bar`);
                if (key === 'kitchen') {
                    assert.deepEqual(await page.$$eval('.queue-serving .queue-time', (els) => els.map((el) => el.textContent)), ['13:15', '14:00'], 'servings');
                    assert.equal(await page.locator('#queueList form').count(), 0, 'the creator has no time editor');
                }
            } catch (error) { failed.push(`${key}: ${page.url()}: ${error.message.split('\n')[0]}`); }
            await shot(page, `page-${key}`);
        }
        assert.deepEqual(failed, []);
    } finally { await context.close(); }
}

async function main() {
    const { chromium } = requirePlaywright();
    const { server, baseUrl } = await createStaticServer();
    const browser = await chromium.launch({ headless: true });
    const only = process.env.CHAT_APP_ROLE || '';
    try {
        for (const role of ROLES) if (!only || only === role) await checkRole(browser, baseUrl, role);
        if (!only || only === 'pages') await checkPages(browser, baseUrl);
        console.log('Chat app role tabs smoke passed.');
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
