'use strict';

// Real app, disposable database, invented parties. A programme changes its price after a party was booked: the form shows
// the sum of the booking, says what the catalogue asks now, and saves the very sum it shows. A director chooses in the
// settings what children added later pay; a manager does not see that choice.
// Run: npm run test:browser:agreed-price:isolated. The owner's decision of 2026-12-31, RED-EG-AGREED-PRICE-01.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT } = require('../helpers/banquet-party-fixture');
const requirePlaywright = require('../helpers/playwright');
const { waitForQuietTimeline } = require('../helpers/browser-smoke-sync');
const { trackPageErrors } = require('./page-error-tracker');

const OUTPUT = process.env.AGREED_PRICE_SHOT_DIR || path.resolve(__dirname, '../../output/agreed-price');
const SCALE = Number(process.env.AGREED_PRICE_SHOT_SCALE) || 1;
// CI runs this file after My Day, once in each browser.
const ENGINE = process.env.AGREED_PRICE_BROWSER || process.env.MY_DAY_BROWSER || 'chromium';
const SIZES = [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844, touch: true }];
const NOTE = 'Гості приїдуть раніше';
const digits = text => Number(text.replace(/\D/g, ''));

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const app = await createParkWorkFixture(['manager', 'director', 'reception', 'director']);
    const { db } = app;
    const [manager, director, reception, twoCompanies] = app.actors;
    const { party, programme, freshDay, ok } = await createBanquetParties(app, manager);
    const browser = await requirePlaywright()[ENGINE].launch({ headless: true });

    let made = 0;
    async function product(price, perChild = false) {
        made += 1;
        const { rows } = await db.query(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price, is_per_child)
            VALUES ($1::varchar, $1::varchar, $1::varchar, $1 || '(60)', $2, $3, 60, $4, $5) RETURNING *`,
        [`AGR${made}`, `${perChild ? 'Майстерня' : 'Квест'} ${made}`, perChild ? 'masterclass' : 'quest', price, perChild]);
        return rows[0];
    }
    const reprice = (item, price) => db.query('UPDATE products SET price = $2 WHERE id = $1', [item.id, price]);
    // A client of their own for every party, so that no loyalty discount grows between the cases.
    async function book(item, fields = {}) {
        const place = await freshDay();
        const { rows: [client] } = await db.query("INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Тестовий Клієнт', $2) RETURNING id",
            [CONTEXT, `+38000001${1000 + made}`]);
        const answer = await app.api(manager, 'POST', '/api/bookings', programme(place, item, place.hosts[0], '12:00', { customerId: client.id, ...fields }), CONTEXT);
        return { ...place, id: ok(answer).booking.id };
    }
    const stored = async id => Number((await db.query('SELECT price FROM bookings WHERE id = $1', [id])).rows[0].price);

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
        const errors = trackPageErrors(page, { origin: app.origin });
        page.unexpectedErrors = () => errors.unexpected();
        page.press = locator => (size.touch ? locator.tap() : locator.click());
        page.shot = async (name, locator) => {
            // The form redraws its rows while it reads the deposit, so the scroll does not wait for a still element.
            await locator.evaluate(element => element.scrollIntoView({ block: 'center' }));
            await page.waitForTimeout(350);
            await page.screenshot({ path: path.join(OUTPUT, `${ENGINE}-${name}-${size.name}${theme === 'dark' ? '-dark' : ''}.png`) });
        };
        return page;
    }

    /** The timeline, the card of the booking, «Редагувати». */
    async function openForm(page, { date, id }) {
        await page.goto(`${app.origin}/?date=${date}&timelineView=animators`, { waitUntil: 'load' });
        const edit = page.locator('#bookingModal').getByRole('button', { name: 'Редагувати', exact: true });
        for (let attempt = 1; ; attempt += 1) {
            await waitForQuietTimeline(page);
            await page.locator(`.booking-block[data-booking-id="${id}"]`).locator('visible=true').first().click();
            try {
                await edit.first().waitFor({ timeout: 3000 });
                break;
            } catch (error) {
                if (attempt === 4) throw error;
            }
        }
        await editShown(page, edit);
    }
    /** The card of a kitchen, opened by its address. */
    async function openKitchen(page, { date, ids }) {
        await page.goto(`${app.origin}/?date=${date}`, { waitUntil: 'load' });
        await page.goto(`${app.origin}/?date=${date}&timelineView=rooms&open=booking-details&booking=${ids.kitchen}`, { waitUntil: 'load' });
        const edit = page.locator('#bookingModal').getByRole('button', { name: 'Редагувати', exact: true });
        await edit.first().waitFor();
        await waitForQuietTimeline(page);
        await editShown(page, edit);
    }
    async function editShown(page, edit) {
        await page.press(edit.first());
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        await page.locator('#bookingForm .btn-submit', { hasText: 'Зберегти зміни' }).waitFor();
    }
    const total = page => page.locator('#bookingPackageSummary .booking-summary-total strong');
    const hint = page => page.locator('.selected-activity-agreed-price');
    async function type(page, selector, text) {
        const field = page.locator(selector);
        await field.scrollIntoViewIfNeeded();
        await page.press(field);
        await field.selectText();
        await page.keyboard.type(text);
    }
    async function press(page) {
        const panel = page.locator('#bookingPanel');
        const confirm = page.getByRole('button', { name: 'Зберегти бронювання', exact: true });
        await page.press(page.locator('#bookingForm .btn-submit'));
        const answered = await Promise.race([confirm.waitFor().then(() => 'question'), panel.waitFor({ state: 'hidden' }).then(() => 'saved')]);
        if (answered === 'question') await page.press(confirm);
        await panel.waitFor({ state: 'hidden' });
    }
    /** What the form shows as the sum is what the database holds after one press. */
    async function saveShown(page, ids, expected) {
        await page.waitForFunction(sum => document.querySelector('#bookingPackageSummary .booking-summary-total strong')?.textContent.replace(/\D/g, '') === String(sum), expected)
            .catch(async () => assert.equal(digits(await total(page).innerText()), expected, 'the sum in the form'));
        await press(page);
        const sums = await Promise.all([ids].flat().map(stored));
        assert.equal(sums.reduce((sum, value) => sum + value, 0), expected, 'the saved sum');
    }
    async function openSettings(page) {
        await page.goto(`${app.origin}/?settings=open`, { waitUntil: 'load' });
        await page.locator('#settingsModal').waitFor();
    }
    const choiceSection = page => page.locator('#settingsAddedChildrenPriceSection');
    async function choose(page, label, status) {
        await openSettings(page);
        await page.press(choiceSection(page).getByText(label));
        await choiceSection(page).getByText(status).waitFor();
    }

    async function cases(size) {
        const page = await open(manager, size);
        const step = async (title, work) => {
            await work();
            console.log(`ok - ${size.name}, ${title}`);
        };
        await step('a note keeps the sum, the form names the price of the catalogue', async () => {
            const quest = await product(1000);
            const booked = await book(quest);
            await reprice(quest, 1200);
            await openForm(page, booked);
            assert.match(await hint(page).innerText(), /^Ціна бронювання, зараз у каталозі 1\s?200 ₴$/);
            await page.shot('note', hint(page));
            await type(page, '#bookingNotes', NOTE);
            await page.shot('note-total', total(page));
            await saveShown(page, booked.id, 1000);
        });
        await step('no hint while the price is the same', async () => {
            const booked = await book(await product(900));
            await openForm(page, booked);
            assert.equal(await hint(page).count(), 0);
            await saveShown(page, booked.id, 900);
        });
        await step('a discount that was given stays after its code has ended', async () => {
            const code = `AGREED${size.name}`;
            ok(await app.api(app.root, 'POST', '/api/loyalty/discounts', { code, name: 'Fixture', type: 'percent', value: 10, category: 'all', min_order: 0 }, CONTEXT));
            const quest = await product(1000);
            const booked = await book(quest, { promoCode: code });
            assert.equal(await stored(booked.id), 900);
            await db.query('UPDATE discount_codes SET valid_until = CURRENT_DATE - 1 WHERE code = $1', [code]);
            await reprice(quest, 1200);
            const editor = await open(director, size);
            await openForm(editor, booked);
            await type(editor, '#bookingNotes', NOTE);
            await editor.shot('discount-total', total(editor));
            await saveShown(editor, booked.id, 900);
            assert.deepEqual(editor.unexpectedErrors(), []);
            await editor.context().close();
        });
        await step('a person who does not see sums saves the same party', async () => {
            const code = `HIDDEN${size.name}`;
            ok(await app.api(app.root, 'POST', '/api/loyalty/discounts', { code, name: 'Fixture', type: 'percent', value: 10, category: 'all', min_order: 0 }, CONTEXT));
            const quest = await product(1000);
            const booked = await book(quest, { promoCode: code });
            await reprice(quest, 1200);
            const desk = await open(reception, size);
            await openForm(desk, booked);
            assert.equal(await hint(desk).innerText(), 'Сума за каталогом. Свято тримає ціну, за якою його забронювали');
            await desk.locator('#bookingPackageSummary').getByText('Разом за каталогом').waitFor();
            await type(desk, '#bookingNotes', NOTE);
            await desk.shot('hidden-sums', total(desk));
            await press(desk);
            assert.equal(await stored(booked.id), 900);
            assert.deepEqual(desk.unexpectedErrors(), []);
            await desk.context().close();
        });
        await step('a banquet keeps the price of its programmes', async () => {
            const event = await party({ first: 'programme', second: true });
            const before = [await stored(event.ids.programme), await stored(event.ids.second), await stored(event.ids.kitchen)];
            await db.query("UPDATE price_rules SET value = value + 100 WHERE product_id IN ('anim60', 'mk_slime')");
            await db.query("UPDATE products SET price = price + 100 WHERE id IN ('anim60', 'mk_slime')");
            await openForm(page, { date: event.date, id: event.ids.programme });
            assert.equal(await hint(page).count(), 2);
            await page.shot('banquet', hint(page).last());
            await type(page, '#bookingNotes', NOTE);
            await saveShown(page, [event.ids.programme, event.ids.second], before[0] + before[1]);
            assert.deepEqual([await stored(event.ids.programme), await stored(event.ids.second), await stored(event.ids.kitchen)], before);
        });
        await step('the creator waives the menu minimum, and the form shows what is saved after every change of the menu', async () => {
            const event = await party({ first: 'only kitchen' }, { kitchenFields: { menuWorkflow: { mode: 'actual' } } });
            const { kitchen: id } = event.ids;
            const { rows: [{ charged, menu }] } = await db.query(`SELECT (extra_data->'bookingPackage'->>'menuChargedSubtotal')::int AS charged,
                (extra_data->'bookingPackage'->>'positionsSubtotal')::int AS menu FROM bookings WHERE id = $1`, [id]);
            const rest = await stored(id) - charged;
            const boss = await open(app.root, size);
            const waive = async () => {
                await boss.locator('#bookingMenuWorkflowExceptionToggle').check();
                await boss.locator('#bookingMenuWorkflowExceptionReason').fill('Домовились із клієнтом');
                await boss.press(boss.locator('#bookingMenuWorkflowFinalizeBtn'));
                await boss.press(boss.getByRole('button', { name: 'Закрити меню по факту', exact: true }).last());
                await boss.locator('#bookingMenuWorkflowFinalizeBtn').waitFor({ state: 'hidden' });
            };
            await openKitchen(boss, event);
            await waive();
            assert.equal(await stored(id), rest + menu);
            await openKitchen(page, event);
            await type(page, '#bookingNotes', NOTE);
            await saveShown(page, id, rest + menu);
            const choose = mode => page.locator(`input[name="bookingMenuWorkflowMode"][value="${mode}"]`).check({ force: true });
            await openKitchen(page, event);
            await choose('preorder');
            await saveShown(page, id, rest + menu);
            await openKitchen(page, event);
            await choose('actual');
            await saveShown(page, id, rest + charged);
            await openKitchen(page, event);
            await type(page, '#bookingNotes', NOTE);
            await saveShown(page, id, rest + charged);
            await openKitchen(boss, event);
            await waive();
            assert.equal(await stored(id), rest + menu);
            await openKitchen(page, event);
            await page.press(page.locator('[data-menu-remove="1"]'));
            await page.shot('cheaper-menu', total(page));
            await saveShown(page, id, rest + charged);
            await openKitchen(boss, event);
            await waive();
            await boss.shot('waived-again', total(boss));
            assert.equal(await stored(id), rest + menu - 480);
            assert.deepEqual(boss.unexpectedErrors(), []);
            await boss.context().close();
        });
        await step('a kitchen moved to a table takes the minimum that the form shows', async () => {
            const event = await party({ first: 'only kitchen' }, { kitchenFields: { menuWorkflow: { mode: 'actual' } } });
            const before = await stored(event.ids.kitchen);
            const table = { id: `agreed-table-${size.name}`, name: `Стіл ${size.name}` };
            await db.query("INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active) VALUES ($1, $2, 'room', $3, true)",
                [CONTEXT, table.id, table.name]);
            await openKitchen(page, event);
            await page.locator('#roomSelect').selectOption(table.name);
            await page.waitForFunction(sum => Number(document.querySelector('#bookingPackageSummary .booking-summary-total strong')?.textContent.replace(/\D/g, '')) < sum, before);
            await saveShown(page, event.ids.kitchen, digits(await total(page).innerText()));
        });
        assert.deepEqual(page.unexpectedErrors(), []);
        await page.context().close();
    }

    // The choice belongs to the whole company, so the two sizes take turns.
    async function choiceCases(size) {
        const [page, settings] = [await open(manager, size), await open(director, size)];
        const workshop = await product(100, true);
        const parties = [await book(workshop), await book(workshop)];
        await reprice(workshop, 120);
        await openForm(page, parties[0]);
        assert.match(await hint(page).innerText(), /^Ціна бронювання 100 ₴\/дит, зараз у каталозі 120 ₴$/);
        await type(page, '#kidsCountInput', '17');
        await page.shot('added-old', total(page));
        await saveShown(page, parties[0].id, 1700);
        console.log(`ok - ${size.name}, two children added at the old price`);

        await choose(settings, 'За новою ціною з каталогу', 'за сьогоднішньою ціною програми');
        await settings.shot('settings', choiceSection(settings));
        await openForm(page, parties[1]);
        await type(page, '#kidsCountInput', '17');
        await page.shot('added-new', total(page));
        await saveShown(page, parties[1].id, 1740);
        await choose(settings, 'За старою ціною, як у бронюванні', 'стільки ж, скільки й ті');
        console.log(`ok - ${size.name}, two children added at the new price`);

        // The main company of this director is another one, and it charges added children the new price.
        const guest = await open(twoCompanies, size);
        const visited = await book(workshop);
        await reprice(workshop, 130);
        await openForm(guest, visited);
        await type(guest, '#kidsCountInput', '17');
        await saveShown(guest, visited.id, 2040);
        assert.deepEqual(guest.unexpectedErrors(), []);
        await guest.context().close();
        console.log(`ok - ${size.name}, the choice is the one of the company of the booking`);

        const rule = (code, context) => app.api(context === CONTEXT ? app.root : twoCompanies, 'POST', '/api/loyalty/discounts',
            { code, name: 'Fixture', type: 'percent', value: 10, category: 'all', min_order: 0 }, context).then(ok);
        const [own, foreign] = [`PARK${size.name}`, `DAR${size.name}`];
        await rule(own, CONTEXT);
        await rule(foreign, 'dar');
        const quote = async (code, context) => (await app.api(twoCompanies, 'POST', '/api/loyalty/promos/quote',
            { code, originalPrice: 1000, category: 'party' }, context)).data;
        assert.deepEqual([(await quote(own, CONTEXT)).finalPrice, (await quote(foreign, 'dar')).finalPrice], [900, 900]);
        assert.deepEqual([(await quote(own, 'dar')).code, (await quote(foreign, CONTEXT)).code], ['promo_unknown', 'promo_unknown']);
        const buyer = await open(twoCompanies, size);
        const party = await book(await product(1000));
        await openForm(buyer, party);
        const check = async (code, answer) => {
            await buyer.locator('#bookingPromoCode').fill(code);
            await buyer.press(buyer.locator('#bookingPromoCheck'));
            await buyer.locator('#bookingPromoMessage', { hasText: answer }).waitFor();
        };
        await check(foreign, 'Промокод не знайдено');
        await check(own, 'Промокод застосовано');
        await buyer.shot('two-companies-promo', buyer.locator('#bookingPromoMessage'));
        await saveShown(buyer, party.id, 900);
        assert.deepEqual(buyer.unexpectedErrors(), []);
        await buyer.context().close();
        console.log(`ok - ${size.name}, a promo code is checked in the company of the booking`);

        await openSettings(page);
        assert.equal(await choiceSection(page).isVisible(), false, 'a manager does not see the choice');
        assert.deepEqual([page.unexpectedErrors(), settings.unexpectedErrors()], [[], []]);
        await Promise.all([page, settings].map(item => item.context().close()));
        const dark = await open(director, size, 'dark');
        await openSettings(dark);
        await dark.shot('settings', choiceSection(dark));
        await openForm(dark, parties[1]);
        await dark.shot('added-new', hint(dark));
        await dark.context().close();
        console.log(`ok - ${size.name}, a manager does not see the choice`);
    }

    try {
        await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
        await db.query('UPDATE business_memberships SET is_default = FALSE WHERE user_id = $1', [twoCompanies.id]);
        await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role, is_default)
            VALUES ($1, $2, $3, 'director', TRUE)`, [app.org.id, app.dar.id, twoCompanies.id]);
        await db.query("INSERT INTO settings (key, value) VALUES ('added_children_price:dar', 'current')");
        for (const size of SIZES) {
            await cases(size);
            await choiceCases(size);
        }
    } finally {
        await browser.close();
        await db.end();
    }
    console.log(`Agreed prices passed in ${ENGINE}.`);
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
