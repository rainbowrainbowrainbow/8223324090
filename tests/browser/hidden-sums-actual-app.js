'use strict';

// Real app, disposable database, invented parties. Reception and an administrator work with bookings but may not see sums:
// the card and the form say «приховано» where a sum did not come, never «0 ₴». A director sees the sums, and a dish that is free at zero.
// Run: npm run test:browser:hidden-sums:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT, SERVICE_LINE, KITCHEN } = require('../helpers/banquet-party-fixture');
const requirePlaywright = require('../helpers/playwright');
const { waitForQuietTimeline } = require('../helpers/browser-smoke-sync');
const { trackPageErrors } = require('./page-error-tracker');

const OUTPUT = process.env.HIDDEN_SUMS_SHOT_DIR || path.resolve(__dirname, '../../output/hidden-sums');
const SCALE = Number(process.env.HIDDEN_SUMS_SHOT_SCALE) || 1;
const ENGINE = process.env.MY_DAY_BROWSER || 'chromium';
const SIZES = [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844, touch: true }];
const ZERO = /(^|[^\d\s,])\s*0 (₴|грн)/;
const HIDDEN = 'приховано';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const app = await createParkWorkFixture(['manager', 'director', 'reception', 'admin']);
    const { db } = app;
    const [manager, director, reception, admin] = app.actors;
    const { party, freshDay, ok, customer, animation, programme } = await createBanquetParties(app, manager);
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
    const text = async locator => (await locator.innerText()).replace(/\s+/g, ' ');
    const card = page => page.locator('#bookingModal');
    const summary = page => page.locator('#bookingPackageSummary');

    /** The card of a booking by the link that tasks and chats use. */
    async function openCard(page, { date, id }) {
        await page.goto(`${app.origin}/?date=${date}&timelineView=rooms&open=booking-details&booking=${id}`, { waitUntil: 'load' });
        await waitForQuietTimeline(page);
        const button = card(page).getByRole('button', { name: 'Редагувати', exact: true }).first();
        await button.waitFor();
        return button;
    }
    async function edit(page, button) {
        await page.press(button);
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        await page.locator('#bookingPanel').getByText('Редагувати бронювання').first().waitFor();
    }

    const free = { ...KITCHEN, menuPositions: [{ ...KITCHEN.menuPositions[0] }, { ...KITCHEN.menuPositions[1], unitPrice: 0, subtotal: 0 }] };
    const kitchen = async (fields = {}) => {
        const event = await party({ first: 'programme' }, { kitchenFields: fields });
        return { date: event.date, id: event.ids.kitchen };
    };
    // The form saves a kitchen with tickets by their kinds, not with one sum for the entry.
    const WITH_TICKETS = { ticketQuantities: [{ code: 'birthday_child', quantity: 1 }] };
    const parties = {
        ordinary: await kitchen(), actual: await kitchen({ menuWorkflow: { mode: 'actual' } }),
        gift: await kitchen({ menuPositions: free.menuPositions }), tickets: await kitchen(WITH_TICKETS)
    };
    const place = await freshDay();
    parties.rental = { date: place.date, id: ok(await app.api(manager, 'POST', '/api/bookings', { date: place.date, time: '12:00', ...SERVICE_LINE, room: place.room.name,
        roomResourceId: place.room.id, programCode: 'ROOM_RENTAL', programName: 'Оренда кімнати', label: 'Оренда кімнати', category: 'custom', duration: 60,
        price: 3000, status: 'confirmed', customerId: customer.id, extraData: { roomReservation: { kind: 'rental', duration: 60, price: 3000 } } }, CONTEXT)).booking.id };

    const day = await freshDay();
    parties.programme = { date: day.date, id: ok(await app.api(manager, 'POST', '/api/bookings', programme(day, animation, day.hosts[0], '12:00'), CONTEXT)).booking.id };
    const WITH_MENU = ['ordinary', 'actual', 'gift', 'tickets'];

    const tickets = page => page.locator('#bookingTicketsSection');
    const fewerChildren = async page => {
        await page.locator('#banquetGuests').fill('18');
        await page.waitForFunction(() => BookingTickets.getQuote()?.ticketLines?.some(line => line.ticketTypeCode === 'regular_child' && line.quantity === 17));
    };

    /** The saved sum is hidden, so a new count of the server is not compared with it. */
    async function ticketsWithoutSums(page, role) {
        const before = await text(tickets(page));
        assert.match(before, /19 дітей × приховано приховано/, `${role}, the form: ${before}`);
        assert.match(before, /Квитки приховано/);
        assert.match(await text(summary(page)), /Квитки приховано/);
        assert.doesNotMatch(before, ZERO);
        await page.shot(`${role}-tickets-section`, page.locator('#bookingTicketQuoteTotal'));
        await fewerChildren(page);
        const after = await text(tickets(page));
        assert.doesNotMatch(after, /Було|різниця|NaN/, `${role}: ${after}`);
        assert.doesNotMatch(await text(summary(page)), /Зміна загальної суми|Попередня загальна сума|NaN/, role);
        await page.shot(`${role}-tickets-fewer-children`, page.locator('#bookingTicketQuoteTotal'));
    }

    async function hiddenSums(actor, role, size) {
        const page = await open(actor, size);
        for (const name of Object.keys(parties)) {
            const button = await openCard(page, parties[name]);
            const shown = await text(card(page));
            assert.doesNotMatch(shown, ZERO, `${role}, the card: ${name}`);
            if (WITH_MENU.includes(name)) {
                assert.match(shown, /Загальна сума приховано/, `${role}, the card: ${name}`);
                await page.shot(`${role}-${name}-card`, card(page).locator('.booking-detail-package-total').first());
            }
            await edit(page, button);
            // The sum of a programme alone is counted from the catalogue and says so.
            await summary(page).getByText(name === 'programme' ? 'Разом за каталогом' : HIDDEN).first().waitFor();
            assert.doesNotMatch(await text(summary(page)), ZERO, `${role}, the form: ${name}`);
            if (name !== 'programme') assert.match(await text(summary(page)), /(Разом|Попередня сума) ?приховано/, `${role}, the form: ${name}`);
            assert.doesNotMatch(await text(summary(page)), /Меню нижче мінімуму/);
            if (WITH_MENU.includes(name)) {
                assert.doesNotMatch(await text(page.locator('#bookingMenuPositionsList')), ZERO);
                assert.match(await text(page.locator('#bookingMenuCatalogEntrySummary')), /приховано/);
            }
            if (name === 'tickets') {
                assert.match(shown, /Звичайний дитячий.{0,40} 19 дітей приховано приховано/i, `${role}, the card: tickets`);
                await ticketsWithoutSums(page, role);
            }
            if (name === 'actual') assert.doesNotMatch(await text(page.locator('#bookingMenuWorkflowCard')), ZERO);
            await page.shot(`${role}-${name}-form`, summary(page).locator('.booking-summary-total'));
            console.log(`ok - ${size.name}, ${role}: ${name}`);
        }
        for (const name of ['actual', 'tickets']) {
            await page.goto(`${app.origin}/booking-summary.html?id=${parties[name].id}&businessContext=${CONTEXT}`, { waitUntil: 'load' });
            await page.getByText('Піца').first().waitFor();
            assert.doesNotMatch(await text(page.locator('body')), ZERO, `${role}, the sheet for print: ${name}`);
        }
        assert.deepEqual(page.unexpectedErrors(), []);
        await page.context().close();
    }

    async function shownSums(size) {
        const page = await open(director, size);
        const button = await openCard(page, parties.gift);
        const shown = await text(card(page));
        assert.doesNotMatch(shown, new RegExp(HIDDEN));
        assert.match(shown, /Компот.{0,80} 0 ₴ 0 ₴/, 'a free dish stays at zero');
        await page.shot('director-gift-card', card(page).locator('.booking-detail-package-total').first());
        await edit(page, button);
        await summary(page).getByText('Компот').waitFor();
        assert.doesNotMatch(await text(summary(page)), new RegExp(HIDDEN));
        assert.match(await text(summary(page)), /Компот .{0,120}? 0 ₴ /);
        assert.match(await text(summary(page)), /Меню 900 ₴/);
        await page.shot('director-gift-form', summary(page).locator('.booking-summary-total'));
        await edit(page, await openCard(page, parties.tickets));
        assert.match(await text(tickets(page)), /19 дітей × \d+ грн/);
        await fewerChildren(page);
        assert.match(await text(tickets(page)), /Було 6 720 грн; різниця [-−]700 грн/);
        assert.match(await text(summary(page)), /Зміна загальної суми [-−]700 ₴/);
        await page.shot('director-tickets-fewer-children', page.locator('#bookingTicketQuoteTotal'));
        assert.deepEqual(page.unexpectedErrors(), []);
        await page.context().close();
        console.log(`ok - ${size.name}, a director sees the sums and a real zero`);
    }

    /** A deposit has no kopecks: the form names the mistake, saves nothing, and then saves exactly what was typed. */
    async function wholeDeposit(size) {
        const own = await kitchen();
        const saved = async () => (await db.query('SELECT expected_amount FROM banquet_deposits d JOIN banquet_group_bookings m ON m.group_id = d.banquet_group_id WHERE m.booking_id = $1',
            [own.id])).rows.map(row => Number(row.expected_amount));
        const page = await open(director, size);
        await edit(page, await openCard(page, own));
        await summary(page).getByText('Компот').waitFor();
        const field = page.locator('#bookingDepositExpectedAmount');
        const type = async value => { await field.scrollIntoViewIfNeeded(); await page.press(field); await field.selectText(); await page.keyboard.type(value); };
        await page.getByText('Лише цілі гривні, без копійок.').waitFor();
        await type('1999,50');
        await summary(page).getByText('Завдаток лише цілими гривнями. Введіть суму без копійок.').waitFor();
        assert.equal(await field.inputValue(), '1999,50', 'the typed sum is not rounded');
        await page.shot('director-deposit-kopecks', field);
        await page.press(page.locator('#bookingForm .btn-submit'));
        await page.waitForTimeout(500);
        assert.equal(await page.locator('#bookingPanel').isVisible(), true);
        assert.deepEqual(await saved(), []);
        await type('2000');
        await summary(page).getByText('Завдаток лише цілими гривнями').waitFor({ state: 'detached' });
        await page.shot('director-deposit-whole', field);
        await page.press(page.locator('#bookingForm .btn-submit'));
        const confirm = page.getByRole('button', { name: 'Зберегти бронювання', exact: true });
        const panel = page.locator('#bookingPanel');
        if (await Promise.race([confirm.waitFor().then(() => true), panel.waitFor({ state: 'hidden' }).then(() => false)])) await page.press(confirm);
        await panel.waitFor({ state: 'hidden' });
        assert.deepEqual(await saved(), [2000]);
        assert.deepEqual(page.unexpectedErrors(), []);
        await page.context().close();
        console.log(`ok - ${size.name}, a deposit in whole hryvnias`);
    }

    /** The card of a link still reads its day, the timeline is drawn anew, and the person opens another booking: it stays. */
    async function linkDoesNotCoverTheWork(size) {
        const event = await party({ first: 'programme' });
        const { kitchen: linked, programme: other } = event.ids;
        for (const work of ['nothing', 'card', 'form']) {
            const page = await open(director, size);
            await page.goto(`${app.origin}/?date=${event.date}&timelineView=rooms`, { waitUntil: 'load' });
            await waitForQuietTimeline(page);
            let release;
            const held = new Promise(resolve => { release = resolve; });
            const asked = new Promise(resolve => {
                page.route(url => url.pathname === `/api/bookings/${event.date}`, async route => { resolve(); await held; await route.continue(); }, { times: 1 });
            });
            await page.evaluate(id => { AppState.cachedBookings = {}; window.linkOpening = _openLinkedBooking(id); }, linked);
            await asked;
            await page.evaluate(() => renderTimeline());
            const edits = card(page).getByRole('button', { name: 'Редагувати', exact: true }).first();
            if (work !== 'nothing') {
                await page.locator(`.booking-block[data-booking-id="${other}"]`).first().click();
                await edits.waitFor();
            }
            if (work === 'form') await edit(page, edits);
            release();
            await page.evaluate(() => window.linkOpening);
            if (work === 'nothing') await edits.waitFor();
            assert.equal(await card(page).isVisible(), work !== 'form', `${work}: the card`);
            assert.equal(await page.locator('#bookingPanel').isVisible(), work === 'form', `${work}: the form`);
            if (work !== 'nothing') assert.match(await text(page.locator('#bookingDetails .booking-detail-header')), new RegExp(`#${other}\\b`), `${work}: what the person opened stays`);
            assert.deepEqual(page.unexpectedErrors(), []);
            await page.context().close();
        }
        console.log(`ok - ${size.name}, a link opens its card after a redraw, but not over the work of the person`);
    }

    try {
        await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
        for (const size of SIZES) {
            await Promise.all([hiddenSums(reception, 'reception', size), hiddenSums(admin, 'admin', size), shownSums(size), wholeDeposit(size)]);
            await linkDoesNotCoverTheWork(size);
        }
    } finally {
        await browser.close();
        await db.end();
    }
    console.log(`Hidden sums passed in ${ENGINE}.`);
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
