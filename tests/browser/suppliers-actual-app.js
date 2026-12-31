'use strict';

// Real app, disposable database, real clicks: the directory and the card of a supplier. Every company, person, phone and
// price is invented (the approved prototype). Spec: docs/specs/suppliers.md
// Run: npm run test:browser:suppliers (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSuppliersFixture, until } = require('../helpers/suppliers-fixture');
const { requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.SUPPLIERS_SHOT_DIR || path.resolve(__dirname, '../../output/suppliers');
const ENGINE = process.env.SUPPLIERS_BROWSER || 'chromium';
const SIZES = {
    small: { viewport: { width: 320, height: 640 }, mobile: true },
    phone: { viewport: { width: 390, height: 844 }, mobile: true },
    landscape: { viewport: { width: 844, height: 390 }, mobile: true },
    tablet: { viewport: { width: 820, height: 1180 }, mobile: true },
    desktop: { viewport: { width: 1280, height: 800 }, mobile: false },
    wide: { viewport: { width: 1440, height: 900 }, mobile: false }
};

async function openHarness() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createSuppliersFixture();
    f.root.user = (await f.api(f.root, 'GET', '/api/auth/verify')).data.user;
    const browser = await requirePlaywright()[ENGINE].launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (person, route, size = 'desktop', { dark = false } = {}) => {
        const { viewport, mobile } = SIZES[size];
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, dark: isDark }) => {
            for (const [key, value] of Object.entries({
                pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user), pzp_crm_business_context: 'event_genix',
                pzp_crm_business_context_user: String(user.id), pzp_dark_mode: String(isDark)
            })) if (!localStorage.getItem(key)) localStorage.setItem(key, value);
        }, { token: person.token, user: person.user, dark });
        const page = await context.newPage();
        pages.push([person.role, page]);
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(`${person.role} ${route}: ${error.message}`));
        await page.goto(f.origin + route, { waitUntil: 'domcontentloaded' });
        return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, `${name}${ENGINE === 'chromium' ? '' : '-' + ENGINE}.png`) });
    /** Nothing leaves the screen sideways, and a finger can hit every control of `area`. */
    const fits = async (page, area, name) => {
        // Every page of CRM slides in from the left for a moment (css/layout.css, ptSlideInRight): measured when it stands still.
        await page.waitForFunction(() => document.getAnimations().every(item => item.playState !== 'running' || item.effect.getComputedTiming().iterations === Infinity));
        const wide = await page.locator(area).evaluateAll(boxes => boxes.flatMap(box => [box, ...box.querySelectorAll('*')]).filter(item => {
            const size = item.getBoundingClientRect();
            return size.width && (size.right > document.documentElement.clientWidth + 1 || size.left < -1);
        }).map(item => item.className || item.tagName));
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), name + ': the page does not scroll sideways');
        const small = await page.locator(`${area} :is(button, summary, select, input:not([type="checkbox"], [type="radio"], [type="hidden"]), textarea, label:has(> [type="checkbox"], > [type="radio"])):visible`)
            // A list that is read again at this very moment has replaced its rows: the old ones have no height.
            // The box around a filter belongs to the page standard; a name that opens a record is a link in a text.
            .evaluateAll(list => list.filter(item => item.isConnected && (item.closest('.std-filter') || item).getBoundingClientRect().height < 39.5 && !item.matches('.sup-link')).map(item => item.id || item.textContent.trim().slice(0, 40)));
        assert.deepEqual(small, [], name + ': controls are high enough');
    };
    const finish = async failed => {
        if (failed) for (const [index, [role, page]] of pages.entries()) await page.screenshot({ path: path.join(OUTPUT, `failed-${index}-${role}.png`) }).catch(() => {});
        await browser.close();
        await f.db.end();
        await require('../../db').pool.end();
    };
    return { ...f, browser, open, shot, fits, errors, finish, pass: text => console.log('PASS ' + text) };
}

