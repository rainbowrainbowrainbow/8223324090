'use strict';

// Real app, disposable database: «Дорожня карта» in the profile menu, uploading a file and stepping back.
// Run: npm run test:browser:roadmap:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { openProfileMenu, setTheme } = require('../helpers/sidebar-shell');
const { requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.ROADMAP_SHOT_DIR || path.resolve(__dirname, '../../output/roadmap');
const SIZES = [
    { name: 'phone-390', viewport: { width: 390, height: 844 }, mobile: true },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, mobile: false }
];
const STATUSES = ['done', 'release', 'progress', 'planned', 'owner', 'idea', 'paused'];
const roadmap = name => JSON.stringify({
    updated: '2026-12-28', version: '0.0.1',
    sections: ['Перший розділ', 'Другий розділ', 'Третій розділ'].map((title, index) => ({
        id: `part-${index + 1}`, title,
        items: STATUSES.map((status, position) => ({ title: `${name} ${position + 1}`, text: 'Вигаданий опис пункту для перевірки.', status }))
    }))
});
const asFile = text => ({ name: 'dorozhnia-karta.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });

async function openPage(browser, f, actor, { viewport, mobile }) {
    const context = await browser.newContext({ locale: 'uk-UA', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
    await context.addInitScript(({ token, user }) => {
        localStorage.setItem('pzp_token', token);
        localStorage.setItem('pzp_access_token', token);
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_crm_business_context_user', String(user.id));
    }, { token: actor.token, user: actor.user });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.errors = [];
    page.on('pageerror', error => page.errors.push(error.message));
    await page.goto(f.origin + '/tasks', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('shell-ready')
        && window.__crmBusinessNavigationPending !== true && document.getElementById('sidebarIdentityName')?.textContent);
    return page;
}

async function openRoadmap(page) {
    await openProfileMenu(page);
    await page.locator('[data-sidebar-menu="roadmap"]').click();
    await page.locator('#roadmap .rm-top').waitFor();
}

async function upload(page, text) {
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#roadmap [data-tool="upload"]').click();
    await (await chooser).setFiles(asFile(text));
}

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(['director', 'animator']);
    const browser = await requirePlaywright().chromium.launch({ headless: true });
    try {
        for (const size of SIZES) {
            const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, `${size.name}-${name}.png`) });
            await f.db.query("DELETE FROM settings WHERE key = 'product-roadmap:v1'");
            const page = await openPage(browser, f, f.root, size);
            const address = page.url();
            for (const theme of ['light', 'dark']) {
                await setTheme(page, theme);
                await openProfileMenu(page);
                await page.locator('[data-sidebar-menu="roadmap"]').waitFor({ state: 'visible' });
                await page.waitForTimeout(400);
                await shot(page, `menu-${theme}`);
                await page.keyboard.press('Escape');
            }

            await openRoadmap(page);
            await page.locator('#roadmap .rm-empty').getByText('Карти в CRM ще немає').waitFor();
            await page.waitForTimeout(400);
            await shot(page, 'empty');
            await upload(page, 'просто текст');
            await page.getByText('Це не файл дорожньої карти.').waitFor();
            await upload(page, roadmap('Стара'));
            await page.getByText('Карту оновлено.').waitFor();
            await upload(page, roadmap('Нова'));
            await page.locator('.rm-item h4').getByText('Нова 1', { exact: true }).first().waitFor();
            await page.locator('[data-tool="restore"]').click();
            await page.locator('.rm-item h4').getByText('Стара 1', { exact: true }).first().waitFor();
            await page.waitForTimeout(1100);
            await shot(page, 'map');
            const fits = () => page.evaluate(() => {
                const map = document.getElementById('roadmap');
                return map.scrollWidth <= map.clientWidth
                    && [...map.querySelectorAll('.rm-item, .rm-sheet-head, .rm-nav-item')].every(node => node.scrollWidth <= node.clientWidth + 1);
            });
            assert.ok(await fits(), 'no sideways scrolling');

            const huge = JSON.parse(roadmap('Велика'));
            huge.extra = 'ї'.repeat(600 * 1024);
            await upload(page, JSON.stringify(huge));
            await page.getByText('Файл завеликий: карта має бути до 1 МБ.').waitFor();
            await page.waitForTimeout(300);
            await page.locator('.rm-tool-note').scrollIntoViewIfNeeded();
            await shot(page, 'too-large');
            const long = JSON.parse(roadmap('Довга'));
            long.sections[0].title = 'Д'.repeat(80);
            long.sections[0].items[0].title = 'Щ'.repeat(120);
            long.sections[0].items[0].text = 'ж'.repeat(300);
            await upload(page, JSON.stringify(long));
            await page.getByText('Карту оновлено.').waitFor();
            await page.locator('.rm-sheet').first().scrollIntoViewIfNeeded();
            await page.evaluate(() => { document.querySelector('.rm-sheet').scrollIntoView(); });
            await page.waitForTimeout(1100);
            await shot(page, 'long-word');
            assert.ok(await fits(), 'a very long word does not widen the map');

            // Back closes only the roadmap; the page stays, and the next opening works the same.
            for (const close of [() => page.goBack(), () => page.locator('.rm-close').click(), () => page.keyboard.press('Escape')]) {
                if (!await page.locator('#roadmap').count()) await openRoadmap(page);
                await page.locator('#roadmap .rm-sheet').first().waitFor();
                await close();
                await page.locator('#roadmap').waitFor({ state: 'detached' });
                await page.waitForTimeout(300);
                assert.equal(page.url(), address);
                assert.equal(await page.evaluate(() => [...document.body.children].some(node => node.inert && !node.hidden && node.id !== 'sidebarNav')), false);
            }
            assert.deepEqual(page.errors, []);
            await page.context().close();

            for (const actor of f.actors) {
                const other = await openPage(browser, f, actor, size);
                await openProfileMenu(other);
                assert.equal(await other.locator('[data-sidebar-menu="roadmap"]').isVisible(), false);
                await other.context().close();
                for (const [method, route] of [['GET', '/api/roadmap'], ['PUT', '/api/roadmap'], ['POST', '/api/roadmap/restore'], ['GET', '/api/settings/product-roadmap:v1']]) {
                    assert.equal((await f.api(actor, method, route, method === 'PUT' ? JSON.parse(roadmap('Чужа')) : undefined)).status, 403, route);
                }
            }
            console.log(`PASS ${size.name}`);
        }
        assert.equal((await fetch(f.origin + '/api/roadmap')).status, 401);
        console.log('PASS other roles and a signed-out person are refused');
    } finally {
        await browser.close();
        await f.db.end();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
