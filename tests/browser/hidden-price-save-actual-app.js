'use strict';

// Real app, disposable database, invented parties. Reception and an administrator save bookings whose sums they do not see,
// and every sum stays. A manager agrees a price of a dish by hand, as before.
// Run: npm run test:browser:hidden-price-save:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT, SERVICE_LINE, KITCHEN } = require('../helpers/banquet-party-fixture');
const requirePlaywright = require('../helpers/playwright');
const { waitForQuietTimeline } = require('../helpers/browser-smoke-sync');
const { trackPageErrors } = require('./page-error-tracker');

const OUTPUT = process.env.HIDDEN_PRICE_SAVE_SHOT_DIR || path.resolve(__dirname, '../../output/hidden-price-save');
const SCALE = Number(process.env.HIDDEN_PRICE_SAVE_SHOT_SCALE) || 1;
const ENGINE = process.env.MY_DAY_BROWSER || 'chromium';
const ONLY = process.env.HIDDEN_PRICE_SAVE_ONLY || '';
const SIZES = [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844, touch: true }];
const NOTE = 'Гості приїдуть на пів години раніше';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const app = await createParkWorkFixture(['manager', 'reception', 'admin']);
    const { db } = app;
    const [manager, reception, admin] = app.actors;
    const { party, freshDay, ok, customer, animation, programme, packageOf, workspace } = await createBanquetParties(app, manager);
    const browser = await requirePlaywright()[ENGINE].launch({ headless: true });

    async function open(actor, size) {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block', deviceScaleFactor: SCALE,
            viewport: { width: size.width, height: size.height }, hasTouch: Boolean(size.touch), isMobile: Boolean(size.touch) });
        context.setDefaultTimeout(15000);
        await context.route(url => url.origin !== app.origin && url.protocol.startsWith('http'), route => route.abort());
        await context.addInitScript(({ token, user }) => {
            for (const [key, value] of Object.entries({ pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user),
                pzp_crm_business_context: 'event_genix', pzp_crm_business_context_user: String(user.id), pzp_dark_mode: 'false' })) localStorage.setItem(key, value);
        }, { token: actor.token, user: actor.user });
        const page = await context.newPage();
        const errors = trackPageErrors(page, { origin: app.origin });
        page.unexpectedErrors = () => errors.unexpected();
        page.press = locator => (size.touch ? locator.tap() : locator.click());
        page.shot = async (name, locator) => {
            await locator.evaluate(element => element.scrollIntoView({ block: 'center' }));
            await page.waitForTimeout(350);
            await page.screenshot({ path: path.join(OUTPUT, `${ENGINE}-${name}-${size.name}.png`) });
        };
        return page;
    }

    /** Every sum of a booking, as the database has it. */
    async function sums(id) {
        const { rows: [row] } = await db.query('SELECT price, extra_data, notes, client_pinata_service_price AS service FROM bookings WHERE id = $1', [id]);
        const saved = row.extra_data?.bookingPackage || {};
        return { price: Number(row.price), service: row.service === null ? null : Number(row.service), rental: row.extra_data?.roomReservation?.price ?? null,
            entry: saved.entrySubtotal || 0, dishes: (saved.menuPositions || []).map(({ title, quantity, unitPrice, subtotal }) => [title, quantity, unitPrice, subtotal]) };
    }
    const noteOf = async id => {
        const { rows: [row] } = await db.query('SELECT notes, extra_data FROM bookings WHERE id = $1', [id]);
        return [row.notes, ...Object.values(row.extra_data?.bookingWorkspace?.comments || {})].filter(Boolean).join(' | ');
    };
    const post = async body => ok(await app.api(manager, 'POST', '/api/bookings', body, CONTEXT)).booking.id;
    const make = {
        async kitchen(fields = {}) {
            const event = await party({ first: 'programme' }, { kitchenFields: fields });
            return { date: event.date, id: event.ids.kitchen };
        },
        async kitchenAlone(fields = {}) {
            const { date, room } = await freshDay();
            const menu = { menuPositions: KITCHEN.menuPositions, serviceEvents: KITCHEN.serviceEvents };
            const body = { date, time: '14:00', ...SERVICE_LINE, room: room.name, roomResourceId: room.id, programCode: 'KITCHEN', programName: 'Кухонне замовлення',
                label: 'Кухня', category: 'custom', duration: 60, price: 1380, kidsCount: 20, status: 'confirmed', customerId: customer.id, programBasePrice: 0, ...KITCHEN,
                menuWorkflow: { mode: 'actual' }, extraData: { bookingPackage: packageOf({ ...menu }), bookingWorkspace: workspace('kitchen_only') }, ...fields };
            return { date, id: await post(body) };
        },
        async rental() {
            const { date, room } = await freshDay();
            return { date, id: await post({ date, time: '12:00', ...SERVICE_LINE, room: room.name, roomResourceId: room.id, programCode: 'ROOM_RENTAL',
                programName: 'Оренда кімнати', label: 'Оренда кімнати', category: 'custom', duration: 60, price: 3000, status: 'confirmed', customerId: customer.id,
                extraData: { roomReservation: { kind: 'rental', duration: 60, price: 3000 } } }) };
        },
        async pinata() {
            const place = await freshDay();
            const { rows: [item] } = await db.query("SELECT * FROM products WHERE category = 'pinata' AND is_active ORDER BY id LIMIT 1");
            return { date: place.date, id: await post(programme(place, item, place.hosts[0], '12:00',
                { pinataMode: 'client', pinataNumber: 1, clientPinataServicePrice: 800, price: 800, kidsCount: null })) };
        },
        async programme() {
            const place = await freshDay();
            return { date: place.date, id: await post(programme(place, animation, place.hosts[0], '12:00')) };
        }
    };

    /** The sums of the form's summary: «приховано» in their places and no other sum. */
    const HIDDEN = { rental: Array(2).fill('приховано'), pinata: Array(3).fill('приховано') };
    async function summarySums(page) {
        const summary = page.locator('#bookingPackageSummary');
        assert.doesNotMatch(await summary.innerText(), /₴/);
        return (await summary.locator('strong').allInnerTexts()).map(text => text.trim()).filter(text => text === 'приховано');
    }
    const card = page => page.locator('#bookingModal');
    const panel = page => page.locator('#bookingPanel');
    async function openCard(page, { date, id }, view = 'rooms') {
        await page.goto(`${app.origin}/?date=${date}&timelineView=${view}&open=booking-details&booking=${id}`, { waitUntil: 'load' });
        await waitForQuietTimeline(page);
        await card(page).getByRole('button', { name: 'Редагувати', exact: true }).first().waitFor();
    }
    async function more(page, name) {
        await page.press(card(page).getByText('Ще', { exact: true }));
        await page.press(card(page).getByRole('button', { name, exact: true }));
    }
    async function openForm(page, booking, view) {
        await openCard(page, booking, view);
        await page.press(card(page).getByRole('button', { name: 'Редагувати', exact: true }).first());
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        await panel(page).getByText('Редагувати бронювання').first().waitFor();
    }
    async function type(page, selector, value) {
        const field = page.locator(selector);
        await field.scrollIntoViewIfNeeded();
        await page.press(field);
        await field.selectText();
        await page.keyboard.type(value);
    }
    async function save(page) {
        await page.press(page.locator('#bookingForm .btn-submit'));
        const confirm = page.getByRole('button', { name: 'Зберегти бронювання', exact: true });
        const answer = await Promise.race([confirm.waitFor().then(() => 'question'), panel(page).waitFor({ state: 'hidden' }).then(() => 'saved')])
            .catch(async () => `nothing happened: ${(await page.locator('#bookingPackageSummary').innerText()).replace(/\s+/g, ' ')}`);
        assert.match(answer, /^(question|saved)$/, answer);
        if (answer === 'question') await page.press(confirm);
        await panel(page).waitFor({ state: 'hidden' });
    }

    async function copyOfClosedMenu(page, role) {
        const booking = await make.kitchenAlone();
        const { menuPositions } = ok(await app.api(manager, 'GET', `/api/bookings/detail/${booking.id}`, undefined, CONTEXT)).booking.extraData.bookingPackage;
        ok(await app.api(app.root, 'POST', `/api/bookings/${booking.id}/menu-workflow/finalize`, { actualMenuPositions: menuPositions,
            allowBelowMinimumException: true, exceptionReason: 'Домовились із клієнтом' }, CONTEXT));
        const workflow = async id => (await db.query("SELECT extra_data->'bookingPackage'->'menuWorkflow' AS saved FROM bookings WHERE id = $1", [id])).rows[0].saved;
        assert.equal((await workflow(booking.id)).status, 'finalized');
        const before = await sums(booking.id);
        await openCard(page, booking);
        await more(page, 'Повторити');
        await panel(page).getByText('Повторити бронювання').first().waitFor();
        await page.getByText('Форму заповнено').first().waitFor();
        // The same room on the same day would join the banquet of the source.
        const room = page.locator('#roomSelect');
        const source = await room.inputValue();
        await room.selectOption((await room.locator('option').evaluateAll(all => all.map(option => option.value))).find(name => name.startsWith('Зала') && name !== source));
        // The client and the children came with the room, so another room asks for them again.
        await page.locator('#customerSearch').fill(customer.name);
        await page.press(page.locator('#customerSearchResults .customer-search-item', { hasText: customer.name }));
        await type(page, '#banquetGuests', '20');
        const summary = page.locator('#bookingPackageSummary');
        await summary.getByText('Квитки', { exact: true }).waitFor();
        await page.shot(`copy-of-closed-menu-${role}`, summary);
        const shown = role === 'manager' && Number((await summary.innerText()).match(/(?:Разом|Попередня сума)\s+([\d\s]+)₴/)[1].replace(/\s/g, ''));
        await save(page);
        const { rows } = await db.query('SELECT id FROM bookings WHERE date = $1 AND id <> $2', [booking.date, booking.id]);
        assert.equal(rows.length, 1);
        assert.deepEqual((await sums(rows[0].id)).dishes, before.dishes);
        const copied = await workflow(rows[0].id);
        assert.deepEqual([copied.mode, copied.status, 'creatorException' in copied], ['actual', 'awaiting_actual', false]);
        const after = await sums(rows[0].id);
        assert.deepEqual([before.price - before.entry, after.price - after.entry], [1380, copied.minimumSnapshot.minimumAmount]);
        if (shown) assert.equal(shown, after.price, 'the form shows the sum that is saved');
        assert.deepEqual([await sums(booking.id), (await workflow(booking.id)).status], [before, 'finalized']);
    }

    const steps = {
        'a copy of a party whose menu is closed': copyOfClosedMenu,
        async 'a comment in a kitchen'(page, role) {
            const booking = await make.kitchen();
            const before = await sums(booking.id);
            await openForm(page, booking);
            const summary = page.locator('#bookingPackageSummary');
            await summary.getByText('Завдаток приховано').waitFor();
            assert.doesNotMatch(await summary.innerText(), /Завдаток не вказано/);
            await page.shot(`${role}-deposit`, summary.getByText('Завдаток приховано'));
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            assert.deepEqual(await sums(booking.id), before);
            assert.match(await noteOf(booking.id), new RegExp(NOTE));
        },
        async 'the sums inside the texts of a kitchen'(page) {
            const menuPositions = KITCHEN.menuPositions.map(dish => ({ ...dish, note: 'Доплата 301 грн за тісто' }));
            const serviceEvents = KITCHEN.serviceEvents.map(event => ({ ...event, title: 'Винос торта 303 грн', note: 'Свічки 304 грн' }));
            const fields = { menuPositions, serviceEvents, notes: 'Домовились про 305 грн', extraData: {
                bookingPackage: packageOf({ menuPositions, serviceEvents }), bookingWorkspace: workspace('kitchen_only', { kitchen: null, activity: null, internal: null }) } };
            for (const booking of [await make.kitchenAlone({ ...fields, menuWorkflow: undefined }), await make.kitchen(fields)]) {
                await openForm(page, booking);
                const comment = page.locator('#bookingNotes');
                await comment.scrollIntoViewIfNeeded();
                await page.press(comment);
                await page.keyboard.press('Control+End');
                await page.keyboard.type(` ${NOTE}`);
                await save(page);
                const { rows: [row] } = await db.query('SELECT notes, banquet_menu, extra_data FROM bookings WHERE id = $1', [booking.id]);
                const all = JSON.stringify(row);
                assert.doesNotMatch(all, /сума прихована/);
                for (const sum of ['Доплата 301 грн', 'Винос торта 303 грн', 'Свічки 304 грн', `Домовились про 305 грн ${NOTE}`]) assert.ok(all.includes(sum), `${sum}: ${all}`);
            }
        },
        async 'an undo is offered only while it brings every sum back'(page) {
            // Only a manager changes the serving times, so these dishes have none.
            const menuPositions = KITCHEN.menuPositions.map(({ servingTime, ...dish }) => dish);
            const booking = await make.kitchenAlone({ menuPositions, menuWorkflow: undefined, extraData: {
                bookingPackage: packageOf({ ...KITCHEN, menuPositions }), bookingWorkspace: workspace('kitchen_only') } });
            const before = await sums(booking.id);
            const undo = page.locator('#undoBtn');
            await openForm(page, booking);
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            await undo.waitFor();
            await page.press(undo);
            await undo.waitFor({ state: 'hidden' });
            assert.deepEqual(await sums(booking.id), before);
            assert.doesNotMatch(await noteOf(booking.id), new RegExp(NOTE));
            await openForm(page, booking);
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            await undo.waitFor();
            await openForm(page, booking);
            await page.press(page.locator('#bookingMenuPositionsList [data-menu-remove="1"]'));
            await save(page);
            assert.deepEqual((await sums(booking.id)).dishes, before.dishes.slice(0, 1));
            await undo.waitFor({ state: 'hidden' });
        },
        async 'a rented room is saved without its price'(page, role) {
            const booking = await make.rental();
            const before = await sums(booking.id);
            await openForm(page, booking);
            const price = page.locator('#bookingRentalPrice');
            assert.deepEqual([await price.isDisabled(), await price.inputValue(), await price.getAttribute('placeholder')], [true, '', 'приховано']);
            await page.shot(`${role}-rental`, price);
            assert.deepEqual(await summarySums(page), HIDDEN.rental);
            await page.shot(`${role}-rental-summary`, page.locator('#bookingPackageSummary'));
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            assert.deepEqual(await sums(booking.id), before);
            assert.match(await noteOf(booking.id), new RegExp(NOTE));
        },
        async "a client's own pinata"(page, role) {
            const booking = await make.pinata();
            const before = await sums(booking.id);
            await openForm(page, booking, 'animators');
            const price = page.locator('#clientPinataServicePrice, [data-activity-pinata-field="clientPinataServicePrice"]').filter({ visible: true }).first();
            assert.deepEqual([await price.isDisabled(), await price.inputValue(), await price.getAttribute('placeholder')], [true, '', 'приховано']);
            await page.shot(`${role}-pinata`, price);
            assert.deepEqual(await summarySums(page), HIDDEN.pinata);
            await page.shot(`${role}-pinata-summary`, page.locator('#bookingPackageSummary'));
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            assert.deepEqual(await sums(booking.id), before);
        },
        async 'an actual menu is closed'(page) {
            const booking = await make.kitchenAlone();
            const before = await sums(booking.id);
            await openForm(page, booking);
            await page.press(page.locator('#bookingMenuWorkflowFinalizeBtn'));
            const answer = page.waitForResponse(response => response.url().includes('/menu-workflow/finalize'));
            await page.press(page.locator('.confirm-ok, .confirm-modal button').filter({ hasText: 'Закрити меню по факту' }).first());
            const response = await answer;
            assert.equal(response.status(), 200, await response.text());
            assert.deepEqual((await sums(booking.id)).dishes, before.dishes);
        },
        async 'a copy of a rented room'(page) {
            const booking = await make.rental();
            const before = await sums(booking.id);
            await openCard(page, booking);
            await more(page, 'Повторити');
            await panel(page).getByText('Повторити бронювання').first().waitFor();
            await page.locator('#bookingTime').selectOption('15:00');
            await save(page);
            const { rows } = await db.query('SELECT id FROM bookings WHERE date = $1 AND id <> $2', [booking.date, booking.id]);
            assert.equal(rows.length, 1);
            assert.deepEqual(await sums(rows[0].id), before);
        }
    };
    const managerSteps = {
        'a manager copies a party whose menu is closed': copyOfClosedMenu,
        async 'the card still knows the deposit after reception saved the kitchen'(page, role, size) {
            const booking = await make.kitchen({ deposit: { expectedAmount: 2000, managerStatus: 'Очікуємо оплату' } });
            const desk = await open(reception, size);
            await openForm(desk, booking);
            await type(desk, '#bookingNotes', NOTE);
            await save(desk);
            await desk.context().close();
            await openCard(page, booking);
            const shown = await card(page).innerText();
            assert.match(shown, new RegExp(NOTE));
            assert.doesNotMatch(shown, /Завдаток не вказано/);
            await page.shot('manager-deposit-card', card(page).locator('.booking-detail-package-total').first());
        },
        async 'a manager still changes the price of a rented room'(page) {
            const booking = await make.rental();
            await openForm(page, booking);
            await type(page, '#bookingRentalPrice', '2500');
            await save(page);
            const after = await sums(booking.id);
            assert.deepEqual([after.price, after.rental], [2500, 2500]);
        },
        async 'a manager saves a kitchen with its sums'(page) {
            const booking = await make.kitchen();
            const before = await sums(booking.id);
            await openForm(page, booking);
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            assert.deepEqual(await sums(booking.id), before);
        }
    };

    const failed = [];
    async function walk(actor, role, size, list) {
        for (const [name, step] of Object.entries(list).filter(([name]) => name.includes(ONLY))) {
            const page = await open(actor, size);
            try {
                await step(page, role, size);
                assert.deepEqual(page.unexpectedErrors(), []);
                console.log(`ok - ${size.name}, ${role}: ${name}`);
            } catch (error) {
                failed.push(name);
                console.error(`not ok - ${size.name}, ${role}: ${name}`, error);
                await page.screenshot({ path: path.join(OUTPUT, `failed-${role}-${size.name}-${failed.length}.png`) }).catch(() => {});
            }
            await page.context().close();
        }
    }
    try {
        await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
        for (const size of SIZES) {
            await Promise.all([walk(reception, 'reception', size, steps), walk(admin, 'admin', size, steps), walk(manager, 'manager', size, managerSteps)]);
        }
    } finally {
        await browser.close();
        await db.end();
    }
    assert.equal(failed.length, 0, `${failed.length} failed`);
    console.log(`Hidden sums are kept in ${ENGINE}.`);
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
