'use strict';

// Run from the repository root with Playwright available. No CRM login or network required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { chromium, webkit } = require('playwright');

const origin = 'https://leads.test';
const html = fs.readFileSync('leads.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

for (const engine of [chromium, webkit]) {
    test(engine.name() + ' keeps the leads view buttons reachable on narrow screens', async t => {
        const browser = await engine.launch();
        t.after(() => browser.close());
        const page = await browser.newPage({ hasTouch: true, isMobile: true, serviceWorkers: 'block' });
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/sales-funnel') return route.fulfill({ contentType: 'text/html', body: html });
            if (!/^\/css\/[\w.-]+\.css$/.test(url.pathname)) return route.abort();
            return route.fulfill({ path: path.resolve(url.pathname.slice(1)), contentType: 'text/css' });
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(origin + '/sales-funnel');
        const toolbar = page.locator('.leads-toolbar-main');
        const buttons = toolbar.getByRole('group', { name: 'Вигляд' }).getByRole('button');
        for (const width of [390, 320, 360, 720, 721, 1440]) {
            await page.setViewportSize({ width, height: 844 });
            assert.equal(await buttons.count(), 2, 'Missing switch at ' + width);
            const boxes = await toolbar.evaluate(el => [...el.querySelectorAll('input,button')]
                .map(n => n.getBoundingClientRect()).filter(r => r.width > 0).map(r => r.toJSON()));
            assert.equal(boxes.length, 4);
            for (const [i, a] of boxes.entries()) {
                assert.ok(a.left >= 0 && a.right <= width + 1, 'Clipped control at ' + width);
                for (const b of boxes.slice(i + 1)) {
                    assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
                        'Overlapping controls at ' + width);
                }
            }
            for (const button of await buttons.all()) {
                const box = await button.boundingBox();
                const touch = width <= 768 ? 44 : 40;
                assert.ok(box.width >= 44 && box.height >= touch);
                assert.ok(await button.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
                await button.tap({ timeout: 5000 });
            }
            if (process.env.LEADS_LAYOUT_EVIDENCE) {
                await page.locator('.leads-toolbar').screenshot({ path: path.join(process.env.LEADS_LAYOUT_EVIDENCE,
                    engine.name() + '-' + width + '.png'), animations: 'disabled' });
            }
        }
    });
}
