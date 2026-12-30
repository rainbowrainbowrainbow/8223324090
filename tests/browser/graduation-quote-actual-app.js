'use strict';

// Real app, disposable database: a graduation goes from a quote to a booking and is edited there, and nothing is
// lost, doubled or recalculated on the way.
// Run: npm run test:browser:graduation:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const requirePlaywright = require('../helpers/playwright');
const { waitForQuietTimeline } = require('../helpers/browser-smoke-sync');
const { trackPageErrors } = require('./page-error-tracker');

const OUTPUT = process.env.GRADUATION_SHOT_DIR || path.resolve(__dirname, '../../output/graduation');
// CI runs this file after My Day, once in each browser.
const ENGINE = process.env.GRADUATION_BROWSER || process.env.MY_DAY_BROWSER || 'chromium';
const ONLY = process.env.GRADUATION_ONLY || '';
const DESKTOP = { name: '1440', width: 1440, height: 900 };
const PHONE = { name: '390', width: 390, height: 844, touch: true };
const LANDSCAPE = { name: '844', width: 844, height: 390, touch: true };
const NARROW = { name: '280', width: 280, height: 653, touch: true };
const ZOOMED = { name: 'zoom-200', width: 720, height: 450 };
const SATURDAY = '2099-06-06';
const NEXT_DAY = '2099-06-07';
const BANQUET_DAY = '2099-06-13';
const UNDO_DAY = '2099-06-14';
const KITCHEN_DAY = '2099-06-20';
const PACKAGE = 'Найкращий діджей';
const NOTE = 'Торт о 13:00, без горіхів';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const app = await createParkWorkFixture(['manager', 'manager', 'accountant', 'animator']);
    const { db, suffix } = app;
    const [manager, colleague, accountant, animator] = app.actors;
    const browser = await requirePlaywright()[ENGINE].launch({ headless: true });
    await db.query(`UPDATE businesses SET modules = modules || '["graduation","customers"]'::jsonb WHERE id = $1`, [app.park.id]);

    const rooms = {};
    for (const name of ['Q1', 'Q2', 'Q3']) {
        rooms[name] = { id: `qa-room-${name}-${suffix}`, name: `Зала ${name} ${suffix}` };
        await db.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active)
            VALUES ('event_genix', $1, 'room', $2, true)`, [rooms[name].id, rooms[name].name]);
    }
    const hosts = { first: 'Ведучий Перший QA', second: 'Ведуча Друга QA' };
    for (const date of [SATURDAY, NEXT_DAY, BANQUET_DAY, UNDO_DAY, KITCHEN_DAY]) {
        for (const [key, name] of Object.entries(hosts)) {
            await db.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
                VALUES ('event_genix', $1, $2, $3, '#008060', false)`, [date, `qa-host-${key}-${suffix}`, name]);
        }
    }
    const customers = {};
    for (const [key, name, phone] of [['first', `Маковецька Оксана ${suffix}`, '+380670000111'], ['second', `Гнатюк Лідія ${suffix}`, '+380670000222']]) {
        const { rows: [row] } = await db.query(
            "INSERT INTO customers (business_context, name, phone) VALUES ('event_genix', $1, $2) RETURNING id, name, phone", [name, phone]);
        customers[key] = row;
    }

    const contexts = [];
    async function open(actor, size = DESKTOP, { dark = false, address = '/graduation' } = {}) {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block',
            viewport: { width: size.width, height: size.height }, hasTouch: Boolean(size.touch), isMobile: Boolean(size.touch) });
        contexts.push(context);
        context.setDefaultTimeout(20000);
        await context.route(url => url.origin !== app.origin && url.protocol.startsWith('http'), route => route.abort());
        await context.addInitScript(({ token, user, dark }) => {
            if (sessionStorage.getItem('qa-session')) return;
            sessionStorage.setItem('qa-session', '1');
            for (const [key, value] of Object.entries({ pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user),
                pzp_crm_business_context: 'event_genix', pzp_crm_business_context_user: String(user.id),
                pzp_dark_mode: String(dark), pzp_theme: dark ? 'dark' : 'light' })) localStorage.setItem(key, value);
        }, { token: actor.token, user: actor.user, dark });
        return openTab(context, address);
    }
    async function openTab(context, address = '/graduation') {
        const page = await context.newPage();
        Object.defineProperty(page, 'failures', { get: trackPageErrors(page, { origin: app.origin }).unexpected });
        await page.goto(app.origin + address, { waitUntil: 'domcontentloaded' });
        if (address === '/graduation') await page.locator('.grad-workspace').waitFor();
        return page;
    }
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, `${ENGINE}-${name}.png`) });
    const text = async locator => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const waitText = async (locator, pattern) => {
        await locator.filter({ hasText: pattern }).first().waitFor();
        return text(locator.first());
    };
    async function fits(page, label) {
        // The opening turn of a page leaves a few stale pixels of scroll width: measure the settled page.
        await page.addStyleTag({ content: '#main-content, .page-container { animation: none !important; }' });
        const wide = await page.evaluate(() => {
            const extra = document.documentElement.scrollWidth - innerWidth;
            const box = document.querySelector('dialog[open]')?.getBoundingClientRect();
            return { extra, box: box && [box.left, box.top, innerWidth - box.right, innerHeight - box.bottom].map(Math.round) };
        });
        assert.ok(wide.extra <= 1, `${label}: sideways scrolling by ${wide.extra} px`);
        if (wide.box) assert.ok(wide.box.every(gap => gap >= -1), `${label}: the dialog leaves the screen ${wide.box}`);
    }

    const quotesOf = async note => (await db.query('SELECT * FROM graduation_quotes WHERE notes = $1 ORDER BY id', [note])).rows;
    // A column with kopecks comes from the driver as text, so a sum is always read as a number.
    const readBookings = async (where, value) => (await db.query(`SELECT * FROM bookings WHERE ${where} = $1`, [String(value)])).rows
        .map(row => ({ ...row, price: Number(row.price) }));
    const bookingsOf = quoteId => readBookings("extra_data->>'quoteId'", quoteId);
    const bookingRow = async id => (await readBookings('id', id))[0];

    async function fillQuote(page, { kids = '27', note, customer = customers.first }) {
        await page.locator('.grad-tab[data-tab="packages"]').click();
        await page.locator('#gradPkgKids').fill(kids);
        await page.locator('.grad-package-card', { hasText: PACKAGE }).getByRole('button', { name: 'Обрати пакет' }).click();
        await page.locator('.grad-workspace').waitFor();
        assert.equal(await page.locator('#gradKidsCount').inputValue(), kids, 'the number of children follows the package');
        await page.locator('#gradCustomerSearch').fill(customer.phone.slice(-9));
        await page.locator('.grad-customer-option', { hasText: customer.name }).click();
        await page.locator('#gradNotes').fill(note);
    }
    const mainButton = (page, name) => page.locator('.grad-actions').getByRole('button', { name });
    async function saveNewQuote(page, note) {
        await mainButton(page, 'Створити кошик').click();
        await page.locator('.grad-quote-state').waitFor();
        const saved = await quotesOf(note);
        assert.equal(saved.length, 1, 'one quote is saved');
        return saved[0];
    }
    async function fillBooking(page, { date = SATURDAY, time = '12:07', room = rooms.Q1, host = hosts.first } = {}) {
        const dialog = page.locator('#gradBookingDialog');
        await dialog.waitFor();
        await dialog.locator('input[name=date]').fill(date);
        await dialog.locator('input[name=time]').fill(time);
        await dialog.locator(`select[name=room] option[value="${room.id}"]`).waitFor({ state: 'attached' });
        await dialog.locator('select[name=room]').selectOption(room.id);
        await dialog.locator('select[name=host] option', { hasText: host }).waitFor({ state: 'attached' });
        await dialog.locator('select[name=host]').selectOption({ index: (await dialog.locator('select[name=host] option').allInnerTexts()).findIndex(item => item.includes(host)) });
        return dialog;
    }
    async function bookedQuote(actor, note, fields = {}) {
        const page = await open(actor);
        await fillQuote(page, { note });
        const quote = await saveNewQuote(page, note);
        await mainButton(page, 'Забронювати').click();
        const dialog = await fillBooking(page, fields);
        await dialog.getByRole('button', { name: 'Забронювати' }).click();
        await dialog.waitFor({ state: 'detached' });
        await page.context().close();
        const [booking] = await bookingsOf(quote.id);
        return { quote, booking };
    }
    async function openCard(page) {
        const details = page.locator('#bookingModal');
        await details.getByRole('button', { name: 'Редагувати', exact: true }).click();
        const card = page.locator('#graduationBookingCard');
        await card.waitFor();
        await card.locator(`select[name=room] option[value="${rooms.Q2.id}"]`).waitFor({ state: 'attached' });
        return card;
    }
    /** The same, but the banquet may leave its own marks in the extra data. */
    function assertAgreed(after, before, changed = {}) {
        const agreed = ({ extra_data: { banquetGroup, multiActivity, ...rest } }) => rest;
        assert.deepEqual(agreed(after), agreed(before));
        assertSameBooking(after, before, { extra_data: after.extra_data, ...changed });
    }
    async function openBanquetForm(page, from = page.locator('#bookingModal').getByRole('button', { name: 'Редагувати', exact: true }).first()) {
        await waitForQuietTimeline(page);
        await from.click();
        const notice = page.locator('#bookingAgreedGraduation');
        await notice.waitFor();
        // The deposit is the last thing the form reads: a note typed before it would be replaced by the saved one.
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        return notice;
    }
    async function saveBanquetForm(page, note) {
        await page.locator('#bookingNotes').fill(note);
        await waitForQuietTimeline(page);
        await page.locator('#bookingForm .btn-submit').click();
        const confirm = page.getByRole('button', { name: 'Зберегти бронювання', exact: true });
        const panel = page.locator('#bookingPanel');
        await Promise.race([confirm.waitFor(), panel.waitFor({ state: 'hidden' })]);
        if (await confirm.isVisible()) await confirm.click();
        await panel.waitFor({ state: 'hidden' });
    }
    /** From the card of a graduation to a new programme in the form, before the save. */
    async function chooseNewProgramme(page) {
        await waitForQuietTimeline(page);
        await (await openCard(page)).getByRole('button', { name: 'Замінити програму' }).click();
        const slime = page.locator('.program-icon[data-program-id="mk_slime"]');
        await slime.waitFor();
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        assert.equal(await page.evaluate(() => isRoomFirstTimelineView()), false, 'programmes are chosen in «Свята»');
        await waitForQuietTimeline(page);
        await slime.click();
    }
    async function askToReplace(page) {
        await page.locator('#bookingForm .btn-submit', { hasText: 'Зберегти зміни' }).click();
        const question = page.locator('.confirm-dialog');
        await question.waitFor();
        await question.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
        return question;
    }
    /** At every size both answers and the old and new sum are on the screen without scrolling. */
    async function questionFits(page, question) {
        for (const size of [PHONE, LANDSCAPE, NARROW, ZOOMED]) {
            await page.setViewportSize({ width: size.width, height: size.height });
            for (const answer of await question.getByRole('button').all()) {
                const box = await answer.boundingBox();
                assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height,
                    `«${await answer.innerText()}» is out of the screen at ${size.name}: ${JSON.stringify(box)}`);
            }
            assert.ok(await question.locator('.confirm-message').evaluate(message => {
                const sum = document.createRange();
                sum.selectNodeContents([...message.childNodes].find(node => node.textContent.startsWith('Сума: ')));
                return sum.getBoundingClientRect().bottom <= message.getBoundingClientRect().bottom;
            }), `the sums are hidden at ${size.name}`);
        }
    }
    /** What a person can press in the card. */
    const actionsOf = async card => (await card.locator('button:visible').allInnerTexts()).map(name => name.trim());
    const cardAddress = booking => `/?date=${booking.date}&open=booking-details&booking=${booking.id}`;
    /** Everything of the booking except what was changed on purpose. */
    function assertSameBooking(after, before, changed = {}) {
        const plain = row => { const copy = structuredClone(row); delete copy.updated_at; return copy; };
        assert.deepEqual(plain(after), { ...plain(before), ...changed });
    }
    /**
     * The agreed event: 25 125, 37 minutes as 17 + 20, 27 children, 31 guests, 4 adults, 5 tables, cash, a kitchen text typed by hand.
     * With `menu` a part of the sum is a menu in the same record.
     */
    async function agreedEvent(id, { date, time = '12:07', line = 'manual_animator_CGR', room, customer = customers.first, kitchen = true, menu = 0 }) {
        const at = minutes => { const all = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + minutes; return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`; };
        const parts = [['Перша частина', 0, 17], ['Друга частина', 17, 20]];
        const extra = {
            kidsCount: 27, eventStartTime: time, eventEndTime: at(37), eventTimeMode: 'manual', quotePrice: 25125,
            ...(kitchen ? { kitchen: { mode: 'manual', guests: 31, adults: 4, text: 'Нагетси, компот; без горіхів' } } : {}),
            ...(menu ? { bookingPackage: { schemaVersion: 2, programBasePrice: 25125 - menu, positionsSubtotal: menu, entryCharge: null, entrySubtotal: 0, finalTotal: 25125,
                menuPositions: [{ id: 'qa-pizza', title: 'Піца', quantity: 3, unitPrice: menu / 3, subtotal: menu }], serviceEvents: [], source: 'booking_workspace' } } : {}),
            serviceTiming: parts.map(([name, from, length], index) => ({ serviceId: index + 1, name, startTime: at(from), endTime: at(from + length), durationMin: length })),
            graduationSegments: parts.map(([title, from, length]) => ({ title, startOffsetMin: from, durationMin: length,
                startTime: at(from), endTime: at(from + length), roomResourceId: room.id, room: room.name }))
        };
        await db.query(`INSERT INTO bookings (id, business_context, date, time, line_id, room, room_resource_id, program_name, label, category, duration, price,
                kids_count, banquet_guests, banquet_adults, banquet_tables, banquet_menu, payment_method, status, notes, customer_id, extra_data, created_by)
            VALUES ($1, 'event_genix', $2, $3, $4, $5, $6, 'Випускний: Погоджена подія', 'Випускний: Погоджена подія', 'graduation', 37, 25125,
                27, $7, $8, $9, $10, 'cash', 'confirmed', 'Перша примітка', $11, $12, $13)`,
        [id, date, time, line, room.name, room.id, ...(kitchen ? [31, 4, 5, menu ? 'Піца - 3 порції × 300 грн' : 'Меню вписано вручну'] : [null, null, null, null]), customer.id, JSON.stringify(extra), manager.username]);
        return bookingRow(id);
    }
    const linkedRecords = async id => (await db.query(
        `SELECT (SELECT json_agg(f ORDER BY f.id) FROM (SELECT id, amount, type, booking_id FROM finance_transactions WHERE booking_id = $1) f) AS finance,
                (SELECT json_agg(c ORDER BY c.id) FROM (SELECT id, full_name, booking_id FROM graduation_children WHERE booking_id = $1) c) AS children,
                (SELECT json_agg(p ORDER BY p.id) FROM (SELECT id, name, booking_id FROM graduation_child_packs WHERE booking_id = $1) p) AS packs`, [id])).rows[0];
    const income = async id => ((await linkedRecords(id)).finance || []).map(row => Number(row.amount));
    /**
     * An undone change: every value is back, and what the change had added to the record is empty. The undo is a full save, so
     * the server counts a package again and keeps the banquet terms of the day, as it does for every booking.
     */
    function assertUndone(after, before) {
        const { bookingPackage, ...agreed } = before.extra_data;
        const { bookingPackage: counted, banquetTerms, banquetTermsSnapshot, ...kept } = after.extra_data;
        assertSameBooking(after, before, { pinata_mode: 'none', extra_data: after.extra_data });
        assert.deepEqual(Object.fromEntries(Object.entries(kept).filter(([key, value]) => key in agreed || value !== null)), agreed);
        assert.deepEqual([counted.finalTotal, counted.menuPositions.length], [before.price, bookingPackage?.menuPositions.length || 0]);
    }

    const cases = {
        async 'from a quote to an edited booking, desktop'() { await fullPath(DESKTOP, { dark: false, room: rooms.Q1, host: hosts.first, note: `${NOTE} · ПК` }); },
        async 'from a quote to an edited booking, phone'() { await fullPath(PHONE, { dark: true, room: rooms.Q2, host: hosts.second, note: `${NOTE} · телефон` }); },

        async 'the agreed event of 25 125 changes only its note'() {
            const before = await agreedEvent(`QA-${suffix}`, { date: NEXT_DAY, room: rooms.Q3 });
            const { id } = before;
            const { rows: [pack] } = await db.query(
                "INSERT INTO graduation_child_packs (name, booking_id, business_context) VALUES ('Клас QA', $1, 'event_genix') RETURNING id", [id]);
            await db.query(`INSERT INTO graduation_children (full_name, booking_id, child_pack_id, business_context, sort_order)
                VALUES ('Тестова Дитина', $1, $2, 'event_genix', 1)`, [id, pack.id]);
            const linked = await linkedRecords(id);

            const page = await open(manager, DESKTOP, { address: cardAddress(before) });
            const card = await openCard(page);
            assert.match(await text(card.locator('[data-info]')), /Погоджена подія · 37 хв · 25 125,00 ₴/);
            assert.deepEqual(await card.locator('form').evaluate(form => [form.elements.date.value, form.elements.time.value, form.elements.kidsCount.value, form.elements.room.value]),
                [NEXT_DAY, '12:07', '27', rooms.Q3.id]);
            await waitText(card.locator('[data-client]'), customers.first.name);
            assert.deepEqual(await actionsOf(card), ['Зберегти', 'Скасувати', 'Замінити програму'], 'a graduation without a banquet has no banquet form');
            await shot(page, 'regression-card');
            await card.getByRole('button', { name: 'Зберегти' }).click();
            await card.waitFor({ state: 'detached' });
            assert.deepEqual(await bookingRow(id), before, 'saving without changes writes nothing');

            await page.goto(app.origin + cardAddress(before), { waitUntil: 'domcontentloaded' });
            const again = await openCard(page);
            await again.locator('textarea[name=notes]').fill('Друга примітка');
            await again.getByRole('button', { name: 'Зберегти' }).click();
            await again.waitFor({ state: 'detached' });
            assertSameBooking(await bookingRow(id), before, { notes: 'Друга примітка' });
            const now = await linkedRecords(id);
            assert.deepEqual([now.children, now.packs], [linked.children, linked.packs], 'the children and their pack stay linked');
            assert.deepEqual((now.finance || []).map(row => Number(row.amount)), [25125], 'the income is the agreed sum, once');
            assert.deepEqual(page.failures, []);
        },

        async 'a lost answer never makes a second quote, booking or change'() {
            const note = `Обрив ${suffix}`;
            const page = await open(manager);
            await fillQuote(page, { note });
            /** The server finishes its work, the answer does not come back. */
            const loseAnswer = async pattern => page.route(pattern, async route => {
                if (route.request().method() === 'GET') return route.continue();
                await route.fetch();
                return route.abort('connectionreset');
            });
            await loseAnswer('**/api/graduation/quotes*');
            await mainButton(page, 'Створити кошик').click();
            await waitText(page.locator('#gradQuoteMessage'), /підтвердження|відповіді/i);
            assert.equal((await quotesOf(note)).length, 1, 'the first attempt was saved');
            await shot(page, 'lost-answer');
            await page.unroute('**/api/graduation/quotes*');
            const quote = await saveNewQuote(page, note);

            await mainButton(page, 'Забронювати').click();
            const dialog = await fillBooking(page, { room: rooms.Q3, host: hosts.second, time: '16:30' });
            await loseAnswer('**/api/graduation/quotes/*/booking*');
            await dialog.getByRole('button', { name: 'Забронювати' }).click();
            await waitText(dialog.locator('[data-issue]'), /другого бронювання не буде/);
            assert.equal((await bookingsOf(quote.id)).length, 1);
            await page.unroute('**/api/graduation/quotes/*/booking*');
            await dialog.getByRole('button', { name: 'Забронювати' }).click();
            await dialog.waitFor({ state: 'detached' });
            const booked = await bookingsOf(quote.id);
            assert.equal(booked.length, 1, 'the repeat finds the same booking');

            await page.goto(app.origin + cardAddress(booked[0]), { waitUntil: 'domcontentloaded' });
            const card = await openCard(page);
            await card.locator('textarea[name=notes]').fill('Записано без відповіді');
            await loseAnswer('**/api/bookings/*');
            await card.getByRole('button', { name: 'Зберегти' }).click();
            await waitText(card.locator('[role=alert]'), /двічі зміни не запишуться/);
            assert.equal(await card.locator('textarea[name=notes]').inputValue(), 'Записано без відповіді');
            await page.unroute('**/api/bookings/*');
            const saved = await bookingRow(booked[0].id);
            await card.getByRole('button', { name: 'Зберегти' }).click();
            await card.waitFor({ state: 'detached' });
            assert.deepEqual(await bookingRow(booked[0].id), saved, 'the repeat changes nothing');
            assert.equal(saved.notes, 'Записано без відповіді');
            assert.deepEqual(page.failures, []);
        },

        async 'a pasted class list is added once and printed in full'() {
            const note = `Клас ${suffix}`;
            const page = await open(manager);
            await fillQuote(page, { note });
            const quote = await saveNewQuote(page, note);
            const names = [...'абвгдежзийклмнопрстуфхцчшюя'].map((letter, index) => `${index % 2 ? 'Олег' : 'Марія'} Тест${letter}енко`);
            const list = ['ПІБ\tСтать\tКлас', ...names.map(name => `${name}\t\t4-А`)].join('\n');
            const childrenOf = async () => (await db.query('SELECT full_name FROM graduation_children WHERE graduation_quote_id = $1 ORDER BY sort_order, id', [quote.id])).rows.map(row => row.full_name);
            const dialog = page.locator('#gradRosterDialog');
            const paste = async value => {
                await page.getByRole('button', { name: 'Вставити списком' }).first().click();
                await dialog.locator('textarea').fill(value);
                await dialog.getByRole('button', { name: 'Перевірити' }).click();
                await dialog.locator('[data-total]').waitFor();
            };

            await page.locator('.grad-tab[data-tab="diplomas"]').click();
            assert.equal(await text(page.locator('.grad-diploma-kicker')), quote.quote_number, 'the event from the constructor is chosen');
            await paste(list.replace(names[4], names[4].replace(' ', ' 5 ')));
            await waitText(dialog.locator('[data-group="wrong"]'), /Рядок 6\./);
            await shot(page, 'roster-wrong');
            assert.deepEqual(await childrenOf(), [], 'a list with a mistake adds nobody');
            await dialog.getByRole('button', { name: 'Змінити список' }).click();
            await dialog.locator('textarea').fill(list);
            await dialog.getByRole('button', { name: 'Перевірити' }).click();
            await page.route('**/children/import*', async route => {
                if (route.request().postDataJSON().preview) return route.continue();
                await route.fetch();
                return route.abort('connectionreset');
            });
            await dialog.getByRole('button', { name: 'Додати 27 дітей' }).click();
            await waitText(dialog.locator('[data-issue]'), /дітей не буде двічі/);
            assert.deepEqual(await childrenOf(), names, 'the first attempt was saved');
            await page.unroute('**/children/import*');
            await dialog.getByRole('button', { name: 'Додати 27 дітей' }).click();
            await dialog.waitFor({ state: 'detached' });
            assert.deepEqual(await childrenOf(), names, 'and the repeat added nobody');

            await page.goto(app.origin + '/graduation', { waitUntil: 'domcontentloaded' });
            await page.locator('.grad-tab[data-tab="diplomas"]').click();
            await waitText(page.locator('.grad-diploma-summary'), /27 з 27/);
            assert.equal(await page.locator('.grad-diploma-row strong').count(), 27);
            await paste(list);
            await waitText(dialog.locator('[data-total]'), /Нових дітей немає/);
            assert.equal(await dialog.locator('[type=submit]').isVisible(), false, 'nothing to add');
            await fits(page, 'the checked list');
            await shot(page, 'roster-known');
            await dialog.getByRole('button', { name: 'Закрити' }).click();
            assert.equal((await childrenOf()).length, 27);

            const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Зберегти всі в PDF' }).click()]);
            const pdf = fs.readFileSync(await file.path(), 'latin1');
            assert.equal(pdf.match(/\/Type\s*\/Page\b/g).length, 27, 'a page for every child');
            await page.locator('.grad-diploma-pill', { hasText: 'У PDF' }).first().waitFor();
            const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: `Переглянути диплом: ${names[2]}` }).click()]);
            await popup.locator('.diploma-name', { hasText: names[2] }).waitFor();
            assert.doesNotMatch(await popup.locator('body').innerText(), /GRAD-/, 'the quote number is not printed for a child');
            await popup.close();
            assert.deepEqual(page.failures, []);

            const reader = await open(accountant, PHONE, { dark: true });
            await reader.locator('.grad-tab[data-tab="diplomas"]').click();
            await reader.locator('.grad-diploma-quote-select select').selectOption(String(quote.id));
            await waitText(reader.locator('.grad-diploma-summary'), /27 з 27/);
            await fits(reader, 'diplomas on a phone');
            await reader.getByRole('button', { name: 'Вставити списком' }).first().click();
            const refused = reader.locator('#gradRosterDialog');
            await refused.locator('textarea').fill('Зайва Дитина');
            await refused.getByRole('button', { name: 'Перевірити' }).click();
            await waitText(refused.locator('[data-issue]'), /бракує прав/);
            assert.equal(await refused.locator('textarea').inputValue(), 'Зайва Дитина');
            await fits(reader, 'the import window on a phone');
            await shot(reader, 'roster-phone');
        },

        async 'a server fault keeps the typed work'() {
            const note = `Збій ${suffix}`;
            const page = await open(manager);
            await fillQuote(page, { note, kids: '23' });
            await page.route('**/api/graduation/quotes*', route => (route.request().method() === 'POST'
                ? route.fulfill({ status: 503, json: { error: 'QA fault' } }) : route.continue()));
            await mainButton(page, 'Створити кошик').click();
            const message = await waitText(page.locator('#gradQuoteMessage'), /підтвердження|відповіді|сервер/i);
            assert.doesNotMatch(message, /QA fault|Internal/);
            await page.unroute('**/api/graduation/quotes*');
            assert.equal((await quotesOf(note)).length, 0);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.locator('.grad-workspace').waitFor();
            assert.deepEqual([await page.locator('#gradKidsCount').inputValue(), await page.locator('#gradNotes').inputValue()], ['23', note], 'the draft survives a refresh');
            await page.locator('.grad-customer-linked', { hasText: customers.first.name }).waitFor();
            await page.goto(app.origin + '/customers', { waitUntil: 'domcontentloaded' });
            await page.goBack({ waitUntil: 'domcontentloaded' });
            await page.locator('.grad-workspace').waitFor();
            assert.equal(await page.locator('#gradNotes').inputValue(), note, 'the draft survives leaving and going back');
            const quote = await saveNewQuote(page, note);
            assert.equal(quote.kids_count, 23);
        },

        async 'two windows: the second one sees the change and keeps its own'() {
            const note = `Дві вкладки ${suffix}`;
            const page = await open(manager);
            await fillQuote(page, { note });
            const quote = await saveNewQuote(page, note);
            const second = await open(colleague);
            await second.locator('.grad-tab[data-tab="quotes"]').click();
            await second.locator(`#gradQuote${quote.id}`).getByRole('button', { name: 'Відкрити', exact: true }).click();
            await second.locator('.grad-quote-state', { hasText: quote.quote_number }).waitFor();
            await page.locator('#gradKidsCount').fill('30');
            await page.locator('#gradKidsCount').blur();
            await mainButton(page, 'Зберегти зміни').click();
            await mainButton(page, 'Усе збережено').waitFor();
            const changed = (await quotesOf(note))[0];
            assert.deepEqual([changed.id, changed.quote_number, changed.kids_count], [quote.id, quote.quote_number, 30], 'an edit keeps the quote');

            await second.locator('#gradNotes').fill(`${note} · друга`);
            await mainButton(second, 'Зберегти зміни').click();
            await waitText(second.locator('#gradQuoteMessage'), /змінили/);
            assert.equal(await second.locator('#gradNotes').inputValue(), `${note} · друга`, 'the draft stays');
            assert.deepEqual((await quotesOf(note))[0], changed, 'the refused save changed nothing');
            await shot(second, 'two-windows');
            await mainButton(second, 'Створити копію').click();
            await second.locator('.grad-quote-state').filter({ hasNotText: quote.quote_number }).waitFor();
            const [copy] = await quotesOf(`${note} · друга`);
            assert.notEqual(copy.id, quote.id, 'a copy is a separate quote');
            assert.deepEqual((await quotesOf(note))[0], changed);
        },

        async 'two windows: a booking changed meanwhile keeps the typed change'() {
            const { booking } = await bookedQuote(manager, `Картка двічі ${suffix}`, { room: rooms.Q2, host: hosts.first, time: '16:30' });
            const mine = await open(manager, DESKTOP, { address: cardAddress(booking) });
            const theirs = await open(colleague, DESKTOP, { address: cardAddress(booking) });
            const myCard = await openCard(mine);
            const theirCard = await openCard(theirs);
            await theirCard.locator('textarea[name=notes]').fill('Колега: додати кульки');
            await theirCard.getByRole('button', { name: 'Зберегти' }).click();
            await theirCard.waitFor({ state: 'detached' });

            await myCard.locator('input[name=kidsCount]').fill('26');
            await myCard.getByRole('button', { name: 'Зберегти' }).click();
            await waitText(myCard.locator('[role=alert]'), /Поки ви редагували, бронювання змінили: примітка: Колега: додати кульки\./);
            assert.deepEqual([await myCard.locator('input[name=kidsCount]').inputValue(), await myCard.locator('textarea[name=notes]').inputValue()],
                ['26', 'Колега: додати кульки']);
            assert.equal((await bookingRow(booking.id)).kids_count, 27, 'nothing is overwritten without a second look');
            await shot(mine, 'booking-changed-meanwhile');
            await myCard.getByRole('button', { name: 'Зберегти' }).click();
            await myCard.waitFor({ state: 'detached' });
            const saved = await bookingRow(booking.id);
            assert.deepEqual([saved.kids_count, saved.notes, saved.price, saved.duration], [26, 'Колега: додати кульки', booking.price, booking.duration]);
        },

        async 'in a banquet: the neighbour keeps the graduation, its card changes only itself'() {
            // A business with its own module list has no kitchen yet, so the park works here the way it did before that list.
            await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
            const graduation = await agreedEvent(`QA-B1-${suffix}`, { date: BANQUET_DAY, room: rooms.Q1, line: `qa-host-first-${suffix}`, kitchen: false });
            const together = { date: BANQUET_DAY, room: rooms.Q1.name, roomResourceId: rooms.Q1.id, status: 'confirmed', customerId: customers.first.id };
            const order = await app.api(manager, 'POST', '/api/bookings', { ...together, time: '13:00', lineId: 'banquet-service', label: 'Кухня',
                programName: 'Кухонне замовлення', programCode: 'KITCHEN', category: 'custom', duration: 60, price: 0,
                banquetGuests: 27, banquetAdults: 6, banquetTables: 2, banquetMenu: 'Піца 4 шт' });
            assert.equal(order.status, 200, JSON.stringify(order.data));
            const kitchen = await bookingRow(order.data.booking.id);

            const page = await open(manager, DESKTOP, { address: cardAddress(kitchen) });
            const notice = await openBanquetForm(page);
            assert.match(await text(notice), /Погоджена подія · 12:07–12:44/);
            await saveBanquetForm(page, 'Торт винести о 13:30');
            const grouped = await bookingRow(graduation.id);
            assertAgreed(grouped, graduation);
            const ordered = await bookingRow(kitchen.id);
            assert.deepEqual([ordered.extra_data.bookingWorkspace.comments.kitchen, ordered.time, ordered.banquet_menu, ordered.banquet_guests, ordered.banquet_tables],
                ['Торт винести о 13:30', '13:00', 'Піца 4 шт', 27, 2], 'the order gets its comment and keeps the rest');

            await page.goto(app.origin + cardAddress(kitchen), { waitUntil: 'domcontentloaded' });
            await (await openBanquetForm(page)).getByRole('button', { name: 'Відкрити картку випускного' }).click();
            const card = page.locator('#graduationBookingCard');
            await card.locator(`select[name=room] option[value="${rooms.Q2.id}"]`).waitFor({ state: 'attached' });
            assert.match(await text(card.locator('[data-banquet]')), /Випускний у банкеті разом із: Кухня о 13:00\./);
            assert.deepEqual([await card.locator('input[name=date]').isDisabled(), await card.locator('input[name=customer]').isVisible(), await card.locator('[data-program]').isVisible()],
                [true, false, false], 'the day and the client belong to the banquet');
            const theirs = await open(colleague, PHONE, { dark: true, address: cardAddress(graduation) });
            const theirCard = await openCard(theirs);
            await fits(theirs, 'the card in a banquet on a phone');
            await shot(theirs, 'banquet-card-phone');

            await card.locator('input[name=time]').fill('12:22');
            await card.locator('select[name=room]').selectOption(rooms.Q2.id);
            await shot(page, 'banquet-card');
            await card.getByRole('button', { name: 'Зберегти' }).dblclick();
            await card.waitFor({ state: 'detached' });
            const moved = await bookingRow(graduation.id);
            assertSameBooking(moved, grouped, { time: '12:22', room: rooms.Q2.name, room_resource_id: rooms.Q2.id, extra_data: moved.extra_data });
            assert.deepEqual(moved.extra_data.graduationSegments.map(part => [part.startTime, part.endTime, part.durationMin, part.roomResourceId]),
                [['12:22', '12:39', 17, rooms.Q2.id], ['12:39', '12:59', 20, rooms.Q2.id]], 'the parts move together with their lengths');

            await theirCard.locator('textarea[name=notes]').fill('Колега: додати кульки');
            await theirCard.getByRole('button', { name: 'Зберегти' }).click();
            await waitText(theirCard.locator('[role=alert]'), /Поки ви редагували, бронювання змінили/);
            assert.deepEqual(await bookingRow(graduation.id), moved, 'nothing is overwritten without a second look');
            assert.equal(await theirCard.locator('textarea[name=notes]').inputValue(), 'Колега: додати кульки');
            await theirCard.getByRole('button', { name: 'Зберегти' }).click();
            await theirCard.waitFor({ state: 'detached' });
            const noted = await bookingRow(graduation.id);
            assertSameBooking(noted, moved, { notes: 'Колега: додати кульки' });

            // «Свята» has nothing to save here without a programme, so the card opens the banquet form in «Кімнати».
            await theirs.goto(`${app.origin}${cardAddress(graduation)}&timelineView=animators`, { waitUntil: 'domcontentloaded' });
            const fromCard = (await openCard(theirs)).getByRole('button', { name: 'Відкрити форму банкету' });
            assert.equal(await theirs.evaluate(() => isRoomFirstTimelineView()), false);
            await openBanquetForm(theirs, fromCard);
            await shot(theirs, 'banquet-form-from-card');
            const heading = await text(theirs.locator('#bookingForm .booking-context-card'));
            assert.ok(heading.includes(rooms.Q1.name) && !heading.includes(rooms.Q2.name), `the common room, not the own room of the graduation: ${heading}`);
            assert.equal(await theirs.locator('#bookingTime').inputValue(), '13:00', 'the start of the kitchen');
            await theirs.locator('#bookingTime').selectOption('13:30');
            await saveBanquetForm(theirs, 'Кухня на пів години пізніше');
            const later = await bookingRow(kitchen.id);
            assert.deepEqual([later.time, later.extra_data.bookingWorkspace.comments.kitchen, later.banquet_menu], ['13:30', 'Кухня на пів години пізніше', 'Піца 4 шт']);
            assertAgreed(await bookingRow(graduation.id), noted);
            assert.deepEqual([...page.failures, ...theirs.failures], []);
        },

        async 'in a banquet led by the graduation: the form changes only what is common'() {
            const graduation = await agreedEvent(`QA-B2-${suffix}`, { date: BANQUET_DAY, time: '16:07', room: rooms.Q3, line: `qa-host-second-${suffix}`, customer: customers.second });
            const show = await app.api(manager, 'POST', '/api/bookings', { date: BANQUET_DAY, time: '17:00', room: rooms.Q3.name, roomResourceId: rooms.Q3.id,
                status: 'confirmed', customerId: customers.second.id, lineId: `qa-host-second-${suffix}`, label: 'Анімація 120хв', programName: 'Анімація 120хв',
                programId: 'anim120', programCode: 'АН', category: 'animation', duration: 120, price: 2500, kidsCount: 15 });
            assert.equal(show.status, 200, JSON.stringify(show.data));
            const animation = await bookingRow(show.data.booking.id);
            const before = await bookingRow(graduation.id);

            const page = await open(manager, DESKTOP, { address: cardAddress(animation) });
            const notice = await openBanquetForm(page);
            assert.match(await text(notice), /Гостей і кухню теж погоджено у випускному/);
            const locked = selector => page.locator(selector).evaluate(node => Boolean(node.closest('[inert]')));
            assert.deepEqual([await locked('#banquetFields'), await locked('#bookingTime')], [true, false], 'what the card owns is not typed here');
            assert.equal(await page.locator('#bookingTime').inputValue(), '17:00', 'the start of the opened programme, not of the graduation');
            await shot(page, 'banquet-form');
            await page.locator('#selectedActivitiesList [data-activity-time-id="anim120"]').selectOption('17:30');
            await saveBanquetForm(page, 'Гості приїдуть автобусом');
            assertAgreed(await bookingRow(graduation.id), before);
            const saved = await bookingRow(animation.id);
            assert.deepEqual([saved.time, saved.price, saved.extra_data.bookingWorkspace.comments.activity], ['17:30', 2500, 'Гості приїдуть автобусом'],
                'the comment and the start belong to the opened programme');

            // In «Кімнати» the same banquet shows its kitchen, and here that is the agreed one: only the note can change.
            await page.goto(`${app.origin}${cardAddress(graduation)}&timelineView=rooms`, { waitUntil: 'domcontentloaded' });
            await openBanquetForm(page, (await openCard(page)).getByRole('button', { name: 'Відкрити форму банкету' }));
            assert.deepEqual([await locked('#banquetFields'), await locked('#bookingTime')], [true, true]);
            assert.equal(await page.locator('#bookingNotes').inputValue(), 'Перша примітка');
            await saveBanquetForm(page, 'Друга примітка');
            assertAgreed(await bookingRow(graduation.id), before, { notes: 'Друга примітка' });
            assertAgreed(await bookingRow(animation.id), saved);
            assert.deepEqual(page.failures, []);
        },

        async 'a kitchen added to a booked graduation joins it and is changed alone'() {
            await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
            const { booking } = await bookedQuote(manager, `Кухня ${suffix}`, { date: KITCHEN_DAY, room: rooms.Q2, host: hosts.first });
            const before = await bookingRow(booking.id);
            const page = await open(manager, DESKTOP, { address: `/?date=${KITCHEN_DAY}&timelineView=rooms` });
            await waitForQuietTimeline(page);
            await page.getByRole('button', { name: 'Нова бронь' }).first().click();
            const panel = page.locator('#bookingPanel');
            await page.locator('#bookingTime').selectOption('13:00');
            // The form learns whose party is in the room later than it checks whether the room is free.
            const refused = Promise.withResolvers();
            await page.route('**/api/banquets/by-booking/**', async route => { await refused.promise; await route.continue(); }, { times: 1 });
            await page.locator('#roomSelect').selectOption(rooms.Q2.name);
            await waitText(panel, /Кімната зайнята: Випускний: Найкращий діджей о 12:07\./);
            refused.resolve();
            await waitText(panel, /Банкет буде створено з активності 12:07/);
            await page.waitForFunction(() => BookingDrawerState.bookingTimePreflight.status === 'free');
            assert.doesNotMatch(await text(panel), /Кімната зайнята/);
            for (const [field, value] of [['#banquetGuests', '31'], ['#banquetAdults', '4'], ['#banquetTables', '5']]) await page.locator(field).fill(value);
            if (!await page.locator('#bookingGuestArrivalTime').inputValue()) await page.locator('#bookingGuestArrivalTime').fill('12:00');
            await saveBanquetForm(page, 'Нагетси, компот');

            const { rows: party } = await db.query(`SELECT member.booking_id, member.role FROM banquet_group_bookings member
                JOIN banquet_group_bookings mine ON mine.group_id = member.group_id WHERE mine.booking_id = $1 ORDER BY member.sort_order, member.id`, [before.id]);
            assert.deepEqual(party.map(member => member.role), ['primary', 'kitchen']);
            assert.equal(party[0].booking_id, before.id, 'the graduation leads the party');
            const kitchen = await bookingRow(party[1].booking_id);
            assert.deepEqual([kitchen.time, kitchen.banquet_guests, kitchen.banquet_adults, kitchen.banquet_tables, kitchen.customer_id], ['13:00', 31, 4, 5, before.customer_id]);
            assertAgreed(await bookingRow(before.id), before);

            await page.goto(app.origin + cardAddress(before), { waitUntil: 'domcontentloaded' });
            const card = await openCard(page);
            assert.match(await text(card.locator('[data-banquet]')), /Випускний у банкеті разом із: Кухня о 13:00\./);
            const notice = await openBanquetForm(page, card.getByRole('button', { name: 'Відкрити форму банкету' }));
            assert.doesNotMatch(await text(notice), /Гостей і кухню|Кухню додають/);
            await page.locator('#banquetAdults').fill('5');
            await page.locator('#bookingTime').selectOption('13:30');
            await saveBanquetForm(page, 'Нагетси, компот; без горіхів');
            const changed = await bookingRow(kitchen.id);
            assert.deepEqual([changed.time, changed.banquet_guests, changed.banquet_adults, changed.banquet_tables, changed.extra_data.bookingWorkspace.comments.kitchen],
                ['13:30', 31, 5, 5, 'Нагетси, компот; без горіхів']);
            assertAgreed(await bookingRow(before.id), before);
            assert.deepEqual([await income(before.id), await income(kitchen.id)], [[before.price], [changed.price]], 'each part has its own income, once');
            assert.deepEqual(page.failures, []);
        },

        async 'a new programme shows what ends before the save and can be undone'() {
            const before = await agreedEvent(`QA-P1-${suffix}`,
                { date: BANQUET_DAY, time: '18:07', room: rooms.Q2, line: `qa-host-first-${suffix}`, menu: 900 });
            const { id } = before;
            const openQuestion = async page => {
                await chooseNewProgramme(page);
                const heading = await text(page.locator('#bookingForm .booking-context-card'));
                assert.match(heading, /Діти: 27\b/, 'the children of the graduation, not its 31 guests');
                const question = await askToReplace(page);
                assert.equal(await text(question.locator('.confirm-message')), 'Замінити погоджений випускний? '
                    + 'Сума: 25 125 ₴ → 11 430 ₴, з них кухня 900 ₴ Час: 18:07–18:44 → 18:07–18:52 '
                    + 'Програма: Випускний: Погоджена подія → МК Слайми Дітей: 27 '
                    + 'Погоджена сума й частини випускного більше не діятимуть. Гості, кухня, клієнт і завдаток лишаються.');
                return question;
            };

            const phone = await open(colleague, PHONE, { dark: true, address: `${cardAddress(before)}&timelineView=rooms` });
            const doubt = await openQuestion(phone);
            await fits(phone, 'the question on a phone');
            await shot(phone, 'new-programme-phone');
            await questionFits(phone, doubt);
            await doubt.getByRole('button', { name: 'Повернутися до форми' }).click();
            await doubt.waitFor({ state: 'detached' });
            await phone.locator('#bookingForm .btn-submit:enabled', { hasText: 'Зберегти зміни' }).waitFor();
            assert.deepEqual(await bookingRow(id), before, 'a refusal saves nothing');

            const page = await open(manager, DESKTOP, { address: `${cardAddress(before)}&timelineView=animators` });
            const question = await openQuestion(page);
            await shot(page, 'new-programme');
            await question.getByRole('button', { name: 'Замінити програму' }).click();
            await page.locator('#bookingPanel').waitFor({ state: 'hidden' });
            const replaced = await bookingRow(id);
            assertSameBooking(replaced, before, { program_id: 'mk_slime', program_code: replaced.program_code, program_name: 'МК Слайми', label: replaced.label,
                category: 'masterclass', duration: 45, price: 11430, hosts: 1, pinata_mode: 'none', extra_data: replaced.extra_data });
            assert.deepEqual(replaced.extra_data.kitchen, before.extra_data.kitchen, 'the agreed kitchen stays');
            assert.deepEqual(await income(id), [11430]);

            await waitForQuietTimeline(page);
            await page.locator('#undoBtn').click();
            await page.locator('.notification, .toast').filter({ hasText: 'Редагування скасовано' }).first().waitFor();
            assertUndone(await bookingRow(id), before);
            assert.deepEqual(await income(id), [25125], 'the agreed sum is back, once');
            assert.deepEqual([...page.failures, ...phone.failures], []);
        },

        async 'undo and redo of a new programme keep the sum of a graduation from a quote'() {
            const { booking } = await bookedQuote(manager, `Повернення ${suffix}`, { date: UNDO_DAY, time: '14:07', room: rooms.Q1, host: hosts.first });
            const before = await bookingRow(booking.id);
            assert.equal(before.extra_data.bookingPackage, undefined, 'a quote leaves no package that could name the sum');
            const agreed = before.price;
            const paidHosts = async () => (await db.query(`SELECT line_id, price FROM bookings
                WHERE linked_to = $1 AND program_id = 'anim_extra' AND status <> 'cancelled'`, [before.id])).rows.map(row => [row.line_id, Number(row.price)]);

            const page = await open(manager, DESKTOP, { address: `${cardAddress(before)}&timelineView=animators` });
            await chooseNewProgramme(page);
            await page.locator('label', { has: page.locator('#extraHostToggle') }).click();
            await page.locator('#extraHostAnimatorSelect option', { hasText: hosts.second }).waitFor({ state: 'attached' });
            await page.locator('#extraHostAnimatorSelect').selectOption(hosts.second);
            await page.locator('#bookingNotes').fill('Коментар нової програми');
            const question = await askToReplace(page);
            assert.match(await text(question.locator('.confirm-message')), / → 11 055 ₴ Час: 14:07–\d\d:\d\d → 14:07–14:52 /, 'the paid extra host is in the new sum');
            await question.getByRole('button', { name: 'Замінити програму' }).click();
            await page.locator('#bookingPanel').waitFor({ state: 'hidden' });

            const replaced = await bookingRow(before.id);
            const withNewProgramme = async when => {
                const { price, program_id: programme, notes } = await bookingRow(before.id);
                assert.deepEqual([price, programme, notes], [11055, 'mk_slime', 'Коментар нової програми'], when);
                assert.deepEqual([await paidHosts(), await income(before.id)], [[[`qa-host-second-${suffix}`, 525]], [11055]], when);
            };
            const asAgreed = async when => {
                assertUndone(await bookingRow(before.id), before);
                assert.deepEqual([await paidHosts(), await income(before.id)], [[], [agreed]], when);
            };
            const press = async (what, done) => {
                await waitForQuietTimeline(page);
                const answer = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes(`/api/bookings/${before.id}`));
                await what();
                assert.equal((await answer).status(), 200);
                await page.locator('.notification, .toast').filter({ hasText: done }).first().waitFor();
            };
            const undo = () => press(() => page.locator('#undoBtn').click(), 'Редагування скасовано');
            await withNewProgramme('after the replacement');
            await undo();
            await asAgreed('after an undo');
            await press(() => page.keyboard.press('Control+y'), 'Редагування повторено');
            await withNewProgramme('after a redo');
            assert.equal((await bookingRow(before.id)).price, replaced.price);
            await undo();
            await asAgreed('after a second undo');
            assert.deepEqual(page.failures, []);
        },

        async 'leaving the card and a busy room change nothing'() {
            const note = `Скасування ${suffix}`;
            const first = await bookedQuote(manager, note, { date: NEXT_DAY, room: rooms.Q1, host: hosts.first, time: '15:00' });
            await bookedQuote(manager, `${note} сусід`, { date: NEXT_DAY, room: rooms.Q2, host: hosts.second, time: '15:00' });
            const before = await bookingRow(first.booking.id);
            const page = await open(manager, DESKTOP, { address: cardAddress(first.booking) });
            const card = await openCard(page);
            await card.locator('textarea[name=notes]').fill('Не зберігати');
            await card.getByRole('button', { name: 'Скасувати' }).click();
            await waitText(card.locator('[role=alert]'), /Є незбережені зміни/);
            await card.locator('select[name=room]').selectOption(rooms.Q2.id);
            await card.getByRole('button', { name: 'Зберегти' }).click();
            await waitText(card.locator('[role=alert]'), /зайнята[\s\S]*Чернетка залишилась/);
            assert.equal(await card.locator('textarea[name=notes]').inputValue(), 'Не зберігати');
            assert.deepEqual(await bookingRow(first.booking.id), before, 'a refusal rolls everything back');
            await card.getByRole('button', { name: 'Скасувати' }).click();
            await card.getByRole('button', { name: 'Скасувати' }).click();
            await card.waitFor({ state: 'detached' });
            assert.deepEqual(await bookingRow(first.booking.id), before);
        },

        async 'who may do what'() {
            const note = `Ролі ${suffix}`;
            const quotes = async () => (await db.query('SELECT COUNT(*)::int AS count FROM graduation_quotes')).rows[0].count;
            const reader = await open(accountant);
            await fillQuote(reader, { note });
            const before = await quotes();
            await mainButton(reader, 'Створити кошик').click();
            await waitText(reader.locator('#gradQuoteMessage'), /бракує прав/);
            assert.equal(await quotes(), before, 'an accountant reads and does not save');
            await shot(reader, 'accountant');
            const worker = await open(animator, DESKTOP, { address: '/graduation?worker=1' });
            await worker.waitForTimeout(3000);
            assert.equal(await worker.locator('.grad-workspace').count(), 0, 'an animator does not see the module');
        },

        async 'every size and theme'() {
            for (const dark of [false, true]) {
                for (const size of [DESKTOP, PHONE, LANDSCAPE, NARROW]) {
                    const name = `${dark ? 'dark' : 'light'}-${size.name}`;
                    const page = await open(app.root, size, { dark });
                    await fits(page, `constructor ${name}`);
                    await shot(page, `constructor-${name}`);
                    await page.locator('.grad-tab[data-tab="packages"]').click();
                    await page.locator('.grad-package-card').first().waitFor();
                    await fits(page, `packages ${name}`);
                    await shot(page, `packages-${name}`);
                    await page.locator('.grad-tab[data-tab="quotes"]').click();
                    await page.locator('.grad-quote-pair').first().waitFor();
                    await fits(page, `quotes ${name}`);
                    await shot(page, `quotes-${name}`);
                    const free = page.locator('.grad-quote-pair', { has: page.getByRole('button', { name: 'Забронювати' }) }).first();
                    await free.getByRole('button', { name: 'Забронювати' }).click();
                    const dialog = page.locator('#gradBookingDialog');
                    await dialog.locator('input[name=date]').fill(SATURDAY);
                    await dialog.locator(`select[name=room] option[value="${rooms.Q1.id}"]`).waitFor({ state: 'attached' });
                    await fits(page, `booking ${name}`);
                    await shot(page, `booking-${name}`);
                    assert.deepEqual(page.failures, [], name);
                    await page.context().close();
                }
            }
        }
    };

    async function fullPath(size, { dark, room, host, note }) {
        const page = await open(manager, size, { dark });
        await fillQuote(page, { note });
        const quote = await saveNewQuote(page, note);
        assert.deepEqual([quote.kids_count, quote.customer_id, quote.status], [27, customers.first.id, 'draft']);
        assert.match(await text(page.locator('.grad-quote-state')), new RegExp(quote.quote_number));
        await shot(page, `saved-${size.name}`);

        await page.locator('#gradNotes').fill(`${note}!`);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('.grad-quote-state', { hasText: quote.quote_number }).waitFor();
        assert.equal(await page.locator('#gradNotes').inputValue(), `${note}!`, 'an unsaved change survives a refresh');
        await page.locator('#gradNotes').fill(note);
        await mainButton(page, 'Усе збережено').waitFor();

        await mainButton(page, 'Забронювати').click();
        const dialog = await fillBooking(page, { time: '08:00', room, host });
        await waitText(dialog.locator('[data-issue]'), /парк працює з/);
        await dialog.locator('input[name=time]').fill('12:07');
        await page.waitForFunction(() => !document.querySelector('#gradBookingDialog [data-issue]').textContent);
        assert.equal(await dialog.locator('select[name=room]').inputValue(), room.id, 'the choice stays after a refusal');
        await shot(page, `booking-${size.name}`);
        await dialog.getByRole('button', { name: 'Забронювати' }).dblclick();
        await dialog.waitFor({ state: 'detached' });
        const booked = await bookingsOf(quote.id);
        assert.equal(booked.length, 1, 'a double click makes one booking');
        const [booking] = booked;
        const [row] = await quotesOf(note);
        assert.deepEqual([row.id, row.status, row.booking_id], [quote.id, 'booked', booking.id]);
        assert.deepEqual([booking.date, booking.time, booking.room_resource_id, booking.kids_count, booking.customer_id, booking.notes, booking.price],
            [SATURDAY, '12:07', room.id, 27, customers.first.id, note, Math.round(quote.total_all)]);

        const link = page.locator('.grad-actions').getByRole('link', { name: 'Відкрити бронювання' });
        await link.waitFor();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await link.waitFor();
        assert.match(await text(page.locator('.grad-quote-state')), /Заброньовано/, 'the booked state is still there');
        assert.equal(await page.locator('#gradKidsCount').inputValue(), '27');
        await link.click();
        const details = page.locator('#bookingModal .booking-detail-title');
        await details.waitFor();
        assert.equal(await text(details), `Випускний: ${PACKAGE}`, 'the name is said once');
        await shot(page, `details-${size.name}`);

        const card = await openCard(page);
        await waitText(card.locator('[data-client]'), customers.first.name);
        await fits(page, `card ${size.name}`);
        await shot(page, `card-${size.name}`);
        const linked = await linkedRecords(booking.id);
        await card.locator('textarea[name=notes]').fill(`${note}. Додано свічки`);
        await card.getByRole('button', { name: 'Зберегти' }).click();
        await card.waitFor({ state: 'detached' });
        assertSameBooking(await bookingRow(booking.id), booking, { notes: `${note}. Додано свічки` });
        assert.deepEqual(await linkedRecords(booking.id), linked);

        await page.goto(app.origin + cardAddress(booking), { waitUntil: 'domcontentloaded' });
        const reopened = await openCard(page);
        assert.equal(await reopened.locator('textarea[name=notes]').inputValue(), `${note}. Додано свічки`, 'the change is there after a reload');
        await reopened.locator('input[name=customer]').fill(customers.second.name.split(' ')[0]);
        await reopened.locator('[data-results] button', { hasText: customers.second.name }).click();
        await reopened.locator('input[name=time]').fill('12:22');
        await reopened.getByRole('button', { name: 'Зберегти' }).click();
        await reopened.waitFor({ state: 'detached' });
        const moved = await bookingRow(booking.id);
        assert.deepEqual([moved.time, moved.customer_id, moved.price, moved.duration, moved.line_id, moved.kids_count],
            ['12:22', customers.second.id, booking.price, booking.duration, booking.line_id, 27]);
        assert.deepEqual(moved.extra_data.graduationSegments.map(item => [item.title, item.startOffsetMin, item.durationMin]),
            booking.extra_data.graduationSegments.map(item => [item.title, item.startOffsetMin, item.durationMin]), 'the programme keeps its order and lengths');
        assert.deepEqual(page.failures, []);
    }

    const results = [];
    try {
        for (const [name, work] of Object.entries(cases)) {
            if (ONLY && !name.includes(ONLY)) continue;
            const started = Date.now();
            try {
                await work();
                results.push({ name });
                console.log(`ok - ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
            } catch (error) {
                results.push({ name, error });
                console.error(`not ok - ${name}\n${error.stack}`);
                for (const [index, page] of contexts.flatMap(context => context.pages()).entries()) {
                    await page.screenshot({ path: path.join(OUTPUT, `failed-${results.length}-${index}.png`) }).catch(() => {});
                }
            }
            for (const context of contexts.splice(0)) await context.close().catch(() => {});
            await db.query("UPDATE businesses SET access_mode = 'membership' WHERE id = $1", [app.park.id]);
        }
    } finally {
        await browser.close();
        await db.end();
    }
    const failed = results.filter(result => result.error);
    assert.equal(failed.length, 0, `${failed.length} of ${results.length} cases failed: ${failed.map(result => result.name).join('; ')}`);
    assert.ok(results.length > 0, 'no case was selected');
    console.log(`Graduation browser smoke passed in ${ENGINE}: ${results.length} cases. Screenshots: ${OUTPUT}`);
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