/** The six companies of the prototype. Returns their cards by a short name. */
async function seedPrototype(h) {
    const { db, addStock, addSupplier, verify, actor } = h;
    await db.query('UPDATE contractors SET is_active = false');
    const stock = await addStock({ name: 'Капці одноразові 25–30 см', quantity: 12, min: 50, unit: 'пара', sku: 'SL-01-' + h.suffix });
    const cards = {};
    const add = async (key, name, body, supplier) => { cards[key] = await addSupplier(name, body, { supplier: { responsibleUserId: actor('admin').id, ...supplier } }); };
    await add('care', 'Лінія догляду', { phone: '+380000000201', telegram_username: 'synthetic_care', leadTimeDays: 2, isPreferred: true, orderingNotes: 'Дзвонити до 16:00, склад у вихідні не працює' }, {
        legalName: 'ТОВ «Лінія догляду» (вигадана)', companyCode: '00000201', email: 'care@example.test', website: 'https://example.test/care',
        paymentTerms: 'Після отримання, на рахунок', deliveryTerms: 'Курʼєр до 18:00, до рецепції', returnTerms: '14 днів, якщо не відкрито', minOrderAmount: '500',
        contacts: [{ name: 'Марта Вигадана', role: 'менеджерка', phone: '+380000000202', email: 'marta@example.test' }], documents: [{ title: 'Договір поставки', url: 'https://example.test/contract' }]
    });
    await add('textile', 'Текстиль Плюс', { phone: '+380000000203', leadTimeDays: 3 }, {});
    await add('morning', 'Ранкова пошта', { telegram_username: 'synthetic_morning', leadTimeDays: 0 }, {});
    await add('step', 'Мʼякий крок', { phone: '+380000000205' }, {});
    await add('depot', 'Опт Простір з дуже довгою назвою, яка має поміститися на маленькому екрані телефона', {}, {});
    cards.electrician = await addSupplier('Іскра Сервіс', { category: 'repair', phone: '+380000000207' }, { supplier: { goods: false, services: true } });
    for (const key of ['care', 'textile', 'morning', 'step']) await verify(cards[key].id);
    await db.query('INSERT INTO contractor_stock_links (contractor_id, warehouse_stock_id, contractor_sku, last_price, is_primary) VALUES ($1, $2, $3, 29, true), ($4, $2, NULL, 24.5, false)',
        [cards.care.id, stock.id, 'CARE-25', cards.textile.id]);
    return { cards, stock };
}

