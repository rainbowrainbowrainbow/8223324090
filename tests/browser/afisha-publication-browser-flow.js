'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { requirePlaywright, routeMockedApi, businessProfilePayload, SMOKE_USER } =
    require('./timeline-room-summary-browser-smoke');

async function inBrowser(fixture, userId, run, mobile = false) {
    const browser = await requirePlaywright().chromium.launch({
        headless: true,
        ...(process.env.EVENTGENIX_BROWSER_CHANNEL ? { channel: process.env.EVENTGENIX_BROWSER_CHANNEL } : {})
    });
    try {
        const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
            serviceWorkers: 'block', hasTouch: mobile, timezoneId: 'Europe/Kyiv' });
        const user = { ...SMOKE_USER, id: userId };
        await context.addInitScript(value => {
            localStorage.setItem('pzp_token', 'fixture');
            localStorage.setItem('pzp_access_token', 'fixture');
            localStorage.setItem('pzp_current_user', JSON.stringify(value));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(value.id));
        }, user);
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        await page.routeWebSocket('**/ws', socket => {
            socket.onMessage(message => {
                if (JSON.parse(message).type === 'auth') {
                    socket.send(JSON.stringify({ type: 'auth:success', payload: { username: user.username, connectedClients: 1 } }));
                }
            });
        });
        await routeMockedApi(page);
        await page.route('**/api/auth/verify**', route => route.fulfill({ json: { user } }));
        await page.route('**/api/business/profile**', route => {
            const profile = businessProfilePayload();
            const park = profile.businessProfile.businesses[0];
            park.timeline.defaultTimelineView = 'animators';
            park.timeline.enabledModules.afisha = true;
            park.timeline.timelineFeatures.afisha = true;
            park.modules = [...new Set([...(park.modules || []), 'chat'])];
            return route.fulfill({ json: profile });
        });
        const real = route => route.continue({ headers: {
            ...route.request().headers(), 'x-fixture-user': String(userId)
        } });
        await run(page, fixture.base, real);
    } finally {
        await browser.close();
    }
}

async function publishPosterInBrowser({ fixture, initialIds, importText, fixtureEvent, firstImage, partCount }) {
    await inBrowser(fixture, 1, async (page, base, real) => {
        await page.route('**/api/afisha/**', real);
        await page.route('**/api/timeline/promotions**', real);
        await page.route('**/api/lines/**', route => route.fulfill({ json: [{ id: '1', name: 'Аніматор', color: '#6952ce' }] }));
        await page.route('**/api/bookings/**', route => route.fulfill({ json: [] }));
        await page.goto(base, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.AppState && window.TimelineAfisha && window.__crmBusinessNavigationPending !== true
            && !document.getElementById('mainApp').classList.contains('hidden'));
        await page.evaluate(async () => {
            AppState.selectedDate = new Date('2026-10-19T12:00:00');
            AppState.multiDayMode = false;
            await window.TimelineView.set('animators', { render: false });
            await renderTimeline();
        });
        await page.locator('[data-toggle-marketing]').click();
        const open = () => page.locator('[data-publish-afisha]').click();
        const dialog = page.getByRole('dialog', { name: 'Афіша ParkRozvag' });
        await open();
        await dialog.getByRole('button', { name: 'Розклад', exact: true }).click();
        await dialog.locator('[name=importText]').fill(importText.replace('16:20', ''));
        await dialog.getByRole('button', { name: 'Перевірити розклад' }).click();
        await dialog.locator('[data-import-preview]').getByText(fixtureEvent, { exact: false }).waitFor();
        const add = dialog.getByRole('button', { name: 'Додати 2 заходи' });
        assert.equal(await add.isEnabled(), false);
        await dialog.getByLabel('Час: 2026-10-19 · ' + fixtureEvent).fill('16:20');
        await add.click();
        await dialog.getByText('Додано подій: 2.', { exact: false }).waitFor();
        const stored = await fixture.pool.query('SELECT id FROM afisha WHERE title = $1', [fixtureEvent]);
        await page.locator('.line-grid[data-line-id="afisha"] .afisha-flag[data-afisha-id="' + stored.rows[0].id + '"]').waitFor();
        await dialog.getByRole('button', { name: 'Макет', exact: true }).click();
        await dialog.getByText('Текстова афіша без зображення.').waitFor();
        await dialog.locator('[name=layout]').setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: firstImage });
        await dialog.getByRole('button', { name: 'Зберегти афішу' }).click();
        await dialog.getByText('Афішу збережено за жовтень 2026.').waitFor();
        assert.equal(await partCount(), 0);
        await dialog.getByRole('button', { name: 'Закрити' }).click();
        await open();
        await dialog.locator('img[alt="Макет афіші"]').waitFor();
        await page.waitForFunction(() => document.querySelector('img[alt="Макет афіші"]')?.naturalWidth === 6);
        await dialog.getByRole('button', { name: 'Опублікувати', exact: true }).click();
        for (const id of initialIds) await dialog.locator('[data-publication-recipients] input[value="' + id + '"]').check();
        await dialog.getByRole('button', { name: 'Переглянути перед надсиланням', exact: true }).click();
        await dialog.locator('[data-publication-preview]').getByText('ParkRozvag · Загальний чат · Telegram', { exact: true }).waitFor();
        await dialog.locator('[data-publication-preview]').getByText('#Афіша команди · Чат CRM', { exact: true }).waitFor();
        assert.match(await dialog.locator('[data-publication-preview] pre').first().textContent(), new RegExp('16:20 — ' + fixtureEvent));
        await dialog.getByRole('button', { name: 'Надіслати зараз' }).click();
        await dialog.getByText('Допис поставлено в чергу.', { exact: false }).waitFor();
    });
}

