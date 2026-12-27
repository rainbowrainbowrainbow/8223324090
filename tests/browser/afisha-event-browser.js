'use strict';

// Run with Playwright and a disposable TIMELINE_MARKETING_TEST_DATABASE_URL.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFixture } = require('../helpers/timeline-marketing-fixture');
const { requirePlaywright, routeMockedApi, businessProfilePayload, SMOKE_USER } =
    require('./timeline-room-summary-browser-smoke');

async function openAfisha(context, fixture) {
    const page = await context.newPage();
    page.setDefaultTimeout(90000);
    await routeMockedApi(page);
    await page.route('**/api/business/profile**', route => {
        const profile = businessProfilePayload();
        const timeline = profile.businessProfile.businesses[0].timeline;
        timeline.enabledModules.afisha = timeline.timelineFeatures.afisha = true;
        return route.fulfill({ json: profile });
    });
    // Use the actual list, event and material routes, with synthetic session and surrounding shell.
    await page.route(/\/api\/afisha(?:\?|$|\/(?:templates\/list|\d+))/, route => route.continue());
    await page.goto(fixture.base + '/afisha.html?month=2026-12', { waitUntil: 'domcontentloaded' });
    await page.locator('#afishaMaterialTitle').filter({ hasText: 'QA Alpha' }).waitFor();
    return page;
}

async function exercise(context, fixture, prefix, extended) {
    const page = await openAfisha(context, fixture);
    const screenshot = async (selector, name) => {
        if (process.env.AFISHA_SHOTS) await page.locator(selector).screenshot({
            path: path.join(process.env.AFISHA_SHOTS, prefix + '-' + name + '.png'), animations: 'disabled'
        });
    };
    assert.equal(await page.locator('html').getAttribute('data-theme'), prefix.split('-').at(-1));
    const select = title => page.locator('#afishaPageList [data-afisha-action=select]').filter({ hasText: title }).click();
    const button = page.locator('#afishaMaterialSubmitBtn');
    const name = page.locator('#afishaMaterialName');
    const type = page.locator('#afishaFilterType');
    const date = page.locator('#afishaFilterDate');
    const kind = page.locator('#afishaMaterialKind');
    const file = page.locator('#afishaMaterialFile');
    const description = page.locator('#afishaMaterialDescription');
    const link = page.locator('#afishaMaterialUrl');
    console.log('START', prefix);
    await name.fill('Alpha draft');
    await description.fill('Alpha only');
    await kind.selectOption('link');
    await link.fill('https://example.org/alpha');
    await select('QA Beta');
    await screenshot('.afisha-materials-card', 'switch');
    assert.equal(await name.inputValue(), '');
    assert.equal(await description.inputValue(), '');
    assert.equal(await link.inputValue(), '');
    assert.equal(await kind.inputValue(), 'note');
    await name.fill('Beta draft');
    await kind.selectOption('file');
    await file.setInputFiles({ name: 'beta.txt', mimeType: 'text/plain', buffer: Buffer.from('QA Beta') });
    await type.selectOption('greeting');
    await screenshot('.afisha-materials-card', 'empty');
    assert.equal(await button.isDisabled(), true);
    assert.equal(await page.locator('#afishaMaterialForm :enabled').count(), 0);
    assert.equal(await page.locator('#afishaPageList [data-afisha-id]').count(), 0);
    await type.selectOption('all');
    await date.fill('2026-12-02');
    assert.equal(await button.isDisabled(), true);
    await date.fill('2026-12-01');
    assert.equal(await name.inputValue(), 'Alpha draft');
    assert.equal(await file.evaluate(el => el.files.length), 0);
    assert.equal(await description.inputValue(), 'Alpha only');
    assert.equal(await link.inputValue(), 'https://example.org/alpha');
    await select('QA Beta');
    assert.equal(await file.evaluate(el => el.files[0].name), 'beta.txt');
    assert.equal(await name.inputValue(), 'Beta draft');
    await select('QA Alpha');

    if (extended) {
        const other = await openAfisha(context, fixture);
        const otherName = other.locator('#afishaMaterialName');
        assert.equal(await otherName.inputValue(), '');
        await otherName.fill('Separate tab');
        const pending = page.waitForRequest(req => req.method() === 'POST' && req.url().includes('/materials'));
        const release = Promise.withResolvers();
        await page.route('**/api/afisha/*/materials', async route => {
            if (route.request().method() !== 'POST') return route.fallback();
            await release.promise;
            await route.continue();
        });
        await button.click();
        await pending;
        await select('QA Beta');
        await name.fill('Beta revised');
        const completed = page.waitForResponse(res => res.request().method() === 'GET' && res.url().endsWith('/materials'));
        release.resolve();
        await completed;
        assert.equal(await name.inputValue(), 'Beta revised');
        assert.equal(await otherName.inputValue(), 'Separate tab');
        await other.close();
        console.log('PASS delayed save + tab', prefix);
        await select('QA Alpha');
        await page.locator('#afishaMaterialList').getByText('Alpha draft', { exact: true }).first().waitFor();
        assert.equal(await name.inputValue(), '');
        const stored = await fixture.pool.query('SELECT a.title FROM afisha_event_materials m JOIN afisha a ON a.id=m.event_id WHERE m.title=$1', ['Alpha draft']);
        assert.ok(stored.rows.length && stored.rows.every(row => row.title === 'QA Alpha'));
        await name.fill('Keep this');
        await page.route('**/api/afisha/*/materials', route => route.fulfill({ status: 503, json: { error: 'Fixture' } }), { times: 1 });
        await button.click();
        await page.waitForFunction(() => !document.querySelector('#afishaMaterialSubmitBtn').disabled);
        assert.equal(await name.inputValue(), 'Keep this');
        await page.locator('#afishaMonthNext').click();
        await page.waitForFunction(() => document.querySelector('#afishaMaterialSubmitBtn').disabled);
        await page.locator('#afishaMonthPrev').click();
        await select('QA Beta');
        assert.equal(await name.inputValue(), 'Beta revised');
    }
    const submit = page.locator('#afishaPageSubmitBtn');
    const title = page.locator('#afishaPageTitle');
    const duration = page.locator('#afishaPageDuration');
    const time = page.locator('#afishaPageTime');
    const writes = [];
    page.on('request', req => {
        if (/\/api\/afisha(\/\d+)?$/.test(req.url()) && ['POST', 'PUT'].includes(req.method())) writes.push(req.method());
    });
    await page.locator('#afishaPageDate').fill('2026-12-01');
    await title.fill('    ');
    await submit.click();
    const validTitle = 'QA ' + prefix;
    await title.fill(validTitle);
    for (const value of ['-15', '0', '']) {
        await duration.fill(value);
        await submit.click();
    }
    await duration.fill('30');
    await time.fill('23:45');
    await submit.click();
    await screenshot('#afishaPageForm', 'bounds');
    assert.equal(await title.inputValue(), validTitle);
    assert.deepEqual(writes, []);
    await time.fill('13:00');
    await submit.click();
    const row = page.locator('#afishaPageList [data-afisha-id]').filter({ hasText: validTitle });
    await row.locator('[data-afisha-action=edit]').click();
    await duration.fill('0');
    await submit.click();
    await duration.fill('45');
    await title.fill(validTitle + ' edited');
    await submit.click();
    await row.filter({ hasText: 'edited' }).waitFor();
    assert.deepEqual(writes, ['POST', 'PUT']);
    await page.locator('#afishaPageType').selectOption('greeting');
    assert.equal(await duration.isDisabled(), true);
    assert.equal(await duration.inputValue(), '15');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    console.log('PASS', prefix);
}

