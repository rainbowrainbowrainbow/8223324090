'use strict';

// Real app, disposable database, real clicks: the switch, the question on a phone, and the manager who sees the
// answers above the schedule, in its cells and in the task «Виставити графік». Every person is invented.
// Run: npm run test:browser:schedule-wishes (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.SCHEDULE_WISHES_SHOT_DIR || path.resolve(__dirname, '../../output/schedule-wishes');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const SMALL = { viewport: { width: 320, height: 640 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const ROLES = ['animator', 'animator', 'animator', 'art_director'];
const NAMES = ['Мирко Веселий', 'Тимко Лісовий', 'Іванна Зоряна-Калинова', 'Леся Польова'];
const RULE = 'chat_personal_schedule_wishes';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(ROLES, { offDuty: ROLES.map((_, index) => index) });
    const { db, root } = f;
    const personal = require('../../services/chatCards/personal');
    const { kyivClock } = require('../../services/dashboardPeople');
    const { kyivWallTimeToUtc } = require('../../services/taskScheduling');
    const [first, second, third, manager] = f.actors;
    for (const [index, actor] of f.actors.entries()) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[index], actor.id]);
        await db.query("UPDATE staff SET name = $1, department = 'animators' WHERE id = $2", [NAMES[index], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[index], actor.id]);
    }
    await db.query("UPDATE staff SET is_active = false WHERE id < 1000000");
    await db.query("INSERT INTO staff (id, name, department, position, role_type) VALUES (2000001, 'Ніна Безчатна', 'animators', 'Аніматор', 'animator')");
    // The first half of the next month, asked «yesterday» of the 21st.
    const [year, month] = kyivClock().today.split('-').map(Number);
    const from = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    const day = number => from.slice(0, 8) + String(number).padStart(2, '0');
    const ask = () => personal.checkPersonalCards({ pool: db, now: kyivWallTimeToUtc(`${year}-${String(month).padStart(2, '0')}-20`, 12 * 60) });

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, route, size, { dark = false } = {}) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: size.viewport, hasTouch: size.mobile, isMobile: size.mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, dark: isDark }) => {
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
        if (route.startsWith('/chat')) await declineNotifications(page);
        return page;
    };
    root.user = (await f.api(root, 'GET', '/api/auth/verify')).data.user;
    const crm = async (actor, size, options) => {
        const id = (await f.api(actor, 'GET', '/api/chat/channels')).data.find(channel => channel.type === 'crm').id;
        const page = await open(actor, '/chat.html?channelId=' + id, size, options);
        await page.locator('.chat-personal-card h4, .chat-personal-card button').first().waitFor();
        return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const fits = async (page, area, name) => {
        const wide = await page.locator(area).evaluateAll(boxes => boxes.flatMap(box => [box, ...box.querySelectorAll('*')]).filter(el => {
            const size = el.getBoundingClientRect();
            return size.width && (size.right > document.documentElement.clientWidth + 1 || size.left < -1);
        }).map(el => el.className || el.tagName));
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
        const small = await page.locator(`:is(${area}) :is(button, summary):visible`).evaluateAll(list => list.filter(el => el.getBoundingClientRect().height < 43.5).map(el => el.textContent));
        assert.deepEqual(small, [], name + ': fingers can hit every button');
    };
    const answerOf = async person => (await db.query('SELECT days::text[] AS days FROM schedule_day_wishes WHERE staff_id = $1', [person.staffId])).rows[0]?.days;
    const pass = text => console.log('PASS ' + text);

    try {
        // ---- The switch ----
        const settings = await open(root, '/chat.html?channelId=' + f.general.id, PHONE);
        await settings.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
        if (!await settings.locator('#chatInfoBtn').isVisible()) await settings.locator('#chatMoreBtn').click();
        await settings.locator('#chatInfoBtn').click();
        const rule = settings.locator('.chat-event-rule', { hasText: 'побажання до графіка' });
        await rule.locator('input').waitFor({ state: 'attached' });
        assert.equal(await rule.locator('input').isChecked(), false, 'off after the release');
        await ask();
        assert.equal((await db.query('SELECT 1 FROM schedule_day_wishes')).rows.length, 0);
        await rule.locator('.chat-mute-slider').tap();
        await until(async () => (await db.query('SELECT 1 FROM rule_definitions WHERE code = $1 AND is_active', [RULE])).rows.length, 'switch');
        await rule.scrollIntoViewIfNeeded();
        await settings.waitForTimeout(3500); // the toast leaves
        await shot(settings, '01-switch-390');
        await ask();
        pass('off at first, switched on by a tap, then people are asked');

        // ---- The answer on a phone ----
        const phone = await crm(first, PHONE);
        const card = phone.locator('.chat-personal-card').last();
        assert.equal(await card.locator('[data-personal-action="pick"]').count(), 15);
        assert.equal(await card.getByRole('button', { name: 'Готово' }).isDisabled(), true);
        for (const number of [3, 4, 10, 12]) await card.locator(`[data-value="${day(number)}"]`).tap();
        await card.locator(`[data-value="${day(12)}"]`).tap();
        await fits(phone, '.chat-event-card', 'card 390');
        await shot(phone, '02-choosing-390');
        await phone.context().setOffline(true);
        await card.getByRole('button', { name: 'Готово' }).tap();
        await card.getByRole('alert').waitFor({ timeout: 40000 });
        assert.equal(await card.locator('[aria-pressed="true"]').count(), 3, 'the choice survives a lost network');
        await phone.context().setOffline(false);
        await card.getByRole('button', { name: 'Готово' }).tap();
        await card.getByText('Просиш вільні: 3, 4, 10').waitFor();
        assert.deepEqual(await answerOf(first), [day(3), day(4), day(10)]);
        await shot(phone, '03-answered-390');
        await phone.reload({ waitUntil: 'domcontentloaded' });
        await card.getByText('Просиш вільні: 3, 4, 10').waitFor();
        await card.getByRole('button', { name: 'Змінити' }).tap();
        await card.locator(`[data-value="${day(10)}"]`).tap();
        await card.getByRole('button', { name: 'Готово' }).tap();
        await card.getByText('Просиш вільні: 3, 4').waitFor();
        await until(async () => (await answerOf(first)).length === 2, 'changed answer');
        const small = await crm(second, SMALL, { dark: true });
        const theirs = small.locator('.chat-personal-card').last();
        await fits(small, '.chat-event-card', 'card 320');
        await theirs.locator(`[data-value="${day(5)}"]`).tap();
        await theirs.getByRole('button', { name: 'Готово' }).scrollIntoViewIfNeeded();
        await shot(small, '04-choosing-320-dark');
        await theirs.getByRole('button', { name: 'Мені все підходить' }).tap();
        await theirs.getByText('Тобі все підходить').waitFor();
        assert.deepEqual(await answerOf(second), []);
        pass('days are chosen, saved, changed; a lost network keeps the choice');

        // ---- The manager ----
        const { rows: before } = await db.query('SELECT * FROM staff_schedule ORDER BY id');
        const period = async (page, last) => {
            await page.locator('#weekLabel').click();
            await page.locator('#scheduleDateFrom').fill(from);
            await page.locator('#scheduleDateTo').fill(day(last));
            await page.locator('#applyScheduleRangeBtn').click();
        };
        const desktop = await open(manager, '/staff?scheduleDate=' + from, DESKTOP);
        const list = desktop.locator('#scheduleWishes');
        await list.locator('summary').waitFor();
        await period(desktop, 7);
        await desktop.getByRole('button', { name: 'Розгорнути групу Аніматори' }).first().click();
        await desktop.locator(`.sch-cell[data-staff="${first.staffId}"][data-date="${day(3)}"] .sch-wish`).first().waitFor();
        assert.match(await list.locator('summary').innerText(), /Побажання на 1–15[\s\S]*просять вільні дні: 1 · усе підходить: 1 · не відповіли: 1/);
        await list.locator('summary').click();
        assert.match(await list.innerText(), /Мирко Веселий · 3, 4[\s\S]*Не відповіли: 1[\s\S]*Іванна[\s\S]*Усе підходить: 1[\s\S]*Тимко[\s\S]*не мають чату в CRM: 1[\s\S]*Ніна/);
        await desktop.waitForTimeout(300);
        await shot(desktop, '05-manager-1280');
        const cell = desktop.locator(`.sch-cell[data-staff="${first.staffId}"][data-date="${day(3)}"]`).first();
        assert.match(await cell.getAttribute('aria-label'), /просить вільний день/);
        await cell.scrollIntoViewIfNeeded();
        await desktop.waitForTimeout(300);
        await shot(desktop, '06-cells-1280');
        await period(desktop, 15);
        await desktop.locator('.sch-cell[data-date="' + day(15) + '"]').first().waitFor({ state: 'attached' });
        await desktop.locator('.sch-wish').first().scrollIntoViewIfNeeded();
        await desktop.waitForTimeout(300);
        const cut = await desktop.locator('.sch-wish').evaluateAll(marks => marks.map(mark => { const cell = mark.closest('.sch-cell'); return { text: mark.scrollWidth, mark: mark.clientWidth, cell: cell.clientWidth, padding: getComputedStyle(cell).padding }; }).filter(size => size.text > size.mark || size.mark > size.cell));
        assert.deepEqual(cut, [], 'the mark stays inside its cell');
        await shot(desktop, '07-fifteen-days-1280');

        const mobile = await open(manager, '/staff?scheduleDate=' + from, PHONE, { dark: true });
        await mobile.locator('#scheduleWishes summary').waitFor();
        await mobile.locator('#scheduleWishes summary').tap();
        await mobile.waitForTimeout(500);
        await fits(mobile, '#scheduleWishes', 'manager 390');
        await mobile.locator('#scheduleWishes').scrollIntoViewIfNeeded();
        await shot(mobile, '08-manager-390-dark');
        const reader = await open(first, '/staff?scheduleDate=' + from, PHONE);
        await reader.locator('#scheduleDataRegion[data-has-committed-range="true"]').waitFor();
        assert.equal(await reader.locator('#scheduleWishes').isVisible(), false);
        assert.equal(await reader.locator('.sch-wish').count(), 0, 'an animator sees nobody\'s wishes');
        pass('the manager sees the wishes, everybody else sees none');

        // ---- The task ----
        const { rows: [task] } = await db.query(`INSERT INTO tasks (title, date, status, workflow_state, owner_user_id, assigned_to, visibility, business_context, created_by, source_module, source_id)
            VALUES ('Виставити графік', $4, 'todo', 'todo', $1, $2, 'team', 'event_genix', 'fixture', 'park_schedule_deadline', $3) RETURNING id`,
        [manager.id, manager.username, from + ':art_director', kyivClock().today]);
        for (const [name, size, dark] of [['09-task-390', PHONE, false], ['10-task-1280', DESKTOP, true]]) {
            const page = await open(manager, `/profile?tab=myday&open=${task.id}&businessContext=event_genix`, size, { dark });
            const box = page.locator('dialog[open] .schedule-wishes');
            await box.getByText('Мирко Веселий').waitFor();
            await fits(page, 'dialog[open] .schedule-wishes', name);
            await box.scrollIntoViewIfNeeded();
            await page.waitForTimeout(400);
            await shot(page, name);
        }
        pass('the task shows the same wishes');

        // ---- The schedule is ready ----
        assert.deepEqual((await db.query('SELECT * FROM staff_schedule ORDER BY id')).rows, before, 'no wish wrote a schedule');
        await db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status)
            SELECT $1, d::date::text, '10:00', '18:00', 'working' FROM generate_series($2::date, $3::date, interval '1 day') d`, [first.staffId, from, day(15)]);
        await phone.reload({ waitUntil: 'domcontentloaded' });
        await card.getByText('Графік уже виставлено').waitFor();
        assert.equal(await card.getByRole('button').count(), 0);
        await shot(phone, '11-closed-390');
        assert.ok(third);
        pass('a ready schedule closes the answer');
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
