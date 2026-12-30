'use strict';

// Real app, disposable database: a manager opens a party, changes one thing and presses «Зберегти зміни» once.
// Whatever the form did not show stays as it was: the menu, the guests, the programmes, the money.
// A new booking in a room where parties stand joins the one that the person names, or none of them.
// Every way to the form is here: the card of a programme, the card of a kitchen, a link to it, the panel of a banquet;
// with the kitchen section of the company and without it; on a computer and on a phone.
// Run: npm run test:browser:banquet-save:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, COMMENTS, OWN_PROGRAMME } = require('../helpers/banquet-party-fixture');
const requirePlaywright = require('../helpers/playwright');
const { waitForQuietTimeline } = require('../helpers/browser-smoke-sync');

const OUTPUT = process.env.BANQUET_SAVE_SHOT_DIR || path.resolve(__dirname, '../../output/banquet-save');
// CI runs this file after My Day, once in each browser.
const ENGINE = process.env.BANQUET_SAVE_BROWSER || process.env.MY_DAY_BROWSER || 'chromium';
const ONLY = process.env.BANQUET_SAVE_ONLY || '';
const SIZES = [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844, touch: true }];
const NOTE = 'Торт о 15:10, без горіхів';
const PROGRAMMES_FIRST = { first: 'programme', second: true };
const KITCHEN_FIRST = { first: 'kitchen', second: true };
const ONE_BOOKING = { first: 'both', second: true };

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const app = await createParkWorkFixture(['manager']);
    const { db } = app;
    const [manager] = app.actors;
    const { party, state, banquetOf, api, ok, customer, animation, programme, freshDay } = await createBanquetParties(app, manager);
    const browser = await requirePlaywright()[ENGINE].launch({ headless: true });

    async function open(size) {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block',
            viewport: { width: size.width, height: size.height }, hasTouch: Boolean(size.touch), isMobile: Boolean(size.touch) });
        context.setDefaultTimeout(15000);
        await context.route(url => url.origin !== app.origin && url.protocol.startsWith('http'), route => route.abort());
        await context.addInitScript(({ token, user }) => {
            for (const [key, value] of Object.entries({ pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user),
                pzp_crm_business_context: 'event_genix', pzp_crm_business_context_user: String(user.id) })) localStorage.setItem(key, value);
        }, { token: manager.token, user: manager.user });
        const page = await context.newPage();
        page.press = locator => (size.touch ? locator.tap() : locator.click());
        page.saves = [];
        page.on('request', request => {
            const change = `${request.method()} ${new URL(request.url()).pathname}`;
            if (/^PUT \/api\/(banquets|bookings)\/|^POST .*\/(activity-booking|member-booking|bookings)$/.test(change)) page.saves.push(change);
        });
        return page;
    }

    // A click on a phone too: the tap of the WebKit emulator gives no click where the timeline prevents «pointerdown».
    async function openFromTimeline(page, locator, opened) {
        for (let attempt = 1; ; attempt += 1) {
            await waitForQuietTimeline(page);
            await locator.locator('visible=true').first().click();
            try {
                return await opened.first().waitFor({ timeout: 3000 });
            } catch (error) {
                if (attempt === 4) throw error;
            }
        }
    }
    async function openTimeline(page, { date }, view) {
        await page.goto(`${app.origin}/?date=${date}&timelineView=${view}`, { waitUntil: 'load' });
        await page.locator('#timelineLines .booking-block').first().waitFor({ state: 'attached' });
    }
    const block = (page, id) => page.locator(`.booking-block[data-booking-id="${id}"]`);
    const cardEdit = page => page.locator('#bookingModal').getByRole('button', { name: 'Редагувати', exact: true });
    async function formReady(page) {
        await page.locator('#bookingPanel').waitFor();
        // The deposit is the last thing the form reads: a text typed before it would be replaced by the saved one.
        await page.waitForFunction(() => ['loaded', 'restricted', 'unavailable', 'failed'].includes(BookingDrawerState.depositHydration?.status));
        await page.locator('#bookingForm .btn-submit', { hasText: 'Зберегти зміни' }).waitFor();
    }

    /** «Свята»: a programme, its card, «Редагувати». */
    const programmeCard = key => async (page, event) => {
        await openTimeline(page, event, 'animators');
        await openFromTimeline(page, block(page, event.ids[key]), cardEdit(page));
        await page.press(cardEdit(page).first());
        await formReady(page);
    };
    const programmeForm = programmeCard('programme');
    /** «Кімнати»: the panel of the banquet, then «Редагувати» in it. */
    async function panelForm(page, event) {
        await openTimeline(page, event, 'rooms');
        const edit = page.locator('[data-banquet-inspector-edit]');
        await openFromTimeline(page, page.locator('.timeline-banquet-room-card'), edit);
        await page.press(edit);
        await formReady(page);
    }
    /** «Кімнати»: the panel, «Деталі», the card of the main booking, «Редагувати». */
    async function detailsForm(page, event) {
        await openTimeline(page, event, 'rooms');
        const details = page.locator('[data-banquet-inspector-details]');
        await openFromTimeline(page, page.locator('.timeline-banquet-room-card'), details);
        await page.press(details);
        await cardEdit(page).first().waitFor();
        await page.press(cardEdit(page).first());
        await formReady(page);
    }
    /** A link to the kitchen: the timeline hides its block when the banquet has a programme of its own. */
    async function linkedKitchen(page, { date, ids }) {
        await page.goto(`${app.origin}/?date=${date}&timelineView=rooms&open=booking-details&booking=${ids.kitchen}`, { waitUntil: 'load' });
        await cardEdit(page).first().waitFor();
        await waitForQuietTimeline(page);
    }
    async function linkedKitchenForm(page, event) {
        await linkedKitchen(page, event);
        await page.press(cardEdit(page).first());
        await formReady(page);
    }

    async function type(page, selector, text) {
        const field = page.locator(selector);
        await field.scrollIntoViewIfNeeded();
        await page.press(field);
        await field.selectText();
        await page.keyboard.type(text);
    }
    /** One press, like a person: a press that does nothing is a failure. */
    async function save(page) {
        page.saves.length = 0;
        const panel = page.locator('#bookingPanel');
        const confirm = page.getByRole('button', { name: 'Зберегти бронювання', exact: true });
        await page.press(page.locator('#bookingForm .btn-submit'));
        const answered = await Promise.race([
            confirm.waitFor().then(() => 'question'), panel.waitFor({ state: 'hidden' }).then(() => 'saved')
        ]).catch(async () => `nothing happened: «${(await page.locator('#bookingForm .btn-submit').innerText()).trim()}»`);
        assert.match(answered, /^(question|saved)$/, `one press of the button saves, but ${answered}`);
        if (answered === 'question') await page.press(confirm);
        await panel.waitFor({ state: 'hidden' });
        assert.equal(page.saves.length, 1, 'one request is sent');
    }

    /** «Свята», an empty place of the second host, a programme, then the room. */
    async function programmeInRoom(page, event, time) {
        await openTimeline(page, event, 'animators');
        await openFromTimeline(page, page.locator(`.grid-cell[data-line="${event.hosts[1].id}"][data-time="${time}"]`), page.locator('#bookingPanel'));
        await chooseProgramme(page);
        await page.locator('#roomSelect').selectOption(event.room.name);
    }
    /** One party stands in the room: its client comes with the room. */
    async function newProgramme(page, event, time) {
        await programmeInRoom(page, event, time);
        await clientIs(page, customer);
        await slotIsFree(page);
    }
    async function chooseProgramme(page) {
        const programme = page.locator('.program-icon[data-program-id="anim60"]');
        await programme.scrollIntoViewIfNeeded();
        await page.press(programme);
    }
    async function chooseClient(page, { name }) {
        await page.locator('#customerSearch').fill(name);
        await page.press(page.locator('#customerSearchResults .customer-search-item', { hasText: name }));
    }
    const clientIs = (page, { id }) => page.waitForFunction(value => document.getElementById('selectedCustomerId').value === value, String(id));
    const slotIsFree = page => page.waitForFunction(() => bookingTimePreflightState().status === 'free');
    const roomQuestion = page => page.locator('#bookingRoomPartyQuestion');
    async function answerRoom(page, name) {
        await page.press(roomQuestion(page).getByRole('button', { name }));
        await roomQuestion(page).waitFor({ state: 'hidden' });
    }
    const newClient = async name => (await db.query(
        "INSERT INTO customers (business_context, name, phone) VALUES ('event_genix', $1, '+380000000003') RETURNING id, name", [name])).rows[0];
    /** What is new in the banquet of these bookings. */
    async function addedTo(ids) {
        const { members } = await banquetOf(Object.values(ids)[0]);
        return members.map(member => member.booking).filter(booking => !Object.values(ids).includes(booking.id))
            .map(({ programId, time, room, customerId }) => [programId || 'kitchen', time, room, Number(customerId)]);
    }

    /** Opens the form, types a new comment and saves; only that comment may differ afterwards. */
    const newComment = (structure, openForm, commented, comment) => async page => {
        const event = await party(structure);
        const before = await state(event.ids);
        await openForm(page, event);
        await type(page, '#bookingNotes', NOTE);
        await save(page);
        before[commented].comments[comment] = NOTE;
        assert.deepEqual(await state(event.ids), before);
    };

    const withKitchen = {
        'two programmes and a kitchen: the card of the programme': newComment(PROGRAMMES_FIRST, programmeForm, 'programme', 'activity'),
        'two programmes and a kitchen: the card of the second programme': newComment(PROGRAMMES_FIRST, programmeCard('second'), 'second', 'activity'),
        'two programmes and a kitchen: a link to the kitchen': newComment(PROGRAMMES_FIRST, linkedKitchenForm, 'kitchen', 'kitchen'),
        'two programmes and a kitchen: the panel of the banquet': newComment(PROGRAMMES_FIRST, panelForm, 'kitchen', 'kitchen'),
        'a kitchen order with two programmes: the card of the programme': newComment(KITCHEN_FIRST, programmeForm, 'programme', 'activity'),
        'a kitchen order with two programmes: the card of the kitchen': newComment(KITCHEN_FIRST, detailsForm, 'kitchen', 'kitchen'),
        'both in one booking: the card of the programme': newComment(ONE_BOOKING, programmeForm, 'programme', 'activity'),
        'both in one booking: the panel of the banquet': newComment(ONE_BOOKING, panelForm, 'programme', 'kitchen'),

        async 'the second programme is removed on purpose'(page) {
            const event = await party(PROGRAMMES_FIRST);
            const before = await state(event.ids);
            await programmeForm(page, event);
            await page.press(page.locator('[data-remove-activity="mk_slime"]').first());
            await save(page);
            const after = await state(event.ids);
            assert.equal(after.second.status, 'cancelled');
            for (const all of [before, after]) for (const key of ['second', 'money']) delete all[key];
            assert.deepEqual(after, before);
        },
        async 'the menu is removed on purpose'(page) {
            const event = await party(PROGRAMMES_FIRST);
            const before = await state(event.ids);
            await panelForm(page, event);
            for (let left = before.kitchen.menu.length; left > 0; left -= 1) await page.press(page.locator('[data-menu-remove="0"]').first());
            await save(page);
            const after = await state(event.ids);
            assert.deepEqual(after.kitchen, { ...before.kitchen, menu: [], banquet_menu: null, price: before.kitchen.price - 1380 });
            assert.deepEqual([after.programme, after.second], [before.programme, before.second]);
        },
        async 'the programmes start later, the kitchen does not move'(page) {
            for (const structure of [PROGRAMMES_FIRST, KITCHEN_FIRST]) {
                const event = await party(structure);
                const before = await state(event.ids);
                await programmeForm(page, event);
                await page.press(page.locator('#bookingTimeStepForward'));
                await save(page);
                Object.assign(before.programme, { time: '12:15' });
                Object.assign(before.second, { time: '15:45' });
                assert.deepEqual(await state(event.ids), before, structure.first);
            }
        },
        async 'a programme that is not in the catalogue keeps its name until a person types another'(page) {
            const event = await party({ first: 'kitchen' }, { programmeFields: OWN_PROGRAMME });
            const before = await state(event.ids);
            await programmeForm(page, event);
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            before.programme.comments.activity = NOTE;
            assert.deepEqual(await state(event.ids), before);
            await programmeForm(page, event);
            await type(page, '#customName', 'Квест бабусі');
            await type(page, '#customDuration', '45');
            await save(page);
            Object.assign(before.programme, { program_name: 'Квест бабусі', label: 'Квест бабусі(45)', duration: 45 });
            assert.deepEqual(await state(event.ids), before);
        },
        async 'the timeline behind the form redraws itself during the save'(page) {
            const event = await party(PROGRAMMES_FIRST);
            const before = await state(event.ids);
            await programmeForm(page, event);
            await type(page, '#bookingNotes', NOTE);
            await page.route(`**/api/bookings/${event.date}*`, async route => {
                await page.evaluate(() => { void renderTimeline(); });
                await route.continue();
            }, { times: 1 });
            await save(page);
            before.programme.comments.activity = NOTE;
            assert.deepEqual(await state(event.ids), before);
        },
        async 'a programme is added from the card of a kitchen at the time of the kitchen'(page) {
            const event = await party({ first: 'only kitchen' });
            const before = await state(event.ids);
            await linkedKitchen(page, event);
            await page.press(page.locator('#bookingModal .booking-detail-more-actions summary'));
            await page.press(page.getByRole('button', { name: 'Додати активну програму', exact: true }));
            await page.locator('#bookingPanel').waitFor();
            await page.waitForFunction(() => document.getElementById('selectedCustomerId').value && document.getElementById('roomSelect').value);
            await chooseProgramme(page);
            await slotIsFree(page);
            await page.locator('#bookingTime').selectOption('14:15');
            await slotIsFree(page);
            await save(page);
            const { members } = await banquetOf(event.ids.kitchen);
            const [added] = members.map(member => member.booking).filter(booking => booking.id !== event.ids.kitchen);
            assert.deepEqual([members.length, added.programId, added.time, added.room], [2, 'anim60', '14:15', event.room.name]);
            assert.deepEqual(await state(event.ids), before);
        },
        async 'a second party of the day in the same room'(page) {
            const event = await party({ first: 'programme' });
            const before = await state(event.ids);
            const other = await newClient(`Друге Свято ${event.date}`);
            await newProgramme(page, event, '13:00');
            await page.press(page.locator('#bookingChangeCustomerBtn'));
            await chooseClient(page, other);
            // The press takes the focus from the comment, which redraws the notice: the button has to work at once.
            await type(page, '#bookingNotes', NOTE);
            const separate = page.locator('#bookingActiveBanquetContext [data-booking-standalone-override]');
            await page.press(separate);
            await separate.waitFor({ state: 'hidden' });
            await page.locator('#bookingTime').selectOption('17:00');
            await slotIsFree(page);
            await save(page);
            const { rows } = await db.query(`SELECT booking.time, booking.room, booking.program_id, member.group_id FROM bookings booking
                LEFT JOIN banquet_group_bookings member ON member.booking_id = booking.id WHERE booking.customer_id = $1`, [other.id]);
            assert.deepEqual(rows, [{ time: '17:00', room: event.room.name, program_id: 'anim60', group_id: null }]);
            assert.deepEqual(await state(event.ids), before);
        },
        async 'a programme in a room of two parties: the form asks, whatever is chosen first'(page) {
            for (const timeFirst of [true, false]) {
                const event = await party({ first: 'programme' });
                const other = await newClient(`Вечірнє Свято ${event.date}`);
                const evening = await party({ first: 'programme' }, { place: event,
                    programmeFields: { time: '17:00', customerId: other.id }, kitchenFields: { time: '18:00', customerId: other.id } });
                const before = [await state(event.ids), await state(evening.ids)];
                await programmeInRoom(page, event, timeFirst ? '19:00' : '13:00');
                await roomQuestion(page).waitFor();
                if (!timeFirst) await page.locator('#bookingTime').selectOption('19:00');
                await slotIsFree(page);
                // The form chooses no client by itself, and a save before the answer sends nothing.
                assert.equal(await page.locator('#selectedCustomerId').inputValue(), '');
                page.saves.length = 0;
                await page.press(page.locator('#bookingForm .btn-submit'));
                await page.getByText('Оберіть, до якого свята в кімнаті додати бронювання').locator('visible=true').first().waitFor();
                assert.deepEqual([page.saves, await roomQuestion(page).isVisible()], [[], true]);
                const [joined, client, name] = timeFirst ? [event, customer, /^12:00/] : [evening, other, /^17:00/];
                await answerRoom(page, name);
                await clientIs(page, client);
                await slotIsFree(page);
                await save(page);
                assert.deepEqual(await addedTo(joined.ids), [['anim60', '19:00', event.room.name, client.id]]);
                assert.deepEqual(await addedTo((timeFirst ? evening : event).ids), []);
                assert.deepEqual([await state(event.ids), await state(evening.ids)], before);
            }
        },
        async 'a kitchen from the row of a room of two parties: added to one of them, and for a new party'(page) {
            for (const added of [true, false]) {
                const place = await freshDay();
                const clients = [customer, await newClient(`Вечірнє Свято ${place.date}`), await newClient(`Третє Свято ${place.date}`)];
                const parties = [];
                for (const [index, time] of [[0, '12:00'], [1, '17:00']]) {
                    const { booking } = ok(await api('POST', '/api/bookings', programme(place, animation, place.hosts[index], time, { customerId: clients[index].id })));
                    parties.push({ programme: booking.id });
                }
                const before = [await state(parties[0]), await state(parties[1])];
                await openTimeline(page, place, 'rooms');
                const row = page.locator('.timeline-line', { hasText: place.room.name });
                await openFromTimeline(page, row.locator('.grid-cell[data-time="15:00"]'), page.locator('#bookingPanel'));
                await roomQuestion(page).waitFor();
                assert.equal(await page.locator('#selectedCustomerId').inputValue(), '');
                if (added) await answerRoom(page, /^17:00/);
                else {
                    await answerRoom(page, 'Створити окремо');
                    await chooseClient(page, clients[2]);
                }
                await clientIs(page, clients[added ? 1 : 2]);
                // A new time does not change the answer.
                await page.locator('#bookingTime').selectOption('15:30');
                await slotIsFree(page);
                for (const [field, value] of [['#banquetGuests', '15'], ['#banquetAdults', '4'], ['#banquetTables', '1'], ['#bookingGuestArrivalTime', '15:30']]) {
                    await page.locator(field).fill(value);
                }
                // The server counts the tickets, and the form does not save before the answer.
                await page.getByText('4 дорослих ×').first().waitFor();
                await save(page);
                const { rows: [kitchen] } = await db.query(`SELECT booking.id, booking.time, booking.room FROM bookings booking
                    WHERE booking.date = $1 AND NOT (booking.id = ANY($2))`, [place.date, parties.map(ids => ids.programme)]);
                assert.deepEqual([kitchen.time, kitchen.room], ['15:30', place.room.name]);
                assert.deepEqual(await addedTo({ kitchen: kitchen.id }), added ? [['anim60', '17:00', place.room.name, clients[1].id]] : []);
                assert.deepEqual([await state(parties[0]), await state(parties[1])], before);
            }
        },
        async 'two banquets of one client in one room: the chosen one stays with a new time'(page) {
            const event = await party({ first: 'programme' });
            const evening = await party({ first: 'programme' }, { place: event, programmeFields: { time: '17:00' }, kitchenFields: { time: '18:00' } });
            const before = [await state(event.ids), await state(evening.ids)];
            const { group } = await banquetOf(evening.ids.programme);
            await programmeInRoom(page, event, '19:00');
            await roomQuestion(page).waitFor();
            await chooseClient(page, customer);
            await roomQuestion(page).getByText('кілька банкетів цього клієнта').waitFor();
            await page.locator('#bookingBanquetGroupSelect').selectOption(String(group.id));
            await roomQuestion(page).waitFor({ state: 'hidden' });
            await page.locator('#bookingTime').selectOption('13:00');
            await slotIsFree(page);
            await save(page);
            assert.deepEqual(await addedTo(evening.ids), [['anim60', '13:00', event.room.name, customer.id]]);
            assert.deepEqual([await state(event.ids), await state(evening.ids)], before);
        },
        async 'one booking without a banquet: a save and its undo'(page) {
            const event = await party({ first: 'both' }, { programmeFields: { banquetContext: undefined } });
            const before = await state(event.ids);
            await programmeForm(page, event);
            await type(page, '#bookingNotes', NOTE);
            await save(page);
            const after = await state(event.ids);
            assert.deepEqual(after.programme, { ...before.programme, comments: { ...COMMENTS, activity: NOTE } });
            await page.press(page.locator('#undoBtn'));
            await page.getByText('Редагування скасовано').first().waitFor();
            assert.deepEqual(await state(event.ids), before);
        }
    };
    const withoutKitchen = {
        'no kitchen section: the card of the programme': newComment(PROGRAMMES_FIRST, programmeForm, 'programme', 'activity'),
        'no kitchen section: the panel of the banquet': newComment(PROGRAMMES_FIRST, panelForm, 'programme', 'internal'),
        'no kitchen section, a kitchen order first: the card of the programme': newComment(KITCHEN_FIRST, programmeForm, 'programme', 'activity'),
        'no kitchen section, a kitchen order first: the card of the kitchen': newComment(KITCHEN_FIRST, detailsForm, 'kitchen', 'internal'),
        'no kitchen section, both in one booking: the card of the programme': newComment(ONE_BOOKING, programmeForm, 'programme', 'activity')
    };

    const results = [];
    async function runCases(cases, size) {
        const page = await open(size);
        for (const [title, work] of Object.entries(cases)) {
            const name = `${size.name}, ${title}`;
            if (ONLY && !name.includes(ONLY)) continue;
            const started = Date.now();
            try {
                await work(page);
                results.push({ name });
                console.log(`ok - ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
            } catch (error) {
                results.push({ name, error });
                console.error(`not ok - ${name}\n${error.stack}`);
                await page.screenshot({ path: path.join(OUTPUT, `${ENGINE}-failed-${results.length}.png`) }).catch(() => {});
            }
        }
        await page.context().close();
    }
    try {
        // The two sizes never meet: every party has a day of its own.
        await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
        await Promise.all(SIZES.map(size => runCases(withKitchen, size)));
        await db.query("UPDATE businesses SET access_mode = 'membership' WHERE id = $1", [app.park.id]);
        await Promise.all(SIZES.map(size => runCases(withoutKitchen, size)));
    } finally {
        await browser.close();
        await db.end();
    }
    const failed = results.filter(result => result.error);
    assert.equal(failed.length, 0, `${failed.length} of ${results.length} cases failed: ${failed.map(result => result.name).join('; ')}`);
    assert.ok(results.length > 0, 'no case was selected');
    console.log(`Saved banquets passed in ${ENGINE}: ${results.length} cases.`);
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
