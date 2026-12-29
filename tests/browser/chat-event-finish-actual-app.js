'use strict';

// Real app, disposable database, real clicks: the switch that shows how many old chats would go, the archive of an event
// chat and its return, the question to the team, and its answers on the booking and the customer. Everything is invented.
// Run: npm run test:browser:chat-cards (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_CARDS_SHOT_DIR || path.resolve(__dirname, '../../output/chat-event-finish');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const TEXTS = { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' };
const NAMES = { manager: 'Орися Зоряна', waiter: 'Тимко Лісовий', animator: 'Мирко Веселий', security: 'Остап Вартовий' };
const TROUBLE = 'Торт принесли пізніше, гості чекали двадцять хвилин';
const DAY = 86_400_000;
const kyiv = at => {
    const [date, time] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' }).format(at).split(' ');
    return { date, time };
};

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES), { texts: TEXTS });
    const { db } = f;
    const { askAboutEvents } = require('../../services/chatCards/eventFeedback');
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
    }
    await db.query("UPDATE businesses SET modules = modules || '[\"customers\"]'::jsonb WHERE context_key = 'event_genix'");
    await db.query("UPDATE chat_channels SET name = '#Загальний' WHERE id = $1", [f.general.id]);
    const customerId = (await db.query('SELECT id FROM customers WHERE name = $1', [TEXTS.customer])).rows[0].id;
    const chats = [];
    for (const days of [8, 12, 30]) {
        const booking = await f.addBooking(kyiv(new Date(Date.now() - days * DAY)));
        const id = await f.addEventChat(booking, [f.root, people.manager]);
        await db.query('UPDATE chat_channels SET name = $2, created_by = $3 WHERE id = $1', [id, `Свято ${days} днів тому`, people.manager.id]);
        chats.push(id);
    }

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
            await page.waitForSelector('#chatInput:not([disabled])');
            await declineNotifications(page);
        }
        return page;
    };
    const chat = (actor, size, options) => open(actor, '/chat.html?channelId=' + f.general.id, size, options);
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const fits = async (page, name) => {
        const bad = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            const all = Array.from(document.querySelectorAll('[data-record-card], [data-record-card] *, .chat-event-rules *, .chat-archive *, .event-feedback, .event-feedback *'))
                .filter(el => el.getBoundingClientRect().width && el.getBoundingClientRect().height);
            return all.filter(el => el.getBoundingClientRect().right > width + 1 || el.getBoundingClientRect().left < -1).map(el => 'wide: ' + (el.className || el.tagName))
                .concat(all.filter(el => el.matches('.chat-event-btn, .event-feedback button, .chat-archive-restore, textarea') && el.getBoundingClientRect().height < 43.5).map(el => 'small: ' + el.textContent.trim()));
        });
        assert.deepEqual(bad, [], name);
    };
    const pass = text => console.log('PASS ' + text);
    const archived = async () => (await db.query('SELECT COUNT(*)::int AS count FROM chat_channels WHERE id = ANY($1::int[]) AND is_archived', [chats])).rows[0].count;
    const rule = async code => (await f.api(f.root, 'GET', '/api/chat-cards/rules')).data.rules.find(item => item.code === code).active;

    try {
        // ---- The switch says how many old chats would go ----
        for (const [label, size, dark] of [['1280-dark', DESKTOP, true], ['390', PHONE, false]]) {
            const settings = await chat(f.root, size, { dark });
            if (!await settings.locator('#chatInfoBtn').isVisible()) await settings.locator('#chatMoreBtn').click();
            await settings.locator('#chatInfoBtn').click();
            const toggle = settings.locator('.chat-event-rule', { hasText: 'в архів через 7 днів' });
            await toggle.scrollIntoViewIfNeeded();
            await shot(settings, `40-switches-${label}`);
            await fits(settings, 'switches');
            await toggle.locator('.chat-mute-toggle').click();
            const question = settings.locator('.confirm-overlay');
            await question.getByText('Одразу підуть в архів 3 чати свят').waitFor();
            await shot(settings, `41-switch-number-${label}`);
            assert.equal(await rule('chat_event_archive'), false, 'nothing is on before the answer');
            await question.getByRole('button', { name: size.mobile ? 'Увімкнути' : 'Скасувати' }).click();
            if (!size.mobile) {
                await until(async () => !await toggle.locator('input').isChecked(), 'the switch goes back');
                assert.equal(await rule('chat_event_archive'), false);
                assert.equal(await archived(), 0);
            } else {
                await until(() => rule('chat_event_archive'), 'the rule is on');
                await settings.locator('.chat-event-rule', { hasText: 'Питання команді' }).locator('.chat-mute-toggle').click();
                await until(() => rule('chat_card_feedback'), 'the question is on');
                await settings.getByText('Питаємо лише про свята').first().waitFor();
            }
            await settings.context().close();
        }
        pass('the switch shows the number first; «Скасувати» changes nothing');

        // ---- The archive and the way back ----
        await require('../../services/eventChatArchive').archivePastEventChats(require('../../db').pool);
        await until(async () => await archived() === 3, 'three chats in the archive', 70_000);
        for (const [label, size, dark, name] of [['390', PHONE, false, 'Свято 8 днів тому'], ['1280-dark', DESKTOP, true, 'Свято 12 днів тому']]) {
            const page = await chat(people.manager, size, { dark });
            if (size.mobile) await page.click('#chatToggleSidebar');
            await page.locator('#chatArchiveBtn').click();
            const row = page.locator('.chat-archive-card', { hasText: name });
            await row.getByText('сам, через 7 днів після свята').waitFor();
            await shot(page, `42-archive-${label}`);
            await fits(page, 'archive');
            await row.getByRole('button', { name: 'Відновити' }).click();
            await page.waitForFunction(text => document.getElementById('chatHeaderName').textContent.includes(text), name);
            await shot(page, `43-returned-${label}`);
            await page.context().close();
        }
        await require('../../services/eventChatArchive').archivePastEventChats(require('../../db').pool);
        assert.equal(await archived(), 1, 'the two returned chats stay');
        pass('one press returns the chat and the rule leaves it alone');

        // ---- The question ----
        await db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key) SELECT $1, day, '00:00', '23:59', 'working', 'waiter' FROM unnest($2::text[]) day
            ON CONFLICT (staff_id, date) DO UPDATE SET shift_start = '00:00', shift_end = '23:59', profession_key = 'waiter'`,
        [people.waiter.staffId, [...new Set([kyiv(new Date(Date.now() - DAY)).date, kyiv(new Date()).date])]]);
        await db.query("UPDATE rule_definitions SET updated_at = NOW() - interval '30 minutes' WHERE code = 'chat_card_feedback'");
        const waiter = await chat(people.waiter, PHONE);
        const animator = await chat(people.animator, DESKTOP, { dark: true });
        const guard = await chat(people.security, PHONE);
        const booking = await f.addBooking({ ...kyiv(new Date(Date.now() - 2 * 3_600_000 - 60_000)), line: String(people.animator.staffId), room: 'Зал 1' });
        await askAboutEvents(require('../../db').pool);
        const card = page => page.locator('[data-record-card]').last();
        // The test runs beside the app, so the pages learn about the message when they ask again.
        for (const page of [waiter, animator]) {
            await page.reload({ waitUntil: 'domcontentloaded' });
            await card(page).getByText('Як пройшло свято?').waitFor();
        }
        await guard.reload({ waitUntil: 'domcontentloaded' });
        await guard.waitForSelector('#chatInput:not([disabled])');
        assert.equal(await guard.locator('[data-record-card]').count(), 0, 'others get nothing');
        await shot(waiter, '44-question-390');
        await shot(animator, '45-question-1280-dark');
        await fits(waiter, 'question');
        await waiter.context().setOffline(true);
        await card(waiter).getByRole('button', { name: 'Були проблеми' }).tap();
        await card(waiter).getByRole('alert').waitFor({ timeout: 25000 });
        await shot(waiter, '46-question-offline-390');
        await waiter.context().setOffline(false);
        await card(waiter).getByRole('button', { name: 'Були проблеми' }).evaluate(button => { button.click(); button.click(); });
        const line = card(waiter).getByRole('textbox', { name: 'Що сталося?' });
        await line.waitFor();
        await line.fill(TROUBLE);
        assert.equal(await card(waiter).getByText('Відповідь збережено').isVisible(), false, 'unsaved words are not called saved');
        // A repaint, here a second press on the same answer, keeps the typed words.
        await card(waiter).getByRole('button', { name: 'Були проблеми' }).tap();
        await card(waiter).locator('button:not([disabled])', { hasText: 'Зберегти текст' }).waitFor();
        assert.equal(await line.inputValue(), TROUBLE);
        await shot(waiter, '47-text-390');
        await fits(waiter, 'text');
        await card(waiter).getByRole('button', { name: 'Зберегти текст' }).tap();
        await card(waiter).getByText('Відповідь і текст збережено').waitFor();
        await shot(waiter, '48-saved-390');
        await card(animator).getByRole('button', { name: 'Усе добре' }).click();
        await card(animator).getByText('Відповідь збережено').waitFor();
        await shot(animator, '49-good-1280-dark');
        assert.ok(!(await animator.content()).includes(TROUBLE), 'a colleague does not read it');
        await waiter.reload({ waitUntil: 'domcontentloaded' });
        await card(waiter).getByRole('button', { name: 'Були проблеми', pressed: true }).waitFor();
        assert.equal(await line.inputValue(), TROUBLE, 'the answer is there after a reload');
        const { rows } = await db.query('SELECT outcome, comment FROM event_shift_feedback WHERE booking_id = $1 ORDER BY outcome', [booking]);
        assert.deepEqual(rows, [{ outcome: 'good', comment: '' }, { outcome: 'problem', comment: TROUBLE }]);
        pass('the question: a lost network, a double press and a repaint lose nothing');

        // ---- The answers ----
        for (const [label, size, dark] of [['390', PHONE, false], ['1280-dark', DESKTOP, true]]) {
            for (const [name, route] of [['customer', '/customers?open=' + customerId], ['booking', `/booking-summary.html?id=${booking}&businessContext=event_genix`]]) {
                const page = await open(people.manager, route, size, { dark });
                const box = page.locator('.event-feedback:visible');
                await box.getByText(TROUBLE).waitFor();
                assert.match(await box.innerText(), /Були проблеми[\s\S]*Тимко Лісовий[\s\S]*Усе добре[\s\S]*Мирко Веселий/);
                await box.scrollIntoViewIfNeeded();
                const contrast = await box.locator('li p').first().evaluate(el => {
                    const rgb = value => value.match(/[\d.]+/g).map(Number);
                    const light = ([r, g, b]) => [r, g, b].map(c => c / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
                    let back = el;
                    while (back.parentElement && (rgb(getComputedStyle(back).backgroundColor)[3] ?? 1) < 0.9) back = back.parentElement;
                    const [high, low] = [light(rgb(getComputedStyle(el).color)), light(rgb(getComputedStyle(back).backgroundColor))].sort((a, b) => b - a);
                    return (high + 0.05) / (low + 0.05);
                });
                assert.ok(contrast >= 4.5, `${name} ${label}: the text is readable, ${contrast}`);
                await shot(page, `50-answers-${name}-${label}`);
                await fits(page, name);
                await page.emulateMedia({ media: 'print' });
                assert.equal(await page.locator('.event-feedback:visible').count(), 0, name + ': never on paper');
                await page.context().close();
            }
        }
        const broken = await open(people.manager, '/chat.html?channelId=' + f.general.id, DESKTOP);
        await broken.route('**/api/chat-cards/feedback?*', route => route.fulfill({ status: 503, json: { error: 'x' } }));
        await broken.goto(f.origin + '/customers?open=' + customerId, { waitUntil: 'domcontentloaded' });
        await broken.getByText('Відповіді команди не завантажились').waitFor();
        await broken.unroute('**/api/chat-cards/feedback?*');
        await broken.locator('.event-feedback').getByRole('button', { name: 'Спробувати ще раз' }).click();
        await broken.locator('.event-feedback').getByText(TROUBLE).waitFor();
        pass('the answers are on the booking and the customer, not on paper');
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
