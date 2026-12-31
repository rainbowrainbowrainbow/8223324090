'use strict';

// Real app, disposable database, invented dishes. The owner chooses in the product card which parts of a dish are sold;
// a manager types «0,5» in the menu of a booking and sees at once why it does not fit, or saves the half.
// Run: npm run test:browser:menu-portions:isolated. docs/specs/menu-portions.md

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT } = require('../helpers/banquet-party-fixture');
const requirePlaywright = require('../helpers/playwright');
const { waitForQuietTimeline } = require('../helpers/browser-smoke-sync');

const OUTPUT = process.env.MENU_PORTIONS_SHOT_DIR || path.resolve(__dirname, '../../output/menu-portions');
const SCALE = Number(process.env.MENU_PORTIONS_SHOT_SCALE) || 1;
const SIZES = [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844, touch: true }];

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const app = await createParkWorkFixture(['manager']);
    const { db, suffix } = app;
    const [manager] = app.actors;
    // The kitchen section of a booking is there in the access mode that the park has today.
    await db.query(`UPDATE businesses SET modules = modules || '["programs"]', access_mode = 'compatibility' WHERE id = $1`, [app.park.id]);
    const { party } = await createBanquetParties(app, manager);
    const browser = await requirePlaywright().chromium.launch({ headless: true });

    let dishes = 0;
    async function dish(name, price, fields = {}) {
        dishes += 1;
        const title = `${name} ${suffix.slice(0, 4)}`;
        const answer = await app.api(app.root, 'POST', '/api/products', { code: `QA${suffix.slice(0, 6)}${dishes}`, timelineCode: `Q${dishes}`,
            label: title, name: title, category: 'menu', domain: 'kitchen', kitchenType: 'menu', menuSection: 'Піца', servingUnit: 'порція',
            duration: 0, hosts: 0, price, ...fields }, CONTEXT);
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        return answer.data;
    }

    async function open(actor, size, theme = 'light') {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block', deviceScaleFactor: SCALE,
            viewport: { width: size.width, height: size.height }, hasTouch: Boolean(size.touch), isMobile: Boolean(size.touch) });
        context.setDefaultTimeout(15000);
        await context.route(url => url.origin !== app.origin && url.protocol.startsWith('http'), route => route.abort());
        await context.addInitScript(({ token, user, dark }) => {
            for (const [key, value] of Object.entries({ pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user),
                pzp_crm_business_context: 'event_genix', pzp_crm_business_context_user: String(user.id), pzp_dark_mode: String(dark) })) localStorage.setItem(key, value);
        }, { token: actor.token, user: actor.user, dark: theme === 'dark' });
        const page = await context.newPage();
        page.press = locator => (size.touch ? locator.tap() : locator.click());
        // A tap of the emulator scrolls even the frames that a finger cannot: put them back before a picture.
        page.shot = async name => {
            await page.evaluate(() => {
                document.getElementById('bookingMenuCatalogPanel')?.scrollTo(0, 0);
                document.getElementById('bookingMenuCatalogList')?.scrollTo({ left: 0 });
            });
            await page.waitForTimeout(350);
            await page.screenshot({ path: path.join(OUTPUT, `${name}-${size.name}${theme === 'dark' ? '-dark' : ''}.png`) });
        };
        page.errors = [];
        page.on('pageerror', error => page.errors.push(error.message));
        return page;
    }
    const noSidewaysScroll = async page => assert.ok(await page.evaluate(() =>
        document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'the page does not scroll sideways');

    let shown = '';
    async function openCard(page, product) {
        await page.goto(`${app.origin}/programs?open=${product.id}`, { waitUntil: 'load' });
        const details = page.locator('dialog.kitchen-menu-details-dialog[open]');
        await details.waitFor();
        shown = await details.innerText();
        await page.press(details.locator('button[aria-label^="Закрити"]').first());
        const card = page.locator(`.kitchen-product-card[data-id="${product.id}"]`);
        await page.press(card.locator('.product-tools > summary'));
        await page.press(card.getByRole('button', { name: 'Редагувати' }));
        await page.locator('#pf-portion-step').waitFor();
        await page.waitForFunction(name => document.getElementById('pf-name').value === name && !menuProductEditorSession?.loading, product.name);
        await page.locator('#pf-portion-step').scrollIntoViewIfNeeded();
    }
    const hintOf = page => page.locator('#pf-portion-hint').innerText();

    async function productCard(size, theme) {
        const product = await dish(`Картка${size.name}${theme[0]}`, 25);
        const page = await open(app.root, size, theme);
        await openCard(page, product);
        const step = page.locator('#pf-portion-step');
        assert.match(shown, /лише цілі/);
        assert.equal(await step.inputValue(), '1');
        assert.equal(await hintOf(page), '');
        await step.selectOption('0.5');
        assert.match(await hintOf(page), /0,5, коштує 12,50? ₴.*копійках не збережеться/s);
        await page.shot('card-kopecks');
        await page.locator('#pf-price').fill('360');
        assert.match(await hintOf(page), /^Найменша кількість, 0,5, коштує 180 ₴\.$/);
        await step.scrollIntoViewIfNeeded();
        await page.shot('card-half');
        await noSidewaysScroll(page);
        const answered = page.waitForResponse(answer => answer.request().method() === 'PUT' && answer.url().includes(`/api/products/${product.id}`));
        await page.press(page.locator('#saveProductBtn'));
        const answer = await answered;
        assert.equal(answer.status(), 200, await answer.text());
        await openCard(page, product);
        assert.match(shown, /можна половинки/);
        assert.equal(await page.locator('#pf-portion-step').inputValue(), '0.5');
        assert.deepEqual(page.errors, []);
        await page.context().close();
    }

    /** Goods by weight: the unit alone brings the step, a choice of a person stays. */
    async function weighedCard(size, theme) {
        const product = await dish(`Вага${size.name}${theme[0]}`, 100);
        const page = await open(app.root, size, theme);
        const step = page.locator('#pf-portion-step');
        const unit = page.locator('#pf-serving-unit');
        const saveCard = async (method, product) => {
            const answered = page.waitForResponse(answer => answer.request().method() === method && /\/api\/products(\/|$)/.test(new URL(answer.url()).pathname));
            await page.press(page.locator('#saveProductBtn'));
            const answer = await answered;
            assert.ok(answer.ok(), await answer.text());
            return (await db.query('SELECT portion_step::float8 AS step FROM products WHERE name = $1', [product])).rows[0].step;
        };
        await openCard(page, product);
        await unit.fill('100 грам');
        assert.equal(await step.inputValue(), '0.1');
        await page.shot('card-weight');
        await unit.fill('порція');
        assert.equal(await step.inputValue(), '1');
        await step.selectOption('0.5');
        await unit.fill('100 г');
        assert.equal(await step.inputValue(), '0.5', 'the choice of a person stays');
        await step.selectOption('0.1');
        assert.equal(await saveCard('PUT', product.name), 0.1);

        await page.press(page.locator('#addProductBtn'));
        await page.waitForFunction(() => document.getElementById('pf-name').value === '' && !menuProductEditorSession?.loading);
        assert.equal(await step.inputValue(), '1', 'the choice made for another card does not stay');
        const title = `Новий на вагу ${size.name}${theme[0]} ${suffix.slice(0, 4)}`;
        await page.locator('#pf-name').fill(title);
        await page.locator('#pf-menu-section').fill('Піца');
        await page.locator('#pf-price').fill('100');
        await unit.fill('за 100 г');
        await page.locator('[data-menu-form-group="additional"]').evaluate(group => { group.open = true; });
        await page.locator('#pf-code').fill(`QAN${size.name}${theme[0]}`);
        await page.locator('#pf-timeline-code').fill(`N${size.name}${theme[0]}`.slice(0, 6));
        assert.equal(await saveCard('POST', title), 0.1);
        assert.deepEqual(page.errors, []);
        await page.context().close();
    }

    async function kitchenForm(page, event) {
        await page.goto(`${app.origin}/?date=${event.date}&timelineView=rooms`, { waitUntil: 'load' });
        await page.locator('#timelineLines .booking-block').first().waitFor({ state: 'attached' });
        const edit = page.locator('[data-banquet-inspector-edit]');
        for (let attempt = 1; ; attempt += 1) {
            await waitForQuietTimeline(page);
            await page.locator('.timeline-banquet-room-card').locator('visible=true').first().click();
            try { await edit.first().waitFor({ timeout: 3000 }); break; } catch (error) { if (attempt === 4) throw error; }
        }
        await page.press(edit.first());
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        await page.locator('#bookingForm .btn-submit', { hasText: 'Зберегти зміни' }).waitFor();
    }
    async function find(page, product) {
        await page.locator('#bookingMenuCatalogSearch').fill(product.name);
        const row = page.locator(`#bookingMenuCatalogList [data-menu-catalog-product="${product.id}"]`);
        await row.waitFor();
        return row;
    }
    async function typeQuantity(page, row, text) {
        await page.press(row.locator('[data-menu-catalog-edit-quantity]'));
        const input = row.locator('[data-menu-catalog-quantity-input]');
        await input.fill(text);
        await input.press('Enter');
        await input.waitFor({ state: 'detached' });
    }
    const quantityOf = row => row.locator('[data-menu-catalog-edit-quantity]').innerText();
    const warningOf = row => row.locator('.booking-menu-catalog-price-warning');

    async function bookingMenu(size, theme) {
        const tag = `${size.name}${theme[0]}`;
        const whole = await dish(`Ціла${tag}`, 420);
        const half = await dish(`Пів${tag}`, 360, { portionStep: 0.5 });
        const cheap = await dish(`Коп${tag}`, 25, { portionStep: 0.5 });
        const event = await party({ first: 'programme', second: true });
        const page = await open(manager, size, theme);
        await kitchenForm(page, event);
        const openCatalog = async () => {
            await page.locator('#bookingMenuCatalogOpenBtn').scrollIntoViewIfNeeded();
            await page.press(page.locator('#bookingMenuCatalogOpenBtn'));
        };
        await openCatalog();

        let row = await find(page, whole);
        await page.press(row.locator('[data-menu-catalog-add]'));
        await typeQuantity(page, row, '0,5');
        assert.match(await warningOf(row).innerText(), /Кількість 0,5 не підходить: для цієї страви дозволено лише цілі порції/);
        assert.equal(await quantityOf(row), '1', 'the quantity before stays');
        await page.shot('menu-whole');
        await noSidewaysScroll(page);
        await page.press(row.locator('[data-menu-catalog-add]'));
        assert.equal(await quantityOf(row), '2');
        assert.equal(await warningOf(row).count(), 0);

        row = await find(page, half);
        await page.press(row.locator('[data-menu-catalog-add]'));
        await page.press(row.locator('[data-menu-catalog-dec]'));
        assert.equal(await quantityOf(row), '0,5');
        assert.equal(await warningOf(row).count(), 0);
        await typeQuantity(page, row, '1.5');
        assert.equal(await quantityOf(row), '1,5', 'a dot is read too');

        row = await find(page, cheap);
        await page.press(row.locator('[data-menu-catalog-add]'));
        await typeQuantity(page, row, '0,5');
        assert.match(await warningOf(row).innerText(), /0,5 × 25 ₴ = 12,50? ₴\. Сума з копійками не збережеться/);
        await page.shot('menu-kopecks');

        // The catalogue closes with a wrong number still in the field: the reason is not lost.
        row = await find(page, whole);
        await page.press(row.locator('[data-menu-catalog-edit-quantity]'));
        await row.locator('[data-menu-catalog-quantity-input]').fill('0,3');
        await page.press(page.locator('#bookingMenuCatalogCloseBtn'));
        await page.getByText('Кількість 0,3 не підходить').locator('visible=true').first().waitFor();
        await page.shot('menu-closed');

        const submit = async () => {
            const answered = page.waitForResponse(answer => answer.request().method() === 'PUT' && /\/api\/(banquets|bookings)\//.test(answer.url()));
            await page.press(page.locator('#bookingForm .btn-submit'));
            const confirm = page.getByRole('button', { name: 'Зберегти бронювання', exact: true });
            await Promise.race([answered, confirm.waitFor().then(() => page.press(confirm))]);
            return answered;
        };
        const refused = await submit();
        assert.equal(refused.status(), 422, await refused.text());
        await page.getByText('12,50 ₴').locator('visible=true').first().waitFor();
        await page.shot('save-kopecks');

        await openCatalog();
        row = await find(page, cheap);
        await typeQuantity(page, row, '1');
        await page.press(page.locator('#bookingMenuCatalogCloseBtn'));
        const saved = await submit();
        assert.equal(saved.status(), 200, await saved.text());
        const { rows: [{ menu }] } = await db.query(`SELECT extra_data->'bookingPackage'->'menuPositions' AS menu FROM bookings WHERE id = $1`, [event.ids.kitchen]);
        const ordered = Object.fromEntries(menu.map(item => [item.productId, item.quantity]));
        assert.deepEqual([ordered[whole.id], ordered[half.id], ordered[cheap.id]], [2, 1.5, 1]);
        assert.deepEqual(page.errors, []);
        await page.context().close();
    }

    let failed = 0;
    try {
        for (const [size, theme] of [[SIZES[0], 'light'], [SIZES[1], 'light'], [SIZES[1], 'dark']]) {
            for (const [name, check] of Object.entries({ productCard, weighedCard, bookingMenu })) {
                try {
                    await check(size, theme);
                    console.log(`ok ${name} ${size.name} ${theme}`);
                } catch (error) {
                    failed += 1;
                    console.error(`not ok ${name} ${size.name} ${theme}\n${error.stack}`);
                    const page = browser.contexts().at(-1)?.pages()[0];
                    await page?.screenshot({ path: path.join(OUTPUT, `failed-${name}-${size.name}-${theme}.png`) }).catch(() => {});
                    for (const context of browser.contexts()) await context.close();
                }
            }
        }
    } finally {
        await browser.close();
        await db.end();
    }
    assert.equal(failed, 0, `${failed} checks failed`);
}

run().catch(error => { console.error(error); process.exitCode = 1; });
