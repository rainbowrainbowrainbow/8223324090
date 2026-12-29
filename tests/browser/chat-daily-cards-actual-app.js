'use strict';

// Real app, disposable database, real clicks: the switches in the settings of the chat, the morning summary,
// «Передав» on a phone and «Прийняв» by the next person. Every person, event and task is invented.
// Run: npm run test:browser:chat-daily (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_DAILY_SHOT_DIR || path.resolve(__dirname, '../../output/chat-daily');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const SMALL = { viewport: { width: 320, height: 640 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const TEXTS = { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' };
const NAMES = { manager: 'Леся Польова', admin: 'Орися Зоряна' };
const NOTE = 'Ключ від комори в касі.\nЗранку привезуть кульки.';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES), { offDuty: Object.keys(NAMES), texts: TEXTS });
    const { db, root } = f;
    const daily = require('../../services/chatCards/daily');
    const { addCalendarDays, kyivClock } = require('../../services/dashboardPeople');
    const { kyivWallTimeToUtc } = require('../../services/taskScheduling');
    const { companyDay, loadCompanyWorkingHours } = require('../../services/companyWorkingHours');
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
    }
    const { rows: [chat] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, 'Керівники', false, 'general') RETURNING id", ['leaders-' + f.suffix]);
    for (const person of [root, ...f.actors]) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [chat.id, person.id]);
    await db.query(`UPDATE businesses SET modules = modules || '["center"]' WHERE id = $1`, [f.park.id]);
    // Tomorrow, so that the job of the running app never sends the same card by the real clock.
    const { today } = kyivClock();
    const day = addCalendarDays(today, 1);
    const next = addCalendarDays(day, 1);
    const morning = date => daily.checkDailyCards({ pool: db, now: kyivWallTimeToUtc(date, 9 * 60 + 1) });
    const addTask = (title, values) => {
        const row = { title, date: day, status: 'todo', workflow_state: 'todo', owner_user_id: people.admin.id, assigned_to: people.admin.username, visibility: 'team', business_context: 'event_genix', created_by: 'browser_fixture', ...values };
        const keys = Object.keys(row);
        return db.query(`INSERT INTO tasks (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')})`, Object.values(row));
    };

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, route, size, { dark = false } = {}) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: size.viewport, hasTouch: size.mobile, isMobile: size.mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, dark: isDark }) => {
            // Only what is missing: the next page needs the rights the first one stored, as after a real login.
            for (const [key, value] of Object.entries({
                pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user), pzp_crm_business_context: 'event_genix',
                pzp_crm_business_context_user: String(user.id), pzp_dark_mode: String(isDark)
            })) if (!localStorage.getItem(key)) localStorage.setItem(key, value);
        }, { token: actor.token, user: actor.user, dark });
        const page = await context.newPage();
        pages.push([actor.role, page]);
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(`${actor.role} ${route}: ${error.message}`));
        await page.goto(f.origin + route, { waitUntil: 'domcontentloaded' });
        if (route.startsWith('/chat')) {
            await page.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
            await declineNotifications(page);
        }
        return page;
    };
    root.user = (await f.api(root, 'GET', '/api/auth/verify')).data.user;
    const leaders = (actor, size, options) => open(actor, '/chat.html?channelId=' + chat.id, size, options);
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const fits = async (page, name) => {
        const wide = await page.evaluate(() => Array.from(document.querySelectorAll('.chat-event-card, .chat-event-card *, .chat-event-rules *')).filter(el => {
            const box = el.getBoundingClientRect();
            const edge = el.closest('.chat-event-card')?.getBoundingClientRect().right ?? Infinity;
            return box.width && (box.right > Math.min(document.documentElement.clientWidth, edge) + 1 || box.left < -1);
        }).map(el => el.className || el.tagName));
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
        const small = await page.locator('.chat-personal-card button:visible, .chat-personal-card a:visible, .chat-personal-card textarea:visible')
            .evaluateAll(list => list.filter(el => el.getBoundingClientRect().height < 43.5).map(el => el.textContent));
        assert.deepEqual(small, [], name + ': fingers can hit every button');
    };
    const pass = text => console.log('PASS ' + text);

    try {
        // ---- The switches live in the settings of the chat ----
        const settings = await leaders(root, PHONE);
        if (!await settings.locator('#chatInfoBtn').isVisible()) await settings.locator('#chatMoreBtn').click();
        await settings.locator('#chatInfoBtn').click();
        for (const name of ['Ранковий підсумок', 'Передача зміни']) {
            const input = settings.locator('.chat-event-rule', { hasText: name }).locator('input');
            await input.waitFor({ state: 'attached' });
            assert.equal(await input.isChecked(), false, name + ' is off after the release');
            await settings.locator('.chat-event-rule', { hasText: name }).locator('.chat-mute-slider').tap();
            await until(async () => (await db.query('SELECT 1 FROM rule_definitions WHERE code = $1 AND is_active', [name.startsWith('Ранк') ? 'chat_daily_summary' : 'chat_daily_handover'])).rows.length, name);
        }
        await settings.locator('.chat-event-rule').last().scrollIntoViewIfNeeded();
        await fits(settings, 'switches 390');
        await settings.waitForTimeout(3500); // the toast leaves
        await shot(settings, '01-switches-390');
        pass('both switches are off at first and are switched by a tap');

        // ---- A quiet morning ----
        assert.equal(await morning(day), 1);
        const phone = await leaders(people.admin, PHONE);
        const quiet = phone.locator('.chat-personal-card').first();
        await quiet.getByText('Вчора свят не було').waitFor();
        assert.match(await quiet.innerText(), /Підсумок за[\s\S]*Проблем не записано/);
        await fits(phone, 'quiet 390');
        await shot(phone, '02-quiet-morning-390');
        pass('a quiet day has its own words');

        // ---- The evening ----
        const booking = await f.addBooking({ date: next, time: '11:00', room: 'Зал 1' });
        await f.addBooking({ date: next, time: '15:30', room: 'Зал 2' });
        for (const time of ['12:00', '14:00', '17:00']) await f.addBooking({ date: day, time, room: 'Зал 3' });
        const noon = kyivWallTimeToUtc(day, 12 * 60).toISOString().slice(0, 19).replace('T', ' ');
        await addTask('Не змиває кран у жіночій вбиральні', { source_type: 'checklist_repair', created_at: noon, date: next });
        await addTask('Порвана сітка на батуті', { source_type: 'checklist_repair', created_at: noon, date: next, owner_user_id: people.manager.id, assigned_to: people.manager.username });
        for (const title of ['Замовити гелій', 'Передзвонити постачальнику серветок', 'Перевірити аптечку', 'Оновити цінник у кафе', 'Зібрати костюми з хімчистки', 'Порахувати призи', 'Поміняти батарейки в мікрофонах']) {
            await addTask(title, { date: today });
        }
        const closing = companyDay(await loadCompanyWorkingHours(db), day).closesAt.getTime();
        assert.equal(await daily.checkDailyCards({ pool: db, now: new Date(closing - 20 * 60_000) }), 1);
        await phone.reload({ waitUntil: 'domcontentloaded' });
        const card = phone.locator('.chat-personal-card').last();
        const note = card.getByLabel('Що ще передати');
        await note.waitFor();
        assert.match(await card.innerText(), /Не полагоджено[\s\S]*кран[\s\S]*Задачі, що зависли[\s\S]*І ще 2[\s\S]*Свята попереду[\s\S]*11:00–13:00 · Зал 1/);
        assert.doesNotMatch(await phone.locator('#chatMessages').innerText(), /₴|грн|12 ?500|Вигадана|\+380/);
        await fits(phone, 'handover 390');
        await card.evaluate(el => el.scrollIntoView({ block: 'start' }));
        await phone.waitForTimeout(300);
        await shot(phone, '03-handover-top-390');
        const small = await leaders(root, SMALL, { dark: true });
        await small.locator('.chat-personal-card').last().getByLabel('Що ще передати').scrollIntoViewIfNeeded();
        await fits(small, 'handover 320');
        await shot(small, '04-handover-320-dark');

        // ---- «Передав» ----
        await note.tap();
        await note.pressSequentially(NOTE, { delay: 5 });
        assert.equal(await note.inputValue(), NOTE, 'every letter and the new line stay in the field');
        assert.equal(await phone.locator('#chatInput').inputValue().catch(() => ''), '', 'nothing went to the message field');
        await shot(phone, '05-writing-390');
        await phone.context().setOffline(true);
        await card.getByRole('button', { name: 'Передав' }).tap();
        await card.getByRole('alert').waitFor({ timeout: 25000 });
        assert.equal(await note.inputValue(), NOTE, 'the words survive a lost network');
        await phone.context().setOffline(false);
        const waiting = await leaders(people.manager, PHONE);
        const theirs = waiting.locator('.chat-personal-card').last();
        await theirs.getByRole('button', { name: 'Передав' }).waitFor();
        await card.locator('[data-daily-action="hand-over"]:not([disabled])').evaluate(el => { el.click(); el.click(); });
        await card.getByText(/Передано о \d\d:\d\d · Орися Зоряна/).waitFor();
        assert.equal(await card.getByRole('button', { name: 'Прийняв' }).count(), 0, 'nobody takes over from themselves');
        await card.getByText('Чекаємо').scrollIntoViewIfNeeded();
        await shot(phone, '06-handed-390');
        pass('the shift is handed over on a phone, a lost network keeps the note');

        // ---- «Прийняв» ----
        await theirs.getByRole('button', { name: 'Прийняв' }).waitFor();
        assert.match(await theirs.innerText(), /кран у жіночій[\s\S]*Є, але вам їх не видно[\s\S]*Ключ від комори в касі/);
        await theirs.getByRole('button', { name: 'Прийняв' }).scrollIntoViewIfNeeded();
        await fits(waiting, 'accept 390');
        await shot(waiting, '07-accept-390');
        await theirs.getByRole('button', { name: 'Прийняв' }).tap();
        await theirs.getByText(/Прийнято о \d\d:\d\d · Леся Польова/).waitFor();
        await card.getByText(/Прийнято о \d\d:\d\d · Леся Польова/).waitFor();
        await shot(waiting, '08-accepted-390');
        pass('the next person accepts, and the first one sees it at once');

        // ---- A morning with problems, on a computer ----
        assert.equal(await morning(next), 1);
        const desktop = await leaders(root, DESKTOP);
        const busy = desktop.locator('.chat-personal-card').last();
        await busy.getByText('Свят за день: 3').waitFor();
        await fits(desktop, 'summary 1280');
        await shot(desktop, '09-morning-1280');
        const dark = await leaders(people.manager, PHONE, { dark: true });
        await dark.locator('.chat-personal-card').last().getByText('Свят за день: 3').waitFor();
        await shot(dark, '10-morning-390-dark');
        await busy.getByText('Порвана сітка на батуті').click();
        await desktop.waitForURL(url => !url.pathname.startsWith('/chat'));
        await desktop.getByText('Порвана сітка на батуті').first().waitFor();
        pass('the summary opens the task');
        const again = await leaders(root, DESKTOP);
        await again.locator('.chat-personal-card').getByText(/11:00–13:00/).first().click();
        await again.locator('#bookingModal:visible, #bookingDetails:visible').first().waitFor();
        assert.ok(booking);
        pass('an event opens its booking');

        // ---- One place for the notes ----
        const center = again;
        await center.goto(f.origin + '/center?businessContext=event_genix', { waitUntil: 'domcontentloaded' });
        await center.getByRole('tab', { name: 'Зміна', exact: true }).click();
        const notes = center.locator('.center-ops-notes');
        await notes.getByText('Ключ від комори в касі').waitFor();
        await notes.scrollIntoViewIfNeeded();
        await shot(center, '11-center-1280');
        pass('the operations center shows the same note');
        assert.deepEqual(errors, [], 'no errors on the pages');
    } catch (error) {
        for (const [index, [role, page]] of pages.entries()) if (!page.isClosed()) await shot(page, `FAIL-${index}-${role}`).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        await db.end();
        await require('../../db').pool.end().catch(() => {});
    }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