async function readPosterInBrowser({ fixture, channel, fixtureEvent, attachmentUrl }) {
    await inBrowser(fixture, 2, async (page, base, real) => {
        await page.route('**/api/chat/channels', route => route.continue({
            url: route.request().url() + '?accessProbe=1',
            headers: { ...route.request().headers(), 'x-fixture-user': '2' }
        }));
        await page.route('**/api/chat/channels/' + channel + '/messages**', real);
        await page.route('**' + attachmentUrl, real);
        await page.route('**/api/chat' + attachmentUrl.replace('/uploads/chat/', '/uploads/'), real);
        await page.goto(base + '/chat.html', { waitUntil: 'domcontentloaded' });
        const row = page.locator('.chat-channel-item').filter({ hasText: '#Афіша команди' });
        await row.waitFor();
        if (!(await row.getAttribute('class')).includes('active')) await row.click();
        const message = page.locator('.chat-bubble').filter({ hasText: fixtureEvent });
        await message.getByText(fixtureEvent, { exact: false }).waitFor();
        const image = message.locator('img').first();
        await image.waitFor();
        await page.waitForFunction(() => [...document.querySelectorAll('.chat-bubble img')].some(img => img.naturalWidth === 6));
    });
}

async function reviewDecemberInBrowser(fixture, mobile) {
    await inBrowser(fixture, 1, async (page, base, real) => {
        await page.route('**/api/afisha/**', real);
        await page.route('**/api/timeline/promotions**', real);
        await page.route('**/api/lines/**', route => route.fulfill({ json: [{ id: '1', name: 'Аніматор', color: '#6952ce' }] }));
        await page.route('**/api/bookings/**', route => route.fulfill({ json: [] }));
        await page.goto(base, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.AppState && window.TimelinePromotions && window.__crmBusinessNavigationPending !== true
            && !document.getElementById('mainApp').classList.contains('hidden'));
        await page.evaluate(async () => {
            AppState.selectedDate = new Date('2026-12-09T12:00:00');
            AppState.multiDayMode = false;
            await window.TimelineView.set('animators', { render: false });
            await renderTimeline();
        });
        await page.locator('[data-toggle-marketing]').click();
        await page.locator('[data-publish-afisha]').click();
        const dialog = page.getByRole('dialog', { name: 'Афіша ParkRozvag' });
        const month = dialog.getByLabel('Вибрати місяць');
        await dialog.getByRole('button', { name: 'Наступний місяць' }).click();
        assert.equal(await month.inputValue(), '2027-01');
        await dialog.getByRole('button', { name: 'Попередній місяць' }).click();
        assert.equal(await month.inputValue(), '2026-12');
        await dialog.locator('[data-preview-hint]').getByText('9 грудня, середа', { exact: false }).waitFor();
        const message = dialog.getByRole('region', { name: 'Вигляд повідомлення' });
        await message.locator('pre strong').getByText('9 грудня, середа', { exact: true }).waitFor();
        await message.locator('pre strong').getByText('3 грудня — 9 грудня', { exact: true }).waitFor();
        const jump = dialog.getByRole('button', { name: 'До перегляду', exact: true });

        const screenshots = process.env.AFISHA_SCREENSHOT_DIR;
        const poster = process.env.AFISHA_TEST_POSTER;
        if (poster && !mobile) {
            await dialog.locator('[name=layout]').setInputFiles(poster);
            await dialog.getByRole('button', { name: 'Зберегти афішу' }).click();
            await dialog.getByText('Афішу збережено за грудень 2026.').waitFor();
        }
        if (poster) {
            await dialog.locator('img[alt="Макет афіші"]').waitFor();
            await page.waitForFunction(() => document.querySelector('img[alt="Макет афіші"]')?.naturalWidth > 0);
        }
        if (screenshots) await page.screenshot({ path: path.join(screenshots, mobile ? 'afisha-phone.png' : 'afisha-desktop.png') });
        if (mobile) {
            await jump.click();
            const heading = message.getByRole('heading', { name: 'Вигляд повідомлення' });
            await page.waitForFunction(element => {
                const bounds = element.getBoundingClientRect();
                return document.activeElement === element && bounds.top >= 0 && bounds.top < 100;
            }, await heading.elementHandle());
            if (screenshots) await message.screenshot({ path: path.join(screenshots, 'afisha-phone-message.png') });
            return;
        }
        assert.equal(await jump.isVisible(), false);
        await dialog.getByRole('button', { name: 'Розклад', exact: true }).click();
        const cleanup = dialog.getByRole('button', { name: 'Очистити заходи місяця' });
        const selection = dialog.locator('[data-cleanup-panel]');
        await cleanup.click();
        await selection.getByLabel(/Тестовий сеанс для очищення/).check();
        await selection.getByRole('button', { name: 'Скасувати' }).click();
        assert.equal((await fixture.pool.query("SELECT count(*)::int AS n FROM afisha WHERE title='Тестовий сеанс для очищення'")).rows[0].n, 2);
        await cleanup.click();
        await selection.getByLabel(/Тестовий сеанс для очищення/).check();
        await selection.getByRole('button', { name: 'Видалити вибрані (1)' }).click();
        await selection.getByText('Видалено за грудень 2026: 1.').waitFor();
        assert.deepEqual((await fixture.pool.query("SELECT date FROM afisha WHERE title='Тестовий сеанс для очищення'")).rows,
            [{ date: '2027-01-01' }]);
    }, mobile);
}

module.exports = { publishPosterInBrowser, readPosterInBrowser, reviewDecemberInBrowser };