async function run() {
    const h = await openHarness();
    const { root, actor, open, shot, fits, pass, api, one } = h;
    let failed = true;
    try {
        const { cards } = await seedPrototype(h);
        const names = page => page.locator('.sup-name').evaluateAll(list => list.map(item => item.firstChild.textContent.trim()));

        // ---- The directory ----
        const page = await open(root, '/warehouse#contractors', 'desktop');
        await page.locator('.sup-row').first().waitFor();
        assert.equal((await names(page)).length, 6);
        assert.equal((await names(page))[0], 'Лінія догляду', 'the permanent supplier is the first');
        await shot(page, '01-directory-desktop');
        await page.locator('#contractorSearchInput').fill('капці');
        await until(async () => (await names(page)).length === 2, 'search by the name of an item');
        await page.locator('#contractorSearchInput').fill('');
        await page.locator('#supplierKindFilter').selectOption('services');
        await until(async () => (await names(page)).join() === 'Іскра Сервіс', 'only services');
        await page.locator('#contractorSearchInput').fill('немає такого');
        await page.getByRole('button', { name: 'Скинути пошук і фільтри' }).click();
        await until(async () => (await names(page)).length === 6, 'filters are off');
        pass('directory: search, filters, empty result and reset');

        // ---- The card in the same place, a link and the «back» button ----
        await page.locator('.sup-row', { hasText: 'Лінія догляду' }).click();
        await page.locator('#supplierCard h3', { hasText: 'Лінія догляду' }).waitFor();
        assert.ok(page.url().endsWith('#contractors/' + cards.care.id));
        assert.equal(await page.locator('.sup-row').first().isVisible(), true, 'the list stays beside the card');
        const text = await page.locator('#supplierCard').innerText();
        for (const part of ['Перевірений', 'Марта Вигадана', 'Після отримання', '29 ₴', 'Договір поставки', 'Закупівель ще не було']) assert.ok(text.replace(/\u00a0/g, ' ').includes(part), part);
        await shot(page, '02-card-desktop');
        await page.goBack();
        await page.locator('#supplierCard').waitFor({ state: 'hidden' });
        pass('card: opens beside the list, has its own address, «back» closes it');

        // ---- A new card, a double press, a twin ----
        await page.getByRole('button', { name: '+ Постачальник' }).click();
        await page.locator('#cf-name').fill('Вільна пара');
        await page.locator('#cf-phone').fill('+380000000209');
        await page.locator('#cf-category').selectOption('consumable');
        await page.locator('#contractorForm [type="submit"]').dblclick();
        await page.locator('#supplierCard h3', { hasText: 'Вільна пара' }).waitFor();
        assert.equal(Number((await one("SELECT COUNT(*) AS n FROM contractors WHERE name = 'Вільна пара'")).n), 1, 'a double press makes one card');
        await page.getByRole('button', { name: '+ Постачальник' }).click();
        await page.locator('#cf-name').fill('Вільна  ПАРА');
        await page.locator('#contractorForm [type="submit"]').click();
        await page.locator('#contractorFormError', { hasText: 'Схожа картка вже є: Вільна пара' }).waitFor();
        await shot(page, '03-twin-desktop');
        await page.getByRole('button', { name: 'Відкрити наявну картку' }).click();
        await page.locator('#contractorFormModal').waitFor({ state: 'hidden' });
        pass('form: one card after a double press, a twin is named');

        // ---- Two people edit one card ----
        const second = await open(actor('admin'), '/warehouse#contractors/' + cards.textile.id, 'desktop', { dark: true });
        await second.locator('#supplierCard h3', { hasText: 'Текстиль Плюс' }).waitFor();
        assert.equal(await second.getByRole('button', { name: 'Підтвердити перевірку' }).count() + await second.getByRole('button', { name: 'Призупинити' }).count(), 0, 'whoever buys does not vouch');
        await shot(second, '04-card-dark-buyer');
        await second.locator('[data-card-edit]').click();
        await second.locator('#cf-terms summary').click();
        await second.locator('#cf-payment').fill('Передоплата 50%');
        await page.goto(h.origin + '/warehouse#contractors/' + cards.textile.id);
        await page.locator('#supplierCard h3', { hasText: 'Текстиль Плюс' }).waitFor();
        await page.locator('[data-card-edit]').click();
        await page.locator('#cf-notes').fill('Склад переїхав');
        await page.locator('#contractorForm [type="submit"]').click();
        await page.locator('#supplierCard', { hasText: 'Склад переїхав' }).waitFor();
        await second.locator('#contractorForm [type="submit"]').click();
        await second.locator('#contractorFormError', { hasText: 'іншій вкладці' }).waitFor();
        assert.equal(await second.locator('#cf-payment').inputValue(), 'Передоплата 50%', 'the text of the person stays');
        await shot(second, '05-two-people');
        await second.getByRole('button', { name: 'Показати нову версію' }).click();
        await until(async () => await second.locator('#cf-notes').inputValue() === 'Склад переїхав', 'the new version is in the form');
        if (!await second.locator('#cf-payment').isVisible()) await second.locator('#cf-terms summary').click();
        await second.locator('#cf-payment').fill('Передоплата 50%');
        await second.locator('#contractorForm [type="submit"]').click();
        await second.locator('#supplierCard', { hasText: 'Передоплата 50%' }).waitFor();
        assert.ok((await second.locator('#supplierCard').innerText()).includes('Склад переїхав'), 'both changes are kept');
        pass('two people: the second one is told, both changes are kept');

        // ---- An error of a field, a lost connection, unsaved text ----
        await second.locator('[data-card-edit]').click();
        await second.locator('#cf-legal summary').click();
        await second.locator('#cf-email').fill('без равлика');
        await second.locator('#contractorForm [type="submit"]').click();
        await second.locator('#cf-email[aria-invalid="true"]').waitFor();
        await second.locator('#cf-email').fill('textile@example.test');
        await second.route('**/api/contractors/*', route => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
        await second.locator('#contractorForm [type="submit"]').click();
        await second.locator('#contractorFormError', { hasText: 'Відповіді від сервера немає' }).waitFor();
        await second.unroute('**/api/contractors/*');
        await second.keyboard.press('Escape');
        await second.locator('#contractorFormError', { hasText: 'Зміни ще не збережено' }).waitFor();
        await second.getByRole('button', { name: 'Повернутися до картки' }).click();
        await second.locator('#contractorForm [type="submit"]').click();
        await second.locator('#supplierCard', { hasText: 'textile@example.test' }).waitFor();
        pass('form: a wrong field, a lost answer and unsaved text are explained');

        // ---- The verdict ----
        await page.goto(h.origin + '/warehouse#contractors/' + cards.depot.id);
        await page.getByRole('button', { name: 'Підтвердити перевірку' }).click();
        await page.locator('#supplierVerdict [type="submit"]').click();
        await page.locator('#supplierVerdictError', { hasText: 'на підставі чого' }).waitFor();
        await page.locator('#supplierVerdictNote').fill('Перевірили договір і відгуки');
        await page.locator('#supplierVerdict [type="submit"]').click();
        await page.locator('#supplierCard .sup-chip--verified').waitFor();
        pass('verification: the ground is required');

        // ---- Archive and back ----
        await page.goto(h.origin + '/warehouse#contractors/' + cards.step.id);
        await page.locator('#supplierCard h3', { hasText: 'Мʼякий крок' }).waitFor();
        const active = async () => (await one('SELECT is_active FROM contractors WHERE id = $1', [cards.step.id])).is_active;
        await page.locator('[data-card-archive="archive"]').click();
        await page.locator('.confirm-overlay .confirm-cancel').click();
        await page.locator('.confirm-overlay').waitFor({ state: 'detached' });
        assert.equal(await active(), true, 'the person changed their mind');
        await page.locator('[data-card-archive="archive"]').click();
        await page.locator('.confirm-overlay .confirm-ok').click();
        await page.locator('[data-card-archive="restore"]').waitFor();
        assert.equal(await active(), false);
        await page.locator('[data-card-archive="restore"]').click();
        await page.locator('[data-card-archive="archive"]').waitFor();
        assert.equal(await active(), true);
        pass('archive: asked first, and the card can be returned');

        // ---- Failures of the server, reload, access ----
        await page.route('**/api/contractors/directory*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
        await page.reload();
        await page.getByRole('button', { name: 'Спробувати ще раз' }).waitFor();
        await page.unroute('**/api/contractors/directory*');
        await page.getByRole('button', { name: 'Спробувати ще раз' }).click();
        await page.locator('.sup-row').first().waitFor({ state: 'attached' });
        pass('503: the list says it and loads again');
        const buyer = await open(actor('admin'), '/warehouse#contractors/' + cards.care.id, 'desktop');
        await buyer.locator('#supplierCard', { hasText: '29' }).waitFor();
        assert.ok((await buyer.locator('#supplierCard').innerText()).replace(/\u00a0/g, ' ').includes('29 ₴'), 'an administrator buys, so the prices of a supplier are open');
        await buyer.context().close();
        // The owner may take the prices away from one person.
        await h.hidePrices(actor('art_director'));
        const noSums = await open(actor('art_director'), '/warehouse#contractors/' + cards.care.id, 'desktop');
        await noSums.locator('#supplierCard h3', { hasText: 'Лінія догляду' }).waitFor();
        const hidden = (await noSums.locator('#supplierCard').innerText()).replace(/\u00a0/g, ' ');
        assert.ok(!hidden.includes('₴'), 'no price without the right for prices');
        await noSums.locator('[data-card-edit]').click();
        await noSums.locator('#cf-terms summary').click();
        assert.equal(await noSums.locator('#cf-min-amount').isVisible(), false);
        await noSums.locator('#cf-returns').fill('30 днів');
        await noSums.locator('#contractorForm [type="submit"]').click();
        await noSums.locator('#supplierCard', { hasText: '30 днів' }).waitFor();
        const kept = await h.card(root, cards.care.id);
        assert.deepEqual([kept.minOrderAmount, kept.companyCode], ['500.00', '00000201'], 'what the person did not see is kept');
        pass('roles: an administrator sees prices, without the right they are hidden and saving keeps them');

        // ---- A manager has the stock and nothing about purchases, also by an old link ----
        for (const [route, size] of [['/warehouse', 'desktop'], ['/warehouse#contractors/' + cards.care.id, 'phone'], ['/warehouse#procurement', 'phone']]) {
            const manager = await open(actor('manager'), route, size);
            await manager.locator('#stockTab').waitFor();
            await manager.locator('#stockTableBody tr:visible, #stockCards .wh-card:visible').first().waitFor();
            for (const tab of ['procurement', 'contractors']) assert.equal(await manager.locator(`[data-page-tab="${tab}"]`).isVisible(), false, tab + ' ' + route);
            for (const area of ['#procurementTab', '#contractorsTab', '#supplierCard']) assert.equal(await manager.locator(area).isVisible(), false, area + ' ' + route);
            await shot(manager, `06-manager-${size}${route.includes('#') ? '-' + route.split('#')[1].split('/')[0] : ''}`);
            await manager.context().close();
        }
        assert.equal((await api(actor('manager'), 'GET', '/api/contractors/directory')).status, 403);
        pass('roles: a manager has no tabs of purchases and suppliers, an old link opens the stock');

        // ---- Every size, both themes ----
        for (const size of ['small', 'phone', 'landscape', 'tablet', 'desktop', 'wide']) {
            await Promise.all((size === 'phone' || size === 'wide' ? [false, true] : [size === 'small']).map(async dark => {
                const view = await open(root, '/warehouse#contractors', size, { dark });
                const name = `${size}${dark ? '-dark' : ''}`;
                await view.locator('.sup-row').first().waitFor();
                await fits(view, '#contractorsTab', name + ' directory');
                await shot(view, `10-directory-${name}`);
                await view.locator('.sup-row', { hasText: 'Лінія догляду' }).click();
                await view.locator('#supplierCard h3', { hasText: 'Лінія догляду' }).waitFor();
                await fits(view, '#contractorsTab', name + ' card');
                await shot(view, `11-card-${name}`);
                await view.locator('[data-card-edit]').click();
                await view.locator('#cf-name').waitFor();
                for (const summary of await view.locator('#contractorForm summary').all()) await summary.click();
                await fits(view, '#contractorFormModal', name + ' form');
                await shot(view, `12-form-${name}`);
                await view.locator('.sup-dialog-head .sup-close').first().click();
                await view.locator('#contractorFormModal').waitFor({ state: 'hidden' });
                if (view.viewportSize().width < 1100) {
                    await view.locator('[data-card-close]').click();
                    await view.locator('.sup-row').first().waitFor();
                }
                await view.context().close();
            }));
        }
        pass('sizes 320–1440, portrait and landscape, both themes');
        assert.equal((await api(root, 'GET', '/api/contractors/directory')).data.total, 7);
        assert.deepEqual(h.errors, [], 'no errors of the page');
        failed = false;
    } finally { await h.finish(failed); }
}

if (require.main === module) run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
module.exports = { SIZES, openHarness, run, seedPrototype };
