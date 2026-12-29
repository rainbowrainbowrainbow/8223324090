'use strict';

// Real app, disposable database, real clicks: the personal «CRM» conversation. An announcement, «Ознайомився», who has
// not pressed, the reminder, the start of a shift and a deposit. Every person and event is invented.
// Run: npm run test:browser:chat-personal (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_PERSONAL_SHOT_DIR || path.resolve(__dirname, '../../output/chat-personal');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const SMALL = { viewport: { width: 320, height: 640 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const TEXTS = { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' };
const NAMES = { hr: 'Орися Зоряна', animator: 'Мирко Веселий', waiter: 'Тимко Лісовий', manager: 'Леся Польова' };
const TITLE = 'Нова форма з понеділка';
const BODY = 'Забери футболку в адміністратора до пʼятниці.\nСтару форму здавати не треба.';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES), { offDuty: Object.keys(NAMES), texts: TEXTS });
    const { db, api, root } = f;
    const personal = require('../../services/chatCards/personal');
    const { addCalendarDays, kyivClock } = require('../../services/dashboardPeople');
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
    }
    await db.query("INSERT INTO users (username, name, role, password_hash) VALUES ('openclaw', 'Помічник CRM', 'admin', 'x') ON CONFLICT (username) DO UPDATE SET name = EXCLUDED.name");
    await db.query("UPDATE chat_channels SET name = '#Загальний' WHERE id = $1", [f.general.id]);

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, route, size, { dark = false } = {}) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: size.viewport, hasTouch: size.mobile, isMobile: size.mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, dark: isDark }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
            localStorage.setItem('pzp_dark_mode', String(isDark));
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
    const crmId = async actor => (await api(actor, 'GET', '/api/chat/channels')).data.find(channel => channel.type === 'crm')?.id;
    const crm = async (actor, size, options) => {
        const page = await open(actor, '/chat.html?channelId=' + await crmId(actor), size, options);
        await page.waitForSelector('body.is-crm-chat #chatPersonalBar:not([hidden])');
        return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const fits = async (page, name) => {
        const wide = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            const edge = el => (el.closest('.ta-dialog, .chat-event-card')?.getBoundingClientRect().right ?? width);
            return Array.from(document.querySelectorAll('.chat-personal-bar, .chat-personal-bar *, .chat-event-card, .chat-event-card *, .ta-dialog[open], .ta-dialog[open] *'))
                .filter(el => { const box = el.getBoundingClientRect(); return box.width && (box.right > Math.min(width, edge(el)) + 1 || box.left < -1); }).map(el => el.className || el.tagName);
        });
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
        const small = await page.locator('.chat-personal-bar button:visible, .chat-personal-card button:visible, .chat-personal-card a:visible, .ta-dialog[open] button:visible, .ta-dialog[open] .ta-choice:visible, .ta-dialog[open] summary:visible')
            .evaluateAll(list => list.filter(el => el.getBoundingClientRect().height < 43.5).map(el => el.textContent));
        assert.deepEqual(small, [], name + ': fingers can hit every button');
    };
    const pass = text => console.log('PASS ' + text);

    try {
        // ---- Publish ----
        const hr = await crm(people.hr, DESKTOP);
        assert.equal(await hr.locator('#chatInput').isVisible(), false, 'nobody writes to the CRM');
        await hr.getByRole('button', { name: 'Нове оголошення' }).click();
        const form = hr.locator('.ta-dialog[open]');
        await form.getByRole('button', { name: 'Надіслати', exact: true }).click();
        await form.getByText('Напиши заголовок').waitFor();
        await form.getByLabel('Заголовок').fill(TITLE);
        assert.equal(await form.getByText('Напиши заголовок').count(), 0, 'the error leaves with the first letter');
        await form.getByLabel('Текст').fill(BODY);
        await form.getByLabel('Лише вибрані ролі').check();
        await form.getByLabel('Аніматор', { exact: true }).check();
        await form.getByLabel('Офіціант', { exact: true }).check();
        await fits(hr, 'form desktop');
        await shot(hr, '01-form-1280');
        // The server accepts it, but the answer is lost: a second press must not send it again.
        await hr.route('**/api/team-announcements', async route => {
            if (route.request().method() !== 'POST') return route.continue();
            await route.fetch();
            return route.abort();
        });
        await form.getByRole('button', { name: 'Надіслати', exact: true }).click();
        await form.getByText(/Не надіслалось/).waitFor({ timeout: 40000 });
        await hr.unroute('**/api/team-announcements');
        await form.getByRole('button', { name: 'Надіслати', exact: true }).click();
        const list = hr.locator('.ta-dialog[open]').filter({ hasText: TITLE });
        await list.getByText('Ознайомились 0 з 2').waitFor();
        assert.match(await list.innerText(), /Мирко Веселий[\s\S]*Тимко Лісовий/);
        assert.equal(await list.getByRole('button', { name: 'Нагадати тим, хто не натиснув' }).isDisabled(), true, 'not at once');
        await fits(hr, 'list desktop');
        await shot(hr, '02-progress-1280');
        await until(async () => (await db.query('SELECT 1 FROM chat_personal_cards WHERE delivered_at IS NOT NULL')).rows.length === 2, 'delivery');
        assert.equal((await db.query('SELECT 1 FROM team_announcements WHERE title = $1', [TITLE])).rows.length, 1, 'one announcement');
        pass('hr publishes for two roles and sees who has not pressed');

        // ---- Read ----
        const phone = await open(people.animator, '/chat.html', PHONE);
        // One unread conversation opens at once, so the list is one press away.
        await phone.locator('.chat-personal-card').first().waitFor();
        await phone.getByRole('button', { name: 'Чати' }).first().tap();
        const row = phone.locator('.chat-channel-item', { hasText: 'CRM' }).first();
        await row.waitFor();
        await phone.waitForTimeout(500); // the list slides in
        await shot(phone, '03-chat-list-390');
        await row.tap();
        const card = phone.locator('.chat-personal-card').last();
        const button = card.getByRole('button', { name: 'Ознайомився' });
        await button.waitFor();
        assert.match(await card.innerText(), /Нова форма з понеділка[\s\S]*Орися Зоряна[\s\S]*Забери футболку/);
        assert.equal(await phone.locator('#chatInput').isVisible(), false);
        assert.equal(await phone.getByRole('button', { name: 'Нове оголошення' }).count(), 0, 'an animator publishes nothing');
        await fits(phone, 'card 390');
        await shot(phone, '04-announcement-390');
        const small = await crm(people.waiter, SMALL, { dark: true });
        await small.locator('.chat-personal-card').getByRole('button', { name: 'Ознайомився' }).waitFor();
        await fits(small, 'card 320');
        await shot(small, '05-announcement-320-dark');

        await phone.context().setOffline(true);
        await button.tap();
        await card.getByRole('alert').waitFor({ timeout: 25000 });
        await phone.context().setOffline(false);
        let sent = 0;
        await phone.route('**/api/chat-personal/cards/*/acknowledge', async route => { sent += 1; await new Promise(done => setTimeout(done, 300)); await route.continue(); });
        await card.locator('[data-personal-action="acknowledge"]:not([disabled])').evaluate(el => { el.click(); el.click(); el.click(); });
        await card.getByText(/Ознайомлено о \d\d:\d\d/).waitFor();
        assert.equal(sent, 1, 'one press is one request');
        assert.equal(await button.count(), 0);
        await shot(phone, '06-acknowledged-390');
        await phone.reload({ waitUntil: 'domcontentloaded' });
        await phone.locator('.chat-personal-card').getByText(/Ознайомлено/).waitFor();
        pass('«Ознайомився» survives a lost network, a triple press and a reload');

        // ---- The reader's list, Back closes only the window ----
        await phone.getByRole('button', { name: 'Оголошення', exact: true }).tap();
        const reading = phone.locator('.ta-dialog[open]');
        await reading.getByText(TITLE).waitFor();
        assert.doesNotMatch(await reading.innerText(), /Ознайомились|Нагадати|Прибрати|Тимко/);
        await fits(phone, 'list 390');
        await phone.goBack();
        await reading.waitFor({ state: 'detached' });
        await phone.locator('.chat-personal-card').first().waitFor();
        const bubble = phone.locator('.chat-message', { has: phone.locator('.chat-personal-card') }).first();
        await bubble.locator('.chat-event-head').click({ button: 'right' });
        const menu = phone.locator('#chatContextMenu');
        await menu.getByText('Копіювати', { exact: true }).waitFor();
        await shot(phone, '16-menu-390');
        for (const name of ['reply', 'thread', 'dm', 'profile']) assert.equal(await menu.locator(`[data-action="${name}"]`).isVisible(), false, name + ' is not offered');
        await phone.keyboard.press('Escape');
        pass('a reader sees no progress and no way to answer; Back closes only the window');

        // ---- Remind ----
        await db.query("UPDATE chat_personal_cards SET delivered_at = delivered_at - INTERVAL '11 minutes'");
        const hrPhone = await crm(people.hr, PHONE);
        await hrPhone.getByRole('button', { name: 'Оголошення', exact: true }).tap();
        const progress = hrPhone.locator('.ta-dialog[open]');
        await progress.getByText('Ознайомились 1 з 2').waitFor();
        assert.doesNotMatch(await progress.innerText(), /Мирко/);
        await fits(hrPhone, 'progress 390');
        await shot(hrPhone, '07-progress-390');
        await progress.getByRole('button', { name: 'Нагадати тим, хто не натиснув' }).tap();
        await hrPhone.getByText('Нагадування надіслано: 1').waitFor();
        await until(async () => await small.locator('.chat-personal-card').count() === 2, 'the reminder at the waiter');
        assert.equal(await phone.locator('.chat-personal-card').count(), 1, 'nobody who has pressed is asked again');
        await hrPhone.keyboard.press('Escape');
        await hrPhone.getByRole('button', { name: 'Нове оголошення' }).tap();
        await hrPhone.locator('.ta-dialog[open]').getByLabel('Лише вибрані ролі').check();
        await hrPhone.locator('.ta-dialog[open]').getByLabel('Аніматор', { exact: true }).waitFor();
        await fits(hrPhone, 'form 390');
        await shot(hrPhone, '08-form-390');
        pass('the reminder reaches only the one who has not pressed');

        // ---- The switches ----
        for (const code of ['chat_personal_shift_start', 'chat_personal_deposit']) {
            assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/' + code, { active: true })).status, 200);
        }
        const settings = await open(root, '/chat.html?channelId=' + f.general.id, PHONE);
        if (!await settings.locator('#chatInfoBtn').isVisible()) await settings.locator('#chatMoreBtn').click();
        await settings.locator('#chatInfoBtn').click();
        const rules = settings.locator('.chat-event-rule');
        await rules.nth(4).waitFor();
        await rules.nth(4).scrollIntoViewIfNeeded();
        await shot(settings, '09-switches-390');

        // ---- The start of a shift ----
        const { today, nowMinutes } = kyivClock();
        const time = minutes => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
        // Around midnight the shift started yesterday; the card must know it.
        const start = nowMinutes - 5;
        const date = start < 0 ? addCalendarDays(today, -1) : today;
        await db.query("INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status) VALUES ($1, $2, $3, $4, 'working')",
            [people.animator.staffId, date, time((start + 1440) % 1440), time((nowMinutes + 480) % 1440)]);
        const own = await f.addBooking({ date, time: '23:00', room: 'Зал 1', line: String(people.animator.staffId) });
        await db.query(`INSERT INTO tasks (title, status, workflow_state, owner_user_id, assigned_to, visibility, date, business_context, created_by)
            VALUES ('Підготувати костюми', 'todo', 'todo', $1, $2, 'team', $3, 'event_genix', 'browser_fixture')`, [people.animator.id, people.animator.username, date]);
        // Run in this process, so the open page hears nothing; live delivery is covered by the announcement above.
        await personal.checkPersonalCards({ pool: db });
        await phone.reload({ waitUntil: 'domcontentloaded' });
        const shift = phone.locator('.chat-personal-card', { hasText: 'Сьогодні працюєш до' });
        await shift.waitFor();
        assert.match(await shift.innerText(), /Графік:[\s\S]*Твої свята[\s\S]*23:00–01:00 · Зал 1 · Піратська вечірка[\s\S]*Твої задачі[\s\S]*Підготувати костюми/);
        await shift.scrollIntoViewIfNeeded();
        await fits(phone, 'shift 390');
        await shot(phone, '10-shift-390');
        await shift.getByText('Підготувати костюми').tap();
        await phone.waitForURL(url => !url.pathname.startsWith('/chat'));
        await phone.getByText('Підготувати костюми').first().waitFor();
        pass('the shift card has hours, events and tasks, and a line opens its section');

        // ---- A deposit ----
        const { rows: [deposit] } = await db.query(
            `INSERT INTO banquet_deposits (business_context, primary_booking_id, manager_reported_by, amount, paid_amount, payment_method, status, accounting_status, client_name_snapshot)
             VALUES ('event_genix', $1, $2, 2000, 0, 'cash', 'manager_reported', 'Не перевірено', $3) RETURNING id`, [own, people.manager.id, TEXTS.customer]);
        await require('../../services/banquetDeposits').verifyDepositAccounting({ depositId: deposit.id, businessContext: 'event_genix',
            accountingStatus: 'Підтверджено', paidAmount: 2000, paymentMethod: 'cash', verifiedBy: root.id });
        await personal.checkPersonalCards({ pool: db });
        for (const [size, dark, name] of [[DESKTOP, false, '11-deposit-1280'], [PHONE, true, '12-deposit-390-dark']]) {
            const manager = await crm(people.manager, size, { dark });
            const paid = manager.locator('.chat-personal-card', { hasText: 'Клієнт заплатив завдаток' });
            await paid.waitFor();
            assert.doesNotMatch(await manager.locator('#chatMessages').innerText(), /2 ?000|₴|грн|Вигадана|\+380/);
            await fits(manager, name);
            await shot(manager, name);
            if (size !== DESKTOP) continue;
            await paid.getByRole('link', { name: 'Відкрити бронювання' }).click();
            await manager.locator('#bookingModal:visible, #bookingDetails:visible').first().waitFor();
            await shot(manager, '13-booking-1280');
        }
        pass('the deposit card has no sum and opens the booking');

        // ---- The dashboard has no block ----
        for (const [size, name] of [[DESKTOP, '14-dashboard-1280'], [PHONE, '15-dashboard-390']]) {
            const dashboard = await open(people.hr, '/dashboard', size);
            await dashboard.locator('.dw').first().waitFor();
            await dashboard.getByText('Центр прийняття рішень').waitFor({ timeout: 4000 }).then(() => dashboard.keyboard.press('Escape')).catch(() => {});
            assert.equal(await dashboard.getByText(TITLE).count(), 0);
            assert.equal(await dashboard.locator('[data-widget="announcements"]').count(), 0);
            await shot(dashboard, name);
        }
        pass('the dashboard has no announcements block');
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