async function run() {
    const fixture = await createFixture();
    try {
        await fixture.pool.query("ALTER TABLE afisha_templates ADD COLUMN created_at timestamp; " +
            "CREATE TABLE staff (id int, name text); ALTER TABLE staff_substitutions ADD COLUMN staff_id int; " +
            "INSERT INTO afisha (date,time,title,duration,type) VALUES " +
            "('2026-12-01','10:00','QA Alpha',60,'event'),('2026-12-01','11:00','QA Beta',45,'regular')");
        for (const engine of ['chromium', 'webkit']) {
            const browser = await requirePlaywright()[engine].launch();
            try {
                for (const [width, height] of [[1440, 960], [320, 640], [390, 844], [844, 390]]) {
                    for (const theme of ['light', 'dark']) {
                        const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block',
                            hasTouch: width < 1000, timezoneId: 'Europe/Kyiv', colorScheme: theme });
                        await context.route('**/*', route => new URL(route.request().url()).origin === fixture.base
                            ? route.continue() : route.abort());
                        await context.addInitScript(({ user, theme }) => {
                            localStorage.setItem('pzp_token', 'fixture');
                            localStorage.setItem('pzp_access_token', 'fixture');
                            localStorage.setItem('pzp_current_user', JSON.stringify(user));
                            localStorage.setItem('pzp_dark_mode', String(theme === 'dark'));
                            localStorage.setItem('pzp_crm_business_context', 'event_genix');
                            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
                        }, { user: SMOKE_USER, theme });
                        try {
                            await exercise(context, fixture, [engine, width, theme].join('-'), width === 1440 && theme === 'light');
                        } finally { await context.close(); }
                    }
                }
            } finally { await browser.close(); }
        }
    } finally { await fixture.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
